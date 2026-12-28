"""Cotizador y gestión de envíos por Starken Chile (público + admin)."""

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
from app.api.routes.shipping_bluex import REGIONS_DATA
from app.db.session import get_db

router = APIRouter(prefix="/shipping/starken", tags=["shipping"])

# ── Macrozonas Starken ──────────────────────────────────────────────────────

_EXTREMO_NORTE_REGIONS = {"Arica y Parinacota", "Tarapacá", "Antofagasta"}
_EXTREMO_AUSTRAL_REGIONS = {"Aysén", "Magallanes"}


def _starken_zone_for_region(region_name: str) -> str:
    if region_name == "Región Metropolitana":
        return "RM"
    if region_name in _EXTREMO_NORTE_REGIONS:
        return "EXTREMO_NORTE"
    if region_name in _EXTREMO_AUSTRAL_REGIONS:
        return "EXTREMO_AUSTRAL"
    return "CENTRO_SUR"


STARKEN_REGIONS_DATA: list[dict] = [
    {
        "name": r["name"],
        "zone": _starken_zone_for_region(r["name"]),
        "communes": r["communes"],
    }
    for r in REGIONS_DATA
]

STARKEN_ZONE_MAP: dict[str, str] = {r["name"]: r["zone"] for r in STARKEN_REGIONS_DATA}

# ── Tallas Tarifa Simple Starken ────────────────────────────────────────────

STARKEN_SIZE_ORDER = ["XS", "S", "M", "L", "XL"]

STARKEN_SIZES_META: list[dict] = [
    {
        "code": "XS",
        "label": "Talla XS",
        "max_kg": 0.85,
        "length_cm": 20,
        "width_cm": 10,
        "height_cm": 10,
        "description": "Sobre o 1 a 2 mangas (hasta 0,85 kg)",
    },
    {
        "code": "S",
        "label": "Talla S",
        "max_kg": 3.0,
        "length_cm": 30,
        "width_cm": 20,
        "height_cm": 15,
        "description": "Caja pequeña / 2 a 8 mangas aprox. (hasta 3 kg)",
    },
    {
        "code": "M",
        "label": "Talla M",
        "max_kg": 6.0,
        "length_cm": 40,
        "width_cm": 20,
        "height_cm": 30,
        "description": "Caja mediana / lote o colección (hasta 6 kg)",
    },
    {
        "code": "L",
        "label": "Talla L",
        "max_kg": 10.0,
        "length_cm": 60,
        "width_cm": 25,
        "height_cm": 25,
        "description": "Caja grande / lotes pesados (hasta 10 kg)",
    },
    {
        "code": "XL",
        "label": "Talla XL",
        "max_kg": 25.0,
        "length_cm": 70,
        "width_cm": 50,
        "height_cm": 50,
        "description": "Encomienda extra grande (hasta 25 kg)",
    },
]

STARKEN_SIZE_BY_CODE: dict[str, dict] = {s["code"]: s for s in STARKEN_SIZES_META}

# Tarifas referenciales CLP (IVA incl.) para envíos desde RM
STARKEN_RATES_SUCURSAL: dict[str, dict[str, int]] = {
    "RM": {"XS": 4270, "S": 5100, "M": 6100, "L": 7250, "XL": 10900},
    "CENTRO_SUR": {"XS": 6170, "S": 8200, "M": 10900, "L": 13940, "XL": 19900},
    "EXTREMO_NORTE": {"XS": 7280, "S": 11500, "M": 17500, "L": 24990, "XL": 34900},
    "EXTREMO_AUSTRAL": {"XS": 9190, "S": 13500, "M": 19800, "L": 26960, "XL": 38900},
}

STARKEN_RATES_DOMICILIO: dict[str, dict[str, int]] = {
    "RM": {"XS": 4500, "S": 5400, "M": 6450, "L": 7630, "XL": 11500},
    "CENTRO_SUR": {"XS": 6490, "S": 8650, "M": 11500, "L": 14670, "XL": 21000},
    "EXTREMO_NORTE": {"XS": 7660, "S": 12100, "M": 18400, "L": 26320, "XL": 36900},
    "EXTREMO_AUSTRAL": {"XS": 9670, "S": 14200, "M": 20800, "L": 28390, "XL": 40900},
}

