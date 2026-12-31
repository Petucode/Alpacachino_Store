"""Cotizador y gestión de envíos por Blue Express Chile (público + admin)."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/shipping/bluex", tags=["shipping"])

# ── Regiones de Chile, comunas principales y zona tarifaria Blue Express ────

REGIONS_DATA: list[dict] = [
    {
        "name": "Arica y Parinacota",
        "zone": "EXTREMA",
        "communes": ["Arica", "Camarones", "General Lagos", "Putre"],
    },
    {
        "name": "Tarapacá",
        "zone": "EXTREMA",
        "communes": ["Iquique", "Alto Hospicio", "Pozo Almonte", "Pica", "Huara"],
    },
    {
        "name": "Antofagasta",
        "zone": "EXTREMA",
        "communes": ["Antofagasta", "Calama", "Mejillones", "Taltal", "Tocopilla", "San Pedro de Atacama"],
    },
    {
        "name": "Atacama",
        "zone": "CENTRO",
        "communes": ["Copiapó", "Caldera", "Vallenar", "Chañaral", "Diego de Almagro", "Tierra Amarilla"],
    },
    {
        "name": "Coquimbo",
        "zone": "CENTRO",
        "communes": ["La Serena", "Coquimbo", "Ovalle", "Illapel", "Vicuña", "Salamanca", "Los Vilos"],
    },
    {
        "name": "Valparaíso",
        "zone": "CENTRO",
        "communes": [
            "Valparaíso", "Viña del Mar", "Concón", "Quilpué", "Villa Alemana",
            "Quillota", "San Antonio", "Los Andes", "San Felipe", "Limache", "La Calera",
        ],
    },
    {
        "name": "Región Metropolitana",
        "zone": "RM",
        "communes": [
            "Santiago", "Las Condes", "Providencia", "Ñuñoa", "Vitacura", "Lo Barnechea",
            "La Reina", "Peñalolén", "Macul", "La Florida", "Puente Alto", "Maipú",
            "Pudahuel", "Estación Central", "San Miguel", "La Cisterna", "El Bosque",
            "San Bernardo", "Independencia", "Recoleta", "Huechuraba", "Quilicura",
            "Renca", "Quinta Normal", "Cerro Navia", "Lo Prado", "Pedro Aguirre Cerda",
            "San Joaquín", "La Granja", "San Ramón", "La Pintana", "Colina", "Lampa",
            "Buin", "Paine", "Melipilla", "Talagante", "Peñaflor",
        ],
    },
    {
        "name": "O'Higgins",
        "zone": "CENTRO",
        "communes": ["Rancagua", "Machalí", "San Fernando", "Rengo", "Santa Cruz", "San Vicente", "Pichilemu"],
    },
    {
        "name": "Maule",
        "zone": "CENTRO",
        "communes": ["Talca", "Curicó", "Linares", "Constitución", "Cauquenes", "Molina", "Parral", "San Javier"],
    },
    {
        "name": "Ñuble",
        "zone": "CENTRO",
        "communes": ["Chillán", "Chillán Viejo", "San Carlos", "Bulnes", "Coihueco", "Quillón"],
    },
    {
        "name": "Biobío",
        "zone": "CENTRO",
        "communes": ["Concepción", "Talcahuano", "San Pedro de la Paz", "Chiguayante", "Coronel", "Los Ángeles", "Hualpén", "Tomé", "Lota"],
    },
    {
        "name": "La Araucanía",
        "zone": "CENTRO",
        "communes": ["Temuco", "Padre Las Casas", "Villarrica", "Pucón", "Angol", "Victoria", "Lautaro"],
    },
    {
        "name": "Los Ríos",
        "zone": "CENTRO",
        "communes": ["Valdivia", "La Unión", "Río Bueno", "Panguipulli", "Paillaco", "Mariquina"],
    },
    {
        "name": "Los Lagos",
        "zone": "CENTRO",
        "communes": ["Puerto Montt", "Puerto Varas", "Osorno", "Castro", "Ancud", "Quellón", "Calbuco", "Frutillar"],
    },
    {
        "name": "Aysén",
        "zone": "EXTREMA",
        "communes": ["Coyhaique", "Puerto Aysén", "Chile Chico", "Cochrane", "Cisnes"],
    },
    {
        "name": "Magallanes",
        "zone": "EXTREMA",
        "communes": ["Punta Arenas", "Puerto Natales", "Porvenir", "Cabo de Hornos"],
    },
]

REGION_ZONE_MAP: dict[str, str] = {r["name"]: r["zone"] for r in REGIONS_DATA}

SIZE_ORDER = ["XS", "S", "M", "L"]

SIZES_META: list[dict] = [
    {
        "code": "XS",
        "label": "Talla XS",
        "max_kg": 0.5,
        "length_cm": 15,
        "width_cm": 12,
        "height_cm": 8,
        "description": "Sobre acolchado o 1 manga delgado (hasta 0,5 kg)",
    },
    {
        "code": "S",
        "label": "Talla S",
        "max_kg": 3.0,
        "length_cm": 30,
        "width_cm": 20,
        "height_cm": 20,
        "description": "Caja pequeña / 2 a 8 mangas aprox. (hasta 3 kg)",
    },
    {
        "code": "M",
        "label": "Talla M",
        "max_kg": 6.0,
        "length_cm": 30,
        "width_cm": 30,
        "height_cm": 25,
        "description": "Caja mediana / lote o colección (hasta 6 kg)",
    },
    {
        "code": "L",
        "label": "Talla L",
        "max_kg": 20.0,
        "length_cm": 70,
        "width_cm": 70,
        "height_cm": 70,
        "description": "Caja grande / lotes pesados (hasta 20 kg, máx. 70 cm)",
    },
]

SIZE_BY_CODE: dict[str, dict] = {s["code"]: s for s in SIZES_META}

# Tarifas referenciales CLP (IVA incl.) para envíos desde RM
BASE_RATES_PUNTO: dict[str, dict[str, int]] = {
    "RM": {"XS": 2600, "S": 3700, "M": 4300, "L": 4900},
    "CENTRO": {"XS": 3800, "S": 5100, "M": 6800, "L": 8700},
    "EXTREMA": {"XS": 4700, "S": 9000, "M": 14000, "L": 16500},
}

HOME_DELIVERY_SURCHARGE = 500

ESTIMATED_DAYS_MAP: dict[str, str] = {
    "RM": "1 a 2 días hábiles",
    "CENTRO": "2 a 4 días hábiles",
    "EXTREMA": "4 a 7 días hábiles",
}

ALLOWED_STATUSES = {
    "cotizado",
    "borrador_bx",
    "pendiente_aprobacion",
    "generado",
    "despachado",
    "entregado",
    "rechazado",
    "cancelado",
}

OFFICIAL_MAP_URL = "https://mapa-pickup.blue.cl/"
OFFICIAL_POINTS_PAGE_URL = "https://www.blue.cl/lockers-puntos/encuentra-tu-punto"
OFFICIAL_PORTAL_URL = "https://app.bluex.cl/"
DEFAULT_ORIGIN_POINT_LABEL = "Punto Blue Express · Av. Apoquindo 7068, Loc K, 7571727 Las Condes, Región Metropolitana"
DEFAULT_ORIGIN_ADDRESS = "Av. Apoquindo 7068, Loc K, 7571727 Las Condes, Región Metropolitana"

_SHIPMENTS_DDL = """
CREATE TABLE IF NOT EXISTS blue_express_shipments (
    id serial PRIMARY KEY,
    code text UNIQUE NOT NULL,
    origin_region text NOT NULL,
    origin_commune text NOT NULL,
    sender_name text,
    sender_rut text,
    sender_phone text,
    sender_email text,
    sender_address text,
    dest_region text NOT NULL,
    dest_commune text NOT NULL,
    delivery_type text NOT NULL DEFAULT 'domicilio',
    pickup_point_name text,
    recipient_name text,
    recipient_rut text,
    recipient_phone text,
    recipient_email text,
    dest_street text,
    dest_number text,
    dest_apartment text,
    dest_reference text,
    size_code text NOT NULL,
    effective_size text NOT NULL,
    weight_kg double precision NOT NULL,
    length_cm double precision NOT NULL,
    width_cm double precision NOT NULL,
    height_cm double precision NOT NULL,
    volumetric_weight_kg double precision NOT NULL,
    service_type text NOT NULL DEFAULT 'estandar',
    content_description text,
    declared_value integer NOT NULL DEFAULT 0,
    order_reference text,
    quoted_price integer NOT NULL,
    coupon_code text,
    discount_amount integer NOT NULL DEFAULT 0,
    estimated_days text,
    tracking_number text,
    status text NOT NULL DEFAULT 'cotizado',
    created_by_admin boolean NOT NULL DEFAULT false,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_bluex_shipments_created ON blue_express_shipments(created_at DESC);
CREATE TABLE IF NOT EXISTS blue_express_coupons (
    id serial PRIMARY KEY,
    code text UNIQUE NOT NULL,
    description text,
    discount_type text NOT NULL DEFAULT 'percent',
    discount_value integer NOT NULL DEFAULT 0,
    max_discount integer,
    min_quote_amount integer NOT NULL DEFAULT 0,
    applies_to text NOT NULL DEFAULT 'all',
    is_active boolean NOT NULL DEFAULT true,
    expires_at timestamptz,
    max_uses integer,
    used_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
"""
_ddl_done = False

_SELECT_SHIPMENT_COLS = """
    id, code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
    dest_region, dest_commune, delivery_type, pickup_point_name,
    recipient_name, recipient_rut, recipient_phone, recipient_email,
    dest_street, dest_number, dest_apartment, dest_reference,
    size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
    service_type, content_description, declared_value, order_reference,
    quoted_price, estimated_days, tracking_number, status, created_by_admin, notes, created_at, updated_at,
    coupon_code, COALESCE(discount_amount, 0),
    COALESCE(bx_draft_status, 'none'), bx_live_price, bx_draft_screenshot_url,
    bx_draft_notes, bx_approved_at, COALESCE(is_test_shipment, false)
"""


def ensure_shipments_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_SHIPMENTS_DDL))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS coupon_code text"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS discount_amount integer NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS bx_draft_status text NOT NULL DEFAULT 'none'"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS bx_live_price integer"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS bx_draft_screenshot_url text"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS bx_draft_notes text"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS bx_approved_at timestamptz"))
    db.execute(text("ALTER TABLE blue_express_shipments ADD COLUMN IF NOT EXISTS is_test_shipment boolean NOT NULL DEFAULT false"))
    db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS blue_express_integration_config (
                id integer PRIMARY KEY DEFAULT 1,
                account_email text DEFAULT 'alpacachino.store@gmail.com',
                sender_name text DEFAULT 'Alpacachino Store',
                sender_rut text,
                sender_phone text,
                sender_region text DEFAULT 'Región Metropolitana',
                sender_commune text DEFAULT 'Las Condes',
                sender_address text,
                portal_url text NOT NULL DEFAULT 'https://app.bluex.cl/',
                session_status text NOT NULL DEFAULT 'disconnected',
                last_login_at timestamptz,
                last_check_at timestamptz,
                last_draft_status text,
                last_draft_message text,
                last_draft_price integer,
                last_draft_screenshot_url text,
                last_draft_json text,
                updated_at timestamptz NOT NULL DEFAULT now()
            )
            """
        )
    )
    db.execute(text("INSERT INTO blue_express_integration_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING"))
    db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS blue_express_points (
                id serial PRIMARY KEY,
                external_id text UNIQUE,
                name text NOT NULL,
                point_type text DEFAULT 'Punto Blue',
                address text NOT NULL,
                commune text NOT NULL,
                region text,
                lat double precision,
                lon double precision,
                schedule text,
                updated_at timestamptz DEFAULT now()
            )
            """
        )
    )
    db.execute(text("ALTER TABLE blue_express_shipments ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE blue_express_coupons ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE blue_express_integration_config ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE blue_express_points ENABLE ROW LEVEL SECURITY"))

    cnt = db.execute(text("SELECT COUNT(*) FROM blue_express_coupons")).scalar() or 0
    if cnt == 0:
        db.execute(
            text(
                """
                INSERT INTO blue_express_coupons (code, description, discount_type, discount_value, max_discount, min_quote_amount, applies_to, is_active)
                VALUES
                    ('BLUEX10', '10% de descuento en envíos Blue Express', 'percent', 10, 3000, 0, 'all', true),
                    ('PUNTOBLUE', '$500 de descuento retirando en Punto Blue / Copec', 'fixed', 500, NULL, 2500, 'punto_blue', true)
                ON CONFLICT (code) DO NOTHING
                """
            )
        )
    db.commit()
    _ddl_done = True


def _validate_coupon(db: Session, raw_code: str | None, subtotal_price: int, delivery_type: str) -> dict:
    code = (raw_code or "").strip().upper()
    if not code:
        return {"code": "", "valid": False, "message": "Ingresa un código de cupón.", "discount_amount": 0}
    ensure_shipments_table(db)
    row = db.execute(
        text(
            "SELECT id, code, description, discount_type, discount_value, max_discount, "
            "       min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count "
            "FROM blue_express_coupons WHERE UPPER(code) = :c LIMIT 1"
        ),
        {"c": code},
    ).first()
    if not row:
        return {"code": code, "valid": False, "message": f"El cupón «{code}» no existe.", "discount_amount": 0}

    cid, ccode, desc, dtype, dval, max_disc, min_amt, applies, active, expires_at, max_uses, used_cnt = row
    if not active:
        return {"code": ccode, "valid": False, "message": f"El cupón «{ccode}» está desactivado.", "discount_amount": 0}
    if expires_at is not None:
        exp_utc = expires_at if expires_at.tzinfo else expires_at.replace(tzinfo=timezone.utc)
        if exp_utc <= datetime.now(timezone.utc):
            return {"code": ccode, "valid": False, "message": f"El cupón «{ccode}» está vencido.", "discount_amount": 0}
    if max_uses is not None and int(used_cnt or 0) >= int(max_uses):
        return {"code": ccode, "valid": False, "message": f"El cupón «{ccode}» alcanzó su límite de usos.", "discount_amount": 0}
    if applies in ("punto_blue", "domicilio") and applies != delivery_type:
        lbl = "Punto Blue / Copec" if applies == "punto_blue" else "Entrega a Domicilio"
        return {"code": ccode, "valid": False, "message": f"El cupón «{ccode}» solo aplica para {lbl}.", "discount_amount": 0}
    if int(min_amt or 0) > subtotal_price:
        return {
            "code": ccode,
            "valid": False,
            "message": f"El cupón «{ccode}» requiere un envío mínimo de ${int(min_amt):,}.".replace(",", "."),
            "discount_amount": 0,
        }

    if dtype == "free_shipping":
        disc = int(subtotal_price)
    elif dtype == "percent":
        disc = int(round(subtotal_price * (max(0, min(100, int(dval or 0))) / 100.0)))
        if max_disc is not None and int(max_disc) > 0:
            disc = min(disc, int(max_disc))
    else:
        disc = max(0, int(dval or 0))
    disc = min(disc, max(0, int(subtotal_price)))

    return {
        "id": int(cid),
        "code": ccode,
        "valid": True,
        "message": f"Cupón «{ccode}» aplicado (-${disc:,}).".replace(",", "."),
        "description": desc,
        "discount_type": dtype,
        "discount_value": int(dval or 0),
        "discount_amount": disc,
    }


def _resolve_zone(origin_region: str, dest_region: str) -> str:
    z_orig = REGION_ZONE_MAP.get(origin_region, "RM")
    z_dest = REGION_ZONE_MAP.get(dest_region, "CENTRO")
    if origin_region == dest_region and z_orig == "RM":
        return "RM"
    if z_dest == "EXTREMA" or z_orig == "EXTREMA":
        return "EXTREMA"
    if z_dest == "RM" and z_orig == "RM":
        return "RM"
    return "CENTRO"


def _compute_quote(
    origin_region: str,
    dest_region: str,
    delivery_type: str,
    service_type: str,
    size_code: str,
    weight_kg: float,
    length_cm: float,
    width_cm: float,
    height_cm: float,
) -> dict:
    size_in = size_code.upper() if size_code.upper() in SIZE_BY_CODE else "S"
    service = "estandar"
    delivery = "punto_blue" if delivery_type == "punto_blue" else "domicilio"

    vol_weight = round((max(length_cm, 1.0) * max(width_cm, 1.0) * max(height_cm, 1.0)) / 4000.0, 2)
    billable_weight = round(max(max(weight_kg, 0.1), vol_weight), 2)

    # Talla mínima requerida por peso tarifable
    auto_size = "L"
    for code in SIZE_ORDER:
        if billable_weight <= SIZE_BY_CODE[code]["max_kg"]:
            auto_size = code
            break

    # La talla efectiva es la mayor entre la seleccionada por el usuario y la exigida por peso/volumen
    eff_idx = max(SIZE_ORDER.index(size_in), SIZE_ORDER.index(auto_size))
    effective_size = SIZE_ORDER[eff_idx]

    # Medidas individuales > 70cm o peso > 20kg -> advertencia (límite estándar Blue Express)
    exceeds_max = max(length_cm, width_cm, height_cm) > 70 or billable_weight > 20.0

    zone = _resolve_zone(origin_region, dest_region)
    punto_price = int(BASE_RATES_PUNTO[zone][effective_size])
    dom_price = int(punto_price + HOME_DELIVERY_SURCHARGE)
    selected_price = punto_price if delivery == "punto_blue" else dom_price

    return {
        "zone": zone,
        "selected_size": size_in,
        "effective_size": effective_size,
        "size_upgraded": effective_size != size_in,
        "exceeds_max_dimensions": exceeds_max,
        "weight_kg": round(weight_kg, 2),
        "volumetric_weight_kg": vol_weight,
        "billable_weight_kg": billable_weight,
        "service_type": service,
        "delivery_type": delivery,
        "price_punto_blue": punto_price,
        "price_domicilio": dom_price,
        "quoted_price": selected_price,
        "estimated_days": ESTIMATED_DAYS_MAP[zone],
        "reference_note": "Tarifa referencial Blue Express con IVA incluido (solo servicio estándar real: Punto Blue / Copec / Locker o Domicilio). El valor exacto se confirma en app.bluex.cl antes de pagar.",
    }


# ── Schemas ──────────────────────────────────────────────────────────────────

class BlueXQuoteIn(BaseModel):
    origin_region: str = "Región Metropolitana"
    origin_commune: str = "Las Condes"
    dest_region: str = Field(min_length=1, max_length=80)
    dest_commune: str = Field(min_length=1, max_length=80)
    delivery_type: str = Field(default="domicilio")  # domicilio | punto_blue
    service_type: str = Field(default="estandar")    # estandar | priority
    size_code: str = Field(default="S")              # XS | S | M | L
    weight_kg: float = Field(default=0.8, ge=0.05, le=50)
    length_cm: float = Field(default=25, ge=1, le=200)
    width_cm: float = Field(default=20, ge=1, le=200)
    height_cm: float = Field(default=8, ge=1, le=200)
    coupon_code: Optional[str] = Field(default=None, max_length=40)


class BlueXCouponIn(BaseModel):
    code: str = Field(min_length=2, max_length=40)
    description: Optional[str] = Field(default=None, max_length=200)
    discount_type: str = Field(default="percent")  # percent | fixed | free_shipping
    discount_value: int = Field(default=0, ge=0, le=500000)
    max_discount: Optional[int] = Field(default=None, ge=0, le=500000)
    min_quote_amount: int = Field(default=0, ge=0, le=500000)
    applies_to: str = Field(default="all")         # all | punto_blue | domicilio
    is_active: bool = True
    expires_at: Optional[str] = None
    max_uses: Optional[int] = Field(default=None, ge=1, le=100000)


class BlueXCouponPatch(BaseModel):
    description: Optional[str] = Field(default=None, max_length=200)
    discount_type: Optional[str] = None
    discount_value: Optional[int] = Field(default=None, ge=0, le=500000)
    max_discount: Optional[int] = Field(default=None, ge=0, le=500000)
    min_quote_amount: Optional[int] = Field(default=None, ge=0, le=500000)
    applies_to: Optional[str] = None
    is_active: Optional[bool] = None
    expires_at: Optional[str] = None
    max_uses: Optional[int] = Field(default=None, ge=1, le=100000)


class BlueXShipmentCreate(BlueXQuoteIn):
    sender_name: Optional[str] = Field(default="Alpacachino Store", max_length=120)
    sender_rut: Optional[str] = Field(default=None, max_length=30)
    sender_phone: Optional[str] = Field(default=None, max_length=40)
    sender_email: Optional[str] = Field(default=None, max_length=120)
    sender_address: Optional[str] = Field(default=DEFAULT_ORIGIN_POINT_LABEL, max_length=200)
    pickup_point_name: Optional[str] = Field(default=None, max_length=160)
    recipient_name: Optional[str] = Field(default=None, max_length=120)
    recipient_rut: Optional[str] = Field(default=None, max_length=30)
    recipient_phone: Optional[str] = Field(default=None, max_length=40)
    recipient_email: Optional[str] = Field(default=None, max_length=120)
    dest_street: Optional[str] = Field(default=None, max_length=160)
    dest_number: Optional[str] = Field(default=None, max_length=40)
    dest_apartment: Optional[str] = Field(default=None, max_length=60)
    dest_reference: Optional[str] = Field(default=None, max_length=200)
    content_description: Optional[str] = Field(default="Mangas / Cómics", max_length=200)
    declared_value: int = Field(default=0, ge=0, le=5000000)
    order_reference: Optional[str] = Field(default=None, max_length=80)
    tracking_number: Optional[str] = Field(default=None, max_length=80)
    notes: Optional[str] = Field(default=None, max_length=500)


class BlueXShipmentPatch(BaseModel):
    status: Optional[str] = None
    tracking_number: Optional[str] = Field(default=None, max_length=80)
    quoted_price: Optional[int] = Field(default=None, ge=0, le=1000000)
    notes: Optional[str] = Field(default=None, max_length=500)


def _row_to_dict(r) -> dict:
    return {
        "id": int(r[0]),
        "code": r[1],
        "origin_region": r[2],
        "origin_commune": r[3],
        "sender_name": r[4],
        "sender_rut": r[5],
        "sender_phone": r[6],
        "sender_email": r[7],
        "sender_address": r[8],
        "dest_region": r[9],
        "dest_commune": r[10],
        "delivery_type": r[11],
        "pickup_point_name": r[12],
        "recipient_name": r[13],
        "recipient_rut": r[14],
        "recipient_phone": r[15],
        "recipient_email": r[16],
        "dest_street": r[17],
        "dest_number": r[18],
        "dest_apartment": r[19],
        "dest_reference": r[20],
        "size_code": r[21],
        "effective_size": r[22],
        "weight_kg": float(r[23] or 0),
        "length_cm": float(r[24] or 0),
        "width_cm": float(r[25] or 0),
        "height_cm": float(r[26] or 0),
        "volumetric_weight_kg": float(r[27] or 0),
        "service_type": r[28],
        "content_description": r[29],
        "declared_value": int(r[30] or 0),
        "order_reference": r[31],
        "quoted_price": int(r[32] or 0),
        "estimated_days": r[33],
        "tracking_number": r[34],
        "status": r[35],
        "created_by_admin": bool(r[36]),
        "notes": r[37],
        "created_at": r[38].isoformat() if r[38] else None,
        "updated_at": r[39].isoformat() if r[39] else None,
        "coupon_code": r[40] if len(r) > 40 else None,
        "discount_amount": int(r[41] or 0) if len(r) > 41 else 0,
        "bx_draft_status": r[42] if len(r) > 42 and r[42] else "none",
        "bx_live_price": int(r[43]) if len(r) > 43 and r[43] is not None else None,
        "bx_draft_screenshot_url": r[44] if len(r) > 44 else None,
        "bx_draft_notes": r[45] if len(r) > 45 else None,
        "bx_approved_at": r[46].isoformat() if len(r) > 46 and r[46] else None,
        "is_test_shipment": bool(r[47]) if len(r) > 47 else False,
    }


def _coupon_row_to_dict(r) -> dict:
    return {
        "id": int(r[0]),
        "code": r[1],
        "description": r[2],
        "discount_type": r[3],
        "discount_value": int(r[4] or 0),
        "max_discount": int(r[5]) if r[5] is not None else None,
        "min_quote_amount": int(r[6] or 0),
        "applies_to": r[7] or "all",
        "is_active": bool(r[8]),
        "expires_at": r[9].isoformat() if r[9] else None,
        "max_uses": int(r[10]) if r[10] is not None else None,
        "used_count": int(r[11] or 0),
        "created_at": r[12].isoformat() if r[12] else None,
    }


def _insert_shipment(db: Session, payload: BlueXShipmentCreate, *, is_admin: bool) -> dict:
    ensure_shipments_table(db)
    q = _compute_quote(
        payload.origin_region,
        payload.dest_region,
        payload.delivery_type,
        payload.service_type,
        payload.size_code,
        payload.weight_kg,
        payload.length_cm,
        payload.width_cm,
        payload.height_cm,
    )
    subtotal_price = q["quoted_price"]
    discount_amount = 0
    applied_coupon_code: str | None = None
    coupon_info = None
    if payload.coupon_code and payload.coupon_code.strip():
        coupon_info = _validate_coupon(db, payload.coupon_code, subtotal_price, q["delivery_type"])
        if coupon_info.get("valid"):
            discount_amount = int(coupon_info.get("discount_amount") or 0)
            applied_coupon_code = coupon_info.get("code")
    final_price = max(0, subtotal_price - discount_amount)
    q["subtotal_price"] = subtotal_price
    q["discount_amount"] = discount_amount
    q["quoted_price"] = final_price
    q["coupon"] = coupon_info

    code = f"BX-{uuid.uuid4().hex[:6].upper()}"
    status = "generado" if is_admin else "cotizado"
    row = db.execute(
        text(
            f"""
            INSERT INTO blue_express_shipments (
                code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                dest_region, dest_commune, delivery_type, pickup_point_name,
                recipient_name, recipient_rut, recipient_phone, recipient_email,
                dest_street, dest_number, dest_apartment, dest_reference,
                size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                service_type, content_description, declared_value, order_reference,
                quoted_price, coupon_code, discount_amount, estimated_days, tracking_number, status, created_by_admin, notes
            )
            VALUES (
                :code, :o_reg, :o_com, :s_name, :s_rut, :s_phone, :s_email, :s_addr,
                :d_reg, :d_com, :del_type, :pickup,
                :r_name, :r_rut, :r_phone, :r_email,
                :street, :num, :apt, :ref,
                :sz, :eff_sz, :wt, :l, :w, :h, :vol_wt,
                :svc, :content, :decl_val, :ord_ref,
                :q_price, :c_code, :d_amt, :est_days, :trk, :st, :by_admin, :notes
            )
            RETURNING {_SELECT_SHIPMENT_COLS}
            """
        ),
        {
            "code": code,
            "o_reg": payload.origin_region.strip() if is_admin else "Región Metropolitana",
            "o_com": payload.origin_commune.strip() if is_admin else "Las Condes",
            "s_name": (payload.sender_name or "").strip() or None,
            "s_rut": (payload.sender_rut or "").strip() or None,
            "s_phone": (payload.sender_phone or "").strip() or None,
            "s_email": (payload.sender_email or "").strip() or None,
            "s_addr": (payload.sender_address or "").strip() or DEFAULT_ORIGIN_POINT_LABEL,
            "d_reg": payload.dest_region.strip(),
            "d_com": payload.dest_commune.strip(),
            "del_type": q["delivery_type"],
            "pickup": (payload.pickup_point_name or "").strip() or None,
            "r_name": (payload.recipient_name or "").strip() or None,
            "r_rut": (payload.recipient_rut or "").strip() or None,
            "r_phone": (payload.recipient_phone or "").strip() or None,
            "r_email": (payload.recipient_email or "").strip() or None,
            "street": (payload.dest_street or "").strip() or None,
            "num": (payload.dest_number or "").strip() or None,
            "apt": (payload.dest_apartment or "").strip() or None,
            "ref": (payload.dest_reference or "").strip() or None,
            "sz": q["selected_size"],
            "eff_sz": q["effective_size"],
            "wt": q["weight_kg"],
            "l": payload.length_cm,
            "w": payload.width_cm,
            "h": payload.height_cm,
            "vol_wt": q["volumetric_weight_kg"],
            "svc": q["service_type"],
            "content": (payload.content_description or "Mangas / Cómics").strip(),
            "decl_val": int(payload.declared_value or 0),
            "ord_ref": (payload.order_reference or "").strip() or None,
            "q_price": final_price,
            "c_code": applied_coupon_code,
            "d_amt": discount_amount,
            "est_days": q["estimated_days"],
            "trk": (payload.tracking_number or "").strip() or None,
            "st": status,
            "by_admin": is_admin,
            "notes": (payload.notes or "").strip() or None,
        },
    ).first()
    if applied_coupon_code:
        db.execute(
            text("UPDATE blue_express_coupons SET used_count = used_count + 1 WHERE UPPER(code) = :c"),
            {"c": applied_coupon_code},
        )
    db.commit()
    sh_dict = _row_to_dict(row)

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event("shipment.quoted", {"shipment": sh_dict, "is_admin": is_admin})
    except Exception:
        pass

    return {"shipment": sh_dict, "quote": q}


# ── Endpoints públicos ───────────────────────────────────────────────────────

@router.get("/meta")
def bluex_meta():
    return {
        "regions": REGIONS_DATA,
        "sizes": SIZES_META,
        "rates_punto_blue": BASE_RATES_PUNTO,
        "home_delivery_surcharge": HOME_DELIVERY_SURCHARGE,
        "estimated_days": ESTIMATED_DAYS_MAP,
        "default_origin": {
            "region": "Región Metropolitana",
            "commune": "Las Condes",
            "point_label": DEFAULT_ORIGIN_POINT_LABEL,
            "address": DEFAULT_ORIGIN_ADDRESS,
        },
        "official_map_url": OFFICIAL_MAP_URL,
        "official_points_page_url": OFFICIAL_POINTS_PAGE_URL,
        "official_portal_url": OFFICIAL_PORTAL_URL,
    }


@router.get("/points")
def bluex_nearby_points(
    commune: str = Query(..., min_length=2, max_length=80),
    region: str = Query("Región Metropolitana", max_length=80),
    q: Optional[str] = Query(None, max_length=120),
    db: Session = Depends(get_db),
):
    """Lista Puntos Blue Express / Copec / Lockers desde cache real en BD o búsqueda OpenStreetMap."""
    ensure_shipments_table(db)
    q_clean = (q or "").strip()
    com_clean = commune.strip()
    map_query = f"Punto Blue Express Copec {q_clean + ' ' if q_clean else ''}{com_clean}, {region}, Chile"

    # 1) Cache local real (blue_express_points)
    try:
        if q_clean:
            cached = db.execute(
                text(
                    "SELECT name, point_type, address, COALESCE(lat, 0), COALESCE(lon, 0), schedule "
                    "FROM blue_express_points "
                    "WHERE LOWER(commune) = LOWER(:c) AND (name ILIKE :q OR address ILIKE :q) "
                    "ORDER BY name ASC LIMIT 12"
                ),
                {"c": com_clean, "q": f"%{q_clean}%"},
            ).all()
        else:
            cached = db.execute(
                text(
                    "SELECT name, point_type, address, COALESCE(lat, 0), COALESCE(lon, 0), schedule "
                    "FROM blue_express_points "
                    "WHERE LOWER(commune) = LOWER(:c) ORDER BY name ASC LIMIT 12"
                ),
                {"c": com_clean},
            ).all()
        if cached:
            return {
                "source": "blue_express_cache",
                "items": [
                    {
                        "name": str(r[0]),
                        "point_type": str(r[1] or "Punto Blue"),
                        "address": str(r[2]),
                        "lat": float(r[3] or 0),
                        "lon": float(r[4] or 0),
                        "schedule": r[5] or None,
                    }
                    for r in cached
                ],
                "map_query": map_query,
                "official_map_url": OFFICIAL_MAP_URL,
                "official_points_page_url": OFFICIAL_POINTS_PAGE_URL,
            }
    except Exception:
        pass

    # 2) Fallback Nominatim (Punto Blue Express + Copec) deduplicado
    queries = [
        f"Punto Blue Express {q_clean} {com_clean}, {region}, Chile" if q_clean else f"Punto Blue Express {com_clean}, {region}, Chile",
        f"Copec {q_clean} {com_clean}, {region}, Chile" if q_clean else f"Copec {com_clean}, {region}, Chile",
    ]
    items: list[dict] = []
    seen_keys: set[str] = set()
    for term in queries:
        try:
            r = httpx.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": term, "format": "jsonv2", "limit": 6, "countrycodes": "cl"},
                headers={"User-Agent": "AlpacachinoStore/1.0 (https://alpacachino-store.vercel.app)"},
                timeout=6.0,
            )
            if r.status_code != 200:
                continue
            for it in r.json()[:6]:
                disp = str(it.get("display_name") or "")
                parts = [p.strip() for p in disp.split(",") if p.strip()]
                name = str(it.get("name") or "").strip() or (parts[0] if parts else f"Punto Blue {com_clean}")
                addr = ", ".join(parts[:3]) if parts else disp
                key = f"{name.lower()}|{addr.lower()[:35]}"
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                items.append(
                    {
                        "name": name,
                        "point_type": "Copec / Punto Blue" if "copec" in (name + " " + addr).lower() else "Punto Blue",
                        "address": addr,
                        "lat": float(it.get("lat") or 0),
                        "lon": float(it.get("lon") or 0),
                        "schedule": None,
                    }
                )
        except Exception:
            continue
        if len(items) >= 8:
            break
    return {
        "source": "openstreetmap",
        "items": items[:8],
        "map_query": map_query,
        "official_map_url": OFFICIAL_MAP_URL,
        "official_points_page_url": OFFICIAL_POINTS_PAGE_URL,
    }


@router.post("/quote")
def bluex_quote(payload: BlueXQuoteIn, db: Session = Depends(get_db)):
    q = _compute_quote(
        payload.origin_region,
        payload.dest_region,
        payload.delivery_type,
        payload.service_type,
        payload.size_code,
        payload.weight_kg,
        payload.length_cm,
        payload.width_cm,
        payload.height_cm,
    )
    subtotal_price = q["quoted_price"]
    discount_amount = 0
    coupon_info = None
    if payload.coupon_code and payload.coupon_code.strip():
        coupon_info = _validate_coupon(db, payload.coupon_code, subtotal_price, q["delivery_type"])
        if coupon_info.get("valid"):
            discount_amount = int(coupon_info.get("discount_amount") or 0)
    q["subtotal_price"] = subtotal_price
    q["discount_amount"] = discount_amount
    q["quoted_price"] = max(0, subtotal_price - discount_amount)
    q["coupon"] = coupon_info
    return q


@router.post("/shipments", status_code=201)
def create_public_shipment_quote(payload: BlueXShipmentCreate, db: Session = Depends(get_db)):
    return _insert_shipment(db, payload, is_admin=False)


# ── Endpoints admin ──────────────────────────────────────────────────────────

@router.post("/admin/shipments", status_code=201)
def create_admin_shipment(
    payload: BlueXShipmentCreate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    return _insert_shipment(db, payload, is_admin=True)


@router.get("/admin/shipments")
def list_admin_shipments(
    status: Optional[str] = Query(None),
    q: Optional[str] = Query(None, max_length=80),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_shipments_table(db)
    clauses = ["1=1"]
    params: dict = {"lim": limit}
    if status and status in ALLOWED_STATUSES:
        clauses.append("status = :st")
        params["st"] = status
    if q and q.strip():
        clauses.append(
            "(code ILIKE :q OR COALESCE(recipient_name,'') ILIKE :q OR COALESCE(dest_commune,'') ILIKE :q "
            "OR COALESCE(order_reference,'') ILIKE :q OR COALESCE(tracking_number,'') ILIKE :q)"
        )
        params["q"] = f"%{q.strip()}%"
    where_sql = " AND ".join(clauses)
    rows = db.execute(
        text(
            f"""
            SELECT {_SELECT_SHIPMENT_COLS}
            FROM blue_express_shipments
            WHERE {where_sql}
            ORDER BY created_at DESC
            LIMIT :lim
            """
        ),
        params,
    ).all()
    items = [_row_to_dict(r) for r in rows]
    return {"items": items, "total": len(items)}


@router.patch("/admin/shipments/{shipment_id}")
def update_admin_shipment(
    shipment_id: int,
    payload: BlueXShipmentPatch,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_shipments_table(db)
    sets = ["updated_at = now()"]
    params: dict = {"id": shipment_id}
    if payload.status is not None:
        if payload.status not in ALLOWED_STATUSES:
            raise HTTPException(422, "Estado inválido.")
        sets.append("status = :st")
        params["st"] = payload.status
    if payload.tracking_number is not None:
        sets.append("tracking_number = :trk")
        params["trk"] = payload.tracking_number.strip() or None
    if payload.quoted_price is not None:
        sets.append("quoted_price = :qp")
        params["qp"] = int(payload.quoted_price)
    if payload.notes is not None:
        sets.append("notes = :notes")
        params["notes"] = payload.notes.strip() or None

    row = db.execute(
        text(
            f"""
            UPDATE blue_express_shipments
            SET {", ".join(sets)}
            WHERE id = :id
            RETURNING {_SELECT_SHIPMENT_COLS}
            """
        ),
        params,
    ).first()
    if not row:
        raise HTTPException(404, "Envío no encontrado.")
    db.commit()
    return _row_to_dict(row)


@router.delete("/admin/shipments/{shipment_id}", status_code=204)
def delete_admin_shipment(
    shipment_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_shipments_table(db)
    res = db.execute(text("DELETE FROM blue_express_shipments WHERE id = :id"), {"id": shipment_id})
    if res.rowcount == 0:
        raise HTTPException(404, "Envío no encontrado.")
    db.commit()


# ── Cupones de descuento Blue Express (Admin) ────────────────────────────────

@router.get("/admin/coupons")
def list_bluex_coupons(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_shipments_table(db)
    rows = db.execute(
        text(
            "SELECT id, code, description, discount_type, discount_value, max_discount, "
            "       min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count, created_at "
            "FROM blue_express_coupons ORDER BY created_at DESC, id DESC"
        )
    ).all()
    return {"items": [_coupon_row_to_dict(r) for r in rows]}


@router.post("/admin/coupons", status_code=201)
def create_bluex_coupon(payload: BlueXCouponIn, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_shipments_table(db)
    code = payload.code.strip().upper()
    if payload.discount_type not in ("percent", "fixed", "free_shipping"):
        raise HTTPException(422, "Tipo de descuento inválido.")
    if payload.applies_to not in ("all", "punto_blue", "domicilio"):
        raise HTTPException(422, "Modalidad inválida.")
    exists = db.execute(text("SELECT 1 FROM blue_express_coupons WHERE UPPER(code) = :c"), {"c": code}).first()
    if exists:
        raise HTTPException(409, f"Ya existe un cupón con código «{code}».")
    exp_val = payload.expires_at.strip() if (payload.expires_at and payload.expires_at.strip()) else None
    row = db.execute(
        text(
            """
            INSERT INTO blue_express_coupons (
                code, description, discount_type, discount_value, max_discount,
                min_quote_amount, applies_to, is_active, expires_at, max_uses
            )
            VALUES (:code, :desc, :dt, :dv, :md, :ma, :ap, :ac, :exp::timestamptz, :mu)
            RETURNING id, code, description, discount_type, discount_value, max_discount,
                      min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count, created_at
            """
        ),
        {
            "code": code,
            "desc": (payload.description or "").strip() or None,
            "dt": payload.discount_type,
            "dv": int(payload.discount_value or 0),
            "md": payload.max_discount,
            "ma": int(payload.min_quote_amount or 0),
            "ap": payload.applies_to,
            "ac": bool(payload.is_active),
            "exp": exp_val,
            "mu": payload.max_uses,
        },
    ).first()
    db.commit()
    return _coupon_row_to_dict(row)


@router.patch("/admin/coupons/{coupon_id}")
def update_bluex_coupon(coupon_id: int, payload: BlueXCouponPatch, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_shipments_table(db)
    sets = []
    params: dict = {"id": coupon_id}
    if payload.description is not None:
        sets.append("description = :desc")
        params["desc"] = payload.description.strip() or None
    if payload.discount_type is not None:
        if payload.discount_type not in ("percent", "fixed", "free_shipping"):
            raise HTTPException(422, "Tipo de descuento inválido.")
        sets.append("discount_type = :dt")
        params["dt"] = payload.discount_type
    if payload.discount_value is not None:
        sets.append("discount_value = :dv")
        params["dv"] = int(payload.discount_value)
    if payload.max_discount is not None:
        sets.append("max_discount = :md")
        params["md"] = int(payload.max_discount)
    if payload.min_quote_amount is not None:
        sets.append("min_quote_amount = :ma")
        params["ma"] = int(payload.min_quote_amount)
    if payload.applies_to is not None:
        if payload.applies_to not in ("all", "punto_blue", "domicilio"):
            raise HTTPException(422, "Modalidad inválida.")
        sets.append("applies_to = :ap")
        params["ap"] = payload.applies_to
    if payload.is_active is not None:
        sets.append("is_active = :ac")
        params["ac"] = bool(payload.is_active)
    if payload.expires_at is not None:
        sets.append("expires_at = :exp::timestamptz")
        params["exp"] = payload.expires_at.strip() or None
    if payload.max_uses is not None:
        sets.append("max_uses = :mu")
        params["mu"] = int(payload.max_uses)
    if not sets:
        raise HTTPException(422, "Sin cambios.")

    row = db.execute(
        text(
            f"""
            UPDATE blue_express_coupons SET {", ".join(sets)} WHERE id = :id
            RETURNING id, code, description, discount_type, discount_value, max_discount,
                      min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count, created_at
            """
        ),
        params,
    ).first()
    if not row:
        raise HTTPException(404, "Cupón no encontrado.")
    db.commit()
    return _coupon_row_to_dict(row)


@router.delete("/admin/coupons/{coupon_id}", status_code=204)
def delete_bluex_coupon(coupon_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_shipments_table(db)
    res = db.execute(text("DELETE FROM blue_express_coupons WHERE id = :id"), {"id": coupon_id})
    if res.rowcount == 0:
        raise HTTPException(404, "Cupón no encontrado.")
    db.commit()


# ── Integración Blue Express (Cuenta + Selenium sin pagar + Aprobación) ──────

class BlueXIntegrationConfigIn(BaseModel):
    account_email: Optional[str] = Field(default="alpacachino.store@gmail.com", max_length=160)
    sender_name: Optional[str] = Field(default="Alpacachino Store", max_length=120)
    sender_rut: Optional[str] = Field(default=None, max_length=30)
    sender_phone: Optional[str] = Field(default=None, max_length=40)
    sender_region: Optional[str] = Field(default="Región Metropolitana", max_length=80)
    sender_commune: Optional[str] = Field(default="Las Condes", max_length=80)
    sender_address: Optional[str] = Field(default=DEFAULT_ORIGIN_POINT_LABEL, max_length=200)


class BlueXApproveDraftIn(BaseModel):
    tracking_number: Optional[str] = Field(default=None, max_length=80)
    open_portal: bool = True


class BlueXRejectDraftIn(BaseModel):
    reason: Optional[str] = Field(default=None, max_length=300)


def _get_integration_config_row(db: Session) -> dict:
    ensure_shipments_table(db)
    row = db.execute(
        text(
            "SELECT account_email, sender_name, sender_rut, sender_phone, sender_region, "
            "       sender_commune, sender_address, portal_url, session_status, "
            "       last_login_at, last_check_at, last_draft_status, last_draft_message, "
            "       last_draft_price, last_draft_screenshot_url, updated_at "
            "FROM blue_express_integration_config WHERE id = 1"
        )
    ).first()
    if not row:
        return {
            "account_email": "alpacachino.store@gmail.com",
            "sender_name": "Alpacachino Store",
            "sender_rut": None,
            "sender_phone": None,
            "sender_region": "Región Metropolitana",
            "sender_commune": "Las Condes",
            "sender_address": None,
            "portal_url": OFFICIAL_PORTAL_URL,
            "session_status": "disconnected",
            "last_login_at": None,
            "last_check_at": None,
            "last_draft_status": None,
            "last_draft_message": None,
            "last_draft_price": None,
            "last_draft_screenshot_url": None,
            "updated_at": None,
        }
    return {
        "account_email": row[0],
        "sender_name": row[1],
        "sender_rut": row[2],
        "sender_phone": row[3],
        "sender_region": row[4],
        "sender_commune": row[5] or "Las Condes",
        "sender_address": row[6] or DEFAULT_ORIGIN_POINT_LABEL,
        "portal_url": row[7] or OFFICIAL_PORTAL_URL,
        "session_status": row[8] or "disconnected",
        "last_login_at": row[9].isoformat() if row[9] else None,
        "last_check_at": row[10].isoformat() if row[10] else None,
        "last_draft_status": row[11],
        "last_draft_message": row[12],
        "last_draft_price": int(row[13]) if row[13] is not None else None,
        "last_draft_screenshot_url": row[14],
        "updated_at": row[15].isoformat() if row[15] else None,
    }


def _is_pc_bridge_online(db: Session) -> bool:
    try:
        hb = db.execute(text("SELECT heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")).scalar()
        if not hb:
            return False
        hb_utc = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - hb_utc).total_seconds() < 20.0
    except Exception:
        return False


@router.get("/admin/integration/status")
def bluex_integration_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _get_integration_config_row(db)
    counts = db.execute(
        text(
            "SELECT COUNT(*)::int, "
            "       COUNT(*) FILTER (WHERE bx_draft_status = 'draft_ready' OR status = 'pendiente_aprobacion')::int, "
            "       COUNT(*) FILTER (WHERE is_test_shipment = true)::int "
            "FROM blue_express_shipments"
        )
    ).first()
    points_cnt = db.execute(text("SELECT COUNT(*)::int FROM blue_express_points")).scalar() or 0
    return {
        "config": cfg,
        "pc_online": _is_pc_bridge_online(db),
        "total_shipments": int(counts[0] or 0) if counts else 0,
        "pending_approval": int(counts[1] or 0) if counts else 0,
        "test_shipments": int(counts[2] or 0) if counts else 0,
        "cached_points": int(points_cnt),
        "official_map_url": OFFICIAL_MAP_URL,
        "official_points_page_url": OFFICIAL_POINTS_PAGE_URL,
        "official_portal_url": OFFICIAL_PORTAL_URL,
    }


@router.put("/admin/integration/config")
def bluex_integration_update_config(
    payload: BlueXIntegrationConfigIn,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_shipments_table(db)
    db.execute(
        text(
            """
            UPDATE blue_express_integration_config SET
                account_email = :email,
                sender_name = :sname,
                sender_rut = :srut,
                sender_phone = :sphone,
                sender_region = :sreg,
                sender_commune = :scom,
                sender_address = :saddr,
                updated_at = now()
            WHERE id = 1
            """
        ),
        {
            "email": (payload.account_email or "").strip() or None,
            "sname": (payload.sender_name or "Alpacachino Store").strip(),
            "srut": (payload.sender_rut or "").strip() or None,
            "sphone": (payload.sender_phone or "").strip() or None,
            "sreg": (payload.sender_region or "Región Metropolitana").strip(),
            "scom": (payload.sender_commune or "Las Condes").strip(),
            "saddr": (payload.sender_address or "").strip() or DEFAULT_ORIGIN_POINT_LABEL,
        },
    )
    db.commit()
    return {"ok": True, "config": _get_integration_config_row(db)}


@router.post("/admin/integration/open-login")
def bluex_integration_open_login(db: Session = Depends(get_db), _=Depends(require_admin)):
    from app.api.routes.admin import _enqueue_bridge_command

    cfg = _get_integration_config_row(db)
    pc_online = _enqueue_bridge_command(
        db,
        "BX_OPEN_LOGIN",
        {"email": cfg.get("account_email"), "portal_url": OFFICIAL_PORTAL_URL},
    )
    db.commit()
    return {"ok": True, "pc_online": pc_online, "queued_command": "BX_OPEN_LOGIN"}


@router.post("/admin/integration/check-session")
def bluex_integration_check_session(db: Session = Depends(get_db), _=Depends(require_admin)):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_shipments_table(db)
    pc_online = _enqueue_bridge_command(db, "BX_CHECK_SESSION", {"portal_url": OFFICIAL_PORTAL_URL})
    db.commit()
    return {"ok": True, "pc_online": pc_online, "queued_command": "BX_CHECK_SESSION"}


@router.post("/admin/integration/test-draft", status_code=201)
def bluex_integration_test_draft(
    payload: Optional[BlueXShipmentCreate] = None,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Crea un envío de PRUEBA (sin pagar) y encola BX_DRAFT_SHIPMENT para revisión humana."""
    from app.api.routes.admin import _enqueue_bridge_command

    cfg = _get_integration_config_row(db)
    if payload is None:
        payload = BlueXShipmentCreate(
            origin_region=cfg.get("sender_region") or "Región Metropolitana",
            origin_commune=cfg.get("sender_commune") or "Las Condes",
            sender_name=cfg.get("sender_name") or "Alpacachino Store",
            sender_rut=cfg.get("sender_rut"),
            sender_phone=cfg.get("sender_phone"),
            sender_email=cfg.get("account_email"),
            sender_address=cfg.get("sender_address") or DEFAULT_ORIGIN_POINT_LABEL,
            dest_region="Región Metropolitana",
            dest_commune="Santiago",
            delivery_type="punto_blue",
            pickup_point_name="Copec / Punto Blue Santiago Centro",
            recipient_name="PRUEBA ALPACACHINO (NO PAGAR)",
            recipient_rut="11.111.111-1",
            recipient_phone=cfg.get("sender_phone") or "+56 9 0000 0000",
            recipient_email=cfg.get("account_email") or "alpacachino.store@gmail.com",
            size_code="S",
            weight_kg=0.8,
            length_cm=25,
            width_cm=20,
            height_cm=8,
            content_description="Mangas de prueba (simulación sin pago)",
            declared_value=15000,
            notes="Envío de prueba automático — NO pagar ni generar ticket hasta aprobación manual.",
        )

    res = _insert_shipment(db, payload, is_admin=True)
    sh = res["shipment"]
    db.execute(
        text(
            "UPDATE blue_express_shipments SET "
            "  status = 'borrador_bx', bx_draft_status = 'queued', is_test_shipment = true, "
            "  bx_draft_notes = 'En cola del PC para preparar borrador en app.bluex.cl (SIN pagar).' "
            "WHERE id = :id"
        ),
        {"id": sh["id"]},
    )
    pc_online = _enqueue_bridge_command(
        db,
        "BX_DRAFT_SHIPMENT",
        {**sh, "shipment_id": sh["id"], "dry_run": True, "never_pay": True},
    )
    db.commit()
    row = db.execute(
        text(f"SELECT {_SELECT_SHIPMENT_COLS} FROM blue_express_shipments WHERE id = :id"),
        {"id": sh["id"]},
    ).first()
    return {"ok": True, "pc_online": pc_online, "shipment": _row_to_dict(row)}


