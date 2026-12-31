"""API routes for product catalog (public and admin)."""

import io
import logging
import uuid

import httpx
from typing import Optional

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, text
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_admin
from app.core.config import settings
from app.core.text import slugify
from app.db.session import get_db
from app.models.forum import ForumPost
from app.models.product import Product, Category, Inventory
from app.schemas.product import (
    CategoryCreate,
    CategoryOut,
    CategoryUpdate,
    LotItemIn,
    ProductCreate,
    ProductOut,
    ProductPage,
    ProductUpdate,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/products", tags=["catalog"])

ALLOWED_COVER_TYPES = {"image/jpeg", "image/png", "image/webp"}


def _supabase_auth_headers() -> dict[str, str]:
    """Cabeceras de autenticación para la API de Supabase Storage.

    Las claves nuevas (``sb_secret_…``) no son JWT: Storage las rechaza como
    ``Authorization: Bearer`` («Invalid Compact JWS») y deben ir en ``apikey``.
    Las claves antiguas (JWT ``service_role``) siguen usando Bearer.
    """
    key = settings.SUPABASE_SECRET_KEY
    if key.startswith("sb_"):
        return {"apikey": key}
    return {"apikey": key, "Authorization": f"Bearer {key}"}


_GALLERY_DDL = """
CREATE TABLE IF NOT EXISTS product_gallery_images (
    id serial PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    url text NOT NULL,
    original_url text,
    position integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_product_gallery_pid ON product_gallery_images(product_id, position);
"""
_gallery_ddl_done = False


def ensure_gallery_table(db: Session) -> None:
    global _gallery_ddl_done
    if _gallery_ddl_done:
        return
    db.execute(text(_GALLERY_DDL))
    db.execute(text("ALTER TABLE product_gallery_images ADD COLUMN IF NOT EXISTS original_url text"))
    db.execute(text("ALTER TABLE product_gallery_images ENABLE ROW LEVEL SECURITY"))
    db.commit()
    _gallery_ddl_done = True


def _gallery_map_for(db: Session, product_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    if not product_ids:
        return {}
    ensure_gallery_table(db)
    rows = db.execute(
        text(
            "SELECT product_id, url FROM product_gallery_images "
            "WHERE product_id = ANY(:pids) ORDER BY position ASC, id ASC"
        ),
        {"pids": product_ids},
    ).all()
    out: dict[uuid.UUID, list[str]] = {}
    for pid_raw, url in rows:
        pid = pid_raw if isinstance(pid_raw, uuid.UUID) else uuid.UUID(str(pid_raw))
        out.setdefault(pid, []).append(url)
    return out


def _gallery_originals_map_for(db: Session, product_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    if not product_ids:
        return {}
    ensure_gallery_table(db)
    rows = db.execute(
        text(
            "SELECT product_id, COALESCE(original_url, url) FROM product_gallery_images "
            "WHERE product_id = ANY(:pids) ORDER BY position ASC, id ASC"
        ),
        {"pids": product_ids},
    ).all()
    out: dict[uuid.UUID, list[str]] = {}
    for pid_raw, orig_u in rows:
        pid = pid_raw if isinstance(pid_raw, uuid.UUID) else uuid.UUID(str(pid_raw))
        out.setdefault(pid, []).append(orig_u)
    return out


def _replace_gallery(db: Session, product_id: uuid.UUID, urls: list[str], cover_url: str | None) -> list[str]:
    ensure_gallery_table(db)
    prev_rows = db.execute(
        text("SELECT url, original_url FROM product_gallery_images WHERE product_id = :pid"),
        {"pid": product_id},
    ).all()
    prev_orig: dict[str, str] = {}
    for p_url, p_orig in prev_rows:
        if p_url and p_orig:
            prev_orig[str(p_url)] = str(p_orig)
        elif p_url and "-marked-" not in str(p_url):
            prev_orig[str(p_url)] = str(p_url)

    clean: list[str] = []
    seen: set[str] = set()
    if cover_url:
        seen.add(cover_url.strip())
    for u in urls:
        s = (u or "").strip()
        if s and s not in seen and len(clean) < 9:
            seen.add(s)
            clean.append(s)
    db.execute(text("DELETE FROM product_gallery_images WHERE product_id = :pid"), {"pid": product_id})
    for pos, u in enumerate(clean):
        orig_u = prev_orig.get(u) or (u if "-marked-" not in u else None)
        db.execute(
            text(
                "INSERT INTO product_gallery_images (product_id, url, original_url, position) "
                "VALUES (:pid, :url, :orig, :pos)"
            ),
            {"pid": product_id, "url": u, "orig": orig_u, "pos": pos},
        )
    return clean


_LOT_ITEMS_DDL = """
CREATE TABLE IF NOT EXISTS product_lot_items (
    id serial PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    volume_label text NOT NULL,
    unit_price numeric(12,2) NOT NULL DEFAULT 0,
    condition text NOT NULL DEFAULT 'Buen estado',
    details text,
    publisher text,
    language text NOT NULL DEFAULT 'Español',
    is_sold boolean NOT NULL DEFAULT false,
    mark_x double precision,
    mark_y double precision,
    mark_size double precision NOT NULL DEFAULT 0.14,
    photo_index integer NOT NULL DEFAULT 0,
    position integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_product_lot_items_pid ON product_lot_items(product_id, position);
CREATE TABLE IF NOT EXISTS product_cover_originals (
    product_id uuid PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    original_cover_url text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
"""
_lot_ddl_done = False


def ensure_lot_items_table(db: Session) -> None:
    global _lot_ddl_done
    if _lot_ddl_done:
        return
    db.execute(text(_LOT_ITEMS_DDL))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS publisher text"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'Español'"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS ref_price numeric(12,0)"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS ref_url text"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS ref_source text NOT NULL DEFAULT 'buscalibre'"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS ref_updated_at timestamptz"))
    db.execute(text("ALTER TABLE product_lot_items ADD COLUMN IF NOT EXISTS photo_index integer NOT NULL DEFAULT 0"))
    db.execute(text("ALTER TABLE product_lot_items ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE product_cover_originals ENABLE ROW LEVEL SECURITY"))
    db.commit()
    _lot_ddl_done = True


def _active_affiliate_id(db: Session) -> str:
    try:
        from app.api.routes.reference_pricing import DEFAULT_AFFILIATE_ID, get_ref_pricing_config

        return get_ref_pricing_config(db).get("affiliate_id") or DEFAULT_AFFILIATE_ID
    except Exception:
        return "eca8fc2a1ffd96a20372"


def _lot_items_map_for(db: Session, product_ids: list[uuid.UUID], affiliate_id: str | None = None) -> dict[uuid.UUID, list[dict]]:
    if not product_ids:
        return {}
    ensure_lot_items_table(db)
    from app.api.routes.reference_pricing import ensure_buscalibre_affiliate_url

    aff = affiliate_id or _active_affiliate_id(db)
    rows = db.execute(
        text(
            "SELECT id, product_id, volume_label, unit_price, condition, details, "
            "       is_sold, mark_x, mark_y, mark_size, position, publisher, COALESCE(language, 'Español'), "
            "       ref_price, ref_url, COALESCE(ref_source, 'buscalibre'), COALESCE(photo_index, 0) "
            "FROM product_lot_items "
            "WHERE product_id = ANY(:pids) ORDER BY position ASC, id ASC"
        ),
        {"pids": product_ids},
    ).all()
    out: dict[uuid.UUID, list[dict]] = {}
    for r in rows:
        pid = r[1] if isinstance(r[1], uuid.UUID) else uuid.UUID(str(r[1]))
        out.setdefault(pid, []).append(
            {
                "id": int(r[0]),
                "volume_label": r[2],
                "unit_price": float(r[3] or 0),
                "condition": r[4] or "Buen estado",
                "details": r[5],
                "is_sold": bool(r[6]),
                "mark_x": float(r[7]) if r[7] is not None else None,
                "mark_y": float(r[8]) if r[8] is not None else None,
                "mark_size": float(r[9]) if r[9] is not None else 0.14,
                "position": int(r[10] or 0),
                "publisher": r[11],
                "language": r[12] or "Español",
                "ref_price": int(r[13]) if r[13] is not None else None,
                "ref_url": ensure_buscalibre_affiliate_url(r[14], aff) if r[14] else None,
                "ref_source": r[15] or "buscalibre",
                "photo_index": int(r[16] or 0),
            }
        )
    return out


def _originals_map_for(db: Session, product_ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not product_ids:
        return {}
    ensure_lot_items_table(db)
    rows = db.execute(
        text("SELECT product_id, original_cover_url FROM product_cover_originals WHERE product_id = ANY(:pids)"),
        {"pids": product_ids},
    ).all()
    out: dict[uuid.UUID, str] = {}
    for pid_raw, url in rows:
        pid = pid_raw if isinstance(pid_raw, uuid.UUID) else uuid.UUID(str(pid_raw))
        out[pid] = url
    return out


def _save_original_cover(db: Session, product_id: uuid.UUID, url: str | None) -> None:
    if not url or "-marked-" in url:
        return
    ensure_lot_items_table(db)
    db.execute(
        text(
            "INSERT INTO product_cover_originals (product_id, original_cover_url, updated_at) "
            "VALUES (:pid, :url, now()) "
            "ON CONFLICT (product_id) DO UPDATE SET original_cover_url = EXCLUDED.original_cover_url, updated_at = now()"
        ),
        {"pid": product_id, "url": url},
    )


def _combine_lot_publishers(items: list[dict]) -> str | None:
    """Combina las editoriales únicas de los tomos disponibles (o de todos si todos se vendieron)."""
    pool = [it for it in items if not it.get("is_sold")] or items
    seen: set[str] = set()
    pubs: list[str] = []
    for it in pool:
        raw = str(it.get("publisher") or "").strip()
        if not raw:
            continue
        key = raw.lower()
        if key not in seen:
            seen.add(key)
            pubs.append(raw)
    if not pubs:
        return None
    if len(pubs) == 1:
        return pubs[0][:120]
    if len(pubs) == 2:
        return f"{pubs[0]} y {pubs[1]}"[:120]
    return f"{', '.join(pubs[:-1])} y {pubs[-1]}"[:120]


def _replace_lot_items(db: Session, product_id: uuid.UUID, items: list[LotItemIn]) -> list[dict]:
    ensure_lot_items_table(db)
    from app.api.routes.reference_pricing import ensure_buscalibre_affiliate_url

    aff = _active_affiliate_id(db)
    db.execute(text("DELETE FROM product_lot_items WHERE product_id = :pid"), {"pid": product_id})
    saved: list[dict] = []
    for pos, it in enumerate(items):
        label = (it.volume_label or "").strip()
        if not label:
            continue
        pub = (it.publisher or "").strip()[:120] or None
        lang = (it.language or "Español").strip()[:30] or "Español"
        cond = (it.condition or "Buen estado").strip()[:40]
        details = (it.details or "").strip() or None
        mark_x = float(it.mark_x) if it.mark_x is not None else None
        mark_y = float(it.mark_y) if it.mark_y is not None else None
        mark_size = float(it.mark_size or 0.14)
        ref_price_val = int(it.ref_price) if it.ref_price is not None and int(it.ref_price) > 0 else None
        ref_url_val = ensure_buscalibre_affiliate_url(it.ref_url, aff) if it.ref_url else None
        ref_src_val = (it.ref_source or "manual").strip()[:40] if ref_price_val or ref_url_val else "buscalibre"
        photo_idx = max(0, min(9, int(getattr(it, "photo_index", 0) or 0)))
        row = db.execute(
            text(
                "INSERT INTO product_lot_items "
                "(product_id, volume_label, publisher, language, unit_price, condition, details, is_sold, "
                " mark_x, mark_y, mark_size, photo_index, position, ref_price, ref_url, ref_source, updated_at) "
                "VALUES (:pid, :label, :pub, :lang, :price, :cond, :details, :sold, :mx, :my, :ms, :pidx, :pos, :rp, :ru, :rs, now()) "
                "RETURNING id"
            ),
            {
                "pid": product_id,
                "label": label[:80],
                "pub": pub,
                "lang": lang,
                "price": it.unit_price,
                "cond": cond,
                "details": details,
                "sold": bool(it.is_sold),
                "mx": mark_x,
                "my": mark_y,
                "ms": mark_size,
                "pidx": photo_idx,
                "pos": pos,
                "rp": ref_price_val,
                "ru": ref_url_val,
                "rs": ref_src_val,
            },
        ).first()
        saved.append(
            {
                "id": int(row[0]) if row else None,
                "volume_label": label[:80],
                "publisher": pub,
                "language": lang,
                "unit_price": float(it.unit_price or 0),
                "condition": cond,
                "details": details,
                "is_sold": bool(it.is_sold),
                "mark_x": mark_x,
                "mark_y": mark_y,
                "mark_size": mark_size,
                "photo_index": photo_idx,
                "position": pos,
                "ref_price": ref_price_val,
                "ref_url": ref_url_val,
                "ref_source": ref_src_val,
            }
        )
    return saved


def _render_marked_cover(original_url: str, sku: str, sold_items: list[dict], suffix: str = "marked") -> str | None:
    """Estampa una X roja nítida sobre la portada limpia para cada tomo vendido con coordenadas."""
    if not original_url or not sold_items:
        return None
    if not settings.SUPABASE_URL or not settings.SUPABASE_SECRET_KEY:
        return None
    try:
        from PIL import Image, ImageDraw, ImageOps

        dl = httpx.get(original_url, timeout=15)
        if dl.status_code != 200:
            logger.warning("No se pudo descargar portada original para %s (%s)", sku, dl.status_code)
            return None
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(dl.content))).convert("RGBA")
        w, h = img.size
        overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        for it in sold_items:
            mx = it.get("mark_x")
            my = it.get("mark_y")
            if mx is None or my is None:
                continue
            cx = float(mx) * w
            cy = float(my) * h
            ms = float(it.get("mark_size") or 0.14)
            r = max(12.0, min(w, h) * ms * 0.5)
            x1, y1 = cx - r, cy - r
            x2, y2 = cx + r, cy + r

            stroke_bg = max(7, int(r * 0.34))
            stroke_fg = max(4, int(r * 0.22))
            rb = stroke_bg / 2.0
            rf = stroke_fg / 2.0

            # Sombra / borde oscuro para contraste sobre cualquier portada
            bg_col = (0, 0, 0, 200)
            draw.line((x1, y1, x2, y2), fill=bg_col, width=stroke_bg)
            draw.line((x1, y2, x2, y1), fill=bg_col, width=stroke_bg)
            for px, py in ((x1, y1), (x2, y2), (x1, y2), (x2, y1)):
                draw.ellipse((px - rb, py - rb, px + rb, py + rb), fill=bg_col)

            # X roja brillante
            fg_col = (225, 29, 72, 245)
            draw.line((x1, y1, x2, y2), fill=fg_col, width=stroke_fg)
            draw.line((x1, y2, x2, y1), fill=fg_col, width=stroke_fg)
            for px, py in ((x1, y1), (x2, y2), (x1, y2), (x2, y1)):
                draw.ellipse((px - rf, py - rf, px + rf, py + rf), fill=fg_col)

        composed = Image.alpha_composite(img, overlay).convert("RGB")
        buf = io.BytesIO()
        composed.save(buf, format="WEBP", quality=88)

        bucket = settings.SUPABASE_STORAGE_BUCKET
        key = f"{sku}-{suffix}-{uuid.uuid4().hex[:8]}.webp"
        put_url = f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        resp = httpx.post(
            put_url,
            content=buf.getvalue(),
            headers={**_supabase_auth_headers(), "Content-Type": "image/webp", "x-upsert": "true"},
            timeout=25,
        )
        if resp.status_code not in (200, 201):
            logger.warning("No se pudo subir portada marcada %s (%s): %s", sku, resp.status_code, resp.text[:180])
            return None
        return f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{bucket}/{key}"
    except Exception:
        logger.exception("Error renderizando X sobre portada de %s", sku)
        return None


