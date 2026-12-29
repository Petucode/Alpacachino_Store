"""
Sincronización multicanal de publicaciones (Marketplace · Instagram · Página de Facebook · Web).

Mantiene la tabla `product_channel_posts` (sku + canal -> id externo, URL y estado) para saber
qué producto está publicado dónde, publicar solo lo que falta y retirar publicaciones.

Límites reales de las plataformas (importante):
  * Instagram Graph API NO permite borrar publicaciones: se marcan "pendiente de borrado manual" con el enlace.
  * Facebook Marketplace no tiene API de borrado: lo ejecuta el bot Selenium del PC de casa (cola).
"""

from __future__ import annotations

import io
import re
import time
import unicodedata
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import or_, select, text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db
from app.models.integration import PlatformIntegration, PlatformType
from app.models.product import Product
from app.services import social_media as sm

router = APIRouter()

CHANNELS = ("marketplace", "instagram", "facebook_page", "tiktok", "yapo", "pulga", "amazon")

_DDL = """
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
"""
_ddl_done = False


def ensure_channel_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_DDL))
    db.execute(text("ALTER TABLE product_channel_posts ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE product_channel_posts ADD COLUMN IF NOT EXISTS fb_clicks integer NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE product_channel_posts ADD COLUMN IF NOT EXISTS fb_saves integer NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE product_channel_posts ADD COLUMN IF NOT EXISTS fb_shares integer NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE product_channel_posts ADD COLUMN IF NOT EXISTS metrics_updated_at timestamptz"))
    db.commit()
    _ddl_done = True


def _upsert(db: Session, sku: str, channel: str, *, external_id: str | None, url: str | None,
            status: str = "published", note: str | None = None) -> None:
    db.execute(
        text(
            """
            INSERT INTO product_channel_posts (sku, channel, external_id, url, status, note, published_at, updated_at)
            VALUES (:sku, :ch, :eid, :url, :st, :note, now(), now())
            ON CONFLICT (sku, channel) DO UPDATE SET
                external_id = COALESCE(EXCLUDED.external_id, product_channel_posts.external_id),
                url = COALESCE(EXCLUDED.url, product_channel_posts.url),
                status = EXCLUDED.status,
                note = EXCLUDED.note,
                updated_at = now()
            """
        ),
        {"sku": sku, "ch": channel, "eid": external_id, "url": url, "st": status, "note": note},
    )


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn").lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _integration(db: Session, platform: PlatformType) -> PlatformIntegration:
    row = db.scalar(select(PlatformIntegration).where(PlatformIntegration.platform == platform))
    if not row or not row.is_active:
        raise HTTPException(422, f"{platform.value} no está conectado en Integraciones.")
    return row


# ── Imagen compatible con Instagram (JPEG, relación 4:5) ─────────────────────

def _sb_headers() -> dict[str, str]:
    key = settings.SUPABASE_SECRET_KEY
    return {"apikey": key} if key.startswith("sb_") else {"apikey": key, "Authorization": f"Bearer {key}"}


