"""Integración de Pulga.cl con sincronización omnicanal (carga masiva, ediciones y vendidos).

Permite:
  - Configurar datos de publicación (correo, usuario, categoría, condición, tamaño envío).
  - Ver estado del catálogo en Pulga.cl (publicados, en cola, faltantes) reutilizando
    `product_channel_posts` con `channel = 'pulga'`.
  - Encolar productos seleccionados o lotes de faltantes para carga masiva vía bot Selenium
    del PC de casa (0 créditos de IA).
  - Vincular publicaciones existentes (`PG_SCAN`).
  - Controlar remotamente el bot (`PG_START`, `PG_STOP`, `PG_PAUSE`, `PG_RESUME`, `PG_SKIP_WAIT`, `PG_UPDATE_CONFIG`).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/pulga", tags=["pulga"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS pulga_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        account_email text,
        username text NOT NULL DEFAULT 'alpacachino_store',
        default_category text NOT NULL DEFAULT 'Libros, Revistas y Cómics',
        default_condition text NOT NULL DEFAULT 'Buen estado',
        default_shipping_size text NOT NULL DEFAULT 'Pequeño',
        auto_sync_edits boolean NOT NULL DEFAULT true,
        auto_sync_sold boolean NOT NULL DEFAULT true,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO pulga_integration_config (id)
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
    "ALTER TABLE pulga_integration_config ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE product_channel_posts ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_pulga_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _bridge_info(db: Session) -> tuple[bool, dict]:
    row = db.execute(
        text("SELECT heartbeat_at, telemetry FROM marketplace_bot_bridge WHERE id = 1")
    ).first()
    if not row:
        return False, {}
    hb, tel = row[0], row[1] if isinstance(row[1], dict) else {}
    online = False
    if hb:
        dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
        online = (datetime.now(timezone.utc) - dt).total_seconds() < 25.0
    pg_tel = tel.get("pulga") if isinstance(tel.get("pulga"), dict) else {}
    return online, pg_tel


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class PulgaConfigBody(BaseModel):
    account_email: Optional[str] = Field(default=None, max_length=150)
    username: Optional[str] = Field(default=None, max_length=80)
    default_category: Optional[str] = Field(default=None, max_length=100)
    default_condition: Optional[str] = Field(default=None, max_length=50)
    default_shipping_size: Optional[str] = Field(default=None, max_length=40)
    auto_sync_edits: Optional[bool] = None
    auto_sync_sold: Optional[bool] = None


class PulgaEnqueueBody(BaseModel):
    skus: list[str] = Field(..., min_length=1)
    auto_start: bool = False


class PulgaEnqueueMissingBody(BaseModel):
    limit: int = Field(default=25, ge=1, le=500)
    auto_start: bool = False


class PulgaCommandBody(BaseModel):
    type: str = Field(..., min_length=2, max_length=40)
    payload: dict = Field(default_factory=dict)


# ── Endpoints ─────────────────────────────────────────────────────────────────


@router.get("/status")
def pulga_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_pulga_tables(db)
    cfg = db.execute(
        text(
            "SELECT account_email, username, default_category, default_condition, "
            "       default_shipping_size, auto_sync_edits, auto_sync_sold, updated_at "
            "FROM pulga_integration_config WHERE id = 1"
        )
    ).first()

    summary_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM products WHERE is_active = true AND cover_url IS NOT NULL), "
            "  (SELECT count(*) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'pulga' AND c.status = 'published' AND p.is_active = true), "
            "  (SELECT count(*) FROM product_channel_posts c "
            "   WHERE c.channel = 'pulga' AND c.status IN ('queued', 'edit_queued')), "
            "  (SELECT COALESCE(sum(p.price), 0) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'pulga' AND c.status = 'published' AND p.is_active = true)"
        )
    ).first()

    total_active = int(summary_row[0] or 0) if summary_row else 0
    published = int(summary_row[1] or 0) if summary_row else 0
    queued = int(summary_row[2] or 0) if summary_row else 0
    pub_amount = int(summary_row[3] or 0) if summary_row else 0
    pc_online, pg_tel = _bridge_info(db)

    return {
        "account_email": cfg[0] if cfg else None,
        "username": cfg[1] if cfg else "alpacachino_store",
        "default_category": cfg[2] if cfg else "Libros, Revistas y Cómics",
        "default_condition": cfg[3] if cfg else "Buen estado",
        "default_shipping_size": cfg[4] if cfg else "Pequeño",
        "auto_sync_edits": bool(cfg[5]) if cfg else True,
        "auto_sync_sold": bool(cfg[6]) if cfg else True,
        "updated_at": cfg[7].isoformat() if (cfg and cfg[7]) else None,
        "pc_online": pc_online,
        "catalog_summary": {
            "total_active": total_active,
            "published": published,
            "queued": queued,
            "missing": max(0, total_active - published),
            "published_amount": pub_amount,
        },
        "bot_telemetry": pg_tel,
    }


@router.put("/config")
def pulga_update_config(
    body: PulgaConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_pulga_tables(db)
    sets = ["updated_at = now()"]
    params: dict = {}

    if body.account_email is not None:
        sets.append("account_email = :ae")
        params["ae"] = body.account_email.strip() or None
    if body.username is not None:
        sets.append("username = :un")
        params["un"] = body.username.strip().lstrip("@") or "alpacachino_store"
    if body.default_category is not None:
        sets.append("default_category = :dc")
        params["dc"] = body.default_category.strip() or "Libros, Revistas y Cómics"
    if body.default_condition is not None:
        sets.append("default_condition = :dcond")
        params["dcond"] = body.default_condition.strip() or "Buen estado"
    if body.default_shipping_size is not None:
        sets.append("default_shipping_size = :dss")
        params["dss"] = body.default_shipping_size.strip() or "Pequeño"
    if body.auto_sync_edits is not None:
        sets.append("auto_sync_edits = :ase")
        params["ase"] = bool(body.auto_sync_edits)
    if body.auto_sync_sold is not None:
        sets.append("auto_sync_sold = :ass")
        params["ass"] = bool(body.auto_sync_sold)

    db.execute(
        text(f"UPDATE pulga_integration_config SET {', '.join(sets)} WHERE id = 1"),
        params,
    )
    db.commit()
    return {"ok": True}


@router.get("/catalog")
def pulga_catalog(
    status: str = Query("all", pattern="^(all|published|queued|missing)$"),
    q: str = Query(""),
    limit: int = Query(60, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_pulga_tables(db)
    conds = ["p.is_active = true", "p.cover_url IS NOT NULL"]
    params: dict = {"lim": limit}
    if status == "published":
        conds.append("c.status = 'published'")
    elif status == "queued":
        conds.append("c.status IN ('queued', 'edit_queued')")
    elif status == "missing":
        conds.append("(c.status IS NULL OR c.status NOT IN ('published', 'queued', 'edit_queued'))")
    if q.strip():
        conds.append("(p.title ILIKE :q OR p.sku ILIKE :q OR COALESCE(p.publisher, '') ILIKE :q)")
        params["q"] = f"%{q.strip()}%"

    rows = db.execute(
        text(
            "SELECT p.sku, p.title, p.price, p.publisher, p.cover_url, "
            "       COALESCE(c.status, 'missing') AS pg_status, c.url AS pg_url, c.note AS pg_note "
            "FROM products p "
            "LEFT JOIN product_channel_posts c ON c.sku = p.sku AND c.channel = 'pulga' "
            f"WHERE {' AND '.join(conds)} "
            "ORDER BY p.sku ASC LIMIT :lim"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "sku": r[0],
                "title": r[1],
                "price": int(r[2] or 0),
                "publisher": r[3],
                "cover_url": r[4],
                "pg_status": r[5],
                "pg_url": r[6],
                "pg_note": r[7],
            }
            for r in rows
        ]
    }


@router.post("/enqueue")
def pulga_enqueue(
    body: PulgaEnqueueBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_pulga_tables(db)
    skus = [s.strip() for s in body.skus if s.strip()]
    if not skus:
        raise HTTPException(422, "Debes seleccionar al menos un SKU.")

    for sku in skus:
        db.execute(
            text(
                "INSERT INTO product_channel_posts (sku, channel, status, note, published_at, updated_at) "
                "VALUES (:sku, 'pulga', 'queued', 'En cola para carga masiva Pulga.cl', now(), now()) "
                "ON CONFLICT (sku, channel) DO UPDATE SET status = 'queued', note = EXCLUDED.note, updated_at = now()"
            ),
            {"sku": sku},
        )
    pc_online = _enqueue_bridge_command(
        db, "PG_ENQUEUE", {"skus": skus, "auto_start": bool(body.auto_start)}
    )
    db.commit()
    return {"ok": True, "queued": len(skus), "pc_online": pc_online}


@router.post("/enqueue-missing")
def pulga_enqueue_missing(
    body: PulgaEnqueueMissingBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_pulga_tables(db)
    rows = db.execute(
        text(
            "SELECT p.sku FROM products p "
            "WHERE p.is_active = true AND p.cover_url IS NOT NULL "
            "  AND NOT EXISTS ("
            "      SELECT 1 FROM product_channel_posts c "
            "      WHERE c.sku = p.sku AND c.channel = 'pulga' AND c.status IN ('published', 'queued', 'edit_queued')"
            "  ) "
            "ORDER BY p.sku ASC LIMIT :lim"
        ),
        {"lim": body.limit},
    ).all()
    skus = [r[0] for r in rows]
    if not skus:
        return {"ok": True, "queued": 0, "pc_online": _bridge_info(db)[0], "message": "No hay productos faltantes en Pulga.cl."}

    for sku in skus:
        db.execute(
            text(
                "INSERT INTO product_channel_posts (sku, channel, status, note, published_at, updated_at) "
                "VALUES (:sku, 'pulga', 'queued', 'En cola masiva Pulga.cl', now(), now()) "
                "ON CONFLICT (sku, channel) DO UPDATE SET status = 'queued', note = EXCLUDED.note, updated_at = now()"
            ),
            {"sku": sku},
        )
    pc_online = _enqueue_bridge_command(
        db, "PG_ENQUEUE", {"skus": skus, "auto_start": bool(body.auto_start)}
    )
    db.commit()
    return {"ok": True, "queued": len(skus), "pc_online": pc_online}


@router.post("/scan")
def pulga_scan_existing(db: Session = Depends(get_db), _=Depends(require_admin)):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_pulga_tables(db)
    pc_online = _enqueue_bridge_command(db, "PG_SCAN", {})
    db.commit()
    return {"ok": True, "pc_online": pc_online}


@router.post("/command")
def pulga_command(
    body: PulgaCommandBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    allowed = {
        "PG_START",
        "PG_STOP",
        "PG_PAUSE",
        "PG_RESUME",
        "PG_SKIP_WAIT",
        "PG_CAPTURE_FRAME",
        "PG_UPDATE_CONFIG",
    }
    ctype = body.type.strip().upper()
    if ctype not in allowed:
        raise HTTPException(422, f"Comando Pulga inválido: {ctype}")
    pc_online = _enqueue_bridge_command(db, ctype, body.payload)
    db.commit()
    return {"ok": True, "command": ctype, "pc_online": pc_online}
