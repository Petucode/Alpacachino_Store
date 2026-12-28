"""Hub de Publicidad y Ads (Meta FB/IG, TikTok Ads, Mercado Ads, Amazon Ads, Google Ads)
y gestor seguro de métodos de pago publicitarios (PayPal, tarjeta, prepago USD, etc.).

Reglas de seguridad:
  - Ninguna campaña se crea en estado ACTIVE: siempre se crean como `draft` local o
    `PAUSED` en Meta Ads para revisión manual antes de gastar un peso.
  - Nunca se guardan números completos de tarjeta ni CVV: solo alias, tipo, correo
    PayPal, últimos 4 dígitos opcionales y plataformas enlazadas.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db
from app.models.integration import PlatformIntegration, PlatformType

router = APIRouter(prefix="/admin/integrations/ads", tags=["ads"])

ADS_PLATFORMS: dict[str, dict[str, str]] = {
    "meta": {
        "id": "meta",
        "name": "Meta Ads (Facebook + Instagram)",
        "short": "Meta FB+IG",
        "color": "#1877F2",
        "chile_support": "Disponible en Chile (CLP o USD). Acepta PayPal y tarjeta internacional.",
        "api_label": "Marketing API v21.0",
        "manager_url": "https://adsmanager.facebook.com/",
        "billing_url": "https://business.facebook.com/billing_hub/payment_settings",
        "default_currency": "CLP",
        "supports_remote_paused": "true",
    },
    "tiktok": {
        "id": "tiktok",
        "name": "TikTok Ads Manager",
        "short": "TikTok Ads",
        "color": "#111111",
        "chile_support": "Disponible en Chile para videos verticales 9:16. Acepta tarjeta y PayPal según cuenta.",
        "api_label": "Marketing API v1.3",
        "manager_url": "https://ads.tiktok.com/",
        "billing_url": "https://ads.tiktok.com/i18n/account/payment",
        "default_currency": "USD",
        "supports_remote_paused": "false",
    },
    "mercado_ads": {
        "id": "mercado_ads",
        "name": "Mercado Ads (Mercado Libre)",
        "short": "Mercado Ads",
        "color": "#2D3277",
        "chile_support": "Product Ads CPC en Chile. Se descuenta del saldo Mercado Pago / ventas ML.",
        "api_label": "Advertising API",
        "manager_url": "https://www.mercadolibre.cl/publicidad",
        "billing_url": "https://www.mercadopago.cl/",
        "default_currency": "CLP",
        "supports_remote_paused": "false",
    },
    "amazon_ads": {
        "id": "amazon_ads",
        "name": "Amazon Ads (Sponsored Products)",
        "short": "Amazon Ads",
        "color": "#FF9900",
        "chile_support": "Requiere Seller Central activo (US/MX/ES). Cobra a tarjeta internacional o ventas.",
        "api_label": "Amazon Ads API",
        "manager_url": "https://advertising.amazon.com/",
        "billing_url": "https://advertising.amazon.com/billing",
        "default_currency": "USD",
        "supports_remote_paused": "false",
    },
    "google_ads": {
        "id": "google_ads",
        "name": "Google Ads (Búsqueda / Shopping / YouTube)",
        "short": "Google Ads",
        "color": "#4285F4",
        "chile_support": "Ideal para llevar tráfico directo a alpacachino-store.vercel.app en CLP.",
        "api_label": "Google Ads API",
        "manager_url": "https://ads.google.com/",
        "billing_url": "https://ads.google.com/aw/billing/settings",
        "default_currency": "CLP",
        "supports_remote_paused": "false",
    },
}

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS ads_platform_configs (
        platform text PRIMARY KEY,
        account_id text,
        access_token text,
        pixel_id text,
        currency text NOT NULL DEFAULT 'CLP',
        daily_budget_default numeric(12,2) NOT NULL DEFAULT 5000,
        billing_method_id integer,
        notes text,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ads_payment_methods (
        id serial PRIMARY KEY,
        method_type text NOT NULL DEFAULT 'paypal',
        label text NOT NULL,
        provider_email text,
        last4 text,
        currency text NOT NULL DEFAULT 'USD',
        linked_platforms text NOT NULL DEFAULT 'meta,tiktok',
        is_default boolean NOT NULL DEFAULT false,
        notes text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ads_campaigns (
        id serial PRIMARY KEY,
        platform text NOT NULL,
        product_sku text,
        campaign_name text NOT NULL,
        objective text NOT NULL DEFAULT 'OUTCOME_TRAFFIC',
        daily_budget numeric(12,2) NOT NULL DEFAULT 5000,
        currency text NOT NULL DEFAULT 'CLP',
        destination_url text,
        external_campaign_id text,
        status text NOT NULL DEFAULT 'draft',
        notes text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE ads_platform_configs ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE ads_payment_methods ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE ads_campaigns ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_ads_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    for pid, meta in ADS_PLATFORMS.items():
        db.execute(
            text(
                "INSERT INTO ads_platform_configs (platform, currency) "
                "VALUES (:p, :cur) ON CONFLICT (platform) DO NOTHING"
            ),
            {"p": pid, "cur": meta["default_currency"]},
        )
    db.commit()
    _ddl_done = True


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _norm_meta_act(raw: str | None) -> str | None:
    if not raw:
        return None
    s = raw.strip()
    if not s:
        return None
    if s.startswith("act_"):
        return s
    digits = re.sub(r"\D+", "", s)
    return f"act_{digits}" if digits else s


def _meta_token_fallback(db: Session, cfg_token: str | None) -> str | None:
    if cfg_token and cfg_token.strip():
        return cfg_token.strip()
    fb = db.scalar(
        select(PlatformIntegration).where(PlatformIntegration.platform == PlatformType.FACEBOOK)
    )
    if fb and fb.credential_3:
        return fb.credential_3.strip()
    return None


def _parse_platforms_csv(val: str | None) -> list[str]:
    if not val:
        return []
    return [x.strip() for x in val.split(",") if x.strip() in ADS_PLATFORMS]


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class AdsPlatformUpdateBody(BaseModel):
    account_id: Optional[str] = Field(default=None, max_length=120)
    access_token: Optional[str] = Field(default=None, max_length=2000)
    pixel_id: Optional[str] = Field(default=None, max_length=120)
    currency: Optional[str] = Field(default=None, max_length=10)
    daily_budget_default: Optional[float] = Field(default=None, ge=0, le=10000000)
    billing_method_id: Optional[int] = None
    notes: Optional[str] = Field(default=None, max_length=500)


class AdsPaymentMethodCreateBody(BaseModel):
    method_type: str = Field(..., pattern="^(paypal|credit_card|prepaid_usd|mercadopago|bank_transfer)$")
    label: str = Field(..., min_length=2, max_length=100)
    provider_email: Optional[str] = Field(default=None, max_length=160)
    last4: Optional[str] = Field(default=None, max_length=8)
    currency: str = Field(default="USD", max_length=10)
    linked_platforms: list[str] = Field(default_factory=lambda: ["meta"])
    is_default: bool = False
    notes: Optional[str] = Field(default=None, max_length=400)


class AdsCampaignDraftBody(BaseModel):
    platform: str = Field(..., max_length=30)
    product_sku: Optional[str] = Field(default=None, max_length=60)
    campaign_name: str = Field(..., min_length=2, max_length=150)
    objective: str = Field(default="OUTCOME_TRAFFIC", max_length=60)
    daily_budget: float = Field(default=5000, ge=0, le=10000000)
    currency: str = Field(default="CLP", max_length=10)
    destination_url: Optional[str] = Field(default=None, max_length=500)
    notes: Optional[str] = Field(default=None, max_length=500)
    push_paused_to_meta: bool = False


# ── Endpoints ─────────────────────────────────────────────────────────────────


@router.get("/overview")
def ads_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_ads_tables(db)
    rows = db.execute(
        text(
            "SELECT platform, account_id, access_token, pixel_id, currency, "
            "       daily_budget_default, billing_method_id, notes, "
            "       is_connected, last_test_ok, last_test_detail, updated_at "
            "FROM ads_platform_configs"
        )
    ).all()
    row_map = {r[0]: r for r in rows}

    fb_int = db.scalar(
        select(PlatformIntegration).where(PlatformIntegration.platform == PlatformType.FACEBOOK)
    )
    has_fb_token_fallback = bool(fb_int and fb_int.credential_3)

    platforms_out = []
    connected_count = 0
    for pid, meta in ADS_PLATFORMS.items():
        r = row_map.get(pid)
        detail = None
        if r and r[10]:
            try:
                detail = json.loads(r[10])
            except Exception:
                detail = {"raw": r[10]}
        is_conn = bool(r[8]) if r else False
        if is_conn:
            connected_count += 1
        platforms_out.append(
            {
                **meta,
                "supports_remote_paused": meta["supports_remote_paused"] == "true",
                "account_id": r[1] if r else None,
                "access_token_masked": _mask(r[2]) if r else None,
                "has_token_fallback": (pid == "meta" and has_fb_token_fallback),
                "pixel_id": r[3] if r else None,
                "currency": (r[4] if r else None) or meta["default_currency"],
                "daily_budget_default": float(r[5]) if (r and r[5] is not None) else 5000.0,
                "billing_method_id": r[6] if r else None,
                "notes": r[7] if r else None,
                "is_connected": is_conn,
                "last_test_ok": r[9] if r else None,
                "last_test_detail": detail,
                "updated_at": r[11].isoformat() if (r and r[11]) else None,
            }
        )

    pm_rows = db.execute(
        text(
            "SELECT id, method_type, label, provider_email, last4, currency, "
            "       linked_platforms, is_default, notes, created_at "
            "FROM ads_payment_methods ORDER BY is_default DESC, id DESC"
        )
    ).all()
    payment_methods = [
        {
            "id": r[0],
            "method_type": r[1],
            "label": r[2],
            "provider_email": r[3],
            "last4": r[4],
            "currency": r[5],
            "linked_platforms": _parse_platforms_csv(r[6]),
            "is_default": bool(r[7]),
            "notes": r[8],
            "created_at": r[9].isoformat() if r[9] else None,
        }
        for r in pm_rows
    ]

    camp_rows = db.execute(
        text(
            "SELECT id, platform, product_sku, campaign_name, objective, daily_budget, "
            "       currency, destination_url, external_campaign_id, status, notes, created_at "
            "FROM ads_campaigns ORDER BY id DESC LIMIT 50"
        )
    ).all()
    campaigns = [
        {
            "id": r[0],
            "platform": r[1],
            "product_sku": r[2],
            "campaign_name": r[3],
            "objective": r[4],
            "daily_budget": float(r[5] or 0),
            "currency": r[6],
            "destination_url": r[7],
            "external_campaign_id": r[8],
            "status": r[9],
            "notes": r[10],
            "created_at": r[11].isoformat() if r[11] else None,
        }
        for r in camp_rows
    ]

    paypal_summary = {"configured": False, "account_email": None, "mode": "sandbox"}
    try:
        from app.api.routes.paypal import load_paypal_config

        pp = load_paypal_config(db)
        if pp and (pp.get("account_email") or pp.get("is_connected")):
            paypal_summary = {
                "configured": True,
                "is_connected": bool(pp.get("is_connected")),
                "account_email": pp.get("account_email"),
                "mode": pp.get("mode") or "sandbox",
                "currency": pp.get("currency") or "USD",
            }
    except Exception:
        pass

    return {
        "platforms": platforms_out,
        "payment_methods": payment_methods,
        "paypal_summary": paypal_summary,
        "campaigns": campaigns,
        "other_platforms_note": (
            "Yapo.cl ofrece solo destacados puntuales pagados desde su panel (sin API de Ads). "
            "Pulga.cl actualmente funciona de forma orgánica sin plataforma de Ads."
        ),
        "summary": {
            "total_platforms": len(ADS_PLATFORMS),
            "connected_platforms": connected_count,
            "payment_methods_count": len(payment_methods),
            "campaigns_count": len(campaigns),
        },
    }


@router.put("/platform/{platform}")
def ads_update_platform(
    platform: str,
    body: AdsPlatformUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_ads_tables(db)
    pid = platform.strip().lower()
    if pid not in ADS_PLATFORMS:
        raise HTTPException(404, f"Plataforma de Ads desconocida: {pid}")

    cur = db.execute(
        text("SELECT account_id, access_token FROM ads_platform_configs WHERE platform = :p"),
        {"p": pid},
    ).first()
    new_acct = cur[0] if cur else None
    new_tok = cur[1] if cur else None

    sets = ["updated_at = now()"]
    params: dict = {"p": pid}

    if body.account_id is not None:
        raw_acct = body.account_id.strip() or None
        new_acct = _norm_meta_act(raw_acct) if pid == "meta" else raw_acct
        sets.append("account_id = :aid")
        params["aid"] = new_acct

    if body.access_token is not None and body.access_token.strip():
        new_tok = body.access_token.strip()
        sets.append("access_token = :tok")
        params["tok"] = new_tok

    if body.pixel_id is not None:
        sets.append("pixel_id = :pix")
        params["pix"] = body.pixel_id.strip() or None
    if body.currency is not None:
        sets.append("currency = :cur")
        params["cur"] = body.currency.strip().upper()[:10] or ADS_PLATFORMS[pid]["default_currency"]
    if body.daily_budget_default is not None:
        sets.append("daily_budget_default = :bud")
        params["bud"] = round(float(body.daily_budget_default), 2)
    if body.billing_method_id is not None:
        sets.append("billing_method_id = :bm")
        params["bm"] = body.billing_method_id if body.billing_method_id > 0 else None
    if body.notes is not None:
        sets.append("notes = :notes")
        params["notes"] = body.notes.strip() or None

    eff_tok = _meta_token_fallback(db, new_tok) if pid == "meta" else new_tok
    is_conn = bool(new_acct and eff_tok) if pid in ("meta", "tiktok") else bool(new_acct)
    sets.append("is_connected = :conn")
    params["conn"] = is_conn

    db.execute(
        text(f"UPDATE ads_platform_configs SET {', '.join(sets)} WHERE platform = :p"),
        params,
    )
    db.commit()
    return {"ok": True, "platform": pid, "is_connected": is_conn}


@router.delete("/platform/{platform}")
def ads_disconnect_platform(
    platform: str, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ads_tables(db)
    pid = platform.strip().lower()
    if pid not in ADS_PLATFORMS:
        raise HTTPException(404, f"Plataforma de Ads desconocida: {pid}")
    db.execute(
        text(
            "UPDATE ads_platform_configs SET "
            "  account_id = NULL, access_token = NULL, is_connected = false, "
            "  last_test_ok = NULL, last_test_detail = NULL, updated_at = now() "
            "WHERE platform = :p"
        ),
        {"p": pid},
    )
    db.commit()
    return {"ok": True, "platform": pid}


@router.post("/platform/{platform}/test")
def ads_test_platform(
    platform: str, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ads_tables(db)
    pid = platform.strip().lower()
    if pid not in ADS_PLATFORMS:
        raise HTTPException(404, f"Plataforma de Ads desconocida: {pid}")

    r = db.execute(
        text("SELECT account_id, access_token FROM ads_platform_configs WHERE platform = :p"),
        {"p": pid},
    ).first()
    acct = r[0] if r else None
    tok = r[1] if r else None

    if not acct:
        raise HTTPException(422, "Ingresa y guarda el ID de cuenta publicitaria antes de probar.")

    def _save(ok: bool, detail: dict):
        db.execute(
            text(
                "UPDATE ads_platform_configs SET last_test_ok = :ok, last_test_detail = :d, "
                "  is_connected = :conn, updated_at = now() WHERE platform = :p"
            ),
            {"ok": ok, "d": json.dumps(detail), "conn": ok, "p": pid},
        )
        db.commit()

    if pid == "meta":
        eff_tok = _meta_token_fallback(db, tok)
        if not eff_tok:
            raise HTTPException(
                422, "Falta Access Token (Marketing API) o conectar Facebook en Integraciones."
            )
        act_id = _norm_meta_act(acct)
        try:
            with httpx.Client(timeout=20) as client:
                res = client.get(
                    f"https://graph.facebook.com/v21.0/{act_id}",
                    params={
                        "fields": "name,currency,account_status,amount_spent,balance,funding_source_details",
                        "access_token": eff_tok,
                    },
                )
            data = res.json()
            if res.status_code != 200 or "error" in data:
                err_msg = (data.get("error") or {}).get("message") or res.text[:220]
                _save(False, {"error": err_msg})
                return {"ok": False, "error": f"Meta Ads rechazó la consulta: {err_msg}"}
            detail = {
                "name": data.get("name"),
                "account_id": act_id,
                "currency": data.get("currency"),
                "account_status": data.get("account_status"),
                "amount_spent": data.get("amount_spent"),
                "funding": (data.get("funding_source_details") or {}).get("display_string"),
                "checked_at": datetime.now(timezone.utc).isoformat(),
            }
            _save(True, detail)
            return {"ok": True, "detail": detail}
        except httpx.HTTPError as exc:
            _save(False, {"error": str(exc)})
            return {"ok": False, "error": f"Error de red Meta Ads: {exc}"}

    if pid == "tiktok":
        if not tok:
            raise HTTPException(422, "Falta Access Token de TikTok Ads.")
        try:
            with httpx.Client(timeout=20) as client:
                res = client.get(
                    "https://business-api.tiktok.com/open_api/v1.3/advertiser/info/",
                    params={"advertiser_ids": json.dumps([acct.strip()])},
                    headers={"Access-Token": tok.strip()},
                )
            data = res.json()
            if res.status_code != 200 or data.get("code", 0) != 0:
                err_msg = data.get("message") or res.text[:220]
                _save(False, {"error": err_msg})
                return {"ok": False, "error": f"TikTok Ads respondió error: {err_msg}"}
            advs = (data.get("data") or {}).get("list") or []
            info = advs[0] if advs else {}
            detail = {
                "name": info.get("name"),
                "currency": info.get("currency"),
                "status": info.get("status"),
                "checked_at": datetime.now(timezone.utc).isoformat(),
            }
            _save(True, detail)
            return {"ok": True, "detail": detail}
        except httpx.HTTPError as exc:
            _save(False, {"error": str(exc)})
            return {"ok": False, "error": f"Error de red TikTok Ads: {exc}"}

    # Mercado Ads / Amazon Ads / Google Ads: verificación de configuración base
    detail = {
        "account_id": acct,
        "has_token": bool(tok),
        "mode": "Configuración lista para campañas manuales / futura API",
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    _save(True, detail)
    return {"ok": True, "detail": detail}


@router.get("/platform/meta/campaigns")
def ads_meta_live_campaigns(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_ads_tables(db)
    r = db.execute(
        text("SELECT account_id, access_token FROM ads_platform_configs WHERE platform = 'meta'")
    ).first()
    if not r or not r[0]:
        raise HTTPException(422, "Configura tu Ad Account ID de Meta Ads primero.")
    eff_tok = _meta_token_fallback(db, r[1])
    if not eff_tok:
        raise HTTPException(422, "Falta Access Token de Meta Ads / Facebook.")
    act_id = _norm_meta_act(r[0])
    with httpx.Client(timeout=20) as client:
        res = client.get(
            f"https://graph.facebook.com/v21.0/{act_id}/campaigns",
            params={
                "fields": "id,name,objective,status,daily_budget,created_time",
                "limit": 25,
                "access_token": eff_tok,
            },
        )
    data = res.json()
    if res.status_code != 200 or "error" in data:
        msg = (data.get("error") or {}).get("message") or res.text[:200]
        raise HTTPException(502, f"Meta Ads: {msg}")
    return {"ok": True, "items": data.get("data") or []}


# ── Métodos de pago publicitarios (sin datos sensibles de tarjeta) ───────────


@router.post("/payment-methods")
def ads_add_payment_method(
    body: AdsPaymentMethodCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_ads_tables(db)
    clean_last4 = None
    if body.last4:
        digits = re.sub(r"\D+", "", body.last4)
        clean_last4 = digits[-4:] if digits else None
    platforms = [p for p in body.linked_platforms if p in ADS_PLATFORMS]
    if body.is_default:
        db.execute(text("UPDATE ads_payment_methods SET is_default = false"))
    row = db.execute(
        text(
            "INSERT INTO ads_payment_methods "
            "  (method_type, label, provider_email, last4, currency, linked_platforms, is_default, notes) "
            "VALUES (:mt, :lbl, :em, :l4, :cur, :lp, :def, :notes) "
            "RETURNING id"
        ),
        {
            "mt": body.method_type,
            "lbl": body.label.strip(),
            "em": (body.provider_email or "").strip() or None,
            "l4": clean_last4,
            "cur": (body.currency or "USD").strip().upper()[:10],
            "lp": ",".join(platforms),
            "def": bool(body.is_default),
            "notes": (body.notes or "").strip() or None,
        },
    ).first()
    db.commit()
    return {"ok": True, "id": row[0] if row else None}


@router.post("/payment-methods/link-paypal")
def ads_link_paypal_method(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Crea o actualiza en 1 clic el método PayPal enlazado desde la integración PayPal."""
    ensure_ads_tables(db)
    from app.api.routes.paypal import load_paypal_config

    pp = load_paypal_config(db)
    email = (pp or {}).get("account_email")
    currency = (pp or {}).get("currency") or "USD"
    if not email and not (pp and pp.get("is_connected")):
        raise HTTPException(
            422,
            "Primero ingresa tu correo o credenciales en la tarjeta PayPal de Integraciones.",
        )

    existing = db.execute(
        text(
            "SELECT id FROM ads_payment_methods "
            "WHERE method_type = 'paypal' AND label LIKE 'PayPal%' ORDER BY id ASC LIMIT 1"
        )
    ).first()
    lbl = "PayPal (cuenta vinculada)"
    notes = f"Vinculado automáticamente desde Integraciones → PayPal ({(pp or {}).get('mode', 'sandbox')})."
    if existing:
        db.execute(
            text(
                "UPDATE ads_payment_methods SET "
                "  provider_email = :em, currency = :cur, linked_platforms = 'meta,tiktok,google_ads', notes = :notes "
                "WHERE id = :id"
            ),
            {"em": email, "cur": currency, "notes": notes, "id": existing[0]},
        )
        mid = existing[0]
    else:
        mid = db.execute(
            text(
                "INSERT INTO ads_payment_methods "
                "  (method_type, label, provider_email, currency, linked_platforms, is_default, notes) "
                "VALUES ('paypal', :lbl, :em, :cur, 'meta,tiktok,google_ads', true, :notes) "
                "RETURNING id"
            ),
            {"lbl": lbl, "em": email, "cur": currency, "notes": notes},
        ).scalar()
    db.commit()
    return {"ok": True, "id": mid, "email": email}