def _apply_lot_sold_marks_to_photos(
    db: Session,
    product: Product,
    saved_lot: list[dict],
    orig_cover_url: str | None,
    gallery_urls: list[str],
    render_sold_marks: bool,
) -> tuple[list[str], bool]:
    """Estampa X rojas sobre la portada (photo_index=0) y fotos extra (photo_index>=1)."""
    sold_by_photo: dict[int, list[dict]] = {}
    for it in saved_lot:
        if it.get("is_sold") and it.get("mark_x") is not None and it.get("mark_y") is not None:
            pidx = max(0, int(it.get("photo_index") or 0))
            sold_by_photo.setdefault(pidx, []).append(it)

    # Foto 0 (portada principal)
    orig_for_render = orig_cover_url or (product.cover_url if product.cover_url and "-marked-" not in product.cover_url else None)
    cover_sold = sold_by_photo.get(0, [])
    if render_sold_marks and cover_sold and orig_for_render:
        marked = _render_marked_cover(orig_for_render, product.sku, cover_sold, suffix="marked")
        if marked:
            product.cover_url = marked
    elif not cover_sold and orig_cover_url and product.cover_url and "-marked-" in product.cover_url:
        product.cover_url = orig_cover_url

    # Fotos adicionales (photo_index >= 1 -> gallery_urls[photo_index - 1])
    updated_gallery = list(gallery_urls)
    gallery_changed = False
    if updated_gallery:
        ensure_gallery_table(db)
        rows = db.execute(
            text("SELECT id, position, url, original_url FROM product_gallery_images WHERE product_id = :pid ORDER BY position ASC, id ASC"),
            {"pid": product.id},
        ).all()
        for row_id, pos, cur_u, orig_u in rows:
            idx = int(pos or 0)
            pidx = idx + 1
            slot_sold = sold_by_photo.get(pidx, [])
            clean_u = orig_u or (cur_u if cur_u and "-marked-" not in cur_u else None)
            if render_sold_marks and slot_sold and clean_u:
                marked_ex = _render_marked_cover(clean_u, product.sku, slot_sold, suffix=f"marked-p{pidx}")
                if marked_ex and marked_ex != cur_u:
                    db.execute(
                        text("UPDATE product_gallery_images SET url = :u, original_url = :orig WHERE id = :rid"),
                        {"u": marked_ex, "orig": clean_u, "rid": row_id},
                    )
                    if idx < len(updated_gallery):
                        updated_gallery[idx] = marked_ex
                    gallery_changed = True
            elif not slot_sold and clean_u and cur_u and "-marked-" in str(cur_u) and clean_u != cur_u:
                db.execute(
                    text("UPDATE product_gallery_images SET url = :u WHERE id = :rid"),
                    {"u": clean_u, "rid": row_id},
                )
                if idx < len(updated_gallery):
                    updated_gallery[idx] = clean_u
                gallery_changed = True

    return updated_gallery, gallery_changed