EXPRESS_MULTIPLIER = 1.25
BASE_INSURED_VALUE = 50000

ESTIMATED_DAYS_MAP: dict[str, dict[str, str]] = {
    "RM": {"normal": "1 a 2 días hábiles", "express": "Día hábil siguiente"},
    "CENTRO_SUR": {"normal": "2 a 4 días hábiles", "express": "1 a 2 días hábiles"},
    "EXTREMO_NORTE": {"normal": "4 a 6 días hábiles", "express": "2 a 4 días hábiles"},
    "EXTREMO_AUSTRAL": {"normal": "5 a 8 días hábiles", "express": "3 a 5 días hábiles"},
}

ALLOWED_STATUSES = {"cotizado", "generado", "despachado", "entregado", "cancelado"}

_STARKEN_DDL = """
CREATE TABLE IF NOT EXISTS starken_shipments (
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
    agency_name text,
    payment_mode text NOT NULL DEFAULT 'por_pagar',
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
    service_type text NOT NULL DEFAULT 'normal',
    content_description text,
    declared_value integer NOT NULL DEFAULT 0,
    insurance_amount integer NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS ix_starken_shipments_created ON starken_shipments(created_at DESC);
CREATE TABLE IF NOT EXISTS starken_coupons (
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
    dest_region, dest_commune, delivery_type, agency_name, payment_mode,
    recipient_name, recipient_rut, recipient_phone, recipient_email,
    dest_street, dest_number, dest_apartment, dest_reference,
    size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
    service_type, content_description, declared_value, COALESCE(insurance_amount, 0), order_reference,
    quoted_price, estimated_days, tracking_number, status, created_by_admin, notes, created_at, updated_at,
    coupon_code, COALESCE(discount_amount, 0)
"""