@router.delete("/payment-methods/{method_id}")
def ads_delete_payment_method(
    method_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ads_tables(db)
    db.execute(
        text("UPDATE ads_platform_configs SET billing_method_id = NULL WHERE billing_method_id = :id"),
        {"id": method_id},
    )
    db.execute(text("DELETE FROM ads_payment_methods WHERE id = :id"), {"id": method_id})
    db.commit()
    return {"ok": True}


# ── Borradores de campañas (siempre PAUSED / sin gasto automático) ──────────


@router.post("/campaigns/draft")
def ads_create_campaign_draft(
    body: AdsCampaignDraftBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_ads_tables(db)
    pid = body.platform.strip().lower()
    if pid not in ADS_PLATFORMS:
        raise HTTPException(422, f"Plataforma inválida: {pid}")

    site = settings.PUBLIC_SITE_URL.rstrip("/")
    dest_url = (body.destination_url or "").strip() or (
        f"{site}/producto/{body.product_sku.strip()}" if body.product_sku else site
    )
    external_id = None
    status = "draft"
    note = (body.notes or "").strip() or None

    if body.push_paused_to_meta and pid == "meta":
        r = db.execute(
            text("SELECT account_id, access_token FROM ads_platform_configs WHERE platform = 'meta'")
        ).first()
        if not r or not r[0]:
            raise HTTPException(422, "Configura primero tu Ad Account ID de Meta Ads.")
        eff_tok = _meta_token_fallback(db, r[1])
        if not eff_tok:
            raise HTTPException(422, "Falta Access Token de Meta Ads / Facebook.")
        act_id = _norm_meta_act(r[0])
        with httpx.Client(timeout=25) as client:
            res = client.post(
                f"https://graph.facebook.com/v21.0/{act_id}/campaigns",
                data={
                    "name": body.campaign_name.strip(),
                    "objective": body.objective.strip(),
                    "status": "PAUSED",  # SIEMPRE pausada — cero gasto automático
                    "special_ad_categories": "[]",
                    "access_token": eff_tok,
                },
            )
        data = res.json()
        if res.status_code not in (200, 201) or "error" in data:
            msg = (data.get("error") or {}).get("message") or res.text[:220]
            raise HTTPException(502, f"Meta Ads rechazó crear campaña PAUSED: {msg}")
        external_id = str(data.get("id"))
        status = "paused_remote"
        note = f"Creada en Meta Ads en estado PAUSED (sin gasto). {(note or '')}".strip()

    row = db.execute(
        text(
            "INSERT INTO ads_campaigns "
            "  (platform, product_sku, campaign_name, objective, daily_budget, currency, "
            "   destination_url, external_campaign_id, status, notes) "
            "VALUES (:p, :sku, :name, :obj, :bud, :cur, :url, :eid, :st, :notes) "
            "RETURNING id"
        ),
        {
            "p": pid,
            "sku": (body.product_sku or "").strip() or None,
            "name": body.campaign_name.strip(),
            "obj": body.objective.strip(),
            "bud": round(float(body.daily_budget), 2),
            "cur": (body.currency or "CLP").strip().upper()[:10],
            "url": dest_url,
            "eid": external_id,
            "st": status,
            "notes": note,
        },
    ).first()
    db.commit()
    return {
        "ok": True,
        "id": row[0] if row else None,
        "status": status,
        "external_campaign_id": external_id,
        "destination_url": dest_url,
    }


@router.delete("/campaigns/{campaign_id}")
def ads_delete_campaign(
    campaign_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ads_tables(db)
    db.execute(text("DELETE FROM ads_campaigns WHERE id = :id"), {"id": campaign_id})
    db.commit()
    return {"ok": True}