def _retire_absorbed_products(
    db: Session,
    absorb_ids: list[str],
    keep_product_id: uuid.UUID,
    target_sku: str,
) -> dict:
    """Al fusionar productos en un pack, marca los absorbidos como vendidos/retirados en todos los canales."""
    clean_pids: list[uuid.UUID] = []
    seen: set[uuid.UUID] = {keep_product_id}
    for raw_id in absorb_ids or []:
        try:
            other_pid = uuid.UUID(str(raw_id).strip())
        except ValueError:
            continue
        if other_pid in seen:
            continue
        seen.add(other_pid)
        clean_pids.append(other_pid)

    if not clean_pids:
        return {"absorbed": [], "channels": {}}

    ensure_lot_items_table(db)
    absorbed_items: list[dict] = []
    for other_pid in clean_pids:
        other = db.get(Product, other_pid)
        if not other:
            continue
        other.is_active = False
        if other.inventory:
            other.inventory.quantity = 0
        db.execute(
            text("UPDATE product_lot_items SET is_sold = true, updated_at = now() WHERE product_id = :pid"),
            {"pid": other.id},
        )
        absorbed_items.append({"id": str(other.id), "sku": other.sku, "title": other.title})

    if not absorbed_items:
        return {"absorbed": [], "channels": {}}

    db.commit()
    logger.info("Pack %s absorbió %d producto(s): %s", target_sku, len(absorbed_items), [x["sku"] for x in absorbed_items])

    ch_res: dict = {}
    try:
        from app.api.routes.admin_channels import mark_skus_sold

        ch_res = mark_skus_sold(db, [{"sku": x["sku"], "title": x["title"]} for x in absorbed_items])
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        logger.warning("Error sincronizando venta de productos absorbidos en %s: %s", target_sku, exc)
        ch_res = {"error": str(exc)[:200]}

    try:
        from app.api.routes.google_drive import trigger_realtime_drive_sold

        trigger_realtime_drive_sold(db, [x["sku"] for x in absorbed_items])
    except Exception:  # noqa: BLE001
        pass

    return {"absorbed": absorbed_items, "channels": ch_res}


def _normalize_sale_mode(
    sale_mode: str | None,
    sell_separately: bool | None,
    current_mode: str = "separable",
) -> tuple[str, bool]:
    valid = ("separable", "lot_only", "single_volume")
    if sale_mode in valid:
        return sale_mode, (sale_mode != "lot_only")
    if sell_separately is False:
        return "lot_only", False
    if sell_separately is True:
        return (current_mode if current_mode == "single_volume" else "separable"), True
    cur = current_mode if current_mode in valid else "separable"
    return cur, (cur != "lot_only")


