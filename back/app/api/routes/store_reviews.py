"""Reseñas positivas de entregas (Facebook Marketplace + calificaciones web).

Endpoints públicos:
  - GET  /api/store-reviews               → lista paginada + resumen de calificación
  - POST /api/store-reviews               → calificar la tienda (invitado o usuario)
  - POST /api/store-reviews/{id}/like     → sumar "Me gusta" a una reseña

Endpoints admin:
  - GET    /api/admin/store-reviews               → todas las reseñas (incluye ocultas)
  - POST   /api/admin/store-reviews/sync-facebook → encola sincronización desde Marketplace
  - PATCH  /api/admin/store-reviews/{id}          → mostrar/ocultar o editar comentario
  - DELETE /api/admin/store-reviews/{id}          → eliminar reseña
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_current_user_optional, require_admin
from app.core.rate_limit import limiter
from app.db.session import get_db
from app.models.user import User

router = APIRouter(tags=["store_reviews"])

ALLOWED_HIGHLIGHTS: list[str] = [
    "Puntualidad",
    "Comunicación",
    "Precio",
    "Descripción del artículo",
    "Empaque / Bolsitas",
    "Envío rápido",
]
_HIGHLIGHT_MAP = {h.lower(): h for h in ALLOWED_HIGHLIGHTS}

SPANISH_MONTHS = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
]

FB_PROFILE_URL = "https://www.facebook.com/marketplace/profile/1146411844/"

_DDL_STMT = """
CREATE TABLE IF NOT EXISTS store_reviews (
    id SERIAL PRIMARY KEY,
    external_key TEXT UNIQUE,
    source VARCHAR(24) NOT NULL DEFAULT 'web',
    author_name VARCHAR(120) NOT NULL,
    author_avatar_url TEXT,
    rating SMALLINT NOT NULL DEFAULT 5 CHECK (rating >= 1 AND rating <= 5),
    review_date_label VARCHAR(80),
    review_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    highlights_json TEXT NOT NULL DEFAULT '[]',
    comment TEXT,
    likes_count INTEGER NOT NULL DEFAULT 0,
    verified_delivery BOOLEAN NOT NULL DEFAULT true,
    is_visible BOOLEAN NOT NULL DEFAULT true,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
"""
_ddl_done = False


def ensure_store_reviews_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_DDL_STMT))
    db.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_store_reviews_visible_date "
            "ON store_reviews (is_visible, rating, review_date DESC);"
        )
    )
    db.execute(text("ALTER TABLE store_reviews ENABLE ROW LEVEL SECURITY;"))
    db.commit()
    _ddl_done = True


def _format_spanish_date(dt: datetime) -> str:
    return f"{dt.day} de {SPANISH_MONTHS[dt.month - 1]} de {dt.year}"


def _parse_highlights(raw_json: str | None) -> list[str]:
    if not raw_json:
        return []
    try:
        arr = json.loads(raw_json)
        if isinstance(arr, list):
            return [str(x).strip() for x in arr if str(x).strip()][:8]
    except Exception:
        pass
    return []


def _sanitize_highlights(items: list[str] | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in items or []:
        key = str(raw or "").strip().lower()
        if key in _HIGHLIGHT_MAP and key not in seen:
            seen.add(key)
            out.append(_HIGHLIGHT_MAP[key])
        if len(out) >= 6:
            break
    return out


def _serialize_review(row) -> dict:
    rd = row[6]
    ca = row[12]
    label = (row[5] or "").strip()
    if not label and rd is not None:
        label = _format_spanish_date(rd)
    return {
        "id": int(row[0]),
        "source": str(row[1] or "web"),
        "author_name": str(row[2] or "Cliente"),
        "author_avatar_url": row[3] or None,
        "rating": int(row[4] or 5),
        "review_date_label": label or None,
        "review_date": rd.isoformat() if rd else None,
        "highlights": _parse_highlights(row[7]),
        "comment": row[8] or None,
        "likes_count": int(row[9] or 0),
        "verified_delivery": bool(row[10]),
        "is_visible": bool(row[11]),
        "created_at": ca.isoformat() if ca else None,
    }


def _compute_summary(db: Session) -> dict:
    row = db.execute(
        text(
            """
            SELECT
                COUNT(*)::int,
                COUNT(*) FILTER (WHERE rating >= 4)::int,
                AVG(rating)::float,
                COUNT(*) FILTER (WHERE source = 'facebook_marketplace')::int,
                COUNT(*) FILTER (WHERE source = 'web')::int,
                MAX(updated_at) FILTER (WHERE source = 'facebook_marketplace')
            FROM store_reviews
            WHERE is_visible = true
            """
        )
    ).first()
    total = int(row[0] or 0) if row else 0
    positive = int(row[1] or 0) if row else 0
    avg_val = round(float(row[2]), 1) if (row and row[2] is not None) else 5.0
    fb_cnt = int(row[3] or 0) if row else 0
    web_cnt = int(row[4] or 0) if row else 0
    last_sync = row[5].isoformat() if (row and row[5]) else None
    return {
        "total_count": total,
        "positive_count": positive,
        "avg_rating": avg_val,
        "fb_count": fb_cnt,
        "web_count": web_cnt,
        "last_fb_sync_at": last_sync,
    }


class StoreReviewCreate(BaseModel):
    author_name: Optional[str] = Field(default=None, max_length=80)
    rating: int = Field(default=5, ge=1, le=5)
    highlights: list[str] = Field(default_factory=list)
    comment: Optional[str] = Field(default=None, max_length=600)


class StoreReviewAdminPatch(BaseModel):
    is_visible: Optional[bool] = None
    comment: Optional[str] = Field(default=None, max_length=600)


@router.get("/store-reviews")
def list_store_reviews(
    limit: int = Query(default=12, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    min_rating: int = Query(default=4, ge=1, le=5),
    source: Optional[str] = Query(default=None),
    shuffle: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """Lista pública de reseñas positivas de entregas (Marketplace + Web)."""
    ensure_store_reviews_table(db)

    where_clauses = ["is_visible = true", "rating >= :min_rating"]
    params: dict = {"min_rating": min_rating, "limit": limit, "offset": offset}
    if source and source.strip() in ("facebook_marketplace", "web"):
        where_clauses.append("source = :source")
        params["source"] = source.strip()
    where_sql = " AND ".join(where_clauses)

    total_matching = int(
        db.execute(text(f"SELECT COUNT(*)::int FROM store_reviews WHERE {where_sql}"), params).scalar() or 0
    )
    order_sql = "RANDOM()" if shuffle else "review_date DESC, id DESC"
    rows = db.execute(
        text(
            f"""
            SELECT id, source, author_name, author_avatar_url, rating,
                   review_date_label, review_date, highlights_json, comment,
                   likes_count, verified_delivery, is_visible, created_at
            FROM store_reviews
            WHERE {where_sql}
            ORDER BY {order_sql}
            LIMIT :limit OFFSET :offset
            """
        ),
        params,
    ).fetchall()

    items = [_serialize_review(r) for r in rows]
    summary = _compute_summary(db)
    return {
        "items": items,
        "total": total_matching,
        "has_more": (offset + len(items)) < total_matching,
        "summary": summary,
        "allowed_highlights": ALLOWED_HIGHLIGHTS,
    }


@router.post("/store-reviews", status_code=201)
@limiter.limit("6/hour")
def create_store_review(
    request: Request,
    body: StoreReviewCreate,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_current_user_optional),
):
    """Permite que un cliente califique la experiencia de entrega/compra en la tienda."""
    ensure_store_reviews_table(db)

    name = (body.author_name or (user.username if user else "") or "").strip()
    if len(name) < 2:
        raise HTTPException(400, "Ingresa tu nombre (al menos 2 caracteres).")

    comment_clean = (body.comment or "").strip() or None
    highlights = _sanitize_highlights(body.highlights)

    # Guard contra duplicados accidentales en los últimos 10 minutos
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=10)
    if user is not None:
        dup = db.execute(
            text(
                "SELECT id FROM store_reviews WHERE source = 'web' AND user_id = :uid "
                "AND rating = :rating AND COALESCE(comment, '') = :comment AND created_at >= :cutoff LIMIT 1"
            ),
            {"uid": user.id, "rating": body.rating, "comment": comment_clean or "", "cutoff": cutoff},
        ).first()
    else:
        dup = db.execute(
            text(
                "SELECT id FROM store_reviews WHERE source = 'web' AND lower(author_name) = lower(:name) "
                "AND rating = :rating AND COALESCE(comment, '') = :comment AND created_at >= :cutoff LIMIT 1"
            ),
            {"name": name, "rating": body.rating, "comment": comment_clean or "", "cutoff": cutoff},
        ).first()
    if dup:
        raise HTTPException(429, "Ya recibimos esta calificación hace poco. ¡Muchas gracias!")

    # Compra verificada si el usuario autenticado tiene algún pedido pagado/entregado
    verified = False
    if user is not None:
        try:
            ord_row = db.execute(
                text(
                    "SELECT 1 FROM orders WHERE user_id = :uid "
                    "AND lower(status::text) IN ('paid', 'shipped', 'delivered', 'completed') LIMIT 1"
                ),
                {"uid": user.id},
            ).first()
            verified = bool(ord_row)
        except Exception:
            verified = False

    now_cl = datetime.now(timezone(timedelta(hours=-3)))
    now_utc = datetime.now(timezone.utc)
    label = _format_spanish_date(now_cl)
    ext_key = f"web:{uuid.uuid4().hex}"

    row = db.execute(
        text(
            """
            INSERT INTO store_reviews (
                external_key, source, author_name, author_avatar_url, rating,
                review_date_label, review_date, highlights_json, comment,
                likes_count, verified_delivery, is_visible, user_id, created_at, updated_at
            )
            VALUES (
                :ext_key, 'web', :author_name, NULL, :rating,
                :label, :rdate, :highlights_json, :comment,
                0, :verified, true, :user_id, :now_utc, :now_utc
            )
            RETURNING id, source, author_name, author_avatar_url, rating,
                      review_date_label, review_date, highlights_json, comment,
                      likes_count, verified_delivery, is_visible, created_at
            """
        ),
        {
            "ext_key": ext_key,
            "author_name": name[:120],
            "rating": body.rating,
            "label": label,
            "rdate": now_utc,
            "highlights_json": json.dumps(highlights, ensure_ascii=False),
            "comment": comment_clean,
            "verified": verified,
            "user_id": user.id if user else None,
            "now_utc": now_utc,
        },
    ).fetchone()
    db.commit()
    serialized = _serialize_review(row)

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event("review.created", serialized)
    except Exception:
        pass

    return {
        "ok": True,
        "review": serialized,
        "summary": _compute_summary(db),
    }


@router.post("/store-reviews/{review_id}/like")
@limiter.limit("30/minute")
def like_store_review(
    request: Request,
    review_id: int,
    db: Session = Depends(get_db),
):
    """Suma un 'Me gusta' a una reseña visible."""
    ensure_store_reviews_table(db)
    row = db.execute(
        text(
            "UPDATE store_reviews SET likes_count = likes_count + 1, updated_at = now() "
            "WHERE id = :rid AND is_visible = true RETURNING likes_count"
        ),
        {"rid": review_id},
    ).first()
    if not row:
        raise HTTPException(404, "Reseña no encontrada.")
    db.commit()
    return {"ok": True, "id": review_id, "likes_count": int(row[0] or 0)}


@router.get("/admin/store-reviews")
def admin_list_store_reviews(
    limit: int = Query(default=100, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_store_reviews_table(db)
    rows = db.execute(
        text(
            """
            SELECT id, source, author_name, author_avatar_url, rating,
                   review_date_label, review_date, highlights_json, comment,
                   likes_count, verified_delivery, is_visible, created_at
            FROM store_reviews
            ORDER BY review_date DESC, id DESC
            LIMIT :limit
            """
        ),
        {"limit": limit},
    ).fetchall()
    return {
        "items": [_serialize_review(r) for r in rows],
        "summary": _compute_summary(db),
    }


@router.post("/admin/store-reviews/sync-facebook")
def admin_sync_facebook_reviews(
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Encola SYNC_REVIEWS_FROM_FB en el puente local para traer las calificaciones de Marketplace."""
    ensure_store_reviews_table(db)
    from app.api.routes.admin import _enqueue_bridge_command

    pc_online = _enqueue_bridge_command(
        db,
        "SYNC_REVIEWS_FROM_FB",
        {"profile_url": FB_PROFILE_URL},
    )
    db.commit()
    return {
        "ok": True,
        "pc_online": pc_online,
        "queued_command": "SYNC_REVIEWS_FROM_FB",
    }


@router.patch("/admin/store-reviews/{review_id}")
def admin_patch_store_review(
    review_id: int,
    body: StoreReviewAdminPatch,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_store_reviews_table(db)
    updates: list[str] = ["updated_at = now()"]
    params: dict = {"rid": review_id}
    if body.is_visible is not None:
        updates.append("is_visible = :is_visible")
        params["is_visible"] = bool(body.is_visible)
    if body.comment is not None:
        updates.append("comment = :comment")
        params["comment"] = body.comment.strip() or None
    row = db.execute(
        text(
            f"UPDATE store_reviews SET {', '.join(updates)} WHERE id = :rid "
            "RETURNING id, source, author_name, author_avatar_url, rating, "
            "review_date_label, review_date, highlights_json, comment, "
            "likes_count, verified_delivery, is_visible, created_at"
        ),
        params,
    ).fetchone()
    if not row:
        raise HTTPException(404, "Reseña no encontrada.")
    db.commit()
    return {"ok": True, "review": _serialize_review(row)}


@router.delete("/admin/store-reviews/{review_id}")
def admin_delete_store_review(
    review_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_store_reviews_table(db)
    res = db.execute(text("DELETE FROM store_reviews WHERE id = :rid RETURNING id"), {"rid": review_id}).first()
    if not res:
        raise HTTPException(404, "Reseña no encontrada.")
    db.commit()
    return {"ok": True, "deleted_id": review_id}