def _public_jpeg_for_social(product: Product) -> str:
    """Instagram exige JPEG y relación de aspecto entre 4:5 y 1.91:1; las portadas son WebP ~2:3."""
    from PIL import Image, ImageFilter, ImageOps

    if not product.cover_url:
        raise ValueError("El producto no tiene portada.")
    raw = httpx.get(product.cover_url, timeout=20).content
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    w, h = im.size
    target_w = max(w, int(round(h * 0.8)))
    canvas = im.resize((target_w, h)).filter(ImageFilter.GaussianBlur(28))
    canvas = Image.blend(canvas, Image.new("RGB", canvas.size, (20, 20, 24)), 0.35)
    canvas.paste(im, ((target_w - w) // 2, 0))
    if max(canvas.size) > 1350:
        canvas.thumbnail((1350, 1350), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=88)

    key = f"social/{product.sku}.jpg"
    bucket = settings.SUPABASE_STORAGE_BUCKET
    base = settings.SUPABASE_URL.rstrip("/")
    r = httpx.post(
        f"{base}/storage/v1/object/{bucket}/{key}",
        content=buf.getvalue(),
        headers={**_sb_headers(), "Content-Type": "image/jpeg", "x-upsert": "true"},
        timeout=25,
    )
    if r.status_code not in (200, 201):
        raise ValueError(f"No se pudo preparar la imagen JPEG ({r.status_code}).")
    return f"{base}/storage/v1/object/public/{bucket}/{key}?v={int(time.time())}"


def _caption_for(product: Product, db: Session | None = None) -> str:
    desc = (product.description or "").strip()
    lot_block = ""
    extra_blocks: list[str] = []
    if db is not None:
        try:
            from app.api.routes.products import _lot_items_map_for
            from app.api.routes.reference_pricing import compute_ref_metrics
            from app.api.routes.series_info import (
                _series_info_map_for,
                format_ref_price_caption_block,
                format_series_info_caption_block,
            )

            lots = _lot_items_map_for(db, [product.id]).get(product.id, [])
            si = _series_info_map_for(db, [product.id]).get(product.id)
            include_ref = (si is None) or bool(si.get("include_ref_price_in_desc", True))
            include_info = (si is not None) and bool(si.get("include_series_info_in_desc", True))

            available_lots = [it for it in lots if not bool(it.get("is_sold"))]
            sell_sep = bool(getattr(product, "sell_separately", True))
            sale_mode = getattr(product, "sale_mode", None) or ("lot_only" if not sell_sep else "separable")
            if available_lots:
                lines = ["Detalle por tomo:"]
                for it in available_lots:
                    lbl = (it.get("volume_label") or "Tomo").strip()
                    pub = (it.get("publisher") or "").strip()
                    lang = (it.get("language") or "Español").strip()
                    up = int(round(float(it.get("unit_price") or 0)))
                    cond = (it.get("condition") or "Buen estado").strip()
                    det = (it.get("details") or "").strip()
                    meta = [x for x in (pub, lang if lang and lang.lower() != "español" else "") if x]
                    pub_str = f" ({' · '.join(meta)})" if meta else ""
                    p_str = f" — ${up:,}".replace(",", ".") if (up > 0 and (sale_mode != "lot_only" or len(available_lots) <= 1)) else ""
                    if det:
                        st_str = f" ({cond}: {det})"
                    elif cond and cond != "Buen estado":
                        st_str = f" ({cond})"
                    else:
                        st_str = ""
                    lines.append(f"• {lbl}{pub_str}{p_str}{st_str}")
                if sale_mode == "single_volume":
                    lines.append("📘 Tomo único — Historia completa (venta individual).")
                elif len(available_lots) > 1:
                    lines.append(
                        "✅ Modalidad de venta: disponibles juntos o por separado."
                        if sale_mode != "lot_only"
                        else "⚠️ Modalidad de venta: SOLO lote completo (no se venden tomos por separado)."
                    )
                lot_block = "\n".join(lines)
            elif sale_mode == "single_volume" and not any(k in desc.lower() for k in ("tomo único", "tomo unico", "historia completa")):
                extra_blocks.append("📘 Tomo único — Historia completa (venta individual).")
            elif sale_mode == "lot_only" and not any(k in desc.lower() for k in ("solo lote completo", "no se venden", "no se separa")):
                extra_blocks.append("⚠️ Modalidad de venta: SOLO lote completo (no se venden tomos por separado).")

            if include_ref and lots and "Referencia Buscalibre:" not in desc:
                rm = compute_ref_metrics(int(product.price or 0), product.title, product.publisher, lots)
                rb = format_ref_price_caption_block(
                    rm.get("ref_total_price"),
                    int(product.price or 0),
                    rm.get("savings_amount"),
                    rm.get("savings_percent"),
                    rm.get("ref_url"),
                )
                if rb:
                    extra_blocks.append(rb)

            if include_info and si and "Sobre la serie:" not in desc:
                sb = format_series_info_caption_block(si)
                if sb:
                    extra_blocks.append(sb)
        except Exception:
            lot_block = ""

    injected_parts = [b for b in ([lot_block] if (lot_block and "Detalle por tomo:" not in desc) else []) + extra_blocks if b]
    injected = "\n\n".join(injected_parts)

    if desc.startswith("[Santiago]"):
        if injected:
            marker = "REGALOS Y MAS!"
            if marker in desc:
                idx = desc.index(marker)
                return (desc[:idx].rstrip() + "\n\n" + injected + "\n\n‐---------------------------------\n" + desc[idx:])[:2150]
            return (desc + "\n\n" + injected)[:2150]
        return desc[:2150]
    from app.api.routes.admin import _build_fb_description_server

    base = _build_fb_description_server(
        product.title, product.publisher or "Editorial", "1", 1, int(product.price), "Manga", product.sku
    )
    if injected:
        base = base.replace("REGALOS Y MAS!", f"{injected}\n\nREGALOS Y MAS!") if "REGALOS Y MAS!" in base else f"{base}\n\n{injected}"
    return base[:2150]


# ── Publicación vía Graph API ────────────────────────────────────────────────

def _publish_instagram(db: Session, product: Product) -> tuple[str, str | None]:
    row = _integration(db, PlatformType.INSTAGRAM)
    token, ig_id = row.credential_1, row.credential_2
    if not token or not ig_id:
        raise ValueError("Instagram sin token o Account ID.")
    image_url = _public_jpeg_for_social(product)
    container = sm._post(f"{sm.GRAPH_BASE}/{ig_id}/media", {
        "image_url": image_url, "caption": _caption_for(product), "access_token": token,
    })
    cid = container.get("id")
    if not cid:
        raise ValueError("Instagram no devolvió contenedor de medios.")
    last_err = "desconocido"
    for _ in range(5):
        try:
            pub = sm._post(f"{sm.GRAPH_BASE}/{ig_id}/media_publish", {"creation_id": cid, "access_token": token})
            media_id = pub.get("id")
            permalink = None
            try:
                permalink = sm._get(f"{sm.GRAPH_BASE}/{media_id}", {"fields": "permalink", "access_token": token}).get("permalink")
            except Exception:
                pass
            return str(media_id), permalink
        except ValueError as exc:
            last_err = str(exc)
            time.sleep(3)
    raise ValueError(f"Instagram no pudo publicar: {last_err}")


def _publish_facebook_page(db: Session, product: Product) -> tuple[str, str | None]:
    row = _integration(db, PlatformType.FACEBOOK)
    token, page_id = row.credential_3, row.credential_4
    if not token or not page_id:
        raise ValueError("Facebook sin Access Token o Page ID.")
    image_url = _public_jpeg_for_social(product)
    res = sm._post(f"{sm.GRAPH_BASE}/{page_id}/photos", {
        "url": image_url, "caption": _caption_for(product), "access_token": token,
    })
    post_id = str(res.get("post_id") or res.get("id"))
    url = None
    try:
        url = sm._get(f"{sm.GRAPH_BASE}/{post_id}", {"fields": "permalink_url", "access_token": token}).get("permalink_url")
    except Exception:
        pass
    if url and url.startswith("/"):
        url = "https://www.facebook.com" + url
    return post_id, url or f"https://www.facebook.com/{post_id}"


# ── Matriz de estado ─────────────────────────────────────────────────────────

def _load_channel_rows(db: Session, skus: list[str]) -> dict[tuple[str, str], dict]:
    if not skus:
        return {}
    ensure_channel_table(db)
    rows = db.execute(
        text(
            "SELECT sku, channel, external_id, url, status, note, published_at, "
            "COALESCE(fb_clicks, 0), COALESCE(fb_saves, 0), COALESCE(fb_shares, 0), metrics_updated_at "
            "FROM product_channel_posts WHERE sku = ANY(:s)"
        ),
        {"s": skus},
    ).all()
    return {
        (r[0], r[1]): {
            "external_id": r[2],
            "url": r[3],
            "status": r[4],
            "note": r[5],
            "published_at": r[6].isoformat() if r[6] else None,
            "clicks": int(r[7] or 0),
            "saves": int(r[8] or 0),
            "shares": int(r[9] or 0),
            "metrics_updated_at": r[10].isoformat() if r[10] else None,
        }
        for r in rows
    }


@router.get("/integrations/channels/matrix")
def channels_matrix(
    q: str | None = Query(None, max_length=80),
    missing: str | None = Query(None, description="marketplace|instagram|facebook_page: solo productos sin ese canal"),
    published: str | None = Query(None, description="marketplace|instagram|facebook_page: solo productos ya publicados ahí"),
    limit: int = Query(40, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_channel_table(db)
    stmt = select(Product).where(Product.is_active.is_(True))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Product.title.ilike(like), Product.sku.ilike(like), Product.publisher.ilike(like)))
    def _published_skus(ch: str) -> list[str]:
        return [r[0] for r in db.execute(
            text("SELECT sku FROM product_channel_posts WHERE channel = :c AND status IN ('published', 'queued')"),
            {"c": ch},
        )]

    if missing in CHANNELS:
        stmt = stmt.where(Product.sku.not_in(_published_skus(missing)))
    if published in CHANNELS:
        stmt = stmt.where(Product.sku.in_(_published_skus(published)))
    total = len(db.scalars(stmt).all())
    products = db.scalars(stmt.order_by(Product.sku.desc()).limit(limit).offset(offset)).all()
    rows = _load_channel_rows(db, [p.sku for p in products])

    counts = {
        ch: db.execute(
            text("SELECT count(*) FROM product_channel_posts c JOIN products p ON p.sku = c.sku WHERE c.channel = :ch AND c.status = 'published' AND p.is_active"),
            {"ch": ch},
        ).scalar() or 0
        for ch in CHANNELS
    }
    total_active = db.execute(text("SELECT count(*) FROM products WHERE is_active")).scalar() or 0

    items = []
    for p in products:
        entry = {
            "id": str(p.id), "sku": p.sku, "title": p.title, "publisher": p.publisher,
            "author": p.author, "description": p.description,
            "price": int(p.price), "cover_url": p.cover_url,
            "stock": p.inventory.available() if p.inventory else 0,
            "channels": {ch: rows.get((p.sku, ch)) for ch in CHANNELS},
        }
        items.append(entry)
    return {"total": total or 0, "total_active": total_active, "counts": counts, "items": items}


# ── Edición sincronizada (Tienda Web + Facebook Marketplace + Página FB) ─────

def _format_fb_title(title: str, publisher: str | None) -> str:
    clean_t = (title or "").strip()
    low = clean_t.lower()
    if low.startswith(("manga", "comic", "cómic", "novela", "libro", "manhwa")):
        raw = clean_t
    else:
        pub = (publisher or "").strip()
        raw = f"Manga {clean_t} {pub}".strip() if pub and pub.lower() not in low else f"Manga {clean_t}".strip()
    return raw[:99]


def _sync_description_price(desc: str | None, old_price: int, new_price: int) -> str | None:
    if not desc or old_price == new_price or new_price <= 0:
        return desc
    return (
        desc
        .replace(f"Valor a {old_price}", f"Valor a {new_price}")
        .replace(f"Valor {old_price}", f"Valor {new_price}")
        .replace(f",{old_price}", f",{new_price}")
    )


def sync_product_edit_to_facebook(
    db: Session,
    product: Product,
    old_title: str,
    old_price: int,
    cover_changed: bool = False,
    extra_images: list[str] | None = None,
) -> dict:
    """Encola actualización en Facebook Marketplace (vía puente PC) y actualiza Página FB si existe."""
    from app.api.routes.admin import _enqueue_bridge_command
    from app.api.routes.products import _gallery_map_for

    ensure_channel_table(db)
    if extra_images is None:
        extra_images = _gallery_map_for(db, [product.id]).get(product.id, [])

    fb_title = _format_fb_title(product.title, product.publisher)
    cur_desc = (product.description or "").strip()
    if cur_desc.startswith("[Santiago]"):
        synced_price_desc = _sync_description_price(cur_desc, old_price, int(product.price)) or cur_desc
        old_desc_tmp = product.description
        product.description = synced_price_desc
        fb_description = _caption_for(product, db=db)
        product.description = old_desc_tmp
    else:
        fb_description = _caption_for(product, db=db)

    rows = _load_channel_rows(db, [product.sku])
    mp_row = rows.get((product.sku, "marketplace"))
    fb_page_row = rows.get((product.sku, "facebook_page"))

    job_id = uuid.uuid4().hex[:10]
    payload = {
        "job_id": job_id,
        "sku": product.sku,
        "title": product.title,
        "fb_title": fb_title,
        "old_title": old_title,
        "publisher": product.publisher or "",
        "price": int(product.price),
        "old_price": old_price,
        "description": fb_description,
        "cover_url": product.cover_url,
        "extra_images": extra_images,
        "cover_changed": cover_changed,
        "url": mp_row.get("url") if mp_row else None,
        "external_id": mp_row.get("external_id") if mp_row else None,
    }
    pc_online = _enqueue_bridge_command(db, "MP_EDIT", payload)

    mp_result = "queue_updated"
    if mp_row and mp_row.get("status") in ("published", "edit_queued", "edit_failed"):
        _upsert(
            db,
            product.sku,
            "marketplace",
            external_id=mp_row.get("external_id"),
            url=mp_row.get("url"),
            status="edit_queued",
            note=f"edit_job:{job_id}",
        )
        mp_result = "edit_queued"

    fb_page_status = "skipped"
    fb_page_error: str | None = None
    if fb_page_row and fb_page_row.get("status") == "published" and fb_page_row.get("external_id"):
        try:
            tok = _integration(db, PlatformType.FACEBOOK).credential_3
            if tok:
                sm._post(
                    f"{sm.GRAPH_BASE}/{fb_page_row['external_id']}",
                    {"message": fb_description, "access_token": tok},
                )
                _upsert(
                    db,
                    product.sku,
                    "facebook_page",
                    external_id=fb_page_row.get("external_id"),
                    url=fb_page_row.get("url"),
                    status="published",
                    note=f"Actualizado {datetime.now(timezone.utc).strftime('%d/%m %H:%M')}",
                )
                fb_page_status = "updated"
        except Exception as exc:  # noqa: BLE001
            fb_page_status = "error"
            fb_page_error = str(exc)[:200]

    return {
        "marketplace": mp_result,
        "facebook_page": fb_page_status,
        "facebook_page_error": fb_page_error,
        "pc_online": pc_online,
    }


def sync_product_edit_to_instagram(
    db: Session,
    product: Product,
    old_title: str,
    old_price: int,
    cover_changed: bool = False,
    extra_images: list[str] | None = None,
) -> dict:
    """Encola actualización en Instagram vía el bot Selenium local del PC."""
    from app.api.routes.admin import _enqueue_bridge_command
    from app.api.routes.products import _gallery_map_for, _lot_items_map_for

    ensure_channel_table(db)
    rows = _load_channel_rows(db, [product.sku])
    ig_row = rows.get((product.sku, "instagram"))
    if not ig_row or ig_row.get("status") not in ("published", "edit_queued", "edit_failed", "queued"):
        return {"instagram": "skipped", "pc_online": False}

    if extra_images is None:
        extra_images = _gallery_map_for(db, [product.id]).get(product.id, [])
    lot_items = _lot_items_map_for(db, [product.id]).get(product.id, [])
    caption = _caption_for(product, db=db)

    job_id = uuid.uuid4().hex[:10]
    payload = {
        "job_id": job_id,
        "sku": product.sku,
        "title": product.title,
        "old_title": old_title,
        "publisher": product.publisher or "",
        "price": int(product.price),
        "old_price": old_price,
        "description": caption,
        "cover_url": product.cover_url,
        "extra_images": extra_images,
        "lot_items": lot_items,
        "cover_changed": cover_changed,
        "url": ig_row.get("url"),
        "external_id": ig_row.get("external_id"),
    }
    pc_online = _enqueue_bridge_command(db, "IG_EDIT", payload)
    _upsert(
        db,
        product.sku,
        "instagram",
        external_id=ig_row.get("external_id"),
        url=ig_row.get("url"),
        status="edit_queued",
        note=f"edit_job:{job_id}",
    )
    return {"instagram": "edit_queued", "pc_online": pc_online}


def sync_product_edit_to_yapo(
    db: Session,
    product: Product,
    old_title: str,
    old_price: int,
    *,
    cover_changed: bool = False,
    extra_images: list[str] | None = None,
) -> dict:
    """Encola actualización de un aviso ya publicado en Yapo.cl vía el bot local del PC."""
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_channel_table(db)
    rows = _load_channel_rows(db, [product.sku])
    yp_row = rows.get((product.sku, "yapo"))
    if not yp_row or yp_row.get("status") in ("deleted", "delete_queued"):
        return {"yapo": "skipped"}

    job_id = uuid.uuid4().hex[:10]
    caption = _caption_for(product, db)
    imgs = [u for u in [product.cover_url, *(extra_images or [])] if u][:10]
    pc_online = _enqueue_bridge_command(
        db,
        "YP_EDIT",
        {
            "job_id": job_id,
            "sku": product.sku,
            "url": yp_row.get("url"),
            "old_title": old_title,
            "old_price": int(old_price),
            "title": product.title,
            "price": int(product.price),
            "description": caption,
            "cover_changed": bool(cover_changed),
            "images": imgs,
        },
    )
    _upsert(
        db,
        product.sku,
        "yapo",
        external_id=yp_row.get("external_id"),
        url=yp_row.get("url"),
        status="edit_queued",
        note=f"edit_job:{job_id}",
    )
    return {"yapo": "edit_queued", "pc_online": pc_online}


def sync_product_edit_to_pulga(
    db: Session,
    product: Product,
    old_title: str,
    old_price: int,
    *,
    cover_changed: bool = False,
    extra_images: list[str] | None = None,
) -> dict:
    """Encola actualización de un producto ya publicado en Pulga.cl vía el bot local del PC."""
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_channel_table(db)
    rows = _load_channel_rows(db, [product.sku])
    pg_row = rows.get((product.sku, "pulga"))
    if not pg_row or pg_row.get("status") in ("deleted", "delete_queued"):
        return {"pulga": "skipped"}

    job_id = uuid.uuid4().hex[:10]
    caption = _caption_for(product, db)
    imgs = [u for u in [product.cover_url, *(extra_images or [])] if u][:10]
    pc_online = _enqueue_bridge_command(
        db,
        "PG_EDIT",
        {
            "job_id": job_id,
            "sku": product.sku,
            "url": pg_row.get("url"),
            "old_title": old_title,
            "old_price": int(old_price),
            "title": product.title,
            "price": int(product.price),
            "description": caption,
            "cover_changed": bool(cover_changed),
            "images": imgs,
        },
    )
    _upsert(
        db,
        product.sku,
        "pulga",
        external_id=pg_row.get("external_id"),
        url=pg_row.get("url"),
        status="edit_queued",
        note=f"edit_job:{job_id}",
    )
    return {"pulga": "edit_queued", "pc_online": pc_online}


def sync_product_edit_to_amazon(db: Session, product: Product) -> dict:
    """Sincroniza edición de precio (CLP→USD) y stock hacia Amazon Seller Central (SP-API si conectada)."""
    from app.api.routes.amazon import amazon_sync_edit

    return amazon_sync_edit(db, product)


class ChannelEditProductBody(BaseModel):
    title: str
    publisher: str | None = None
    author: str | None = None
    price: int
    description: str | None = None
    stock: int | None = None
    sync_facebook: bool = True
    sync_instagram: bool = True


@router.patch("/integrations/channels/edit/{product_id}")
def channels_edit_product(
    product_id: str,
    body: ChannelEditProductBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Edita un producto desde la matriz multicanal y sincroniza cambios en Tienda Web + Facebook."""
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID de producto inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")
    if body.price <= 0 or not body.title.strip():
        raise HTTPException(422, "Título y precio mayor a 0 son obligatorios")

    old_title = product.title
    old_price = int(product.price)

    product.title = body.title.strip()[:200]
    if body.publisher is not None:
        product.publisher = body.publisher.strip() or None
    if body.author is not None:
        product.author = body.author.strip() or None
    product.price = Decimal(body.price)

    if body.description is not None:
        desc_clean = body.description.strip() or None
        if desc_clean and body.description == product.description:
            desc_clean = _sync_description_price(desc_clean, old_price, int(body.price))
        product.description = desc_clean
    elif product.description and old_price != body.price:
        product.description = _sync_description_price(product.description, old_price, int(body.price))

    if body.stock is not None and product.inventory:
        product.inventory.quantity = max(0, int(body.stock))

    db.commit()
    db.refresh(product)

    sync_res = {}
    if body.sync_facebook:
        sync_res = sync_product_edit_to_facebook(
            db, product, old_title, old_price, cover_changed=False
        )
    if body.sync_instagram:
        ig_res = sync_product_edit_to_instagram(
            db, product, old_title, old_price, cover_changed=False
        )
        sync_res = {**(sync_res or {}), **ig_res}
    if body.sync_facebook or body.sync_instagram:
        db.commit()

    return {
        "ok": True,
        "id": str(product.id),
        "sku": product.sku,
        "title": product.title,
        "publisher": product.publisher,
        "price": int(product.price),
        "description": product.description,
        "sync": sync_res,
    }


# ── Publicar (seleccionados o faltantes) ─────────────────────────────────────

class ChannelPublishBody(BaseModel):
    skus: list[str] | None = None        # None => modo "faltantes"
    channels: list[str]
    batch_size: int = 6                  # productos por llamada para evitar timeouts
    only_if_published_in: str | None = None  # ej. 'marketplace' => FB -> Instagram


@router.post("/integrations/channels/publish")
def channels_publish(
    body: ChannelPublishBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_channel_table(db)
    chans = [c for c in body.channels if c in CHANNELS]
    if not chans:
        raise HTTPException(422, "Elige al menos un canal.")

    base = select(Product).where(Product.is_active.is_(True))
    if body.skus:
        base = base.where(Product.sku.in_(body.skus))
    if body.only_if_published_in in CHANNELS:
        src_skus = [
            r[0]
            for r in db.execute(
                text(
                    "SELECT sku FROM product_channel_posts "
                    "WHERE channel = :c AND status = 'published'"
                ),
                {"c": body.only_if_published_in},
            )
        ]
        if not src_skus:
            return {"ok": True, "published": [], "failed": [], "queued_marketplace": 0, "queued_instagram": 0, "remaining": 0}
        base = base.where(Product.sku.in_(src_skus))
    products = db.scalars(base.order_by(Product.sku)).all()
    existing = _load_channel_rows(db, [p.sku for p in products])

    report = {"published": [], "failed": [], "queued_marketplace": 0, "queued_instagram": 0, "queued_facebook_page": 0, "remaining": 0}
    budget = max(1, min(body.batch_size, 10))

    for ch in chans:
        todo = [
            p for p in products
            if (existing.get((p.sku, ch)) or {}).get("status") not in ("published", "queued")
        ]
        if ch == "marketplace":
            if not todo:
                continue
            from app.api.routes.admin import _enqueue_bridge_command

            skus = [p.sku for p in todo]
            _enqueue_bridge_command(db, "MP_ENQUEUE", {"skus": skus})
            for p in todo:
                _upsert(db, p.sku, "marketplace", external_id=None, url=None, status="queued", note="En cola del bot del PC")
            report["queued_marketplace"] += len(skus)
            continue

        if ch == "instagram":
            if not todo:
                continue
            from app.api.routes.admin import _enqueue_bridge_command

            skus = [p.sku for p in todo]
            _enqueue_bridge_command(db, "IG_ENQUEUE", {"skus": skus})
            for p in todo:
                _upsert(db, p.sku, "instagram", external_id=None, url=None, status="queued", note="En cola del bot IG del PC")
            report["queued_instagram"] += len(skus)
            continue

        if ch == "facebook_page":
            if not todo:
                continue
            from app.api.routes.admin import _enqueue_bridge_command

            skus = [p.sku for p in todo]
            _enqueue_bridge_command(db, "FP_ENQUEUE", {"skus": skus})
            for p in todo:
                _upsert(db, p.sku, "facebook_page", external_id=None, url=None, status="queued", note="En cola del bot Página FB del PC")
            report["queued_facebook_page"] += len(skus)
            continue

        for p in todo[:budget]:
            try:
                ext, url = _publish_facebook_page(db, p)
                _upsert(db, p.sku, ch, external_id=ext, url=url, status="published")
                report["published"].append({"sku": p.sku, "channel": ch, "url": url})
            except Exception as exc:  # noqa: BLE001
                _upsert(db, p.sku, ch, external_id=None, url=None, status="error", note=str(exc)[:240])
                report["failed"].append({"sku": p.sku, "channel": ch, "error": str(exc)[:240]})
            db.commit()
            time.sleep(1.5)
        report["remaining"] += max(0, len(todo) - budget)
    db.commit()
    return {"ok": True, **report}


# ── Retirar publicaciones ────────────────────────────────────────────────────

class ChannelDeleteBody(BaseModel):
    skus: list[str]
    channels: list[str]


def retire_skus(db: Session, skus: list[str], channels: list[str]) -> dict:
    ensure_channel_table(db)
    out = {"deleted": [], "manual": [], "queued_marketplace": [], "failed": []}
    rows = _load_channel_rows(db, skus)
    for sku in skus:
        for ch in channels:
            info = rows.get((sku, ch))
            if not info or info["status"] in ("deleted",):
                continue
            try:
                if ch == "facebook_page":
                    deleted_via_api = False
                    if info.get("external_id"):
                        try:
                            tok = _integration(db, PlatformType.FACEBOOK).credential_3
                            if tok:
                                with httpx.Client(timeout=15) as c:
                                    r = c.delete(f"{sm.GRAPH_BASE}/{info['external_id']}", params={"access_token": tok})
                                data = r.json()
                                if data.get("success") or r.status_code == 200:
                                    _upsert(db, sku, ch, external_id=None, url=None, status="deleted")
                                    out["deleted"].append({"sku": sku, "channel": ch})
                                    deleted_via_api = True
                        except Exception:  # noqa: BLE001
                            deleted_via_api = False
                    if not deleted_via_api and info.get("status") != "delete_queued":
                        from app.api.routes.admin import _enqueue_bridge_command

                        _enqueue_bridge_command(db, "FP_DELETE", {"sku": sku, "url": info.get("url")})
                        _upsert(db, sku, ch, external_id=info.get("external_id"), url=info.get("url"), status="delete_queued",
                                note="Eliminación en cola del bot Página FB del PC")
                        out["queued_facebook_page"] = out.get("queued_facebook_page", [])
                        out["queued_facebook_page"].append({"sku": sku, "channel": ch, "url": info.get("url")})
                elif ch == "instagram":
                    from app.api.routes.admin import _enqueue_bridge_command

                    _enqueue_bridge_command(db, "IG_DELETE", {"sku": sku, "url": info.get("url")})
                    _upsert(db, sku, ch, external_id=info.get("external_id"), url=info.get("url"), status="delete_queued",
                            note="Eliminación en cola del bot IG del PC")
                    out["queued_instagram"] = out.get("queued_instagram", [])
                    out["queued_instagram"].append({"sku": sku, "channel": ch, "url": info.get("url")})
                elif ch == "marketplace":
                    from app.api.routes.admin import _enqueue_bridge_command

                    _enqueue_bridge_command(db, "MP_DELETE", {"sku": sku, "url": info.get("url")})
                    _upsert(db, sku, ch, external_id=None, url=None, status="delete_queued",
                            note="Eliminación en cola del bot del PC")
                    out["queued_marketplace"].append({"sku": sku, "channel": ch})
                elif ch == "yapo":
                    from app.api.routes.admin import _enqueue_bridge_command

                    _enqueue_bridge_command(db, "YP_DELETE", {"sku": sku, "url": info.get("url")})
                    _upsert(db, sku, ch, external_id=info.get("external_id"), url=info.get("url"), status="delete_queued",
                            note="Eliminación en cola del bot Yapo.cl del PC")
                    out["queued_yapo"] = out.get("queued_yapo", [])
                    out["queued_yapo"].append({"sku": sku, "channel": ch, "url": info.get("url")})
                elif ch == "tiktok":
                    from app.api.routes.admin import _enqueue_bridge_command

                    _enqueue_bridge_command(db, "TT_DELETE", {"sku": sku, "url": info.get("url")})
                    _upsert(db, sku, ch, external_id=info.get("external_id"), url=info.get("url"), status="delete_queued",
                            note="Eliminación en cola del bot TikTok del PC")
                    out["queued_tiktok"] = out.get("queued_tiktok", [])
                    out["queued_tiktok"].append({"sku": sku, "channel": ch, "url": info.get("url")})
                elif ch == "pulga":
                    from app.api.routes.admin import _enqueue_bridge_command

                    _enqueue_bridge_command(db, "PG_DELETE", {"sku": sku, "url": info.get("url")})
                    _upsert(db, sku, ch, external_id=info.get("external_id"), url=info.get("url"), status="delete_queued",
                            note="Eliminación en cola del bot Pulga.cl del PC")
                    out["queued_pulga"] = out.get("queued_pulga", [])
                    out["queued_pulga"].append({"sku": sku, "channel": ch, "url": info.get("url")})
                elif ch == "amazon":
                    from app.api.routes.amazon import amazon_mark_zero_stock

                    amz_res = amazon_mark_zero_stock(db, sku, delete_listing=True)
                    out.setdefault("amazon", []).append(amz_res)
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": ch, "error": str(exc)[:200]})
        db.commit()
    return out


@router.post("/integrations/channels/delete")
def channels_delete(
    body: ChannelDeleteBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    chans = [c for c in body.channels if c in CHANNELS]
    return {"ok": True, **retire_skus(db, body.skus, chans)}


def mark_skus_sold(db: Session, items: list[dict]) -> dict:
    """Marca productos como vendidos en Marketplace (bot PC) y los elimina de Instagram (bot PC) y Página FB."""
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_channel_table(db)
    skus = [str(it.get("sku") or "").strip() for it in items if it.get("sku")]
    rows = _load_channel_rows(db, skus)
    out: dict = {"marketplace": [], "instagram": [], "facebook_page": [], "pc_online": False, "failed": []}

    for it in items:
        sku = str(it.get("sku") or "").strip()
        title = str(it.get("title") or "").strip()
        if not sku:
            continue

        # 1. Facebook Marketplace -> marcar como vendido (+ calificar comprador 5★)
        mp_info = rows.get((sku, "marketplace"))
        if mp_info and mp_info.get("status") not in ("sold", "deleted"):
            try:
                rate_buyer = bool(it.get("rate_buyer", True))
                buyer_name = str(it.get("buyer_name") or "").strip() or None
                rating_stars = max(1, min(5, int(it.get("rating_stars") or 5)))
                pc_on = _enqueue_bridge_command(
                    db,
                    "MP_MARK_SOLD",
                    {
                        "sku": sku,
                        "title": title,
                        "url": mp_info.get("url"),
                        "external_id": mp_info.get("external_id"),
                        "rate_buyer": rate_buyer,
                        "buyer_name": buyer_name,
                        "rating_stars": rating_stars,
                    },
                )
                if pc_on:
                    out["pc_online"] = True
                if rate_buyer:
                    who = f" ({buyer_name})" if buyer_name else ""
                    mp_note = f"Marcando como vendido y calificando {rating_stars}★ al comprador{who} en Marketplace (bot PC)"
                else:
                    mp_note = "Marcando como vendido en Marketplace (bot PC)"
                _upsert(
                    db,
                    sku,
                    "marketplace",
                    external_id=mp_info.get("external_id"),
                    url=mp_info.get("url"),
                    status="sold_queued",
                    note=mp_note,
                )
                out["marketplace"].append({"sku": sku, "status": "sold_queued", "rate_buyer": rate_buyer, "rating_stars": rating_stars})
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "marketplace", "error": str(exc)[:200]})

        # 2. Instagram -> eliminar publicación
        ig_info = rows.get((sku, "instagram"))
        if ig_info and ig_info.get("status") not in ("deleted", "delete_queued"):
            try:
                pc_on = _enqueue_bridge_command(
                    db,
                    "IG_DELETE",
                    {"sku": sku, "url": ig_info.get("url")},
                )
                if pc_on:
                    out["pc_online"] = True
                _upsert(
                    db,
                    sku,
                    "instagram",
                    external_id=ig_info.get("external_id"),
                    url=ig_info.get("url"),
                    status="delete_queued",
                    note="Eliminación por venta en cola del bot IG del PC",
                )
                out["instagram"].append({"sku": sku, "status": "delete_queued"})
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "instagram", "error": str(exc)[:200]})

        # 3. Página de Facebook (best-effort vía Graph API, fallback a bot Selenium del PC)
        fp_info = rows.get((sku, "facebook_page"))
        if fp_info and fp_info.get("status") not in ("deleted", "delete_queued"):
            deleted_fp = False
            if fp_info.get("external_id"):
                try:
                    tok = _integration(db, PlatformType.FACEBOOK).credential_3
                    if tok:
                        with httpx.Client(timeout=15) as c:
                            r = c.delete(f"{sm.GRAPH_BASE}/{fp_info['external_id']}", params={"access_token": tok})
                        data = r.json()
                        if data.get("success") or r.status_code == 200:
                            _upsert(db, sku, "facebook_page", external_id=None, url=None, status="deleted", note="Eliminado por venta")
                            out["facebook_page"].append({"sku": sku, "status": "deleted"})
                            deleted_fp = True
                except Exception:  # noqa: BLE001
                    deleted_fp = False
            if not deleted_fp:
                try:
                    pc_on = _enqueue_bridge_command(
                        db,
                        "FP_DELETE",
                        {"sku": sku, "url": fp_info.get("url")},
                    )
                    if pc_on:
                        out["pc_online"] = True
                    _upsert(
                        db,
                        sku,
                        "facebook_page",
                        external_id=fp_info.get("external_id"),
                        url=fp_info.get("url"),
                        status="delete_queued",
                        note="Eliminación por venta en cola del bot Página FB del PC",
                    )
                    out["facebook_page"].append({"sku": sku, "status": "delete_queued"})
                except Exception as exc:  # noqa: BLE001
                    out["failed"].append({"sku": sku, "channel": "facebook_page", "error": str(exc)[:200]})

        # 4. Yapo.cl -> eliminar / marcar vendido
        yp_info = rows.get((sku, "yapo"))
        if yp_info and yp_info.get("status") not in ("deleted", "delete_queued"):
            try:
                pc_on = _enqueue_bridge_command(
                    db,
                    "YP_DELETE",
                    {"sku": sku, "title": title, "url": yp_info.get("url")},
                )
                if pc_on:
                    out["pc_online"] = True
                _upsert(
                    db,
                    sku,
                    "yapo",
                    external_id=yp_info.get("external_id"),
                    url=yp_info.get("url"),
                    status="delete_queued",
                    note="Eliminación por venta en cola del bot Yapo.cl",
                )
                out.setdefault("yapo", []).append({"sku": sku, "status": "delete_queued"})
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "yapo", "error": str(exc)[:200]})

        # 5. TikTok -> encolar retiro por venta
        tt_info = rows.get((sku, "tiktok"))
        if tt_info and tt_info.get("status") not in ("deleted", "delete_queued"):
            try:
                pc_on = _enqueue_bridge_command(
                    db,
                    "TT_DELETE",
                    {"sku": sku, "url": tt_info.get("url")},
                )
                if pc_on:
                    out["pc_online"] = True
                _upsert(
                    db,
                    sku,
                    "tiktok",
                    external_id=tt_info.get("external_id"),
                    url=tt_info.get("url"),
                    status="delete_queued",
                    note="Eliminación por venta en cola del bot TikTok",
                )
                out.setdefault("tiktok", []).append({"sku": sku, "status": "delete_queued"})
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "tiktok", "error": str(exc)[:200]})

        # 6. Pulga.cl -> eliminar / marcar vendido
        pg_info = rows.get((sku, "pulga"))
        if pg_info and pg_info.get("status") not in ("deleted", "delete_queued"):
            try:
                pc_on = _enqueue_bridge_command(
                    db,
                    "PG_DELETE",
                    {"sku": sku, "title": title, "url": pg_info.get("url")},
                )
                if pc_on:
                    out["pc_online"] = True
                _upsert(
                    db,
                    sku,
                    "pulga",
                    external_id=pg_info.get("external_id"),
                    url=pg_info.get("url"),
                    status="delete_queued",
                    note="Eliminación por venta en cola del bot Pulga.cl",
                )
                out.setdefault("pulga", []).append({"sku": sku, "status": "delete_queued"})
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "pulga", "error": str(exc)[:200]})

        # 7. Amazon Seller Central -> stock 0 vía SP-API (o pendiente manual TSV)
        amz_info = rows.get((sku, "amazon"))
        if amz_info and amz_info.get("status") not in ("deleted", "sold"):
            try:
                from app.api.routes.amazon import amazon_mark_zero_stock

                amz_res = amazon_mark_zero_stock(db, sku, delete_listing=False)
                out.setdefault("amazon", []).append(amz_res)
            except Exception as exc:  # noqa: BLE001
                out["failed"].append({"sku": sku, "channel": "amazon", "error": str(exc)[:200]})

    db.commit()
    return out


# ── Escanear publicaciones existentes (IG / Página FB) y vincularlas a productos ──

def _caption_info(caption: str) -> tuple[str, str] | None:
    """Del bloque 'Info:' extrae (obra, tomos) de la línea CSV 'Obra,Editorial,Tomos,Estado,Precio'."""
    lines = [l.strip() for l in (caption or "").splitlines()]
    try:
        i = next(k for k, l in enumerate(lines) if l.lower().startswith("info"))
    except StopIteration:
        return None
    for l in lines[i + 1:]:
        if l.count(",") >= 3 and not l.startswith("‐") and not l.startswith("http"):
            parts = [x.strip() for x in l.split(",")]
            return parts[0], parts[2]
    return None


def _match_product(obra: str, tomos: str, catalog: list[tuple[Product, str]]) -> Product | None:
    n_obra = _norm(obra)
    if len(n_obra) < 3:
        return None
    nums = set(re.findall(r"\d+", tomos or ""))
    cands = []
    for p, n_title in catalog:
        if n_obra in n_title:
            title_nums = set(re.findall(r"\d+", p.title))
            if not nums or not title_nums or nums == title_nums or nums <= title_nums:
                cands.append(p)
    return cands[0] if len(cands) == 1 else None


@router.post("/integrations/channels/scan")
def channels_scan_existing(
    source: str = Query(..., pattern="^(instagram|facebook_page)$"),
    max_items: int = Query(200, ge=1, le=500),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Lee tus publicaciones actuales y marca como 'ya publicado' los productos que coinciden (evita duplicar)."""
    ensure_channel_table(db)
    products = db.scalars(select(Product).where(Product.is_active.is_(True))).all()
    catalog = [(p, _norm(p.title)) for p in products]

    media: list[dict] = []
    try:
        if source == "instagram":
            row = _integration(db, PlatformType.INSTAGRAM)
            url = f"{sm.GRAPH_BASE}/{row.credential_2}/media"
            params = {"fields": "id,caption,permalink,timestamp", "limit": 50, "access_token": row.credential_1}
        else:
            row = _integration(db, PlatformType.FACEBOOK)
            url = f"{sm.GRAPH_BASE}/{row.credential_4}/posts"
            params = {"fields": "id,message,permalink_url,created_time", "limit": 50, "access_token": row.credential_3}
        while url and len(media) < max_items:
            with httpx.Client(timeout=20) as c:
                r = c.get(url, params=params)
            data = r.json()
            if "error" in data:
                raise ValueError(data["error"].get("message", "Error de Meta"))
            media.extend(data.get("data", []))
            url = (data.get("paging") or {}).get("next")
            params = None
    except (ValueError, HTTPException) as exc:
        if source == "instagram":
            from app.api.routes.admin import _enqueue_bridge_command

            pc_online = _enqueue_bridge_command(db, "IG_SCAN", {"source": "instagram"})
            db.commit()
            return {
                "ok": True,
                "queued_pc": True,
                "pc_online": pc_online,
                "scanned": 0,
                "linked": 0,
                "unmatched": [],
                "message": "La API de Meta está bloqueada; el escaneo de @alpacachino_store se envió al bot local del PC.",
            }
        if source == "facebook_page":
            from app.api.routes.admin import _enqueue_bridge_command

            pc_online = _enqueue_bridge_command(db, "FP_SCAN", {"source": "facebook_page"})
            db.commit()
            return {
                "ok": True,
                "queued_pc": True,
                "pc_online": pc_online,
                "scanned": 0,
                "linked": 0,
                "unmatched": [],
                "message": "La API de Meta está bloqueada; el escaneo de la Página de Facebook se envió al bot local del PC.",
            }
        raise HTTPException(502, str(exc)) from exc

    linked, unmatched = [], []
    for m in media[:max_items]:
        cap = m.get("caption") or m.get("message") or ""
        info = _caption_info(cap)
        if not info:
            continue
        prod = _match_product(info[0], info[1], catalog)
        link = m.get("permalink") or m.get("permalink_url")
        if prod:
            _upsert(db, prod.sku, source, external_id=str(m["id"]), url=link, status="published")
            linked.append({"sku": prod.sku, "title": prod.title, "url": link})
        else:
            unmatched.append({"obra": info[0], "tomos": info[1], "url": link})
    db.commit()
    return {"ok": True, "scanned": len(media), "linked": len(linked), "unmatched": unmatched[:40], "linked_items": linked[:40]}