def _product_out(
    p: Product,
    rating_avg: float | None = None,
    reviews_count: int = 0,
    extra_images: list[str] | None = None,
    original_extra_images: list[str] | None = None,
    channels: dict[str, dict] | None = None,
    lot_items: list[dict] | None = None,
    original_cover_url: str | None = None,
    affiliate_id: str | None = None,
    series_info: dict | None = None,
) -> ProductOut:
    from app.api.routes.reference_pricing import compute_ref_metrics

    inv = p.inventory
    li = lot_items or []
    ref_m = compute_ref_metrics(int(p.price or 0), p.title, p.publisher, li, affiliate_id=affiliate_id)
    ex = extra_images or []
    ex_orig = original_extra_images if original_extra_images is not None else [u for u in ex if u and "-marked-" not in u]
    return ProductOut(
        id=p.id,
        sku=p.sku,
        title=p.title,
        author=p.author,
        publisher=p.publisher,
        isbn=p.isbn,
        description=p.description,
        price=p.price,
        cover_url=p.cover_url,
        original_cover_url=original_cover_url or (p.cover_url if p.cover_url and "-marked-" not in p.cover_url else None),
        category_id=p.category_id,
        category=p.category,
        inventory_quantity=inv.quantity if inv else 0,
        inventory_reserved=inv.reserved if inv else 0,
        rating_avg=rating_avg,
        reviews_count=reviews_count,
        extra_images=ex,
        original_extra_images=ex_orig,
        lot_items=li,
        channels=channels or {},
        ref_total_price=ref_m["ref_total_price"],
        savings_amount=ref_m["savings_amount"],
        savings_percent=ref_m["savings_percent"],
        ref_url=ref_m["ref_url"],
        ref_volumes_count=ref_m["ref_volumes_count"],
        series_info=series_info,
        is_active=p.is_active,
        sell_separately=(
            (getattr(p, "sale_mode", None) or ("lot_only" if not getattr(p, "sell_separately", True) else "separable")) != "lot_only"
        ),
        sale_mode=(
            getattr(p, "sale_mode", None)
            if getattr(p, "sale_mode", None) in ("separable", "lot_only", "single_volume")
            else ("lot_only" if not getattr(p, "sell_separately", True) else "separable")
        ),
        created_at=p.created_at,
    )


def _ratings_for(db: Session, product_ids: list[uuid.UUID]) -> dict:
    """Promedio y cantidad de reseñas visibles por producto (2.2)."""
    if not product_ids:
        return {}
    rows = (
        db.query(
            ForumPost.product_id,
            func.avg(ForumPost.rating),
            func.count(ForumPost.id),
        )
        .filter(
            ForumPost.product_id.in_(product_ids),
            ForumPost.rating.is_not(None),
            ForumPost.is_hidden.is_(False),
        )
        .group_by(ForumPost.product_id)
        .all()
    )
    return {pid: (float(avg) if avg is not None else None, count) for pid, avg, count in rows}


@router.get("", response_model=ProductPage)
def list_products(
    q: str | None = Query(None, max_length=80, description="Búsqueda por título/autor"),
    category: str | None = Query(None, description="Slug de categoría"),
    min_price: int | None = Query(None, ge=0),
    max_price: int | None = Query(None, ge=0),
    in_stock: bool = False,
    sort: str = Query(
        "newest",
        pattern="^(newest|price_asc|price_desc|title)$",
        description="Orden del catálogo",
    ),
    page: int = Query(1, ge=1),
    size: int = Query(12, ge=1, le=48),
    db: Session = Depends(get_db),
):
    stmt = (
        db.query(Product)
        .options(joinedload(Product.category), joinedload(Product.inventory))
        .filter(Product.is_active.is_(True))
    )

    if q:
        like = f"%{q}%"
        stmt = stmt.filter(or_(Product.title.ilike(like), Product.author.ilike(like)))

    if category:
        stmt = stmt.join(Category).filter(Category.slug == category)

    if min_price is not None:
        stmt = stmt.filter(Product.price >= min_price)

    if max_price is not None:
        stmt = stmt.filter(Product.price <= max_price)

    if in_stock:
        stmt = stmt.join(Inventory).filter(Inventory.quantity > 0)

    order_by = {
        "newest": Product.created_at.desc(),
        "price_asc": Product.price.asc(),
        "price_desc": Product.price.desc(),
        "title": Product.title.asc(),
    }[sort]

    total = stmt.count()
    items = stmt.order_by(order_by).offset((page - 1) * size).limit(size).all()
    ratings = _ratings_for(db, [p.id for p in items])
    aff_id = _active_affiliate_id(db)
    lot_map = _lot_items_map_for(db, [p.id for p in items], affiliate_id=aff_id)
    from app.api.routes.series_info import _series_info_map_for
    si_map = _series_info_map_for(db, [p.id for p in items])

    out_items = [
        _product_out(
            p,
            *ratings.get(p.id, (None, 0)),
            lot_items=lot_map.get(p.id, []),
            affiliate_id=aff_id,
            series_info=si_map.get(p.id),
        )
        for p in items
    ]

    return ProductPage(items=out_items, total=total, page=page, size=size)


@router.get("/categories", response_model=list[CategoryOut])
def list_categories(
    include_inactive: bool = False, db: Session = Depends(get_db)
):
    stmt = db.query(Category)
    if not include_inactive:
        stmt = stmt.filter(Category.is_active.is_(True))
    return stmt.order_by(Category.name).all()


# ─── Admin: listado (incluye inactivos) — debe ir antes de /{sku_or_id} ───

