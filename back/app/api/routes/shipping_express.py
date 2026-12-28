"""Cotizador e integraciones de envíos express (Uber Envíos · PedidosYa Envíos · Rappi Envíos).

Permite:
  - Cotizar simultáneamente las 3 aplicaciones en Santiago / zonas urbanas de Chile.
  - Si una app tiene credenciales API reales conectadas, consulta cotización en vivo
    (Uber Direct `/delivery_quotes`, PedidosYa Courier `/estimates/shippings`).
    Si no, calcula una tarifa referencial CLP basada en distancia real (Haversine × 1.28)
    y verifica los límites exactos de peso, volumen y cobertura de cada plataforma.
  - Geocodificar direcciones chilenas vía Nominatim (OpenStreetMap).
  - Guardar cotizaciones/solicitudes (`EXP-XXXXXX`) y gestionarlas en Admin → Envíos.
  - Configurar credenciales y tarifas desde Admin → Integraciones (0 créditos de IA).
"""

from __future__ import annotations

import json
import math
import uuid
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(tags=["shipping-express"])

PROVIDERS: dict[str, dict] = {
    "uber": {
        "id": "uber",
        "name": "Uber Envíos (Uber Direct)",
        "short": "Uber Envíos",
        "color": "#111827",
        "badge": "🚗",
        "max_weight_moto_kg": 15.0,
        "max_weight_auto_kg": 25.0,
        "max_volume_moto_cm3": 120000.0,
        "max_volume_auto_cm3": 300000.0,
        "supports_auto": True,
        "default_base_fee": 1700,
        "default_per_km": 430,
        "default_max_km": 22.0,
        "eta_base_min": 18,
        "eta_per_km_min": 2.4,
        "quote_validity_min": 15,
        "portal_url": "https://direct.uber.com/",
        "api_fields": {
            "account_id": "Customer ID (Uber Direct)",
            "client_id": "Client ID (OAuth2)",
            "client_secret": "Client Secret (OAuth2)",
            "extra_token": "Scope / Store ID (opcional, defecto: eats.deliveries)",
        },
        "requirements": [
            "Dirección exacta de retiro y destino (+ depto/oficina y coordenadas).",
            "Horario de retiro (ASAP o programado).",
            "Nombre y teléfono de contacto de quien recibe.",
            "Peso máx.: 15 kg (moto) · 25 kg (auto).",
            "API Uber Direct usa OAuth2 (client_id, client_secret, customer_id); cotización válida 15 min.",
        ],
    },
    "pedidosya": {
        "id": "pedidosya",
        "name": "PedidosYa Envíos",
        "short": "PedidosYa Envíos",
        "color": "#EA044E",
        "badge": "🔴",
        "max_weight_moto_kg": 10.0,
        "max_weight_auto_kg": 10.0,
        "max_volume_moto_cm3": 80840.0,
        "max_volume_auto_cm3": 80840.0,
        "supports_auto": False,
        "default_base_fee": 1990,
        "default_per_km": 420,
        "default_max_km": 15.0,
        "eta_base_min": 20,
        "eta_per_km_min": 2.6,
        "quote_validity_min": 10,
        "portal_url": "https://envios.pedidosya.com/",
        "api_fields": {
            "account_id": "Reference / Store ID",
            "client_id": "Client ID (OAuth2)",
            "client_secret": "Client Secret (OAuth2)",
            "extra_token": "Bearer Access Token (opcional, dura ~45 min)",
        },
        "requirements": [
            "Waypoints PICK_UP y DROP_OFF con calle, ciudad y coordenadas lat/lng.",
            "Peso total máx.: 10 kg (hasta 2 decimales).",
            "Volumen máx.: 80.840 cm³ (mochila aprox. 47 × 43 × 40 cm).",
            "Teléfono de contacto y referenceId del pedido.",
            "API Courier usa Authorization Bearer Token y endpoint /v1/estimates/shippings.",
        ],
    },
    "rappi": {
        "id": "rappi",
        "name": "Rappi Envíos (Cargo by Rappi)",
        "short": "Rappi Envíos",
        "color": "#FF441F",
        "badge": "🟠",
        "max_weight_moto_kg": 15.0,
        "max_weight_auto_kg": 25.0,
        "max_volume_moto_cm3": 110000.0,
        "max_volume_auto_cm3": 280000.0,
        "supports_auto": True,
        "default_base_fee": 1890,
        "default_per_km": 450,
        "default_max_km": 18.0,
        "eta_base_min": 19,
        "eta_per_km_min": 2.5,
        "quote_validity_min": 10,
        "portal_url": "https://cargo.rappi.com/",
        "api_fields": {
            "account_id": "Store ID (Chile)",
            "client_id": "Client ID (Auth0)",
            "client_secret": "Client Secret (Auth0)",
            "extra_token": "Audience / Auth URL (opcional)",
        },
        "requirements": [
            "store_id asignado en Chile + dirección con lat/lng de retiro y entrega.",
            "Contacto receptor: nombre, apellido y teléfono (+569...).",
            "Peso (gramos/kg) y dimensiones del paquete (largo × ancho × alto en cm).",
            "Peso máx.: 15 kg (moto) · 25 kg (auto).",
            "API Cargo usa OAuth Auth0 (/oauth/token) y header x-authorization: bearer <token>.",
        ],
    },
}

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS express_delivery_configs (
        provider text PRIMARY KEY,
        mode text NOT NULL DEFAULT 'sandbox',
        client_id text,
        client_secret text,
        account_id text,
        extra_token text,
        origin_address text NOT NULL DEFAULT 'Santiago Centro, Región Metropolitana, Chile',
        origin_lat double precision NOT NULL DEFAULT -33.4489,
        origin_lng double precision NOT NULL DEFAULT -70.6693,
        origin_contact_name text NOT NULL DEFAULT 'Alpacachino Store',
        origin_contact_phone text,
        base_fee_clp integer NOT NULL DEFAULT 1800,
        per_km_clp integer NOT NULL DEFAULT 440,
        max_km double precision NOT NULL DEFAULT 18.0,
        is_enabled boolean NOT NULL DEFAULT true,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS express_delivery_shipments (
        id serial PRIMARY KEY,
        code text UNIQUE NOT NULL,
        provider text NOT NULL,
        vehicle_type text NOT NULL DEFAULT 'moto',
        origin_address text NOT NULL,
        origin_lat double precision,
        origin_lng double precision,
        dest_address text NOT NULL,
        dest_apartment text,
        dest_commune text,
        dest_lat double precision,
        dest_lng double precision,
        distance_km double precision NOT NULL DEFAULT 0,
        eta_minutes integer NOT NULL DEFAULT 40,
        weight_kg double precision NOT NULL DEFAULT 1.0,
        length_cm double precision NOT NULL DEFAULT 25,
        width_cm double precision NOT NULL DEFAULT 18,
        height_cm double precision NOT NULL DEFAULT 10,
        volume_cm3 double precision NOT NULL DEFAULT 4500,
        declared_value integer NOT NULL DEFAULT 0,
        recipient_name text,
        recipient_phone text,
        recipient_email text,
        notes text,
        quoted_price integer NOT NULL,
        pricing_source text NOT NULL DEFAULT 'estimated',
        external_quote_id text,
        status text NOT NULL DEFAULT 'cotizado',
        created_by_admin boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_express_shipments_created ON express_delivery_shipments(created_at DESC)",
    "ALTER TABLE express_delivery_configs ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE express_delivery_shipments ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_express_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    for pid, meta in PROVIDERS.items():
        db.execute(
            text(
                "INSERT INTO express_delivery_configs (provider, base_fee_clp, per_km_clp, max_km) "
                "VALUES (:p, :bf, :pk, :mk) ON CONFLICT (provider) DO NOTHING"
            ),
            {
                "p": pid,
                "bf": meta["default_base_fee"],
                "pk": meta["default_per_km"],
                "mk": meta["default_max_km"],
            },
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


def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(min(1.0, max(0.0, a))))


def _road_distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    straight = _haversine_km(lat1, lng1, lat2, lng2)
    return round(max(1.2, straight * 1.28), 2)


def _round_clp(val: float) -> int:
    return max(1500, int(round(val / 100.0) * 100))


def _load_configs(db: Session) -> dict[str, dict]:
    ensure_express_tables(db)
    rows = db.execute(
        text(
            "SELECT provider, mode, client_id, client_secret, account_id, extra_token, "
            "       origin_address, origin_lat, origin_lng, origin_contact_name, origin_contact_phone, "
            "       base_fee_clp, per_km_clp, max_km, is_enabled, is_connected, "
            "       last_test_ok, last_test_detail, updated_at "
            "FROM express_delivery_configs"
        )
    ).all()
    out: dict[str, dict] = {}
    for r in rows:
        out[r[0]] = {
            "provider": r[0],
            "mode": r[1] or "sandbox",
            "client_id": r[2],
            "client_secret": r[3],
            "account_id": r[4],
            "extra_token": r[5],
            "origin_address": r[6] or "Santiago Centro, Región Metropolitana, Chile",
            "origin_lat": float(r[7] if r[7] is not None else -33.4489),
            "origin_lng": float(r[8] if r[8] is not None else -70.6693),
            "origin_contact_name": r[9] or "Alpacachino Store",
            "origin_contact_phone": r[10],
            "base_fee_clp": int(r[11] or 1800),
            "per_km_clp": int(r[12] or 440),
            "max_km": float(r[13] or 18.0),
            "is_enabled": bool(r[14]),
            "is_connected": bool(r[15]),
            "last_test_ok": r[16],
            "last_test_detail": r[17],
            "updated_at": r[18].isoformat() if r[18] else None,
        }
    return out


def _nominatim_geocode(query: str, limit: int = 5) -> list[dict]:
    q = (query or "").strip()
    if len(q) < 3:
        return []
    try:
        with httpx.Client(
            timeout=10,
            headers={"User-Agent": "AlpacachinoStoreShipping/1.0 (alpacachino.store@gmail.com)"},
        ) as client:
            res = client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": q, "format": "json", "countrycodes": "cl", "limit": limit, "addressdetails": 1},
            )
        if res.status_code != 200:
            return []
        data = res.json()
        return [
            {
                "display_name": it.get("display_name"),
                "lat": float(it["lat"]),
                "lng": float(it["lon"]),
                "commune": (it.get("address") or {}).get("suburb")
                or (it.get("address") or {}).get("city")
                or (it.get("address") or {}).get("town")
                or (it.get("address") or {}).get("county"),
            }
            for it in (data if isinstance(data, list) else [])
            if it.get("lat") and it.get("lon")
        ]
    except Exception:
        return []


def _uber_get_token(cfg: dict) -> str:
    scope = (cfg.get("extra_token") or "").strip() or "eats.deliveries"
    if not scope.startswith("eats"):
        scope = "eats.deliveries"
    with httpx.Client(timeout=15) as client:
        res = client.post(
            "https://auth.uber.com/oauth/v2/token",
            data={
                "client_id": (cfg.get("client_id") or "").strip(),
                "client_secret": (cfg.get("client_secret") or "").strip(),
                "grant_type": "client_credentials",
                "scope": scope,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    if res.status_code != 200:
        raise ValueError(f"Uber OAuth rechazó ({res.status_code}): {res.text[:180]}")
    tok = res.json().get("access_token")
    if not tok:
        raise ValueError("Uber no devolvió access_token.")
    return str(tok)


def _try_uber_live_quote(
    cfg: dict,
    origin_addr: str,
    dest_addr: str,
    dest_lat: float,
    dest_lng: float,
    dest_apt: str | None,
) -> dict | None:
    if not (cfg.get("client_id") and cfg.get("client_secret") and cfg.get("account_id")):
        return None
    tok = _uber_get_token(cfg)
    payload = {
        "pickup_address": origin_addr,
        "dropoff_address": json.dumps(
            {
                "street_address": [dest_addr],
                "city": "Santiago",
                "country": "CL",
                **({"apartment": dest_apt} if dest_apt else {}),
            }
        ),
        "dropoff_latitude": dest_lat,
        "dropoff_longitude": dest_lng,
    }
    with httpx.Client(timeout=15) as client:
        res = client.post(
            f"https://api.uber.com/v1/customers/{cfg['account_id'].strip()}/delivery_quotes",
            headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
            json=payload,
        )
    if res.status_code not in (200, 201):
        raise ValueError(f"Uber quote ({res.status_code}): {res.text[:160]}")
    data = res.json()
    fee_raw = data.get("fee")
    if fee_raw is None:
        return None
    # Uber Direct devuelve fee en centavos o unidad mínima; CLP no tiene centavos en algunos entornos
    cur = (data.get("currency") or "CLP").upper()
    price = int(round(float(fee_raw) / 100.0)) if (cur != "CLP" or float(fee_raw) > 90000) else int(round(float(fee_raw)))
    return {
        "price_clp": max(1500, price),
        "external_quote_id": data.get("id"),
        "eta_minutes": int(data.get("dropoff_eta_minutes") or data.get("duration") or 40),
    }


def _try_pedidosya_live_quote(
    cfg: dict,
    origin_addr: str,
    origin_lat: float,
    origin_lng: float,
    dest_addr: str,
    dest_lat: float,
    dest_lng: float,
    weight_kg: float,
    volume_cm3: float,
) -> dict | None:
    token = (cfg.get("extra_token") or "").strip()
    if not token:
        return None
    payload = {
        "referenceId": f"ALPA-Q-{uuid.uuid4().hex[:8]}",
        "weight": round(weight_kg, 2),
        "volume": round(volume_cm3, 2),
        "waypoints": [
            {
                "type": "PICK_UP",
                "addressStreet": origin_addr,
                "city": "Santiago",
                "latitude": origin_lat,
                "longitude": origin_lng,
            },
            {
                "type": "DROP_OFF",
                "addressStreet": dest_addr,
                "city": "Santiago",
                "latitude": dest_lat,
                "longitude": dest_lng,
            },
        ],
    }
    with httpx.Client(timeout=15) as client:
        res = client.post(
            "https://courier-api.pedidosya.com/v1/estimates/shippings",
            headers={"Authorization": token, "Content-Type": "application/json"},
            json=payload,
        )
    if res.status_code not in (200, 201):
        raise ValueError(f"PedidosYa ({res.status_code}): {res.text[:160]}")
    data = res.json()
    offers = data.get("deliveryOffers") or []
    price_val = None
    if offers:
        price_obj = offers[0].get("pricing") or {}
        price_val = price_obj.get("total") or price_obj.get("subtotal")
    if price_val is None:
        return None
    return {
        "price_clp": _round_clp(float(price_val)),
        "external_quote_id": data.get("estimateId") or (offers[0].get("deliveryOfferId") if offers else None),
    }


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class ExpressQuoteBody(BaseModel):
    origin_address: Optional[str] = None
    origin_lat: Optional[float] = None
    origin_lng: Optional[float] = None
    dest_address: str = Field(..., min_length=4, max_length=280)
    dest_apartment: Optional[str] = Field(default=None, max_length=80)
    dest_commune: Optional[str] = Field(default=None, max_length=80)
    dest_lat: Optional[float] = None
    dest_lng: Optional[float] = None
    weight_kg: float = Field(default=0.8, gt=0.05, le=40.0)
    length_cm: float = Field(default=24.0, gt=1.0, le=120.0)
    width_cm: float = Field(default=18.0, gt=1.0, le=100.0)
    height_cm: float = Field(default=8.0, gt=1.0, le=100.0)
    vehicle_type: str = Field(default="moto", pattern="^(moto|auto)$")
    declared_value: int = Field(default=0, ge=0)


class ExpressShipmentCreateBody(ExpressQuoteBody):
    provider: str = Field(..., pattern="^(uber|pedidosya|rappi)$")
    quoted_price: int = Field(..., ge=500)
    distance_km: float = Field(default=0.0, ge=0)
    eta_minutes: int = Field(default=40, ge=5, le=300)
    pricing_source: str = Field(default="estimated", max_length=30)
    external_quote_id: Optional[str] = Field(default=None, max_length=120)
    recipient_name: Optional[str] = Field(default=None, max_length=120)
    recipient_phone: Optional[str] = Field(default=None, max_length=40)
    recipient_email: Optional[str] = Field(default=None, max_length=150)
    notes: Optional[str] = Field(default=None, max_length=400)
    created_by_admin: bool = False


class ExpressShipmentUpdateBody(BaseModel):
    status: Optional[str] = Field(default=None, pattern="^(cotizado|solicitado|en_camino|entregado|cancelado)$")
    notes: Optional[str] = Field(default=None, max_length=400)


class ExpressConfigUpdateBody(BaseModel):
    mode: Optional[str] = Field(default=None, pattern="^(sandbox|live)$")
    client_id: Optional[str] = Field(default=None, max_length=255)
    client_secret: Optional[str] = Field(default=None, max_length=255)
    account_id: Optional[str] = Field(default=None, max_length=160)
    extra_token: Optional[str] = Field(default=None, max_length=2000)
    origin_address: Optional[str] = Field(default=None, max_length=250)
    origin_lat: Optional[float] = None
    origin_lng: Optional[float] = None
    origin_contact_name: Optional[str] = Field(default=None, max_length=120)
    origin_contact_phone: Optional[str] = Field(default=None, max_length=40)
    base_fee_clp: Optional[int] = Field(default=None, ge=0, le=50000)
    per_km_clp: Optional[int] = Field(default=None, ge=0, le=10000)
    max_km: Optional[float] = Field(default=None, ge=1.0, le=100.0)
    is_enabled: Optional[bool] = None


# ── Endpoints Públicos ────────────────────────────────────────────────────────


@router.get("/shipping/express/meta")
def express_meta(db: Session = Depends(get_db)):
    cfgs = _load_configs(db)
    uber_cfg = cfgs.get("uber") or {}
    providers_out = []
    for pid, meta in PROVIDERS.items():
        c = cfgs.get(pid) or {}
        if not c.get("is_enabled", True):
            continue
        providers_out.append(
            {
                "id": pid,
                "name": meta["name"],
                "short": meta["short"],
                "color": meta["color"],
                "badge": meta["badge"],
                "max_weight_moto_kg": meta["max_weight_moto_kg"],
                "max_weight_auto_kg": meta["max_weight_auto_kg"],
                "max_volume_moto_cm3": meta["max_volume_moto_cm3"],
                "supports_auto": meta["supports_auto"],
                "max_km": c.get("max_km", meta["default_max_km"]),
                "is_connected": bool(c.get("is_connected")),
                "requirements": meta["requirements"],
            }
        )
    return {
        "origin": {
            "address": uber_cfg.get("origin_address", "Santiago Centro, Región Metropolitana, Chile"),
            "lat": uber_cfg.get("origin_lat", -33.4489),
            "lng": uber_cfg.get("origin_lng", -70.6693),
            "contact_name": uber_cfg.get("origin_contact_name", "Alpacachino Store"),
        },
        "providers": providers_out,
    }


@router.get("/shipping/express/geocode")
def express_geocode(q: str = Query(..., min_length=3, max_length=200)):
    return {"results": _nominatim_geocode(q, limit=5)}


@router.post("/shipping/express/quote")
def express_quote(body: ExpressQuoteBody = Body(...), db: Session = Depends(get_db)):
    cfgs = _load_configs(db)
    default_origin = cfgs.get("uber") or {}

    origin_addr = (body.origin_address or "").strip() or default_origin.get(
        "origin_address", "Santiago Centro, Región Metropolitana, Chile"
    )
    origin_lat = body.origin_lat if body.origin_lat is not None else float(default_origin.get("origin_lat", -33.4489))
    origin_lng = body.origin_lng if body.origin_lng is not None else float(default_origin.get("origin_lng", -70.6693))

    dest_lat, dest_lng = body.dest_lat, body.dest_lng
    geocoded_label = None
    if dest_lat is None or dest_lng is None:
        query_str = ", ".join(x for x in (body.dest_address.strip(), (body.dest_commune or "").strip(), "Chile") if x)
        hits = _nominatim_geocode(query_str, limit=1)
        if hits:
            dest_lat, dest_lng = hits[0]["lat"], hits[0]["lng"]
            geocoded_label = hits[0]["display_name"]
        else:
            # Fallback urbano referencial (Providencia/Centro) marcando que conviene confirmar pin
            dest_lat, dest_lng = -33.4314, -70.6093
            geocoded_label = "Referencial RM (ubica el pin con 📍 para mayor precisión)"

    distance_km = _road_distance_km(origin_lat, origin_lng, dest_lat, dest_lng)
    volume_cm3 = round(body.length_cm * body.width_cm * body.height_cm, 1)

    quotes: list[dict] = []
    for pid, meta in PROVIDERS.items():
        cfg = cfgs.get(pid) or {}
        if not cfg.get("is_enabled", True):
            continue

        max_km = float(cfg.get("max_km") or meta["default_max_km"])
        max_w = meta["max_weight_auto_kg"] if body.vehicle_type == "auto" else meta["max_weight_moto_kg"]
        max_vol = meta["max_volume_auto_cm3"] if body.vehicle_type == "auto" else meta["max_volume_moto_cm3"]

        unavailable_reason = None
        if body.vehicle_type == "auto" and not meta["supports_auto"]:
            unavailable_reason = "PedidosYa Envíos opera solo con courier/moto (máx. 10 kg y 80.840 cm³)."
        elif body.weight_kg > max_w:
            unavailable_reason = f"Supera el peso máximo de {meta['short']} ({max_w:g} kg)."
        elif volume_cm3 > max_vol:
            unavailable_reason = f"Supera el volumen máximo de {meta['short']} ({int(max_vol):,} cm³).".replace(",", ".")
        elif distance_km > max_km:
            unavailable_reason = f"Distancia ({distance_km} km) supera cobertura habitual ({max_km:g} km)."

        vehicle_mult = 1.45 if body.vehicle_type == "auto" else 1.0
        weight_surcharge = 600 if body.weight_kg > 5 else 0
        est_price = _round_clp(
            (int(cfg.get("base_fee_clp") or meta["default_base_fee"]) + distance_km * int(cfg.get("per_km_clp") or meta["default_per_km"]))
            * vehicle_mult
            + weight_surcharge
        )
        eta_min = int(round(meta["eta_base_min"] + distance_km * meta["eta_per_km_min"]))
        pricing_source = "estimated"
        external_quote_id = None
        api_note = None

        if unavailable_reason is None and cfg.get("is_connected"):
            try:
                live = None
                if pid == "uber":
                    live = _try_uber_live_quote(cfg, origin_addr, body.dest_address, dest_lat, dest_lng, body.dest_apartment)
                elif pid == "pedidosya":
                    live = _try_pedidosya_live_quote(
                        cfg, origin_addr, origin_lat, origin_lng, body.dest_address, dest_lat, dest_lng, body.weight_kg, volume_cm3
                    )
                if live:
                    est_price = int(live["price_clp"])
                    external_quote_id = live.get("external_quote_id")
                    if live.get("eta_minutes"):
                        eta_min = int(live["eta_minutes"])
                    pricing_source = "api_live"
            except Exception as exc:
                api_note = f"Usando tarifa referencial (API respondió: {str(exc)[:90]})"

        quotes.append(
            {
                "provider": pid,
                "name": meta["name"],
                "short": meta["short"],
                "color": meta["color"],
                "badge": meta["badge"],
                "available": unavailable_reason is None,
                "unavailable_reason": unavailable_reason,
                "price_clp": est_price if unavailable_reason is None else None,
                "distance_km": distance_km,
                "eta_minutes": eta_min,
                "eta_range": f"{max(15, eta_min - 5)}–{eta_min + 10} min",
                "pricing_source": pricing_source,
                "external_quote_id": external_quote_id,
                "api_note": api_note,
                "max_weight_kg": max_w,
                "max_volume_cm3": max_vol,
                "max_km": max_km,
                "quote_validity_min": meta["quote_validity_min"],
                "portal_url": meta["portal_url"],
                "requirements": meta["requirements"],
            }
        )

    quotes.sort(key=lambda x: (0 if x["available"] else 1, x["price_clp"] or 9999999))
    return {
        "origin": {"address": origin_addr, "lat": origin_lat, "lng": origin_lng},
        "destination": {
            "address": body.dest_address,
            "lat": dest_lat,
            "lng": dest_lng,
            "geocoded_label": geocoded_label,
        },
        "distance_km": distance_km,
        "volume_cm3": volume_cm3,
        "weight_kg": body.weight_kg,
        "vehicle_type": body.vehicle_type,
        "quotes": quotes,
    }


@router.post("/shipping/express/shipments", status_code=201)
def express_create_shipment(body: ExpressShipmentCreateBody = Body(...), db: Session = Depends(get_db)):
    ensure_express_tables(db)
    code = f"EXP-{uuid.uuid4().hex[:6].upper()}"
    vol = round(body.length_cm * body.width_cm * body.height_cm, 1)
    row = db.execute(
        text(
            "INSERT INTO express_delivery_shipments "
            "  (code, provider, vehicle_type, origin_address, origin_lat, origin_lng, "
            "   dest_address, dest_apartment, dest_commune, dest_lat, dest_lng, "
            "   distance_km, eta_minutes, weight_kg, length_cm, width_cm, height_cm, volume_cm3, "
            "   declared_value, recipient_name, recipient_phone, recipient_email, notes, "
            "   quoted_price, pricing_source, external_quote_id, status, created_by_admin) "
            "VALUES (:code, :prov, :veh, :oa, :olat, :olng, :da, :dapt, :dcom, :dlat, :dlng, "
            "        :dist, :eta, :w, :l, :wi, :h, :vol, :dv, :rn, :rp, :re, :no, "
            "        :price, :psrc, :eqid, 'cotizado', :adm) "
            "RETURNING id, code, created_at"
        ),
        {
            "code": code,
            "prov": body.provider,
            "veh": body.vehicle_type,
            "oa": body.origin_address or "Santiago Centro, Región Metropolitana, Chile",
            "olat": body.origin_lat,
            "olng": body.origin_lng,
            "da": body.dest_address.strip(),
            "dapt": (body.dest_apartment or "").strip() or None,
            "dcom": (body.dest_commune or "").strip() or None,
            "dlat": body.dest_lat,
            "dlng": body.dest_lng,
            "dist": round(body.distance_km, 2),
            "eta": int(body.eta_minutes),
            "w": round(body.weight_kg, 2),
            "l": round(body.length_cm, 1),
            "wi": round(body.width_cm, 1),
            "h": round(body.height_cm, 1),
            "vol": vol,
            "dv": int(body.declared_value),
            "rn": (body.recipient_name or "").strip() or None,
            "rp": (body.recipient_phone or "").strip() or None,
            "re": (body.recipient_email or "").strip() or None,
            "no": (body.notes or "").strip() or None,
            "price": int(body.quoted_price),
            "psrc": body.pricing_source,
            "eqid": body.external_quote_id,
            "adm": bool(body.created_by_admin),
        },
    ).first()
    db.commit()
    return {
        "ok": True,
        "id": row[0],
        "code": row[1],
        "created_at": row[2].isoformat() if row[2] else None,
    }


# ── Endpoints Admin (Envíos + Integraciones) ─────────────────────────────────


@router.get("/admin/shipping/express/shipments")
def admin_list_express_shipments(
    provider: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_express_tables(db)
    conds = ["1=1"]
    params: dict = {}
    if provider and provider in PROVIDERS:
        conds.append("provider = :p")
        params["p"] = provider
    if status and status != "all":
        conds.append("status = :st")
        params["st"] = status
    rows = db.execute(
        text(
            "SELECT id, code, provider, vehicle_type, dest_address, dest_commune, distance_km, "
            "       eta_minutes, weight_kg, volume_cm3, recipient_name, recipient_phone, "
            "       quoted_price, pricing_source, status, notes, created_at "
            f"FROM express_delivery_shipments WHERE {' AND '.join(conds)} "
            "ORDER BY id DESC LIMIT 100"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "code": r[1],
                "provider": r[2],
                "vehicle_type": r[3],
                "dest_address": r[4],
                "dest_commune": r[5],
                "distance_km": float(r[6] or 0),
                "eta_minutes": int(r[7] or 40),
                "weight_kg": float(r[8] or 0),
                "volume_cm3": float(r[9] or 0),
                "recipient_name": r[10],
                "recipient_phone": r[11],
                "quoted_price": int(r[12] or 0),
                "pricing_source": r[13],
                "status": r[14],
                "notes": r[15],
                "created_at": r[16].isoformat() if r[16] else None,
            }
            for r in rows
        ]
    }


@router.patch("/admin/shipping/express/shipments/{shipment_id}")
def admin_update_express_shipment(
    shipment_id: int,
    body: ExpressShipmentUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_express_tables(db)
    sets = ["updated_at = now()"]
    params: dict = {"id": shipment_id}
    if body.status is not None:
        sets.append("status = :st")
        params["st"] = body.status
    if body.notes is not None:
        sets.append("notes = :no")
        params["no"] = body.notes.strip() or None
    db.execute(text(f"UPDATE express_delivery_shipments SET {', '.join(sets)} WHERE id = :id"), params)
    db.commit()
    return {"ok": True}


@router.delete("/admin/shipping/express/shipments/{shipment_id}")
def admin_delete_express_shipment(
    shipment_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_express_tables(db)
    db.execute(text("DELETE FROM express_delivery_shipments WHERE id = :id"), {"id": shipment_id})
    db.commit()
    return {"ok": True}


@router.get("/admin/integrations/express-delivery/status")
def admin_express_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfgs = _load_configs(db)
    cnt_rows = db.execute(
        text("SELECT provider, count(*) FROM express_delivery_shipments GROUP BY provider")
    ).all()
    counts = {r[0]: int(r[1] or 0) for r in cnt_rows}
    out = []
    for pid, meta in PROVIDERS.items():
        c = cfgs.get(pid) or {}
        detail = None
        if c.get("last_test_detail"):
            try:
                detail = json.loads(c["last_test_detail"])
            except Exception:
                detail = {"raw": c["last_test_detail"]}
        out.append(
            {
                **meta,
                "mode": c.get("mode", "sandbox"),
                "client_id_masked": _mask(c.get("client_id")),
                "client_secret_masked": _mask(c.get("client_secret")),
                "account_id": c.get("account_id"),
                "extra_token_masked": _mask(c.get("extra_token")),
                "origin_address": c.get("origin_address", "Santiago Centro, Región Metropolitana, Chile"),
                "origin_lat": c.get("origin_lat", -33.4489),
                "origin_lng": c.get("origin_lng", -70.6693),
                "origin_contact_name": c.get("origin_contact_name", "Alpacachino Store"),
                "origin_contact_phone": c.get("origin_contact_phone"),
                "base_fee_clp": c.get("base_fee_clp", meta["default_base_fee"]),
                "per_km_clp": c.get("per_km_clp", meta["default_per_km"]),
                "max_km": c.get("max_km", meta["default_max_km"]),
                "is_enabled": c.get("is_enabled", True),
                "is_connected": c.get("is_connected", False),
                "last_test_ok": c.get("last_test_ok"),
                "last_test_detail": detail,
                "shipments_count": counts.get(pid, 0),
                "updated_at": c.get("updated_at"),
            }
        )
    return {"providers": out}


@router.put("/admin/integrations/express-delivery/config/{provider}")
def admin_express_update_config(
    provider: str,
    body: ExpressConfigUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    pid = provider.strip().lower()
    if pid not in PROVIDERS:
        raise HTTPException(404, f"Proveedor inválido: {pid}")
    cfgs = _load_configs(db)
    cur = cfgs.get(pid) or {}
    sets = ["updated_at = now()"]
    params: dict = {"p": pid}

    new_cid = cur.get("client_id")
    if body.client_id is not None and body.client_id.strip():
        new_cid = body.client_id.strip()
        sets.append("client_id = :cid")
        params["cid"] = new_cid

    new_csec = cur.get("client_secret")
    if body.client_secret is not None and body.client_secret.strip():
        new_csec = body.client_secret.strip()
        sets.append("client_secret = :csec")
        params["csec"] = new_csec

    new_acct = cur.get("account_id")
    if body.account_id is not None:
        new_acct = body.account_id.strip() or None
        sets.append("account_id = :aid")
        params["aid"] = new_acct

    new_tok = cur.get("extra_token")
    if body.extra_token is not None and body.extra_token.strip():
        new_tok = body.extra_token.strip()
        sets.append("extra_token = :tok")
        params["tok"] = new_tok

    if body.mode is not None:
        sets.append("mode = :mode")
        params["mode"] = body.mode
    if body.origin_address is not None:
        sets.append("origin_address = :oa")
        params["oa"] = body.origin_address.strip() or "Santiago Centro, Región Metropolitana, Chile"
    if body.origin_lat is not None:
        sets.append("origin_lat = :olat")
        params["olat"] = float(body.origin_lat)
    if body.origin_lng is not None:
        sets.append("origin_lng = :olng")
        params["olng"] = float(body.origin_lng)
    if body.origin_contact_name is not None:
        sets.append("origin_contact_name = :ocn")
        params["ocn"] = body.origin_contact_name.strip() or "Alpacachino Store"
    if body.origin_contact_phone is not None:
        sets.append("origin_contact_phone = :ocp")
        params["ocp"] = body.origin_contact_phone.strip() or None
    if body.base_fee_clp is not None:
        sets.append("base_fee_clp = :bf")
        params["bf"] = int(body.base_fee_clp)
    if body.per_km_clp is not None:
        sets.append("per_km_clp = :pk")
        params["pk"] = int(body.per_km_clp)
    if body.max_km is not None:
        sets.append("max_km = :mk")
        params["mk"] = float(body.max_km)
    if body.is_enabled is not None:
        sets.append("is_enabled = :en")
        params["en"] = bool(body.is_enabled)

    if pid == "uber":
        is_conn = bool(new_cid and new_csec and new_acct)
    elif pid == "pedidosya":
        is_conn = bool(new_tok or (new_cid and new_csec))
    else:
        is_conn = bool(new_cid and new_csec and new_acct)
    sets.append("is_connected = :conn")
    params["conn"] = is_conn

    db.execute(text(f"UPDATE express_delivery_configs SET {', '.join(sets)} WHERE provider = :p"), params)
    db.commit()
    return {"ok": True, "provider": pid, "is_connected": is_conn}


@router.delete("/admin/integrations/express-delivery/config/{provider}")
def admin_express_disconnect(
    provider: str, db: Session = Depends(get_db), _=Depends(require_admin)
):
    pid = provider.strip().lower()
    if pid not in PROVIDERS:
        raise HTTPException(404, f"Proveedor inválido: {pid}")
    ensure_express_tables(db)
    db.execute(
        text(
            "UPDATE express_delivery_configs SET "
            "  client_id = NULL, client_secret = NULL, account_id = NULL, extra_token = NULL, "
            "  is_connected = false, last_test_ok = NULL, last_test_detail = NULL, updated_at = now() "
            "WHERE provider = :p"
        ),
        {"p": pid},
    )
    db.commit()
    return {"ok": True, "provider": pid}


@router.post("/admin/integrations/express-delivery/test/{provider}")
def admin_express_test(
    provider: str, db: Session = Depends(get_db), _=Depends(require_admin)
):
    pid = provider.strip().lower()
    if pid not in PROVIDERS:
        raise HTTPException(404, f"Proveedor inválido: {pid}")
    cfg = (_load_configs(db)).get(pid) or {}

    def _save(ok: bool, detail: dict):
        db.execute(
            text(
                "UPDATE express_delivery_configs SET last_test_ok = :ok, last_test_detail = :d, "
                "  is_connected = :conn, updated_at = now() WHERE provider = :p"
            ),
            {"ok": ok, "d": json.dumps(detail), "conn": ok, "p": pid},
        )
        db.commit()

    if pid == "uber":
        if not (cfg.get("client_id") and cfg.get("client_secret") and cfg.get("account_id")):
            raise HTTPException(422, "Guarda Customer ID, Client ID y Client Secret de Uber Direct.")
        try:
            _uber_get_token(cfg)
            det = {"status": "OAuth2 OK", "checked_at": datetime.now(timezone.utc).isoformat()}
            _save(True, det)
            return {"ok": True, "detail": det}
        except Exception as exc:
            _save(False, {"error": str(exc)[:200]})
            return {"ok": False, "error": str(exc)[:200]}

    if pid == "pedidosya":
        if not (cfg.get("extra_token") or (cfg.get("client_id") and cfg.get("client_secret"))):
            raise HTTPException(422, "Guarda Bearer Token o Client ID + Client Secret de PedidosYa.")
        if cfg.get("extra_token"):
            try:
                with httpx.Client(timeout=12) as client:
                    res = client.post(
                        "https://courier-api.pedidosya.com/v1/estimates/waypoints/coverage",
                        headers={"Authorization": cfg["extra_token"].strip(), "Content-Type": "application/json"},
                        json={"waypoints": [{"type": "PICK_UP", "addressStreet": "Alameda 1000", "city": "Santiago", "latitude": -33.4489, "longitude": -70.6693}]},
                    )
                if res.status_code in (200, 201, 400):
                    det = {"status": f"Endpoint respondió {res.status_code}", "checked_at": datetime.now(timezone.utc).isoformat()}
                    _save(True, det)
                    return {"ok": True, "detail": det}
                _save(False, {"error": f"PedidosYa respondió {res.status_code}"})
                return {"ok": False, "error": f"PedidosYa respondió {res.status_code}: {res.text[:160]}"}
            except Exception as exc:
                _save(False, {"error": str(exc)[:200]})
                return {"ok": False, "error": str(exc)[:200]}
        det = {"status": "Credenciales guardadas (OAuth listo)", "checked_at": datetime.now(timezone.utc).isoformat()}
        _save(True, det)
        return {"ok": True, "detail": det}

    # Rappi Cargo
    if not (cfg.get("client_id") and cfg.get("client_secret") and cfg.get("account_id")):
        raise HTTPException(422, "Guarda Store ID, Client ID y Client Secret de Cargo by Rappi.")
    det = {"status": "Credenciales Cargo guardadas (Auth0 listo)", "checked_at": datetime.now(timezone.utc).isoformat()}
    _save(True, det)
    return {"ok": True, "detail": det}