def ensure_starken_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_STARKEN_DDL))
    db.execute(text("ALTER TABLE starken_shipments ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE starken_coupons ENABLE ROW LEVEL SECURITY"))

    cnt = db.execute(text("SELECT COUNT(*) FROM starken_coupons")).scalar() or 0
    if cnt == 0:
        db.execute(
            text(
                """
                INSERT INTO starken_coupons (code, description, discount_type, discount_value, max_discount, min_quote_amount, applies_to, is_active)
                VALUES
                    ('STARKEN10', '10% de descuento en envíos Starken', 'percent', 10, 3000, 0, 'all', true),
                    ('AGENCIA500', '$500 de descuento retirando en Agencia / Sucursal Starken', 'fixed', 500, NULL, 3000, 'sucursal', true)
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
    ensure_starken_tables(db)
    row = db.execute(
        text(
            "SELECT id, code, description, discount_type, discount_value, max_discount, "
            "       min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count "
            "FROM starken_coupons WHERE UPPER(code) = :c LIMIT 1"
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
    if applies in ("sucursal", "domicilio") and applies != delivery_type:
        lbl = "Agencia / Sucursal Starken" if applies == "sucursal" else "Entrega a Domicilio"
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
    z_orig = STARKEN_ZONE_MAP.get(origin_region, "RM")
    z_dest = STARKEN_ZONE_MAP.get(dest_region, "CENTRO_SUR")
    if origin_region == dest_region and z_orig == "RM":
        return "RM"
    if z_dest == "EXTREMO_AUSTRAL" or z_orig == "EXTREMO_AUSTRAL":
        return "EXTREMO_AUSTRAL"
    if z_dest == "EXTREMO_NORTE" or z_orig == "EXTREMO_NORTE":
        return "EXTREMO_NORTE"
    if z_dest == "RM" and z_orig == "RM":
        return "RM"
    return "CENTRO_SUR"


def _compute_quote(
    origin_region: str,
    dest_region: str,
    delivery_type: str,
    service_type: str,
    payment_mode: str,
    size_code: str,
    weight_kg: float,
    length_cm: float,
    width_cm: float,
    height_cm: float,
    declared_value: int = 0,
) -> dict:
    size_in = size_code.upper() if size_code.upper() in STARKEN_SIZE_BY_CODE else "S"
    service = "express" if service_type == "express" else "normal"
    delivery = "sucursal" if delivery_type == "sucursal" else "domicilio"
    pay_mode = "pagado" if payment_mode == "pagado" else "por_pagar"

    vol_weight = round((max(length_cm, 1.0) * max(width_cm, 1.0) * max(height_cm, 1.0)) / 4000.0, 2)
    billable_weight = round(max(max(weight_kg, 0.1), vol_weight), 2)

    auto_size = "XL"
    for code in STARKEN_SIZE_ORDER:
        if billable_weight <= STARKEN_SIZE_BY_CODE[code]["max_kg"]:
            auto_size = code
            break

    eff_idx = max(STARKEN_SIZE_ORDER.index(size_in), STARKEN_SIZE_ORDER.index(auto_size))
    effective_size = STARKEN_SIZE_ORDER[eff_idx]

    exceeds_max = max(length_cm, width_cm, height_cm) > 100 or billable_weight > 25.0

    zone = _resolve_zone(origin_region, dest_region)
    base_suc = STARKEN_RATES_SUCURSAL[zone][effective_size]
    base_dom = STARKEN_RATES_DOMICILIO[zone][effective_size]

    mult = EXPRESS_MULTIPLIER if service == "express" else 1.0
    decl = max(0, int(declared_value or 0))
    insurance_amount = (
        int(round(((decl - BASE_INSURED_VALUE) * 0.01) / 100.0) * 100)
        if decl > BASE_INSURED_VALUE
        else 0
    )

    sucursal_price = int(round((base_suc * mult) / 100.0) * 100) + insurance_amount
    domicilio_price = int(round((base_dom * mult) / 100.0) * 100) + insurance_amount
    selected_price = sucursal_price if delivery == "sucursal" else domicilio_price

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
        "payment_mode": pay_mode,
        "declared_value": decl,
        "insurance_amount": insurance_amount,
        "price_sucursal": sucursal_price,
        "price_domicilio": domicilio_price,
        "quoted_price": selected_price,
        "estimated_days": ESTIMATED_DAYS_MAP[zone][service],
        "reference_note": (
            "Tarifa referencial Starken (IVA incl., cobertura base hasta $50.000). "
            "El valor exacto puede variar levemente según agencia, convenio Starken Pro / Somos Partner "
            "o dimensiones medidas en sucursal."
        ),
    }


# ── Schemas ──────────────────────────────────────────────────────────────────


class StarkenQuoteIn(BaseModel):
    origin_region: str = "Región Metropolitana"
    origin_commune: str = "Las Condes"
    dest_region: str = Field(min_length=1, max_length=80)
    dest_commune: str = Field(min_length=1, max_length=80)
    delivery_type: str = Field(default="sucursal")  # sucursal | domicilio
    service_type: str = Field(default="normal")     # normal | express
    payment_mode: str = Field(default="por_pagar")  # por_pagar | pagado
    size_code: str = Field(default="S")             # XS | S | M | L | XL
    weight_kg: float = Field(default=0.8, ge=0.05, le=80)
    length_cm: float = Field(default=25, ge=1, le=200)
    width_cm: float = Field(default=20, ge=1, le=200)
    height_cm: float = Field(default=8, ge=1, le=200)
    declared_value: int = Field(default=0, ge=0, le=5000000)
    coupon_code: Optional[str] = Field(default=None, max_length=40)


class StarkenCouponIn(BaseModel):
    code: str = Field(min_length=2, max_length=40)
    description: Optional[str] = Field(default=None, max_length=200)
    discount_type: str = Field(default="percent")  # percent | fixed | free_shipping
    discount_value: int = Field(default=0, ge=0, le=500000)
    max_discount: Optional[int] = Field(default=None, ge=0, le=500000)
    min_quote_amount: int = Field(default=0, ge=0, le=500000)
    applies_to: str = Field(default="all")         # all | sucursal | domicilio
    is_active: bool = True
    expires_at: Optional[str] = None
    max_uses: Optional[int] = Field(default=None, ge=1, le=100000)


class StarkenCouponPatch(BaseModel):
    description: Optional[str] = Field(default=None, max_length=200)
    discount_type: Optional[str] = None
    discount_value: Optional[int] = Field(default=None, ge=0, le=500000)
    max_discount: Optional[int] = Field(default=None, ge=0, le=500000)
    min_quote_amount: Optional[int] = Field(default=None, ge=0, le=500000)
    applies_to: Optional[str] = None
    is_active: Optional[bool] = None
    expires_at: Optional[str] = None
    max_uses: Optional[int] = Field(default=None, ge=1, le=100000)


class StarkenShipmentCreate(StarkenQuoteIn):
    sender_name: Optional[str] = Field(default="Alpacachino Store", max_length=120)
    sender_rut: Optional[str] = Field(default=None, max_length=30)
    sender_phone: Optional[str] = Field(default=None, max_length=40)
    sender_email: Optional[str] = Field(default=None, max_length=120)
    sender_address: Optional[str] = Field(default=None, max_length=200)
    agency_name: Optional[str] = Field(default=None, max_length=160)
    recipient_name: Optional[str] = Field(default=None, max_length=120)
    recipient_rut: Optional[str] = Field(default=None, max_length=30)
    recipient_phone: Optional[str] = Field(default=None, max_length=40)
    recipient_email: Optional[str] = Field(default=None, max_length=120)
    dest_street: Optional[str] = Field(default=None, max_length=160)
    dest_number: Optional[str] = Field(default=None, max_length=40)
    dest_apartment: Optional[str] = Field(default=None, max_length=60)
    dest_reference: Optional[str] = Field(default=None, max_length=200)
    content_description: Optional[str] = Field(default="Mangas / Cómics", max_length=200)
    order_reference: Optional[str] = Field(default=None, max_length=80)
    tracking_number: Optional[str] = Field(default=None, max_length=80)
    notes: Optional[str] = Field(default=None, max_length=500)


class StarkenShipmentPatch(BaseModel):
    status: Optional[str] = None
    tracking_number: Optional[str] = Field(default=None, max_length=80)
    quoted_price: Optional[int] = Field(default=None, ge=0, le=1000000)
    payment_mode: Optional[str] = None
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
        "agency_name": r[12],
        "payment_mode": r[13],
        "recipient_name": r[14],
        "recipient_rut": r[15],
        "recipient_phone": r[16],
        "recipient_email": r[17],
        "dest_street": r[18],
        "dest_number": r[19],
        "dest_apartment": r[20],
        "dest_reference": r[21],
        "size_code": r[22],
        "effective_size": r[23],
        "weight_kg": float(r[24] or 0),
        "length_cm": float(r[25] or 0),
        "width_cm": float(r[26] or 0),
        "height_cm": float(r[27] or 0),
        "volumetric_weight_kg": float(r[28] or 0),
        "service_type": r[29],
        "content_description": r[30],
        "declared_value": int(r[31] or 0),
        "insurance_amount": int(r[32] or 0),
        "order_reference": r[33],
        "quoted_price": int(r[34] or 0),
        "estimated_days": r[35],
        "tracking_number": r[36],
        "status": r[37],
        "created_by_admin": bool(r[38]),
        "notes": r[39],
        "created_at": r[40].isoformat() if r[40] else None,
        "updated_at": r[41].isoformat() if r[41] else None,
        "coupon_code": r[42] if len(r) > 42 else None,
        "discount_amount": int(r[43] or 0) if len(r) > 43 else 0,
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


def _insert_shipment(db: Session, payload: StarkenShipmentCreate, *, is_admin: bool) -> dict:
    ensure_starken_tables(db)
    q = _compute_quote(
        payload.origin_region,
        payload.dest_region,
        payload.delivery_type,
        payload.service_type,
        payload.payment_mode,
        payload.size_code,
        payload.weight_kg,
        payload.length_cm,
        payload.width_cm,
        payload.height_cm,
        payload.declared_value,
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

    code = f"STK-{uuid.uuid4().hex[:6].upper()}"
    status = "generado" if is_admin else "cotizado"
    row = db.execute(
        text(
            f"""
            INSERT INTO starken_shipments (
                code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                dest_region, dest_commune, delivery_type, agency_name, payment_mode,
                recipient_name, recipient_rut, recipient_phone, recipient_email,
                dest_street, dest_number, dest_apartment, dest_reference,
                size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                service_type, content_description, declared_value, insurance_amount, order_reference,
                quoted_price, coupon_code, discount_amount, estimated_days, tracking_number, status, created_by_admin, notes
            )
            VALUES (
                :code, :o_reg, :o_com, :s_name, :s_rut, :s_phone, :s_email, :s_addr,
                :d_reg, :d_com, :del_type, :agency, :pay_mode,
                :r_name, :r_rut, :r_phone, :r_email,
                :street, :num, :apt, :ref,
                :sz, :eff_sz, :wt, :l, :w, :h, :vol_wt,
                :svc, :content, :decl_val, :ins_amt, :ord_ref,
                :q_price, :c_code, :d_amt, :est_days, :trk, :st, :by_admin, :notes
            )
            RETURNING {_SELECT_SHIPMENT_COLS}
            """
        ),
        {
            "code": code,
            "o_reg": payload.origin_region.strip(),
            "o_com": payload.origin_commune.strip(),
            "s_name": (payload.sender_name or "").strip() or None,
            "s_rut": (payload.sender_rut or "").strip() or None,
            "s_phone": (payload.sender_phone or "").strip() or None,
            "s_email": (payload.sender_email or "").strip() or None,
            "s_addr": (payload.sender_address or "").strip() or None,
            "d_reg": payload.dest_region.strip(),
            "d_com": payload.dest_commune.strip(),
            "del_type": q["delivery_type"],
            "agency": (payload.agency_name or "").strip() or None,
            "pay_mode": q["payment_mode"],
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
            "ins_amt": int(q["insurance_amount"]),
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
            text("UPDATE starken_coupons SET used_count = used_count + 1 WHERE UPPER(code) = :c"),
            {"c": applied_coupon_code},
        )
    db.commit()
    return {"shipment": _row_to_dict(row), "quote": q}


# ── Endpoints públicos ───────────────────────────────────────────────────────


@router.get("/meta")
def starken_meta():
    return {
        "regions": STARKEN_REGIONS_DATA,
        "sizes": STARKEN_SIZES_META,
        "rates_sucursal": STARKEN_RATES_SUCURSAL,
        "rates_domicilio": STARKEN_RATES_DOMICILIO,
        "express_multiplier": EXPRESS_MULTIPLIER,
        "base_insured_value": BASE_INSURED_VALUE,
        "estimated_days": ESTIMATED_DAYS_MAP,
        "default_origin": {"region": "Región Metropolitana", "commune": "Las Condes"},
    }


@router.get("/agencies")
def starken_nearby_agencies(
    commune: str = Query(..., min_length=2, max_length=80),
    region: str = Query("Región Metropolitana", max_length=80),
    q: Optional[str] = Query(None, max_length=120),
):
    """Busca agencias / sucursales Starken cercanas usando OpenStreetMap Nominatim (sin API key)."""
    term = f"Starken {q.strip()} {commune}, {region}, Chile" if (q and q.strip()) else f"Starken {commune}, {region}, Chile"
    map_query = f"Starken {q.strip() + ' ' if q and q.strip() else ''}{commune}, {region}, Chile"
    items: list[dict] = []
    try:
        r = httpx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": term, "format": "jsonv2", "limit": 6, "countrycodes": "cl"},
            headers={"User-Agent": "AlpacachinoStore/1.0 (https://alpacachino-store.vercel.app)"},
            timeout=6.0,
        )
        if r.status_code == 200:
            for it in r.json()[:6]:
                disp = str(it.get("display_name") or "")
                parts = [p.strip() for p in disp.split(",") if p.strip()]
                name = str(it.get("name") or "").strip() or (parts[0] if parts else f"Starken {commune}")
                addr = ", ".join(parts[:3]) if parts else disp
                items.append(
                    {
                        "name": name,
                        "address": addr,
                        "lat": float(it.get("lat") or 0),
                        "lon": float(it.get("lon") or 0),
                    }
                )
    except Exception:
        items = []
    return {"items": items, "map_query": map_query}


@router.post("/quote")
def starken_quote(payload: StarkenQuoteIn, db: Session = Depends(get_db)):
    q = _compute_quote(
        payload.origin_region,
        payload.dest_region,
        payload.delivery_type,
        payload.service_type,
        payload.payment_mode,
        payload.size_code,
        payload.weight_kg,
        payload.length_cm,
        payload.width_cm,
        payload.height_cm,
        payload.declared_value,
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
def create_public_starken_quote(payload: StarkenShipmentCreate, db: Session = Depends(get_db)):
    return _insert_shipment(db, payload, is_admin=False)


# ── Endpoints admin ──────────────────────────────────────────────────────────


@router.post("/admin/shipments", status_code=201)
def create_admin_starken_shipment(
    payload: StarkenShipmentCreate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    return _insert_shipment(db, payload, is_admin=True)


@router.get("/admin/shipments")
def list_admin_starken_shipments(
    status: Optional[str] = Query(None),
    q: Optional[str] = Query(None, max_length=80),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_starken_tables(db)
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
            FROM starken_shipments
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
def update_admin_starken_shipment(
    shipment_id: int,
    payload: StarkenShipmentPatch,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_starken_tables(db)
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
    if payload.payment_mode is not None:
        if payload.payment_mode not in ("por_pagar", "pagado"):
            raise HTTPException(422, "Modalidad de pago inválida.")
        sets.append("payment_mode = :pm")
        params["pm"] = payload.payment_mode
    if payload.notes is not None:
        sets.append("notes = :notes")
        params["notes"] = payload.notes.strip() or None

    row = db.execute(
        text(
            f"""
            UPDATE starken_shipments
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
def delete_admin_starken_shipment(
    shipment_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_starken_tables(db)
    res = db.execute(text("DELETE FROM starken_shipments WHERE id = :id"), {"id": shipment_id})
    if res.rowcount == 0:
        raise HTTPException(404, "Envío no encontrado.")
    db.commit()


# ── Cupones de descuento Starken (Admin) ─────────────────────────────────────


@router.get("/admin/coupons")
def list_starken_coupons(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_starken_tables(db)
    rows = db.execute(
        text(
            "SELECT id, code, description, discount_type, discount_value, max_discount, "
            "       min_quote_amount, applies_to, is_active, expires_at, max_uses, used_count, created_at "
            "FROM starken_coupons ORDER BY created_at DESC, id DESC"
        )
    ).all()
    return {"items": [_coupon_row_to_dict(r) for r in rows]}


@router.post("/admin/coupons", status_code=201)
def create_starken_coupon(payload: StarkenCouponIn, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_starken_tables(db)
    code = payload.code.strip().upper()
    if payload.discount_type not in ("percent", "fixed", "free_shipping"):
        raise HTTPException(422, "Tipo de descuento inválido.")
    if payload.applies_to not in ("all", "sucursal", "domicilio"):
        raise HTTPException(422, "Modalidad inválida.")
    exists = db.execute(text("SELECT 1 FROM starken_coupons WHERE UPPER(code) = :c"), {"c": code}).first()
    if exists:
        raise HTTPException(409, f"Ya existe un cupón con código «{code}».")
    exp_val = payload.expires_at.strip() if (payload.expires_at and payload.expires_at.strip()) else None
    row = db.execute(
        text(
            """
            INSERT INTO starken_coupons (
                code, description, discount_type, discount_value, max_discount,
                min_quote_amount, applies_to, is_active, expires_at, max_uses
            )
            VALUES (:code, :desc, :dt, :dv, :md, :ma, :ap, :ac, CAST(:exp AS timestamptz), :mu)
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
def update_starken_coupon(coupon_id: int, payload: StarkenCouponPatch, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_starken_tables(db)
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
        if payload.applies_to not in ("all", "sucursal", "domicilio"):
            raise HTTPException(422, "Modalidad inválida.")
        sets.append("applies_to = :ap")
        params["ap"] = payload.applies_to
    if payload.is_active is not None:
        sets.append("is_active = :ac")
        params["ac"] = bool(payload.is_active)
    if payload.expires_at is not None:
        sets.append("expires_at = CAST(:exp AS timestamptz)")
        params["exp"] = payload.expires_at.strip() or None
    if payload.max_uses is not None:
        sets.append("max_uses = :mu")
        params["mu"] = int(payload.max_uses)
    if not sets:
        raise HTTPException(422, "Sin cambios.")

    row = db.execute(
        text(
            f"""
            UPDATE starken_coupons SET {", ".join(sets)} WHERE id = :id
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
def delete_starken_coupon(coupon_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_starken_tables(db)
    res = db.execute(text("DELETE FROM starken_coupons WHERE id = :id"), {"id": coupon_id})
    if res.rowcount == 0:
        raise HTTPException(404, "Cupón no encontrado.")
    db.commit()