@router.get("/admin", response_model=ProductPage)
def list_products_admin(
    q: str | None = Query(None, max_length=80),
    category: str | None = None,
    include_inactive: bool = True,
    fb_status: str | None = Query(None, pattern="^(all|on_fb|not_on_fb|on_ig)$"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin_channels import _load_channel_rows, ensure_channel_table

    ensure_channel_table(db)
    ensure_gallery_table(db)

    total_active = db.query(Product).filter(Product.is_active.is_(True)).count()
    fb_published_skus = [
        r[0]
        for r in db.execute(
            text(
                "SELECT DISTINCT c.sku FROM product_channel_posts c "
                "JOIN products p ON p.sku = c.sku "
                "WHERE p.is_active AND c.channel IN ('marketplace', 'facebook_page') AND c.status = 'published'"
            )
        ).all()
    ]
    fb_queued_skus = [
        r[0]
        for r in db.execute(
            text(
                "SELECT DISTINCT c.sku FROM product_channel_posts c "
                "JOIN products p ON p.sku = c.sku "
                "WHERE p.is_active AND c.channel = 'marketplace' AND c.status IN ('queued', 'edit_queued')"
            )
        ).all()
    ]
    ig_published_skus = [
        r[0]
        for r in db.execute(
            text(
                "SELECT DISTINCT c.sku FROM product_channel_posts c "
                "JOIN products p ON p.sku = c.sku "
                "WHERE p.is_active AND c.channel = 'instagram' AND c.status = 'published'"
            )
        ).all()
    ]

    agg_row = db.execute(
        text(
            "SELECT COALESCE(SUM(c.fb_clicks), 0), "
            "       COALESCE(SUM(c.fb_saves), 0), "
            "       COALESCE(SUM(c.fb_shares), 0), "
            "       COUNT(*) FILTER (WHERE c.url IS NOT NULL AND c.url <> ''), "
            "       MAX(c.metrics_updated_at) "
            "FROM product_channel_posts c "
            "JOIN products p ON p.sku = c.sku "
            "WHERE p.is_active AND c.channel = 'marketplace' AND c.status = 'published'"
        )
    ).first()

    sum_clicks = int(agg_row[0] or 0) if agg_row else 0
    sum_saves = int(agg_row[1] or 0) if agg_row else 0
    sum_shares = int(agg_row[2] or 0) if agg_row else 0
    fb_urls_linked = int(agg_row[3] or 0) if agg_row else 0
    metrics_updated_at = agg_row[4].isoformat() if (agg_row and agg_row[4]) else None

    try:
        import json as _json

        br = db.execute(text("SELECT telemetry_json FROM marketplace_bot_bridge WHERE id = 1")).first()
        if br and br[0]:
            tel = _json.loads(br[0])
            gl = tel.get("mp_insights_global") or {}
            sum_clicks = max(sum_clicks, int(gl.get("clicks") or 0))
            sum_saves = max(sum_saves, int(gl.get("saves") or 0))
            sum_shares = max(sum_shares, int(gl.get("shares") or 0))
            if not metrics_updated_at and gl.get("updated_at"):
                metrics_updated_at = gl.get("updated_at")
    except Exception:
        pass

    store_total_amount = int(
        round(
            float(
                db.execute(text("SELECT COALESCE(SUM(price), 0) FROM products WHERE is_active = true")).scalar() or 0
            )
        )
    )
    marketplace_total_amount = int(
        round(
            float(
                db.execute(
                    text(
                        "SELECT COALESCE(SUM(p.price), 0) FROM products p "
                        "WHERE p.is_active = true AND EXISTS ("
                        "  SELECT 1 FROM product_channel_posts c "
                        "  WHERE c.sku = p.sku AND c.channel = 'marketplace' AND c.status = 'published'"
                        ")"
                    )
                ).scalar()
                or 0
            )
        )
    )
    instagram_total_amount = int(
        round(
            float(
                db.execute(
                    text(
                        "SELECT COALESCE(SUM(p.price), 0) FROM products p "
                        "WHERE p.is_active = true AND EXISTS ("
                        "  SELECT 1 FROM product_channel_posts c "
                        "  WHERE c.sku = p.sku AND c.channel = 'instagram' AND c.status = 'published'"
                        ")"
                    )
                ).scalar()
                or 0
            )
        )
    )

    summary = {
        "total_active": total_active,
        "on_facebook": len(fb_published_skus),
        "queued_facebook": len(set(fb_queued_skus) - set(fb_published_skus)),
        "not_on_facebook": max(0, total_active - len(fb_published_skus)),
        "on_instagram": len(ig_published_skus),
        "store_total_amount": store_total_amount,
        "marketplace_total_amount": marketplace_total_amount,
        "instagram_total_amount": instagram_total_amount,
        "total_fb_clicks": sum_clicks,
        "total_fb_saves": sum_saves,
        "total_fb_shares": sum_shares,
        "fb_urls_linked": fb_urls_linked,
        "metrics_updated_at": metrics_updated_at,
    }

    stmt = db.query(Product).options(
        joinedload(Product.category), joinedload(Product.inventory)
    )
    if not include_inactive or fb_status in ("on_fb", "not_on_fb", "on_ig", "not_on_ig"):
        stmt = stmt.filter(Product.is_active.is_(True))
    if fb_status == "on_fb":
        if fb_published_skus:
            stmt = stmt.filter(Product.sku.in_(fb_published_skus))
        else:
            stmt = stmt.filter(text("1=0"))
    elif fb_status == "not_on_fb":
        if fb_published_skus:
            stmt = stmt.filter(Product.sku.not_in(fb_published_skus))
    elif fb_status == "on_ig":
        if ig_published_skus:
            stmt = stmt.filter(Product.sku.in_(ig_published_skus))
        else:
            stmt = stmt.filter(text("1=0"))
    elif fb_status == "not_on_ig":
        if ig_published_skus:
            stmt = stmt.filter(Product.sku.not_in(ig_published_skus))

    if q:
        like = f"%{q}%"
        stmt = stmt.filter(or_(Product.title.ilike(like), Product.sku.ilike(like)))
    if category:
        stmt = stmt.join(Category).filter(Category.slug == category)

    total = stmt.count()
    items = (
        stmt.order_by(Product.created_at.desc())
        .offset((page - 1) * size)
        .limit(size)
        .all()
    )
    ratings = _ratings_for(db, [p.id for p in items])
    gallery_map = _gallery_map_for(db, [p.id for p in items])
    gallery_orig_map = _gallery_originals_map_for(db, [p.id for p in items])
    aff_id = _active_affiliate_id(db)
    lot_map = _lot_items_map_for(db, [p.id for p in items], affiliate_id=aff_id)
    orig_map = _originals_map_for(db, [p.id for p in items])
    from app.api.routes.series_info import _series_info_map_for
    si_map = _series_info_map_for(db, [p.id for p in items])
    chan_rows = _load_channel_rows(db, [p.sku for p in items])

    out_items = []
    for p in items:
        ch_dict = {}
        for ch_name in ("marketplace", "facebook_page", "instagram", "tiktok", "yapo", "pulga", "amazon"):
            info = chan_rows.get((p.sku, ch_name))
            if info:
                ch_dict[ch_name] = info
        out_items.append(
            _product_out(
                p,
                *ratings.get(p.id, (None, 0)),
                extra_images=gallery_map.get(p.id, []),
                original_extra_images=gallery_orig_map.get(p.id, []),
                channels=ch_dict,
                lot_items=lot_map.get(p.id, []),
                original_cover_url=orig_map.get(p.id),
                affiliate_id=aff_id,
                series_info=si_map.get(p.id),
            )
        )

    return ProductPage(
        items=out_items,
        total=total,
        page=page,
        size=size,
        summary=summary,
    )


@router.post("/admin/upload-images")
async def upload_gallery_images(
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Sube 1 o varias imágenes a Supabase Storage (WebP) para galería/packs de productos."""
    if not settings.SUPABASE_URL or not settings.SUPABASE_SECRET_KEY:
        raise HTTPException(503, "Supabase Storage no está configurado en el servidor.")
    if not files:
        raise HTTPException(400, "Debes enviar al menos una imagen.")

    from PIL import Image, ImageOps

    bucket = settings.SUPABASE_STORAGE_BUCKET
    limit = settings.MAX_COVER_MB * 1024 * 1024
    urls: list[str] = []

    for uf in files[:10]:
        if uf.content_type and uf.content_type not in ALLOWED_COVER_TYPES:
            raise HTTPException(400, f"Formato no permitido ({uf.filename}): usa JPG, PNG o WebP.")
        raw = await uf.read()
        if len(raw) > limit:
            raise HTTPException(400, f"La imagen {uf.filename} supera {settings.MAX_COVER_MB} MB.")
        try:
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
            if max(img.size) > 1400:
                img.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            img.save(out, format="WEBP", quality=85)
            webp = out.getvalue()
        except Exception as exc:
            raise HTTPException(400, f"No se pudo procesar {uf.filename} ({type(exc).__name__}).")

        key = f"gallery/{uuid.uuid4().hex[:14]}.webp"
        put_url = f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        resp = httpx.post(
            put_url,
            content=webp,
            headers={**_supabase_auth_headers(), "Content-Type": "image/webp", "x-upsert": "true"},
            timeout=25,
        )
        if resp.status_code not in (200, 201):
            raise HTTPException(502, f"Supabase Storage respondió {resp.status_code}: {resp.text[:180]}")
        urls.append(f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{bucket}/{key}")

    return {"ok": True, "urls": urls}


@router.get("/{sku_or_id}", response_model=ProductOut)
def get_product(sku_or_id: str, db: Session = Depends(get_db)):
    # Try by UUID first, then by SKU
    try:
        product = (
            db.query(Product)
            .options(joinedload(Product.category), joinedload(Product.inventory))
            .filter(Product.id == uuid.UUID(sku_or_id))
            .first()
        )
    except ValueError:
        product = (
            db.query(Product)
            .options(joinedload(Product.category), joinedload(Product.inventory))
            .filter(Product.sku == sku_or_id)
            .first()
        )

    # Un producto desactivado deja de ser visible por su URL directa.
    if not product or not product.is_active:
        raise HTTPException(404, "Producto no encontrado")

    rating = _ratings_for(db, [product.id]).get(product.id, (None, 0))
    extra = _gallery_map_for(db, [product.id]).get(product.id, [])
    extra_orig = _gallery_originals_map_for(db, [product.id]).get(product.id, [])
    aff_id = _active_affiliate_id(db)
    lot_items = _lot_items_map_for(db, [product.id], affiliate_id=aff_id).get(product.id, [])
    orig_url = _originals_map_for(db, [product.id]).get(product.id)
    from app.api.routes.series_info import _series_info_map_for
    si = _series_info_map_for(db, [product.id]).get(product.id)
    return _product_out(product, *rating, extra_images=extra, original_extra_images=extra_orig, lot_items=lot_items, original_cover_url=orig_url, affiliate_id=aff_id, series_info=si)


# ─── Admin routes ───

@router.post("/admin", response_model=ProductOut, status_code=201)
def create_product(
    payload: ProductCreate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    if db.query(Product).filter(Product.sku == payload.sku).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "El SKU ya existe")

    absorb_ids = list(payload.absorb_product_ids or [])
    create_data = payload.model_dump(exclude={"stock", "extra_images", "lot_items", "series_info", "publish_facebook", "publish_instagram", "publish_yapo", "publish_pulga", "absorb_product_ids"})
    sm, sep = _normalize_sale_mode(create_data.get("sale_mode"), create_data.get("sell_separately"))
    create_data["sale_mode"] = sm
    create_data["sell_separately"] = sep
    product = Product(**create_data)
    db.add(product)
    db.flush()

    db.add(Inventory(product_id=product.id, quantity=payload.stock))
    extra_clean = _replace_gallery(db, product.id, payload.extra_images, product.cover_url) if payload.extra_images else []
    saved_lot: list[dict] = []
    orig_url: str | None = None
    if product.cover_url:
        _save_original_cover(db, product.id, product.cover_url)
        orig_url = product.cover_url
    if payload.lot_items:
        saved_lot = _replace_lot_items(db, product.id, payload.lot_items)
        combined_pub = _combine_lot_publishers(saved_lot)
        if combined_pub and len({(it.get("publisher") or "").strip().lower() for it in saved_lot if (it.get("publisher") or "").strip()}) >= 2:
            product.publisher = combined_pub
        extra_clean, _ = _apply_lot_sold_marks_to_photos(
            db, product, saved_lot, orig_url, extra_clean, render_sold_marks=True
        )
    saved_si = None
    if payload.series_info is not None:
        from app.api.routes.series_info import upsert_series_info
        saved_si = upsert_series_info(db, product.id, payload.series_info.model_dump())
    db.commit()
    db.refresh(product)

    if absorb_ids:
        _retire_absorbed_products(db, absorb_ids, product.id, product.sku)

    if not saved_lot:
        try:
            from app.api.routes.reference_pricing import auto_populate_product_lot_references

            auto_populate_product_lot_references(db, product)
            db.commit()
            saved_lot = _lot_items_map_for(db, [product.id]).get(product.id, [])
        except Exception:  # noqa: BLE001
            db.rollback()

    if payload.publish_facebook and product.cover_url:
        try:
            from app.api.routes.admin import _enqueue_bridge_command
            from app.api.routes.admin_channels import _upsert, ensure_channel_table

            ensure_channel_table(db)
            _enqueue_bridge_command(db, "MP_ENQUEUE", {"skus": [product.sku]})
            _upsert(db, product.sku, "marketplace", external_id=None, url=None, status="queued", note="En cola del bot del PC")
            db.commit()
        except Exception:  # noqa: BLE001
            db.rollback()

    if payload.publish_instagram and product.cover_url:
        try:
            from app.api.routes.admin import _enqueue_bridge_command
            from app.api.routes.admin_channels import _upsert, ensure_channel_table

            ensure_channel_table(db)
            _enqueue_bridge_command(db, "IG_ENQUEUE", {"skus": [product.sku]})
            _upsert(db, product.sku, "instagram", external_id=None, url=None, status="queued", note="En cola del bot IG del PC")
            db.commit()
        except Exception:  # noqa: BLE001
            db.rollback()

    if payload.publish_yapo and product.cover_url:
        try:
            from app.api.routes.admin import _enqueue_bridge_command
            from app.api.routes.admin_channels import _upsert, ensure_channel_table

            ensure_channel_table(db)
            _enqueue_bridge_command(db, "YP_ENQUEUE", {"skus": [product.sku], "auto_start": False})
            _upsert(db, product.sku, "yapo", external_id=None, url=None, status="queued", note="En cola del bot Yapo.cl del PC")
            db.commit()
        except Exception:  # noqa: BLE001
            db.rollback()

    if payload.publish_pulga and product.cover_url:
        try:
            from app.api.routes.admin import _enqueue_bridge_command
            from app.api.routes.admin_channels import _upsert, ensure_channel_table

            ensure_channel_table(db)
            _enqueue_bridge_command(db, "PG_ENQUEUE", {"skus": [product.sku], "auto_start": False})
            _upsert(db, product.sku, "pulga", external_id=None, url=None, status="queued", note="En cola del bot Pulga.cl del PC")
            db.commit()
        except Exception:  # noqa: BLE001
            db.rollback()

    if product.cover_url:
        try:
            from app.api.routes.google_drive import trigger_realtime_drive_sync

            trigger_realtime_drive_sync(db, [product.sku], reason="create")
        except Exception:  # noqa: BLE001
            pass

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event(
            "product.created",
            {
                "id": str(product.id),
                "sku": product.sku,
                "title": product.title,
                "price": int(round(float(product.price or 0))),
                "publisher": product.publisher,
                "sale_mode": product.sale_mode,
                "cover_url": product.cover_url,
            },
        )
    except Exception:  # noqa: BLE001
        pass

    extra_orig_out = _gallery_originals_map_for(db, [product.id]).get(product.id, [])
    return _product_out(product, extra_images=extra_clean, original_extra_images=extra_orig_out, lot_items=saved_lot, original_cover_url=orig_url, series_info=saved_si)


@router.patch("/admin/{product_id}", response_model=ProductOut)
def update_product(
    product_id: str,
    payload: ProductUpdate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")

    data = payload.model_dump(exclude_unset=True)
    sync_facebook = data.pop("sync_facebook", True)
    sync_instagram = data.pop("sync_instagram", True)
    sync_yapo = data.pop("sync_yapo", True)
    sync_pulga = data.pop("sync_pulga", True)
    sync_amazon = data.pop("sync_amazon", True)
    absorb_ids = data.pop("absorb_product_ids", None) or []
    extra_images_in = data.pop("extra_images", None)
    lot_items_in = data.pop("lot_items", None)
    series_info_in = data.pop("series_info", None)
    render_sold_marks = data.pop("render_sold_marks", True)
    was_active = bool(product.is_active)
    old_title = product.title
    old_price = int(product.price)
    old_cover = product.cover_url
    old_desc = product.description

    if "sale_mode" in data or "sell_separately" in data:
        sm, sep = _normalize_sale_mode(
            data.get("sale_mode"),
            data.get("sell_separately"),
            current_mode=getattr(product, "sale_mode", "separable") or "separable",
        )
        data["sale_mode"] = sm
        data["sell_separately"] = sep

    for key, value in data.items():
        setattr(product, key, value)

    if "cover_url" in data and product.cover_url and product.cover_url != old_cover and "-marked-" not in product.cover_url:
        _save_original_cover(db, product.id, product.cover_url)

    if "price" in data and int(product.price) != old_price:
        if "description" not in data or product.description == old_desc:
            from app.api.routes.admin_channels import _sync_description_price

            product.description = _sync_description_price(product.description, old_price, int(product.price))

    gallery_changed = False
    if extra_images_in is not None:
        prev_gallery = _gallery_map_for(db, [product.id]).get(product.id, [])
        new_gallery = _replace_gallery(db, product.id, extra_images_in, product.cover_url)
        gallery_changed = new_gallery != prev_gallery
    else:
        new_gallery = _gallery_map_for(db, [product.id]).get(product.id, [])

    lot_items_changed = False
    orig_url = _originals_map_for(db, [product.id]).get(product.id)
    if lot_items_in is not None:
        if not orig_url and old_cover and "-marked-" not in old_cover:
            _save_original_cover(db, product.id, old_cover)
            orig_url = old_cover
        parsed_lot = [LotItemIn(**it) if isinstance(it, dict) else it for it in lot_items_in]
        saved_lot = _replace_lot_items(db, product.id, parsed_lot)
        lot_items_changed = True
        combined_pub = _combine_lot_publishers(saved_lot)
        if combined_pub and len({(it.get("publisher") or "").strip().lower() for it in saved_lot if (it.get("publisher") or "").strip()}) >= 2:
            product.publisher = combined_pub
        new_gallery, extra_marked_changed = _apply_lot_sold_marks_to_photos(
            db, product, saved_lot, orig_url, new_gallery, render_sold_marks=render_sold_marks
        )
        if extra_marked_changed:
            gallery_changed = True
    else:
        saved_lot = _lot_items_map_for(db, [product.id]).get(product.id, [])

    series_info_changed = False
    saved_si = None
    if series_info_in is not None:
        from app.api.routes.series_info import upsert_series_info
        saved_si = upsert_series_info(db, product.id, series_info_in)
        series_info_changed = True
    else:
        from app.api.routes.series_info import _series_info_map_for
        saved_si = _series_info_map_for(db, [product.id]).get(product.id)

    db.commit()
    db.refresh(product)

    cover_changed = (old_cover != product.cover_url or gallery_changed)
    any_change = cover_changed or lot_items_changed or series_info_changed or any(k in data for k in ("title", "publisher", "price", "description", "cover_url", "sell_separately", "sale_mode"))
    if sync_facebook and any_change:
        try:
            from app.api.routes.admin_channels import sync_product_edit_to_facebook

            sync_product_edit_to_facebook(
                db,
                product,
                old_title,
                old_price,
                cover_changed=cover_changed,
                extra_images=new_gallery,
            )
            db.commit()
        except Exception:  # noqa: BLE001 - nunca bloquear el guardado en tienda
            db.rollback()

    if sync_instagram and any_change:
        try:
            from app.api.routes.admin_channels import sync_product_edit_to_instagram

            sync_product_edit_to_instagram(
                db,
                product,
                old_title,
                old_price,
                cover_changed=cover_changed,
                extra_images=new_gallery,
            )
            db.commit()
        except Exception:  # noqa: BLE001 - nunca bloquear el guardado en tienda
            db.rollback()

    if sync_yapo and any_change:
        try:
            from app.api.routes.admin_channels import sync_product_edit_to_yapo

            sync_product_edit_to_yapo(
                db,
                product,
                old_title,
                old_price,
                cover_changed=cover_changed,
                extra_images=new_gallery,
            )
            db.commit()
        except Exception:  # noqa: BLE001 - nunca bloquear el guardado en tienda
            db.rollback()

    if sync_pulga and any_change:
        try:
            from app.api.routes.admin_channels import sync_product_edit_to_pulga

            sync_product_edit_to_pulga(
                db,
                product,
                old_title,
                old_price,
                cover_changed=cover_changed,
                extra_images=new_gallery,
            )
            db.commit()
        except Exception:  # noqa: BLE001 - nunca bloquear el guardado en tienda
            db.rollback()

    if sync_amazon and any_change:
        try:
            from app.api.routes.admin_channels import sync_product_edit_to_amazon

            sync_product_edit_to_amazon(db, product)
            db.commit()
        except Exception:  # noqa: BLE001 - nunca bloquear el guardado en tienda
            db.rollback()

    if was_active and not product.is_active:
        try:
            from app.api.routes.google_drive import trigger_realtime_drive_sold

            trigger_realtime_drive_sold(db, [product.sku])
        except Exception:  # noqa: BLE001
            pass
    elif any_change or (not was_active and product.is_active):
        try:
            from app.api.routes.google_drive import trigger_realtime_drive_sync

            trigger_realtime_drive_sync(db, [product.sku], reason="update")
        except Exception:  # noqa: BLE001
            pass

    if absorb_ids:
        _retire_absorbed_products(db, absorb_ids, product.id, product.sku)

    rating = _ratings_for(db, [product.id]).get(product.id, (None, 0))
    extra_orig_out = _gallery_originals_map_for(db, [product.id]).get(product.id, [])
    return _product_out(product, *rating, extra_images=new_gallery, original_extra_images=extra_orig_out, lot_items=saved_lot, original_cover_url=orig_url, series_info=saved_si)


@router.delete("/admin/{product_id}", status_code=204)
def delete_product(
    product_id: str,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")

    # Soft delete
    product.is_active = False
    sku_deleted = product.sku
    db.commit()

    # Retirar tambien de Facebook Page / Marketplace (Instagram queda marcado para borrado manual)
    try:
        from app.api.routes.admin_channels import retire_skus

        retire_skus(db, [sku_deleted], ["facebook_page", "marketplace", "instagram", "yapo", "tiktok", "pulga", "amazon"])
    except Exception:  # noqa: BLE001 - nunca bloquear el borrado del producto
        db.rollback()

    try:
        from app.api.routes.google_drive import trigger_realtime_drive_sold

        trigger_realtime_drive_sold(db, [sku_deleted])
    except Exception:  # noqa: BLE001
        pass


class MarkSoldBody(BaseModel):
    rate_buyer: bool = True
    buyer_name: Optional[str] = Field(default=None, max_length=120)
    rating_stars: int = Field(default=5, ge=1, le=5)


@router.post("/admin/{product_id}/mark-sold")
def mark_product_sold(
    product_id: str,
    body: Optional[MarkSoldBody] = Body(default=None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Marca un producto como vendido: desactiva en web (stock 0), marca vendido en Marketplace (y califica 5★ al comprador) y elimina en Instagram."""
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")

    rate_buyer = True if body is None else bool(body.rate_buyer)
    buyer_name = (body.buyer_name or "").strip() or None if body is not None else None
    rating_stars = 5 if body is None else int(body.rating_stars)

    product.is_active = False
    if product.inventory:
        product.inventory.quantity = 0
    ensure_lot_items_table(db)
    db.execute(
        text("UPDATE product_lot_items SET is_sold = true, updated_at = now() WHERE product_id = :pid"),
        {"pid": product.id},
    )
    sku_sold = product.sku
    title_sold = product.title
    db.commit()

    ch_res: dict = {"marketplace": [], "instagram": [], "facebook_page": [], "pc_online": False, "failed": []}
    try:
        from app.api.routes.admin_channels import mark_skus_sold

        ch_res = mark_skus_sold(
            db,
            [
                {
                    "sku": sku_sold,
                    "title": title_sold,
                    "rate_buyer": rate_buyer,
                    "buyer_name": buyer_name,
                    "rating_stars": rating_stars,
                }
            ],
        )
    except Exception as exc:  # noqa: BLE001 - nunca bloquear la venta en tienda
        db.rollback()
        ch_res["failed"].append({"sku": sku_sold, "channel": "sync", "error": str(exc)[:200]})

    try:
        from app.api.routes.google_drive import trigger_realtime_drive_sold

        trigger_realtime_drive_sold(db, [sku_sold])
    except Exception:  # noqa: BLE001
        pass

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event(
            "product.sold",
            {
                "id": str(product.id),
                "sku": sku_sold,
                "title": title_sold,
                "price": int(round(float(product.price or 0))),
                "rate_buyer": rate_buyer,
                "buyer_name": buyer_name,
                "rating_stars": rating_stars,
                "channels": ch_res,
            },
        )
    except Exception:  # noqa: BLE001
        pass

    return {
        "ok": True,
        "id": str(product.id),
        "sku": sku_sold,
        "title": title_sold,
        "rate_buyer": rate_buyer,
        "buyer_name": buyer_name,
        "rating_stars": rating_stars,
        "channels": ch_res,
    }


@router.post("/admin/{product_id}/cover", response_model=ProductOut)
async def upload_cover(
    product_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Sube la portada a Supabase Storage y guarda la URL pública (3.3)."""
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")

    if not settings.SUPABASE_URL or not settings.SUPABASE_SECRET_KEY:
        raise HTTPException(
            503,
            "Supabase Storage no está configurado: faltan SUPABASE_URL y "
            "SUPABASE_SECRET_KEY (la secret key actual devuelve 401).",
        )

    if file.content_type not in ALLOWED_COVER_TYPES:
        raise HTTPException(400, "Formato no permitido: usa JPG, PNG o WebP")

    raw = await file.read()
    limit = settings.MAX_COVER_MB * 1024 * 1024
    if len(raw) > limit:
        raise HTTPException(400, f"La imagen supera {settings.MAX_COVER_MB} MB")

    # Convertir a WebP (mismo tamaño, mejor compresión).
    try:
        from PIL import Image

        img = Image.open(io.BytesIO(raw)).convert("RGB")
        out = io.BytesIO()
        img.save(out, format="WEBP", quality=85)
        webp = out.getvalue()
    except Exception as exc:
        logger.exception("No se pudo procesar la portada de %s", product.sku)
        raise HTTPException(
            400, f"No se pudo procesar la imagen ({type(exc).__name__}: {exc})"
        )

    bucket = settings.SUPABASE_STORAGE_BUCKET
    path = f"{product.sku}-{uuid.uuid4().hex[:8]}.webp"
    url = f"{settings.SUPABASE_URL}/storage/v1/object/{bucket}/{path}"

    try:
        response = httpx.post(
            url,
            content=webp,
            headers={
                **_supabase_auth_headers(),
                "Content-Type": "image/webp",
                "x-upsert": "true",
            },
            timeout=20,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"No se pudo subir la imagen: {exc}")

    if response.status_code not in (200, 201):
        logger.warning(
            "Supabase Storage rechazó la portada (%s): %s",
            response.status_code,
            response.text[:300],
        )
        raise HTTPException(
            502,
            f"Supabase Storage respondió {response.status_code}: {response.text[:200]}",
        )

    new_clean_url = f"{settings.SUPABASE_URL}/storage/v1/object/public/{bucket}/{path}"
    _save_original_cover(db, product.id, new_clean_url)
    lot_items = _lot_items_map_for(db, [product.id]).get(product.id, [])
    sold_with_pos = [it for it in lot_items if it["is_sold"] and it["mark_x"] is not None and it["mark_y"] is not None]
    final_cover_url = new_clean_url
    if sold_with_pos:
        marked = _render_marked_cover(new_clean_url, product.sku, sold_with_pos)
        if marked:
            final_cover_url = marked
    product.cover_url = final_cover_url
    db.commit()
    db.refresh(product)

    try:
        from app.api.routes.admin_channels import _load_channel_rows, ensure_channel_table, sync_product_edit_to_facebook

        ensure_channel_table(db)
        rows = _load_channel_rows(db, [product.sku])
        if rows.get((product.sku, "marketplace")) or rows.get((product.sku, "facebook_page")):
            sync_product_edit_to_facebook(db, product, product.title, int(product.price), cover_changed=True)
            db.commit()
    except Exception:  # noqa: BLE001 - nunca bloquear subida de portada
        db.rollback()

    try:
        from app.api.routes.google_drive import trigger_realtime_drive_sync

        trigger_realtime_drive_sync(db, [product.sku], reason="upload_cover")
    except Exception:  # noqa: BLE001
        pass

    rating = _ratings_for(db, [product.id]).get(product.id, (None, 0))
    extra = _gallery_map_for(db, [product.id]).get(product.id, [])
    extra_orig = _gallery_originals_map_for(db, [product.id]).get(product.id, [])
    return _product_out(product, *rating, extra_images=extra, original_extra_images=extra_orig, lot_items=lot_items, original_cover_url=new_clean_url)


@router.post("/admin/categories", response_model=CategoryOut, status_code=201)
def create_category(
    payload: CategoryCreate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    slug = slugify(payload.name)
    if db.query(Category).filter(Category.slug == slug).first():
        raise HTTPException(status.HTTP_409_CONFLICT, "La categoría ya existe")

    category = Category(name=payload.name, slug=slug, description=payload.description)
    db.add(category)
    db.commit()
    db.refresh(category)
    return category


@router.patch("/admin/categories/{category_id}", response_model=CategoryOut)
def update_category(
    category_id: uuid.UUID,
    payload: CategoryUpdate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    category = db.get(Category, category_id)
    if not category:
        raise HTTPException(404, "Categoría no encontrada")

    data = payload.model_dump(exclude_unset=True)
    if "name" in data and data["name"] != category.name:
        new_slug = slugify(data["name"])
        if (
            db.query(Category)
            .filter(Category.slug == new_slug, Category.id != category.id)
            .first()
        ):
            raise HTTPException(409, "Ya existe una categoría con ese nombre")
        category.slug = new_slug

    for key, value in data.items():
        setattr(category, key, value)

    db.commit()
    db.refresh(category)
    return category


@router.delete("/admin/categories/{category_id}", status_code=204)
def delete_category(
    category_id: uuid.UUID,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    category = db.get(Category, category_id)
    if not category:
        raise HTTPException(404, "Categoría no encontrada")
    category.is_active = False
    db.commit()
