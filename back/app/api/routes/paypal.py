"""Integración dual de PayPal (Checkout de Tienda Web + Facturación de Publicidad/Ads).

Soporta:
  - Configuración Sandbox (pruebas) y Live (producción) con secretos enmascarados.
  - Prueba real OAuth2 (`/v1/oauth2/token`).
  - Pago con PayPal Orders API v2 en el carrito (desactivado por defecto hasta que el
    administrador active `enable_store_checkout = true`).
  - Captura idempotente de órdenes al volver de PayPal (`/api/payments/paypal/capture`).
  - Reutilización del correo/cuenta PayPal desde el Hub de Publicidad (Ads) en 1 clic.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from decimal import Decimal
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db
from app.models.order import Order, OrderStatus
from app.models.payment import PaymentEvent

router = APIRouter(tags=["paypal"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS paypal_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        mode text NOT NULL DEFAULT 'sandbox',
        account_email text,
        paypal_me_url text,
        client_id text,
        client_secret text,
        currency text NOT NULL DEFAULT 'USD',
        usd_exchange_rate numeric(10,2) NOT NULL DEFAULT 950.00,
        enable_store_checkout boolean NOT NULL DEFAULT false,
        use_for_ads_billing boolean NOT NULL DEFAULT true,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO paypal_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    "ALTER TABLE paypal_integration_config ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_paypal_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _paypal_base(mode: str | None) -> str:
    return (
        "https://api-m.paypal.com"
        if (mode or "sandbox").lower() == "live"
        else "https://api-m.sandbox.paypal.com"
    )


def load_paypal_config(db: Session) -> dict | None:
    ensure_paypal_tables(db)
    row = db.execute(
        text(
            "SELECT mode, account_email, paypal_me_url, client_id, client_secret, "
            "       currency, usd_exchange_rate, enable_store_checkout, use_for_ads_billing, "
            "       is_connected, last_test_ok, last_test_detail, updated_at "
            "FROM paypal_integration_config WHERE id = 1"
        )
    ).first()
    if not row:
        return None
    return {
        "mode": (row[0] or "sandbox").lower(),
        "account_email": row[1],
        "paypal_me_url": row[2],
        "client_id": row[3],
        "client_secret": row[4],
        "currency": (row[5] or "USD").upper(),
        "usd_exchange_rate": float(row[6] or 950.0),
        "enable_store_checkout": bool(row[7]),
        "use_for_ads_billing": bool(row[8]),
        "is_connected": bool(row[9]),
        "last_test_ok": row[10],
        "last_test_detail": row[11],
        "updated_at": row[12].isoformat() if row[12] else None,
    }


def _has_paypal_creds(cfg: dict | None) -> bool:
    if not cfg:
        return False
    return bool(cfg.get("client_id") and cfg.get("client_secret"))


def get_paypal_access_token(cfg: dict) -> dict:
    if not _has_paypal_creds(cfg):
        raise ValueError("Faltan Client ID y Client Secret de PayPal.")
    base = _paypal_base(cfg.get("mode"))
    try:
        with httpx.Client(timeout=20) as client:
            res = client.post(
                f"{base}/v1/oauth2/token",
                auth=(cfg["client_id"].strip(), cfg["client_secret"].strip()),
                data={"grant_type": "client_credentials"},
                headers={"Accept": "application/json"},
            )
    except httpx.HTTPError as exc:
        raise ValueError(f"Error de red al contactar PayPal: {exc}") from exc

    if res.status_code != 200:
        msg = res.text[:240]
        try:
            err = res.json()
            msg = err.get("error_description") or err.get("error") or msg
        except Exception:
            pass
        raise ValueError(f"PayPal rechazó las credenciales ({res.status_code}): {msg}")
    data = res.json()
    if not data.get("access_token"):
        raise ValueError("PayPal no devolvió access_token.")
    return data


def _clp_to_paypal_amount(total_clp: Decimal | float | int, exchange_rate: float) -> str:
    rate = max(float(exchange_rate or 950.0), 1.0)
    amount = round(max(float(total_clp or 0) / rate, 1.00), 2)
    return f"{amount:.2f}"


def create_paypal_order_for_store(db: Session, order: Order) -> dict:
    """Crea una orden en PayPal Orders API v2 y devuelve la URL de aprobación."""
    cfg = load_paypal_config(db)
    if not cfg or not _has_paypal_creds(cfg) or not cfg.get("enable_store_checkout"):
        raise ValueError("PayPal no está habilitado para el checkout de la tienda.")

    tok_data = get_paypal_access_token(cfg)
    access_token = tok_data["access_token"]
    base = _paypal_base(cfg["mode"])
    currency = cfg["currency"]
    amount_str = _clp_to_paypal_amount(order.total, cfg["usd_exchange_rate"])
    site = settings.PUBLIC_SITE_URL.rstrip("/")

    payload = {
        "intent": "CAPTURE",
        "purchase_units": [
            {
                "reference_id": f"ORD-{order.id}",
                "custom_id": str(order.id),
                "description": f"Pedido Alpacachino Store #{order.id}",
                "amount": {"currency_code": currency, "value": amount_str},
            }
        ],
        "application_context": {
            "brand_name": "Alpacachino Store",
            "landing_page": "LOGIN",
            "user_action": "PAY_NOW",
            "return_url": f"{site}/checkout?provider=paypal&order_id={order.id}",
            "cancel_url": f"{site}/checkout?status=error",
        },
    }

    with httpx.Client(timeout=25) as client:
        res = client.post(
            f"{base}/v2/checkout/orders",
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            json=payload,
        )
    if res.status_code not in (200, 201):
        raise ValueError(f"PayPal rechazó la creación de la orden ({res.status_code}): {res.text[:220]}")

    data = res.json()
    approve_url = None
    for lnk in data.get("links") or []:
        if lnk.get("rel") in ("approve", "payer-action"):
            approve_url = lnk.get("href")
            break
    if not approve_url:
        raise ValueError("PayPal no devolvió URL de aprobación.")

    return {
        "init_point": approve_url,
        "external_id": data.get("id"),
        "token": data.get("id"),
        "amount_usd": amount_str,
        "currency": currency,
        "instructions": None,
    }


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class PayPalConfigBody(BaseModel):
    mode: Optional[str] = Field(default=None, pattern="^(sandbox|live)$")
    account_email: Optional[str] = Field(default=None, max_length=160)
    paypal_me_url: Optional[str] = Field(default=None, max_length=255)
    client_id: Optional[str] = Field(default=None, max_length=255)
    client_secret: Optional[str] = Field(default=None, max_length=255)
    currency: Optional[str] = Field(default=None, pattern="^(USD|EUR|MXN)$")
    usd_exchange_rate: Optional[float] = Field(default=None, gt=10, le=50000)
    enable_store_checkout: Optional[bool] = None
    use_for_ads_billing: Optional[bool] = None


class PayPalCaptureBody(BaseModel):
    paypal_order_id: str = Field(..., min_length=5, max_length=120)
    order_id: int = Field(..., ge=1)


# ── Endpoints Admin ───────────────────────────────────────────────────────────


@router.get("/admin/integrations/paypal/status")
def paypal_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_paypal_config(db) or {}
    test_detail = None
    if cfg.get("last_test_detail"):
        try:
            test_detail = json.loads(cfg["last_test_detail"])
        except Exception:
            test_detail = {"raw": cfg["last_test_detail"]}
    return {
        "mode": cfg.get("mode") or "sandbox",
        "account_email": cfg.get("account_email"),
        "paypal_me_url": cfg.get("paypal_me_url"),
        "client_id_masked": _mask(cfg.get("client_id")),
        "client_secret_masked": _mask(cfg.get("client_secret")),
        "currency": cfg.get("currency") or "USD",
        "usd_exchange_rate": float(cfg.get("usd_exchange_rate") or 950.0),
        "enable_store_checkout": bool(cfg.get("enable_store_checkout", False)),
        "use_for_ads_billing": bool(cfg.get("use_for_ads_billing", True)),
        "is_connected": _has_paypal_creds(cfg),
        "last_test_ok": cfg.get("last_test_ok"),
        "last_test_detail": test_detail,
        "updated_at": cfg.get("updated_at"),
    }


@router.put("/admin/integrations/paypal/config")
def paypal_update_config(
    body: PayPalConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    current = load_paypal_config(db) or {}
    sets = ["updated_at = now()"]
    params: dict = {}

    if body.mode is not None:
        sets.append("mode = :mode")
        params["mode"] = body.mode.lower()
    if body.account_email is not None:
        sets.append("account_email = :email")
        params["email"] = body.account_email.strip() or None
    if body.paypal_me_url is not None:
        sets.append("paypal_me_url = :pme")
        params["pme"] = body.paypal_me_url.strip() or None

    new_cid = current.get("client_id")
    if body.client_id is not None and body.client_id.strip():
        new_cid = body.client_id.strip()
        sets.append("client_id = :cid")
        params["cid"] = new_cid

    new_csec = current.get("client_secret")
    if body.client_secret is not None and body.client_secret.strip():
        new_csec = body.client_secret.strip()
        sets.append("client_secret = :csec")
        params["csec"] = new_csec

    if body.currency is not None:
        sets.append("currency = :cur")
        params["cur"] = body.currency.upper()
    if body.usd_exchange_rate is not None:
        sets.append("usd_exchange_rate = :fx")
        params["fx"] = round(float(body.usd_exchange_rate), 2)
    if body.enable_store_checkout is not None:
        sets.append("enable_store_checkout = :esc")
        params["esc"] = bool(body.enable_store_checkout)
    if body.use_for_ads_billing is not None:
        sets.append("use_for_ads_billing = :uads")
        params["uads"] = bool(body.use_for_ads_billing)

    is_conn = bool(new_cid and new_csec)
    sets.append("is_connected = :conn")
    params["conn"] = is_conn

    db.execute(
        text(f"UPDATE paypal_integration_config SET {', '.join(sets)} WHERE id = 1"),
        params,
    )
    db.commit()
    return {"ok": True, "is_connected": is_conn}


@router.delete("/admin/integrations/paypal/config")
def paypal_disconnect(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_paypal_tables(db)
    db.execute(
        text(
            "UPDATE paypal_integration_config SET "
            "  client_id = NULL, client_secret = NULL, enable_store_checkout = false, "
            "  is_connected = false, last_test_ok = NULL, last_test_detail = NULL, updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True, "is_connected": False}


@router.post("/admin/integrations/paypal/test")
def paypal_test_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_paypal_config(db)
    if not _has_paypal_creds(cfg):
        raise HTTPException(
            422, "Guarda Client ID y Client Secret de PayPal antes de probar la conexión."
        )
    assert cfg is not None
    try:
        tok = get_paypal_access_token(cfg)
        detail = {
            "mode": cfg["mode"],
            "app_id": tok.get("app_id"),
            "token_type": tok.get("token_type"),
            "expires_in": tok.get("expires_in"),
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }
        db.execute(
            text(
                "UPDATE paypal_integration_config SET last_test_ok = true, last_test_detail = :d, "
                "  is_connected = true, updated_at = now() WHERE id = 1"
            ),
            {"d": json.dumps(detail)},
        )
        db.commit()
        return {"ok": True, "detail": detail}
    except ValueError as exc:
        err = str(exc)
        db.execute(
            text(
                "UPDATE paypal_integration_config SET last_test_ok = false, last_test_detail = :d, "
                "  updated_at = now() WHERE id = 1"
            ),
            {"d": json.dumps({"error": err})},
        )
        db.commit()
        return {"ok": False, "error": err}


# ── Endpoints Públicos / Checkout ─────────────────────────────────────────────


@router.get("/payments/paypal/public-config")
def paypal_public_config(db: Session = Depends(get_db)):
    cfg = load_paypal_config(db) or {}
    enabled = bool(_has_paypal_creds(cfg) and cfg.get("enable_store_checkout"))
    return {
        "enabled": enabled,
        "mode": cfg.get("mode") or "sandbox",
        "currency": cfg.get("currency") or "USD",
        "usd_exchange_rate": float(cfg.get("usd_exchange_rate") or 950.0),
        "paypal_me_url": cfg.get("paypal_me_url"),
    }


@router.post("/payments/paypal/capture")
def paypal_capture_order(body: PayPalCaptureBody = Body(...), db: Session = Depends(get_db)):
    """Captura una orden PayPal aprobada por el comprador y confirma el pedido de forma idempotente."""
    from app.api.routes.payments import _confirm_order

    cfg = load_paypal_config(db)
    if not _has_paypal_creds(cfg):
        raise HTTPException(422, "PayPal no está configurado.")
    assert cfg is not None

    order = db.get(Order, body.order_id)
    if not order:
        raise HTTPException(404, "Pedido no encontrado.")
    if order.status == OrderStatus.PAID:
        return {"ok": True, "status": "already_paid", "order_id": order.id}

    event = PaymentEvent(
        provider="paypal",
        external_id=body.paypal_order_id,
        payload={"order_id": body.order_id, "paypal_order_id": body.paypal_order_id},
    )
    db.add(event)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return {"ok": True, "status": "duplicate", "order_id": order.id}

    try:
        tok = get_paypal_access_token(cfg)["access_token"]
        base = _paypal_base(cfg["mode"])
        with httpx.Client(timeout=25) as client:
            res = client.post(
                f"{base}/v2/checkout/orders/{body.paypal_order_id}/capture",
                headers={
                    "Authorization": f"Bearer {tok}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
            )
    except Exception as exc:
        db.delete(event)
        db.commit()
        raise HTTPException(502, f"Error consultando PayPal: {exc}") from exc

    if res.status_code not in (200, 201):
        db.delete(event)
        db.commit()
        raise HTTPException(400, f"PayPal no pudo capturar el pago ({res.status_code}): {res.text[:220]}")

    cap = res.json()
    if cap.get("status") != "COMPLETED":
        return {"ok": False, "status": cap.get("status"), "order_id": order.id}

    pu = (cap.get("purchase_units") or [{}])[0]
    custom_id = str(pu.get("custom_id") or "")
    captures = (pu.get("payments") or {}).get("captures") or []
    paid_val = captures[0].get("amount", {}).get("value") if captures else None
    expected_val = _clp_to_paypal_amount(order.total, cfg["usd_exchange_rate"])

    if custom_id and custom_id != str(order.id):
        raise HTTPException(400, "El pago PayPal no corresponde a este pedido.")
    if paid_val is not None:
        try:
            if abs(Decimal(str(paid_val)) - Decimal(expected_val)) > Decimal("0.05"):
                raise HTTPException(400, "El monto capturado en PayPal no coincide con el pedido.")
        except HTTPException:
            raise
        except Exception:
            pass

    _confirm_order(
        db,
        order,
        provider="paypal",
        external_id=body.paypal_order_id,
        amount=order.total,
        raw=cap,
    )
    return {"ok": True, "status": "COMPLETED", "order_id": order.id}
