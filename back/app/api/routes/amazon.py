"""Integración de Amazon Seller Central (Chile → Amazon US / MX / ES / CA).

Soporta dos modos sin gastar créditos de IA:
  1. Planilla Amazon (Inventory Loader TSV/CSV): descarga lista para subir manualmente en
     Seller Central (funciona tanto en Plan Individual como Profesional, sin API).
  2. SP-API oficial (LWA OAuth / Self-Authorized Refresh Token): prueba de conexión,
     lectura básica de órdenes, publicación/actualización de ofertas por ISBN/SKU,
     conversión automática CLP → moneda destino (+ margen envío internacional) y
     bajada de stock a 0 al vender en la tienda web.

Nota: No auto-publica ningún producto hasta que el administrador configure su cuenta
o descargue la planilla y lo dispare explícitamente.
"""

from __future__ import annotations

import csv
import io
import json
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db
from app.models.product import Product

router = APIRouter(prefix="/admin/integrations/amazon", tags=["amazon"])

MARKETPLACES: dict[str, dict[str, str]] = {
    "ATVPDKIKX0DER": {
        "id": "ATVPDKIKX0DER",
        "name": "Amazon.com (EE.UU.)",
        "short": "Amazon.com US",
        "country": "US",
        "currency": "USD",
        "sp_endpoint": "https://sellingpartnerapi-na.amazon.com",
        "dp_base": "https://www.amazon.com/dp/",
        "fba_channel": "AMAZON_NA",
        "seller_central": "https://sellercentral.amazon.com/",
    },
    "A1AM78C64UM0Y8": {
        "id": "A1AM78C64UM0Y8",
        "name": "Amazon.com.mx (México)",
        "short": "Amazon MX",
        "country": "MX",
        "currency": "MXN",
        "sp_endpoint": "https://sellingpartnerapi-na.amazon.com",
        "dp_base": "https://www.amazon.com.mx/dp/",
        "fba_channel": "AMAZON_NA",
        "seller_central": "https://sellercentral.amazon.com.mx/",
    },
    "A1RKKUPIHCS9HS": {
        "id": "A1RKKUPIHCS9HS",
        "name": "Amazon.es (España)",
        "short": "Amazon ES",
        "country": "ES",
        "currency": "EUR",
        "sp_endpoint": "https://sellingpartnerapi-eu.amazon.com",
        "dp_base": "https://www.amazon.es/dp/",
        "fba_channel": "AMAZON_EU",
        "seller_central": "https://sellercentral.amazon.es/",
    },
    "A2EUQ1WTGCTBG2": {
        "id": "A2EUQ1WTGCTBG2",
        "name": "Amazon.ca (Canadá)",
        "short": "Amazon CA",
        "country": "CA",
        "currency": "CAD",
        "sp_endpoint": "https://sellingpartnerapi-na.amazon.com",
        "dp_base": "https://www.amazon.ca/dp/",
        "fba_channel": "AMAZON_NA",
        "seller_central": "https://sellercentral.amazon.ca/",
    },
}

DEFAULT_MARKETPLACE_ID = "ATVPDKIKX0DER"

CONDITION_OPTIONS: dict[str, dict[str, str]] = {
    "used_very_good": {"label": "Usado - Muy bueno", "loader_code": "3"},
    "used_like_new": {"label": "Usado - Como nuevo", "loader_code": "2"},
    "used_good": {"label": "Usado - Bueno", "loader_code": "4"},
    "collectible_very_good": {"label": "Coleccionable - Muy bueno", "loader_code": "7"},
    "new_new": {"label": "Nuevo", "loader_code": "11"},
    "new": {"label": "Nuevo", "loader_code": "11"},
}

LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token"

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS amazon_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        seller_id text,
        marketplace_id text NOT NULL DEFAULT 'ATVPDKIKX0DER',
        lwa_client_id text,
        lwa_client_secret text,
        lwa_refresh_token text,
        fulfillment_channel text NOT NULL DEFAULT 'FBM',
        usd_exchange_rate numeric(10,2) NOT NULL DEFAULT 950.00,
        intl_shipping_usd numeric(10,2) NOT NULL DEFAULT 12.00,
        default_condition text NOT NULL DEFAULT 'used_very_good',
        auto_sync_edits boolean NOT NULL DEFAULT true,
        auto_sync_sold boolean NOT NULL DEFAULT true,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO amazon_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS product_channel_posts (
        sku text NOT NULL,
        channel text NOT NULL,
        external_id text,
        url text,
        status text NOT NULL DEFAULT 'published',
        note text,
        published_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (sku, channel)
    )
    """,
    "ALTER TABLE amazon_integration_config ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE product_channel_posts ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_amazon_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


# ── Helpers de formato, precio y LWA / SP-API ────────────────────────────────


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _clean_isbn(raw: str | None) -> str:
    if not raw:
        return ""
    return re.sub(r"[^0-9Xx]", "", raw).upper()


def _isbn_type(isbn_clean: str) -> tuple[str, str]:
    """Devuelve (product_id_type_loader, external_id_type_sp_api)."""
    if len(isbn_clean) == 13 and isbn_clean.isdigit():
        return "4", "ean"  # Inventory Loader: 4 = EAN/ISBN-13
    if len(isbn_clean) == 10:
        return "2", "isbn"  # Inventory Loader: 2 = ISBN-10
    if len(isbn_clean) == 12 and isbn_clean.isdigit():
        return "3", "upc"  # Inventory Loader: 3 = UPC
    return "", ""


def _normalize_condition_sp(cond: str | None) -> str:
    c = (cond or "used_very_good").strip().lower()
    if c == "new":
        return "new_new"
    if c in CONDITION_OPTIONS:
        return c
    return "used_very_good"


def _loader_condition_code(cond: str | None) -> str:
    c = (cond or "used_very_good").strip().lower()
    return CONDITION_OPTIONS.get(c, CONDITION_OPTIONS["used_very_good"])["loader_code"]


def clp_to_amazon_price(
    price_clp: int | float,
    exchange_rate: float,
    shipping_buffer: float,
) -> float:
    rate = max(float(exchange_rate or 950.0), 1.0)
    ship = max(float(shipping_buffer or 0.0), 0.0)
    converted = (max(float(price_clp or 0.0), 0.0) / rate) + ship
    return round(max(converted, 1.99), 2)


def _get_marketplace(marketplace_id: str | None) -> dict[str, str]:
    return MARKETPLACES.get(marketplace_id or DEFAULT_MARKETPLACE_ID, MARKETPLACES[DEFAULT_MARKETPLACE_ID])


def load_amazon_config(db: Session) -> dict | None:
    ensure_amazon_tables(db)
    row = db.execute(
        text(
            "SELECT seller_id, marketplace_id, lwa_client_id, lwa_client_secret, "
            "       lwa_refresh_token, fulfillment_channel, usd_exchange_rate, "
            "       intl_shipping_usd, default_condition, auto_sync_edits, "
            "       auto_sync_sold, is_connected, last_test_ok, last_test_detail, updated_at "
            "FROM amazon_integration_config WHERE id = 1"
        )
    ).first()
    if not row:
        return None
    return {
        "seller_id": row[0],
        "marketplace_id": row[1] or DEFAULT_MARKETPLACE_ID,
        "lwa_client_id": row[2],
        "lwa_client_secret": row[3],
        "lwa_refresh_token": row[4],
        "fulfillment_channel": (row[5] or "FBM").upper(),
        "usd_exchange_rate": float(row[6] or 950.0),
        "intl_shipping_usd": float(row[7] if row[7] is not None else 12.0),
        "default_condition": row[8] or "used_very_good",
        "auto_sync_edits": bool(row[9]),
        "auto_sync_sold": bool(row[10]),
        "is_connected": bool(row[11]),
        "last_test_ok": row[12],
        "last_test_detail": row[13],
        "updated_at": row[14].isoformat() if row[14] else None,
    }


def _has_sp_credentials(cfg: dict | None) -> bool:
    if not cfg:
        return False
    return bool(
        cfg.get("seller_id")
        and cfg.get("lwa_client_id")
        and cfg.get("lwa_client_secret")
        and cfg.get("lwa_refresh_token")
    )


def _get_lwa_access_token(client_id: str, client_secret: str, refresh_token: str) -> str:
    try:
        with httpx.Client(timeout=20) as client:
            res = client.post(
                LWA_TOKEN_URL,
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token.strip(),
                    "client_id": client_id.strip(),
                    "client_secret": client_secret.strip(),
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    except httpx.HTTPError as exc:
        raise ValueError(f"Error de red al contactar LWA Amazon: {exc}") from exc

    if res.status_code != 200:
        detail = res.text[:260]
        try:
            err_json = res.json()
            detail = err_json.get("error_description") or err_json.get("error") or detail
        except Exception:
            pass
        raise ValueError(f"Amazon LWA rechazó las credenciales ({res.status_code}): {detail}")

    token = res.json().get("access_token")
    if not token:
        raise ValueError("Amazon LWA no devolvió access_token.")
    return str(token)


def _sp_headers(access_token: str) -> dict[str, str]:
    return {
        "x-amz-access-token": access_token,
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "AlpacachinoStore/1.0 (Language=Python)",
    }


def _fulfillment_code(cfg: dict) -> str:
    mp = _get_marketplace(cfg.get("marketplace_id"))
    if (cfg.get("fulfillment_channel") or "FBM").upper() == "FBA":
        return mp["fba_channel"]
    return "DEFAULT"


def _parse_sp_error(res: httpx.Response) -> str:
    try:
        data = res.json()
        errs = data.get("errors")
        if isinstance(errs, list) and errs:
            first = errs[0]
            return f"{first.get('code', 'SP_ERROR')}: {first.get('message', '')}"[:280]
        if data.get("message"):
            return str(data["message"])[:280]
    except Exception:
        pass
    return res.text[:280]


def sp_api_put_listing(cfg: dict, product: Product, quantity: int) -> dict:
    """Crea o actualiza una oferta en Amazon vía Listings Items API v2021-08-01."""
    if not _has_sp_credentials(cfg):
        raise ValueError("SP-API no está configurada.")
    mp = _get_marketplace(cfg.get("marketplace_id"))
    token = _get_lwa_access_token(
        cfg["lwa_client_id"], cfg["lwa_client_secret"], cfg["lwa_refresh_token"]
    )
    price_val = clp_to_amazon_price(
        int(product.price or 0), cfg["usd_exchange_rate"], cfg["intl_shipping_usd"]
    )
    isbn_clean = _clean_isbn(product.isbn)
    _, ext_type = _isbn_type(isbn_clean)
    cond_sp = _normalize_condition_sp(cfg.get("default_condition"))
    ff_code = _fulfillment_code(cfg)

    attributes: dict = {
        "condition_type": [{"value": cond_sp, "marketplace_id": mp["id"]}],
        "purchasable_offer": [
            {
                "currency": mp["currency"],
                "marketplace_id": mp["id"],
                "our_price": [{"schedule": [{"value_with_tax": price_val}]}],
            }
        ],
        "fulfillment_availability": [
            {
                "fulfillment_channel_code": ff_code,
                "quantity": max(0, int(quantity)),
            }
        ],
    }

    requirements = "LISTING_OFFER_ONLY" if ext_type else "LISTING"
    if ext_type:
        attributes["externally_assigned_product_identifier"] = [
            {"type": ext_type, "value": isbn_clean, "marketplace_id": mp["id"]}
        ]
    else:
        attributes["item_name"] = [
            {"value": (product.title or product.sku)[:190], "marketplace_id": mp["id"]}
        ]

    url = (
        f"{mp['sp_endpoint']}/listings/2021-08-01/items/"
        f"{cfg['seller_id']}/{product.sku}"
    )
    body = {
        "productType": "ABIS_BOOK",
        "requirements": requirements,
        "attributes": attributes,
    }
    with httpx.Client(timeout=25) as client:
        res = client.put(
            url,
            params={"marketplaceIds": mp["id"]},
            headers=_sp_headers(token),
            json=body,
        )
    if res.status_code not in (200, 201, 202):
        raise ValueError(f"SP-API PUT rechazó {product.sku} ({res.status_code}): {_parse_sp_error(res)}")
    data = res.json() if res.content else {}
    return {
        "ok": True,
        "status": data.get("status", "ACCEPTED"),
        "submission_id": data.get("submissionId"),
        "issues": data.get("issues", []),
        "price": price_val,
        "currency": mp["currency"],
        "url": f"{mp['dp_base']}{isbn_clean or product.sku}",
    }


def sp_api_patch_offer(
    cfg: dict,
    sku: str,
    *,
    price_usd: float | None = None,
    quantity: int | None = None,
) -> dict:
    """Actualiza precio y/o stock en Amazon vía JSON Patch."""
    if not _has_sp_credentials(cfg):
        raise ValueError("SP-API no está configurada.")
    mp = _get_marketplace(cfg.get("marketplace_id"))
    patches: list[dict] = []

    if price_usd is not None:
        patches.append(
            {
                "op": "replace",
                "path": "/attributes/purchasable_offer",
                "value": [
                    {
                        "currency": mp["currency"],
                        "marketplace_id": mp["id"],
                        "our_price": [{"schedule": [{"value_with_tax": round(float(price_usd), 2)}]}],
                    }
                ],
            }
        )
    if quantity is not None:
        patches.append(
            {
                "op": "replace",
                "path": "/attributes/fulfillment_availability",
                "value": [
                    {
                        "fulfillment_channel_code": _fulfillment_code(cfg),
                        "quantity": max(0, int(quantity)),
                    }
                ],
            }
        )
    if not patches:
        return {"ok": True, "skipped": True}

    token = _get_lwa_access_token(
        cfg["lwa_client_id"], cfg["lwa_client_secret"], cfg["lwa_refresh_token"]
    )
    url = f"{mp['sp_endpoint']}/listings/2021-08-01/items/{cfg['seller_id']}/{sku}"
    body = {"productType": "ABIS_BOOK", "patches": patches}
    with httpx.Client(timeout=25) as client:
        res = client.patch(
            url,
            params={"marketplaceIds": mp["id"]},
            headers=_sp_headers(token),
            json=body,
        )
    if res.status_code not in (200, 202):
        raise ValueError(f"SP-API PATCH rechazó {sku} ({res.status_code}): {_parse_sp_error(res)}")
    data = res.json() if res.content else {}
    return {"ok": True, "status": data.get("status", "ACCEPTED"), "submission_id": data.get("submissionId")}


def sp_api_delete_listing(cfg: dict, sku: str) -> dict:
    """Elimina un listing/oferta de Amazon vía SP-API."""
    if not _has_sp_credentials(cfg):
        raise ValueError("SP-API no está configurada.")
    mp = _get_marketplace(cfg.get("marketplace_id"))
    token = _get_lwa_access_token(
        cfg["lwa_client_id"], cfg["lwa_client_secret"], cfg["lwa_refresh_token"]
    )
    url = f"{mp['sp_endpoint']}/listings/2021-08-01/items/{cfg['seller_id']}/{sku}"
    with httpx.Client(timeout=25) as client:
        res = client.delete(
            url,
            params={"marketplaceIds": mp["id"]},
            headers=_sp_headers(token),
        )
    if res.status_code not in (200, 202, 204):
        raise ValueError(f"SP-API DELETE rechazó {sku} ({res.status_code}): {_parse_sp_error(res)}")
    return {"ok": True, "status": "DELETED"}


# ── Helpers omnicanal reutilizables desde admin_channels.py ──────────────────


def _upsert_amazon_post(
    db: Session,
    sku: str,
    *,
    status: str,
    url: str | None = None,
    external_id: str | None = None,
    note: str | None = None,
) -> None:
    db.execute(
        text(
            """
            INSERT INTO product_channel_posts (sku, channel, external_id, url, status, note, published_at, updated_at)
            VALUES (:sku, 'amazon', :eid, :url, :st, :note, now(), now())
            ON CONFLICT (sku, channel) DO UPDATE SET
                external_id = COALESCE(EXCLUDED.external_id, product_channel_posts.external_id),
                url = COALESCE(EXCLUDED.url, product_channel_posts.url),
                status = EXCLUDED.status,
                note = EXCLUDED.note,
                updated_at = now()
            """
        ),
        {"sku": sku, "eid": external_id, "url": url, "st": status, "note": note},
    )


def amazon_sync_edit(db: Session, product: Product) -> dict:
    """Sincroniza edición de precio (CLP→USD) y stock hacia Amazon si está publicado y conectado."""
    ensure_amazon_tables(db)
    row = db.execute(
        text("SELECT status, url, external_id FROM product_channel_posts WHERE sku = :s AND channel = 'amazon'"),
        {"s": product.sku},
    ).first()
    if not row or row[0] in ("deleted", "sold", "delete_manual"):
        return {"amazon": "skipped"}

    cfg = load_amazon_config(db)
    if not cfg or not cfg.get("auto_sync_edits"):
        return {"amazon": "disabled"}

    if not _has_sp_credentials(cfg):
        return {"amazon": "manual_csv"}

    price_val = clp_to_amazon_price(
        int(product.price or 0), cfg["usd_exchange_rate"], cfg["intl_shipping_usd"]
    )
    qty = max(0, int(product.inventory.quantity if product.inventory else 0))
    if not product.is_active:
        qty = 0
    try:
        res = sp_api_patch_offer(cfg, product.sku, price_usd=price_val, quantity=qty)
        mp = _get_marketplace(cfg["marketplace_id"])
        _upsert_amazon_post(
            db,
            product.sku,
            status="published" if qty > 0 else "sold",
            url=row[1],
            external_id=res.get("submission_id") or row[2],
            note=f"Actualizado SP-API: {price_val:.2f} {mp['currency']} · stock {qty}",
        )
        return {"amazon": "updated", "price": price_val, "currency": mp["currency"], "quantity": qty}
    except Exception as exc:  # noqa: BLE001
        _upsert_amazon_post(
            db,
            product.sku,
            status=row[0],
            url=row[1],
            note=f"Error sync edición SP-API: {str(exc)[:180]}",
        )
        return {"amazon": "error", "error": str(exc)[:200]}


def amazon_mark_zero_stock(db: Session, sku: str, *, delete_listing: bool = False) -> dict:
    """Baja stock a 0 (o elimina listing) en Amazon al vender/retirar un producto en la tienda."""
    ensure_amazon_tables(db)
    row = db.execute(
        text("SELECT status, url, external_id FROM product_channel_posts WHERE sku = :s AND channel = 'amazon'"),
        {"s": sku},
    ).first()
    if not row or row[0] in ("deleted", "sold"):
        return {"sku": sku, "status": "skipped"}

    cfg = load_amazon_config(db)
    if not cfg or not cfg.get("auto_sync_sold"):
        return {"sku": sku, "status": "disabled"}

    if not _has_sp_credentials(cfg):
        st = "delete_manual" if delete_listing else "sold_manual"
        msg = (
            "Retirar manualmente en Seller Central (modo Planilla TSV)"
            if delete_listing
            else "Bajar stock a 0 manualmente en Seller Central (modo Planilla TSV)"
        )
        _upsert_amazon_post(db, sku, status=st, url=row[1], note=msg)
        return {"sku": sku, "status": st}

    try:
        if delete_listing:
            sp_api_delete_listing(cfg, sku)
            _upsert_amazon_post(
                db, sku, status="deleted", url=row[1], note="Eliminado automáticamente vía SP-API"
            )
            return {"sku": sku, "status": "deleted"}
        sp_api_patch_offer(cfg, sku, quantity=0)
        _upsert_amazon_post(
            db, sku, status="sold", url=row[1], note="Stock bajado a 0 vía SP-API por venta"
        )
        return {"sku": sku, "status": "sold"}
    except Exception as exc:  # noqa: BLE001
        st = "delete_manual" if delete_listing else "sold_manual"
        _upsert_amazon_post(
            db, sku, status=st, url=row[1], note=f"Error SP-API ({str(exc)[:160]}). Revisar Seller Central."
        )
        return {"sku": sku, "status": st, "error": str(exc)[:200]}


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class AmazonConfigBody(BaseModel):
    seller_id: Optional[str] = Field(default=None, max_length=60)
    marketplace_id: Optional[str] = Field(default=None, max_length=32)
    lwa_client_id: Optional[str] = Field(default=None, max_length=255)
    lwa_client_secret: Optional[str] = Field(default=None, max_length=255)
    lwa_refresh_token: Optional[str] = Field(default=None, max_length=2000)
    fulfillment_channel: Optional[str] = Field(default=None, pattern="^(FBM|FBA)$")
    usd_exchange_rate: Optional[float] = Field(default=None, gt=10, le=50000)
    intl_shipping_usd: Optional[float] = Field(default=None, ge=0, le=500)
    default_condition: Optional[str] = Field(default=None, max_length=40)
    auto_sync_edits: Optional[bool] = None
    auto_sync_sold: Optional[bool] = None


class AmazonSkusBody(BaseModel):
    skus: list[str] = Field(..., min_length=1, max_length=25)


class AmazonMarkExportedBody(BaseModel):
    skus: list[str] = Field(..., min_length=1, max_length=500)


# ── Endpoints REST ────────────────────────────────────────────────────────────


@router.get("/status")
def amazon_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_amazon_tables(db)
    cfg = load_amazon_config(db) or {}
    mp = _get_marketplace(cfg.get("marketplace_id"))
    rate = float(cfg.get("usd_exchange_rate") or 950.0)
    ship = float(cfg.get("intl_shipping_usd") if cfg.get("intl_shipping_usd") is not None else 12.0)

    summary_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM products WHERE is_active = true), "
            "  (SELECT count(*) FROM products WHERE is_active = true AND isbn IS NOT NULL AND length(regexp_replace(isbn, '[^0-9Xx]', '', 'g')) IN (10, 12, 13)), "
            "  (SELECT count(*) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'amazon' AND c.status = 'published' AND p.is_active = true), "
            "  (SELECT count(*) FROM product_channel_posts c "
            "   WHERE c.channel = 'amazon' AND c.status IN ('sold_manual', 'delete_manual', 'queued')), "
            "  (SELECT COALESCE(sum(p.price), 0) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'amazon' AND c.status = 'published' AND p.is_active = true)"
        )
    ).first()

    total_active = int(summary_row[0] or 0) if summary_row else 0
    with_isbn = int(summary_row[1] or 0) if summary_row else 0
    published = int(summary_row[2] or 0) if summary_row else 0
    manual_pending = int(summary_row[3] or 0) if summary_row else 0
    pub_clp = int(round(float(summary_row[4] or 0))) if summary_row else 0

    pub_prices = db.execute(
        text(
            "SELECT p.price FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "WHERE c.channel = 'amazon' AND c.status = 'published' AND p.is_active = true"
        )
    ).all()
    pub_usd = round(
        sum(clp_to_amazon_price(int(r[0] or 0), rate, ship) for r in pub_prices), 2
    )

    test_detail = None
    if cfg.get("last_test_detail"):
        try:
            test_detail = json.loads(cfg["last_test_detail"])
        except Exception:
            test_detail = {"raw": cfg["last_test_detail"]}

    return {
        "seller_id": cfg.get("seller_id"),
        "marketplace_id": mp["id"],
        "marketplace": mp,
        "marketplaces": list(MARKETPLACES.values()),
        "lwa_client_id_masked": _mask(cfg.get("lwa_client_id")),
        "lwa_client_secret_masked": _mask(cfg.get("lwa_client_secret")),
        "lwa_refresh_token_masked": _mask(cfg.get("lwa_refresh_token")),
        "has_sp_credentials": _has_sp_credentials(cfg),
        "is_connected": _has_sp_credentials(cfg),
        "fulfillment_channel": cfg.get("fulfillment_channel") or "FBM",
        "usd_exchange_rate": rate,
        "intl_shipping_usd": ship,
        "default_condition": cfg.get("default_condition") or "used_very_good",
        "auto_sync_edits": bool(cfg.get("auto_sync_edits", True)),
        "auto_sync_sold": bool(cfg.get("auto_sync_sold", True)),
        "last_test_ok": cfg.get("last_test_ok"),
        "last_test_detail": test_detail,
        "updated_at": cfg.get("updated_at"),
        "catalog_summary": {
            "total_active": total_active,
            "with_isbn": with_isbn,
            "without_isbn": max(0, total_active - with_isbn),
            "published": published,
            "manual_pending": manual_pending,
            "missing": max(0, total_active - published),
            "published_amount_clp": pub_clp,
            "published_amount_amazon": pub_usd,
            "currency": mp["currency"],
        },
    }


@router.put("/config")
def amazon_update_config(
    body: AmazonConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_amazon_tables(db)
    current = load_amazon_config(db) or {}
    sets = ["updated_at = now()"]
    params: dict = {}

    new_seller = current.get("seller_id")
    if body.seller_id is not None:
        new_seller = body.seller_id.strip() or None
        sets.append("seller_id = :sid")
        params["sid"] = new_seller

    if body.marketplace_id is not None:
        mid = body.marketplace_id.strip()
        if mid not in MARKETPLACES:
            raise HTTPException(422, f"Marketplace no soportado: {mid}")
        sets.append("marketplace_id = :mid")
        params["mid"] = mid

    # Secretos vacíos mantienen el valor guardado existente
    new_cid = current.get("lwa_client_id")
    if body.lwa_client_id is not None and body.lwa_client_id.strip():
        new_cid = body.lwa_client_id.strip()
        sets.append("lwa_client_id = :cid")
        params["cid"] = new_cid

    new_csec = current.get("lwa_client_secret")
    if body.lwa_client_secret is not None and body.lwa_client_secret.strip():
        new_csec = body.lwa_client_secret.strip()
        sets.append("lwa_client_secret = :csec")
        params["csec"] = new_csec

    new_rtok = current.get("lwa_refresh_token")
    if body.lwa_refresh_token is not None and body.lwa_refresh_token.strip():
        new_rtok = body.lwa_refresh_token.strip()
        sets.append("lwa_refresh_token = :rtok")
        params["rtok"] = new_rtok

    if body.fulfillment_channel is not None:
        sets.append("fulfillment_channel = :ff")
        params["ff"] = body.fulfillment_channel.upper()
    if body.usd_exchange_rate is not None:
        sets.append("usd_exchange_rate = :fx")
        params["fx"] = round(float(body.usd_exchange_rate), 2)
    if body.intl_shipping_usd is not None:
        sets.append("intl_shipping_usd = :ship")
        params["ship"] = round(float(body.intl_shipping_usd), 2)
    if body.default_condition is not None:
        cond = body.default_condition.strip().lower()
        if cond not in CONDITION_OPTIONS:
            raise HTTPException(422, f"Condición no válida: {cond}")
        sets.append("default_condition = :cond")
        params["cond"] = cond
    if body.auto_sync_edits is not None:
        sets.append("auto_sync_edits = :ase")
        params["ase"] = bool(body.auto_sync_edits)
    if body.auto_sync_sold is not None:
        sets.append("auto_sync_sold = :ass")
        params["ass"] = bool(body.auto_sync_sold)

    is_conn = bool(new_seller and new_cid and new_csec and new_rtok)
    sets.append("is_connected = :conn")
    params["conn"] = is_conn

    db.execute(
        text(f"UPDATE amazon_integration_config SET {', '.join(sets)} WHERE id = 1"),
        params,
    )
    db.commit()
    return {"ok": True, "is_connected": is_conn}


@router.delete("/config")
def amazon_disconnect(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_amazon_tables(db)
    db.execute(
        text(
            "UPDATE amazon_integration_config SET "
            "  seller_id = NULL, lwa_client_id = NULL, lwa_client_secret = NULL, "
            "  lwa_refresh_token = NULL, is_connected = false, "
            "  last_test_ok = NULL, last_test_detail = NULL, updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True, "is_connected": False}


@router.post("/test")
def amazon_test_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_amazon_config(db)
    if not _has_sp_credentials(cfg):
        raise HTTPException(
            422,
            "Completa y guarda Seller ID, LWA Client ID, LWA Client Secret y Refresh Token antes de probar SP-API.",
        )
    assert cfg is not None
    mp = _get_marketplace(cfg["marketplace_id"])
    try:
        token = _get_lwa_access_token(
            cfg["lwa_client_id"], cfg["lwa_client_secret"], cfg["lwa_refresh_token"]
        )
        with httpx.Client(timeout=20) as client:
            res = client.get(
                f"{mp['sp_endpoint']}/sellers/v1/marketplaceParticipations",
                headers=_sp_headers(token),
            )
        if res.status_code != 200:
            err = f"SP-API respondió {res.status_code}: {_parse_sp_error(res)}"
            db.execute(
                text(
                    "UPDATE amazon_integration_config SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"
                ),
                {"d": json.dumps({"error": err})},
            )
            db.commit()
            return {"ok": False, "error": err}

        payload = res.json().get("payload") or []
        parts = []
        for entry in payload:
            m = entry.get("marketplace") or {}
            p = entry.get("participation") or {}
            parts.append(
                {
                    "id": m.get("id"),
                    "name": m.get("name"),
                    "country": m.get("countryCode"),
                    "currency": m.get("defaultCurrencyCode"),
                    "is_participating": p.get("isParticipating"),
                }
            )
        detail = {
            "seller_id": cfg["seller_id"],
            "endpoint": mp["sp_endpoint"],
            "marketplaces_count": len(parts),
            "marketplaces": parts,
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }
        db.execute(
            text(
                "UPDATE amazon_integration_config SET last_test_ok = true, last_test_detail = :d, is_connected = true, updated_at = now() WHERE id = 1"
            ),
            {"d": json.dumps(detail)},
        )
        db.commit()
        return {"ok": True, "detail": detail}
    except ValueError as exc:
        err = str(exc)
        db.execute(
            text(
                "UPDATE amazon_integration_config SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"
            ),
            {"d": json.dumps({"error": err})},
        )
        db.commit()
        return {"ok": False, "error": err}


@router.get("/stats")
def amazon_stats(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_amazon_config(db) or {}
    mp = _get_marketplace(cfg.get("marketplace_id"))
    local_counts = db.execute(
        text(
            "SELECT "
            "  count(*) FILTER (WHERE status = 'published'), "
            "  count(*) FILTER (WHERE status = 'sold'), "
            "  count(*) FILTER (WHERE status IN ('sold_manual', 'delete_manual')) "
            "FROM product_channel_posts WHERE channel = 'amazon'"
        )
    ).first()

    stats: dict = {
        "marketplace": mp,
        "local": {
            "published": int(local_counts[0] or 0) if local_counts else 0,
            "sold_synced": int(local_counts[1] or 0) if local_counts else 0,
            "manual_pending": int(local_counts[2] or 0) if local_counts else 0,
        },
        "orders_30d": None,
        "orders_note": "SP-API no conectada (modo Planilla TSV).",
    }

    if _has_sp_credentials(cfg):
        try:
            token = _get_lwa_access_token(
                cfg["lwa_client_id"], cfg["lwa_client_secret"], cfg["lwa_refresh_token"]
            )
            since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
            with httpx.Client(timeout=20) as client:
                res = client.get(
                    f"{mp['sp_endpoint']}/orders/v0/orders",
                    params={"MarketplaceIds": mp["id"], "CreatedAfter": since},
                    headers=_sp_headers(token),
                )
            if res.status_code == 200:
                orders = (res.json().get("payload") or {}).get("Orders") or []
                total_amt = 0.0
                for o in orders:
                    ot = o.get("OrderTotal") or {}
                    try:
                        total_amt += float(ot.get("Amount") or 0)
                    except (TypeError, ValueError):
                        pass
                stats["orders_30d"] = {
                    "count": len(orders),
                    "total_amount": round(total_amt, 2),
                    "currency": mp["currency"],
                }
                stats["orders_note"] = "Consultado en vivo desde SP-API Orders v0."
            else:
                stats["orders_note"] = (
                    f"Sin permiso Orders API o error ({res.status_code}): {_parse_sp_error(res)[:120]}"
                )
        except Exception as exc:  # noqa: BLE001
            stats["orders_note"] = f"No se pudieron consultar órdenes: {str(exc)[:140]}"

    return stats


@router.get("/catalog")
def amazon_catalog(
    status: str = Query("all", pattern="^(all|published|with_isbn|missing)$"),
    q: str = Query(""),
    limit: int = Query(80, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = load_amazon_config(db) or {}
    mp = _get_marketplace(cfg.get("marketplace_id"))
    rate = float(cfg.get("usd_exchange_rate") or 950.0)
    ship = float(cfg.get("intl_shipping_usd") if cfg.get("intl_shipping_usd") is not None else 12.0)

    conds = ["p.is_active = true"]
    params: dict = {"lim": limit}
    if status == "published":
        conds.append("c.status = 'published'")
    elif status == "with_isbn":
        conds.append("p.isbn IS NOT NULL AND length(regexp_replace(p.isbn, '[^0-9Xx]', '', 'g')) IN (10, 12, 13)")
    elif status == "missing":
        conds.append("(c.status IS NULL OR c.status NOT IN ('published', 'queued'))")
    if q.strip():
        conds.append(
            "(p.title ILIKE :q OR p.sku ILIKE :q OR COALESCE(p.isbn, '') ILIKE :q OR COALESCE(p.publisher, '') ILIKE :q)"
        )
        params["q"] = f"%{q.strip()}%"

    rows = db.execute(
        text(
            "SELECT p.sku, p.title, p.publisher, p.isbn, p.price, p.cover_url, "
            "       COALESCE(i.quantity, 0) AS qty, "
            "       COALESCE(c.status, 'missing') AS amz_status, c.url AS amz_url, c.note AS amz_note "
            "FROM products p "
            "LEFT JOIN inventory i ON i.product_id = p.id "
            "LEFT JOIN product_channel_posts c ON c.sku = p.sku AND c.channel = 'amazon' "
            f"WHERE {' AND '.join(conds)} "
            "ORDER BY (CASE WHEN p.isbn IS NOT NULL AND p.isbn <> '' THEN 0 ELSE 1 END), p.sku ASC "
            "LIMIT :lim"
        ),
        params,
    ).all()

    return {
        "currency": mp["currency"],
        "exchange_rate": rate,
        "intl_shipping_usd": ship,
        "items": [
            {
                "sku": r[0],
                "title": r[1],
                "publisher": r[2],
                "isbn": r[3],
                "isbn_clean": _clean_isbn(r[3]),
                "price_clp": int(round(float(r[4] or 0))),
                "price_amazon": clp_to_amazon_price(float(r[4] or 0), rate, ship),
                "currency": mp["currency"],
                "cover_url": r[5],
                "stock": int(r[6] or 0),
                "amz_status": r[7],
                "amz_url": r[8],
                "amz_note": r[9],
            }
            for r in rows
        ],
    }


@router.get("/export-csv")
def amazon_export_tsv(
    only_with_isbn: bool = Query(False),
    skus: str | None = Query(None, description="Lista de SKUs separados por coma"),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Genera planilla Amazon Seller Central Inventory Loader (.tsv) lista para subir sin SP-API."""
    cfg = load_amazon_config(db) or {}
    mp = _get_marketplace(cfg.get("marketplace_id"))
    rate = float(cfg.get("usd_exchange_rate") or 950.0)
    ship = float(cfg.get("intl_shipping_usd") if cfg.get("intl_shipping_usd") is not None else 12.0)
    cond_code = _loader_condition_code(cfg.get("default_condition"))
    ff_code = _fulfillment_code(cfg)

    conds = ["p.is_active = true"]
    params: dict = {}
    if only_with_isbn:
        conds.append(
            "p.isbn IS NOT NULL AND length(regexp_replace(p.isbn, '[^0-9Xx]', '', 'g')) IN (10, 12, 13)"
        )
    if skus and skus.strip():
        sku_list = [s.strip() for s in skus.split(",") if s.strip()]
        if sku_list:
            conds.append("p.sku = ANY(:skus)")
            params["skus"] = sku_list

    rows = db.execute(
        text(
            "SELECT p.sku, p.isbn, p.title, p.publisher, p.price, COALESCE(i.quantity, 0) "
            "FROM products p "
            "LEFT JOIN inventory i ON i.product_id = p.id "
            f"WHERE {' AND '.join(conds)} "
            "ORDER BY p.sku ASC"
        ),
        params,
    ).all()

    buf = io.StringIO()
    writer = csv.writer(buf, delimiter="\t", lineterminator="\n")
    writer.writerow(
        [
            "sku",
            "product-id",
            "product-id-type",
            "price",
            "item-condition",
            "quantity",
            "add-delete",
            "item-note",
            "fulfillment-center-id",
            "title",
            "publisher",
        ]
    )
    for r in rows:
        sku, isbn_raw, title, publisher, price_clp, qty = r
        isbn_clean = _clean_isbn(isbn_raw)
        id_type, _ = _isbn_type(isbn_clean)
        amz_price = clp_to_amazon_price(float(price_clp or 0), rate, ship)
        note = "Envío internacional desde Chile · Alpacachino Store"
        writer.writerow(
            [
                sku,
                isbn_clean,
                id_type,
                f"{amz_price:.2f}",
                cond_code,
                max(0, int(qty or 0)),
                "a",
                note,
                ff_code,
                (title or "").replace("\t", " "),
                (publisher or "").replace("\t", " "),
            ]
        )

    filename = f"alpacachino_amazon_{mp['country'].lower()}_inventory.tsv"
    content = buf.getvalue().encode("utf-8-sig")
    return StreamingResponse(
        io.BytesIO(content),
        media_type="text/tab-separated-values; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/publish")