@router.post("/admin/shipments/{shipment_id}/prepare-draft")
def bluex_prepare_shipment_draft(
    shipment_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Encola Selenium para llenar un envío en app.bluex.cl y detenerse ANTES de pagar."""
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_shipments_table(db)
    row = db.execute(
        text(f"SELECT {_SELECT_SHIPMENT_COLS} FROM blue_express_shipments WHERE id = :id"),
        {"id": shipment_id},
    ).first()
    if not row:
        raise HTTPException(404, "Envío no encontrado.")
    sh = _row_to_dict(row)
    db.execute(
        text(
            "UPDATE blue_express_shipments SET "
            "  status = 'borrador_bx', bx_draft_status = 'queued', "
            "  bx_draft_notes = 'Preparando borrador en app.bluex.cl (SIN pagar)...', updated_at = now() "
            "WHERE id = :id"
        ),
        {"id": shipment_id},
    )
    pc_online = _enqueue_bridge_command(
        db,
        "BX_DRAFT_SHIPMENT",
        {**sh, "shipment_id": sh["id"], "dry_run": True, "never_pay": True},
    )
    db.commit()
    return {"ok": True, "pc_online": pc_online, "queued_command": "BX_DRAFT_SHIPMENT"}


@router.post("/admin/shipments/{shipment_id}/approve-draft")
def bluex_approve_shipment_draft(
    shipment_id: int,
    payload: Optional[BlueXApproveDraftIn] = None,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Aprobación humana explícita del borrador antes de pagar o generar el ticket/OT real."""
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_shipments_table(db)
    trk = (payload.tracking_number or "").strip() if payload else ""
    open_portal = True if payload is None else bool(payload.open_portal)
    row = db.execute(
        text(
            f"""
            UPDATE blue_express_shipments SET
                status = 'generado',
                bx_draft_status = 'approved',
                bx_approved_at = now(),
                tracking_number = COALESCE(NULLIF(:trk, ''), tracking_number),
                bx_draft_notes = 'Aprobado manualmente por el administrador.',
                updated_at = now()
            WHERE id = :id
            RETURNING {_SELECT_SHIPMENT_COLS}
            """
        ),
        {"id": shipment_id, "trk": trk},
    ).first()
    if not row:
        raise HTTPException(404, "Envío no encontrado.")
    sh = _row_to_dict(row)
    pc_online = False
    if open_portal:
        pc_online = _enqueue_bridge_command(
            db,
            "BX_FINALIZE_APPROVED",
            {"shipment_id": sh["id"], "code": sh["code"], "portal_url": OFFICIAL_PORTAL_URL},
        )
    db.commit()
    return {"ok": True, "pc_online": pc_online, "shipment": sh}


@router.post("/admin/shipments/{shipment_id}/reject-draft")
def bluex_reject_shipment_draft(
    shipment_id: int,
    payload: Optional[BlueXRejectDraftIn] = None,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Rechaza un borrador Blue Express (nunca se paga ni se genera ticket)."""
    ensure_shipments_table(db)
    reason = (payload.reason or "").strip() if payload else ""
    note = f"Rechazado por administrador: {reason}" if reason else "Borrador rechazado por administrador (no se pagó ni generó ticket)."
    row = db.execute(
        text(
            f"""
            UPDATE blue_express_shipments SET
                status = 'rechazado',
                bx_draft_status = 'rejected',
                bx_draft_notes = :note,
                updated_at = now()
            WHERE id = :id
            RETURNING {_SELECT_SHIPMENT_COLS}
            """
        ),
        {"id": shipment_id, "note": note},
    ).first()
    if not row:
        raise HTTPException(404, "Envío no encontrado.")
    db.commit()
    return {"ok": True, "shipment": _row_to_dict(row)}
