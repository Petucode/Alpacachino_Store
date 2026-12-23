"""Cotizador y gestión de envíos por Blue Express Chile (público + admin)."""

from __future__ import annotations

import uuid
from typing import Optional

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
PRIORITY_MULTIPLIER = 1.20

ESTIMATED_DAYS_MAP: dict[str, dict[str, str]] = {
    "RM": {"estandar": "1 a 2 días hábiles", "priority": "Día hábil siguiente"},
    "CENTRO": {"estandar": "2 a 4 días hábiles", "priority": "1 a 2 días hábiles"},
    "EXTREMA": {"estandar": "4 a 7 días hábiles", "priority": "2 a 4 días hábiles"},
}

ALLOWED_STATUSES = {"cotizado", "generado", "despachado", "entregado", "cancelado"}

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
    estimated_days text,
    tracking_number text,
    status text NOT NULL DEFAULT 'cotizado',
    created_by_admin boolean NOT NULL DEFAULT false,
    notes text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_bluex_shipments_created ON blue_express_shipments(created_at DESC);
"""
_ddl_done = False


def ensure_shipments_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_SHIPMENTS_DDL))
    db.execute(text("ALTER TABLE blue_express_shipments ENABLE ROW LEVEL SECURITY"))
    db.commit()
    _ddl_done = True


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
    service = "priority" if service_type == "priority" else "estandar"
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
    base_punto = BASE_RATES_PUNTO[zone][effective_size]
    base_dom = base_punto + HOME_DELIVERY_SURCHARGE

    mult = PRIORITY_MULTIPLIER if service == "priority" else 1.0
    punto_price = int(round((base_punto * mult) / 100.0) * 100)
    dom_price = int(round((base_dom * mult) / 100.0) * 100)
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
        "estimated_days": ESTIMATED_DAYS_MAP[zone][service],
        "reference_note": "Tarifa referencial Blue Express con IVA incluido. El valor final puede variar levemente según comuna exacta o contrato al generar la etiqueta en app.bluex.cl.",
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


class BlueXShipmentCreate(BlueXQuoteIn):
    sender_name: Optional[str] = Field(default="Alpacachino Store", max_length=120)
    sender_rut: Optional[str] = Field(default=None, max_length=30)
    sender_phone: Optional[str] = Field(default=None, max_length=40)
    sender_email: Optional[str] = Field(default=None, max_length=120)
    sender_address: Optional[str] = Field(default=None, max_length=200)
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
    code = f"BX-{uuid.uuid4().hex[:6].upper()}"
    status = "generado" if is_admin else "cotizado"
    row = db.execute(
        text(
            """
            INSERT INTO blue_express_shipments (
                code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                dest_region, dest_commune, delivery_type, pickup_point_name,
                recipient_name, recipient_rut, recipient_phone, recipient_email,
                dest_street, dest_number, dest_apartment, dest_reference,
                size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                service_type, content_description, declared_value, order_reference,
                quoted_price, estimated_days, tracking_number, status, created_by_admin, notes
            )
            VALUES (
                :code, :o_reg, :o_com, :s_name, :s_rut, :s_phone, :s_email, :s_addr,
                :d_reg, :d_com, :del_type, :pickup,
                :r_name, :r_rut, :r_phone, :r_email,
                :street, :num, :apt, :ref,
                :sz, :eff_sz, :wt, :l, :w, :h, :vol_wt,
                :svc, :content, :decl_val, :ord_ref,
                :q_price, :est_days, :trk, :st, :by_admin, :notes
            )
            RETURNING id, code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                      dest_region, dest_commune, delivery_type, pickup_point_name,
                      recipient_name, recipient_rut, recipient_phone, recipient_email,
                      dest_street, dest_number, dest_apartment, dest_reference,
                      size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                      service_type, content_description, declared_value, order_reference,
                      quoted_price, estimated_days, tracking_number, status, created_by_admin, notes, created_at, updated_at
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
            "q_price": q["quoted_price"],
            "est_days": q["estimated_days"],
            "trk": (payload.tracking_number or "").strip() or None,
            "st": status,
            "by_admin": is_admin,
            "notes": (payload.notes or "").strip() or None,
        },
    ).first()
    db.commit()
    return {"shipment": _row_to_dict(row), "quote": q}


# ── Endpoints públicos ───────────────────────────────────────────────────────

@router.get("/meta")
def bluex_meta():
    return {
        "regions": REGIONS_DATA,
        "sizes": SIZES_META,
        "rates_punto_blue": BASE_RATES_PUNTO,
        "home_delivery_surcharge": HOME_DELIVERY_SURCHARGE,
        "priority_multiplier": PRIORITY_MULTIPLIER,
        "estimated_days": ESTIMATED_DAYS_MAP,
        "default_origin": {"region": "Región Metropolitana", "commune": "Las Condes"},
    }


@router.post("/quote")
def bluex_quote(payload: BlueXQuoteIn):
    return _compute_quote(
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
            SELECT id, code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                   dest_region, dest_commune, delivery_type, pickup_point_name,
                   recipient_name, recipient_rut, recipient_phone, recipient_email,
                   dest_street, dest_number, dest_apartment, dest_reference,
                   size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                   service_type, content_description, declared_value, order_reference,
                   quoted_price, estimated_days, tracking_number, status, created_by_admin, notes, created_at, updated_at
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
            RETURNING id, code, origin_region, origin_commune, sender_name, sender_rut, sender_phone, sender_email, sender_address,
                      dest_region, dest_commune, delivery_type, pickup_point_name,
                      recipient_name, recipient_rut, recipient_phone, recipient_email,
                      dest_street, dest_number, dest_apartment, dest_reference,
                      size_code, effective_size, weight_kg, length_cm, width_cm, height_cm, volumetric_weight_kg,
                      service_type, content_description, declared_value, order_reference,
                      quoted_price, estimated_days, tracking_number, status, created_by_admin, notes, created_at, updated_at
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