def amazon_publish_batch(
    body: AmazonSkusBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Publica/actualiza hasta 25 SKUs vía Amazon SP-API (requiere Plan Profesional)."""
    cfg = load_amazon_config(db)
    if not _has_sp_credentials(cfg):
        raise HTTPException(
            422,
            "SP-API no está conectada. Usa la planilla TSV (compatible con Plan Individual) o guarda tus credenciales LWA/SP-API.",
        )
    assert cfg is not None
    skus = [s.strip() for s in body.skus if s.strip()]
    products = db.scalars(select(Product).where(Product.sku.in_(skus))).all()

    published, failed = [], []
    for p in products:
        qty = max(0, int(p.inventory.quantity if p.inventory else 0))
        if not p.is_active:
            qty = 0
        try:
            res = sp_api_put_listing(cfg, p, qty)
            _upsert_amazon_post(
                db,
                p.sku,
                status="published",
                url=res.get("url"),
                external_id=res.get("submission_id"),
                note=f"SP-API {res.get('status')}: {res.get('price'):.2f} {res.get('currency')}",
            )
            published.append({"sku": p.sku, "price": res.get("price"), "url": res.get("url")})
        except Exception as exc:  # noqa: BLE001
            err = str(exc)[:220]
            _upsert_amazon_post(db, p.sku, status="error", note=err)
            failed.append({"sku": p.sku, "error": err})
        db.commit()

    return {"ok": True, "published": published, "failed": failed}


@router.post("/mark-exported")
def amazon_mark_exported(
    body: AmazonMarkExportedBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Marca productos como subidos manualmente vía planilla TSV Seller Central."""
    ensure_amazon_tables(db)
    cfg = load_amazon_config(db) or {}
    mp = _get_marketplace(cfg.get("marketplace_id"))
    skus = [s.strip() for s in body.skus if s.strip()]
    for sku in skus:
        prod = db.scalar(select(Product).where(Product.sku == sku))
        isbn_clean = _clean_isbn(prod.isbn if prod else None)
        url = f"{mp['dp_base']}{isbn_clean}" if isbn_clean else mp["seller_central"]
        _upsert_amazon_post(
            db,
            sku,
            status="published",
            url=url,
            note="Subido por planilla TSV Seller Central",
        )
    db.commit()
    return {"ok": True, "marked": len(skus)}


@router.post("/sync-sold")
def amazon_sync_sold(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Baja stock a 0 en Amazon para productos inactivos/sin stock que sigan publicados."""
    ensure_amazon_tables(db)
    rows = db.execute(
        text(
            "SELECT p.sku FROM product_channel_posts c "
            "JOIN products p ON p.sku = c.sku "
            "LEFT JOIN inventory i ON i.product_id = p.id "
            "WHERE c.channel = 'amazon' AND c.status = 'published' "
            "  AND (p.is_active = false OR COALESCE(i.quantity, 0) <= 0)"
        )
    ).all()
    results = []
    for (sku,) in rows:
        results.append(amazon_mark_zero_stock(db, sku, delete_listing=False))
    db.commit()
    return {"ok": True, "processed": len(results), "results": results}
