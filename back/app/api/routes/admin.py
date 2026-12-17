"""Admin panel routes: dashboard, inventory adjustments, user management."""

import io
import json
import re
import zipfile
from datetime import datetime, timezone
from decimal import Decimal
import httpx
from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel
from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.core.text import slugify
from app.db.session import get_db
from app.models.user import User, UserRole
from app.models.product import Product, Category, Inventory
from app.models.order import Order, OrderStatus
from app.models.inventory_movement import InventoryMovement, MovementReason
from app.models.integration import PlatformIntegration, PlatformType
from app.services import inventory as inv_service
from app.services import social_media as sm
from app.schemas.product import ProductOut

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/dashboard")
def dashboard(db: Session = Depends(get_db), _=Depends(require_admin)):
    """KPIs for admin dashboard."""
    total_products = db.query(Product).filter(Product.is_active == True).count()
    total_orders = db.query(Order).count()
    pending_orders = db.query(Order).filter(Order.status == OrderStatus.PENDING).count()
    paid_orders = db.query(Order).filter(Order.status == OrderStatus.PAID).count()

    # Revenue this month
    from datetime import datetime, timezone
    first_day = datetime.now(timezone.utc).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    revenue = db.query(func.coalesce(func.sum(Order.total), 0)).filter(
        Order.status == OrderStatus.PAID,
        Order.paid_at >= first_day
    ).scalar() or 0

    # Low stock alerts
    low_stock = db.query(Inventory).join(Product).filter(
        Product.is_active == True,
        Inventory.quantity <= 5
    ).count()

    return {
        "total_products": total_products,
        "total_orders": total_orders,
        "pending_orders": pending_orders,
        "paid_orders": paid_orders,
        "revenue_this_month": int(revenue),
        "low_stock_alerts": low_stock,
    }


@router.get("/inventory/low-stock")
def low_stock(threshold: int = Query(5, ge=0), db: Session = Depends(get_db), _=Depends(require_admin)):
    items = db.query(Inventory).join(Product).filter(
        Product.is_active == True,
        Inventory.quantity <= threshold
    ).all()

    return [
        {
            "product_id": str(i.product_id),
            "sku": i.product.sku,
            "title": i.product.title,
            "available": i.available(),
            "quantity": i.quantity,
            "reserved": i.reserved,
        }
        for i in items
    ]


# Columnas por las que se puede ordenar el inventario. ``total`` es lo que hay
# en bodega: ``quantity`` ya excluye lo reservado.
_INVENTORY_SORT = {
    "title": Product.title,
    "sku": Product.sku,
    "total": Inventory.quantity + Inventory.reserved,
    "reserved": Inventory.reserved,
    "available": Inventory.quantity,
}


@router.get("/inventory")
def list_inventory(
    q: str | None = Query(None, max_length=80, description="Busca en título y SKU"),
    threshold: int | None = Query(
        None, ge=0, description="Solo productos con disponible <= threshold"
    ),
    include_inactive: bool = False,
    sort: str = Query("available", pattern="^(title|sku|total|reserved|available)$"),
    order: str = Query("asc", pattern="^(asc|desc)$"),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=0, le=100, description="0 = todos"),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Inventario completo, paginado y ordenado en el servidor."""
    stmt = db.query(Inventory, Product).join(Product, Inventory.product_id == Product.id)
    if not include_inactive:
        stmt = stmt.filter(Product.is_active.is_(True))
    if threshold is not None:
        stmt = stmt.filter(Inventory.quantity <= threshold)
    if q:
        like = f"%{q}%"
        stmt = stmt.filter(or_(Product.title.ilike(like), Product.sku.ilike(like)))

    column = _INVENTORY_SORT[sort]
    stmt = stmt.order_by(
        column.asc() if order == "asc" else column.desc(), Product.title.asc()
    )

    total = stmt.count()
    if size:
        stmt = stmt.offset((page - 1) * size).limit(size)
    rows = stmt.all()

    return {
        "items": [
            {
                "product_id": str(inv.product_id),
                "sku": product.sku,
                "title": product.title,
                "is_active": product.is_active,
                "quantity": inv.quantity,
                "reserved": inv.reserved,
                "available": inv.available(),
                "total": inv.quantity + inv.reserved,
            }
            for inv, product in rows
        ],
        "total": total,
        "page": page if size else 1,
        "size": size,
    }


@router.patch("/inventory/{product_id}")
def adjust_inventory(
    product_id: str,
    delta: int,
    reason: MovementReason,
    reference: str | None = None,
    db: Session = Depends(get_db),
    user = Depends(require_admin),
):
    """Manual stock adjustment with audit trail."""
    inv = inv_service.adjust_stock(
        db, product_id, delta, reason, reference or f"manual:{product_id}", user.id
    )
    db.commit()
    return {
        "product_id": str(inv.product_id),
        "new_quantity": inv.quantity,
        "reserved": inv.reserved,
        "available": inv.available(),
    }


@router.get("/inventory/movements/{product_id}")
def inventory_movements(
    product_id: str,
    page: int = Query(1, ge=1),
    size: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Audit trail for a product's inventory movements."""
    stmt = (
        db.query(InventoryMovement)
        .filter(InventoryMovement.product_id == product_id)
        .order_by(InventoryMovement.created_at.desc())
    )
    total = stmt.count()
    items = stmt.offset((page - 1) * size).limit(size).all()

    return {
        "items": [
            {
                "id": m.id,
                "delta": m.delta,
                "reason": m.reason.value,
                "reference": m.reference,
                "created_by": m.created_by,
                "created_at": m.created_at,
            }
            for m in items
        ],
        "total": total,
        "page": page,
        "size": size,
    }


@router.get("/users")
def list_users(
    role: UserRole | None = None,
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    stmt = db.query(User).order_by(User.created_at.desc())
    if role:
        stmt = stmt.filter(User.role == role)
    total = stmt.count()
    users = stmt.offset((page - 1) * size).limit(size).all()

    return {
        "items": [
            {
                "id": u.id,
                "email": u.email,
                "username": u.username,
                "role": u.role.value,
                "is_active": u.is_active,
                "is_verified": u.is_verified,
                "created_at": u.created_at,
                "last_login": u.last_login,
            }
            for u in users
        ],
        "total": total,
        "page": page,
        "size": size,
    }


@router.patch("/users/{user_id}/role")
def change_user_role(
    user_id: int,
    new_role: UserRole,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    if user.role == UserRole.ADMIN and new_role != UserRole.ADMIN:
        raise HTTPException(400, "No se puede degradar al admin principal")
    user.role = new_role
    db.commit()
    return {"id": user.id, "role": user.role.value}


@router.patch("/users/{user_id}/toggle-active")
def toggle_user_active(
    user_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    user.is_active = not user.is_active
    db.commit()
    return {"id": user.id, "is_active": user.is_active}


class IntegrationUpdate(BaseModel):
    credential_1: str | None = None
    credential_2: str | None = None
    credential_3: str | None = None
    credential_4: str | None = None


PLATFORMS_ORDER = [
    PlatformType.FACEBOOK,
    PlatformType.INSTAGRAM,
    PlatformType.MERCADO_LIBRE,
    PlatformType.METHA,
]


def _mask_credential(val: str | None) -> str | None:
    if not val:
        return None
    return f"****{val[-4:]}"


def _format_integration(platform: PlatformType, row: PlatformIntegration | None) -> dict:
    return {
        "platform": platform.value,
        "is_active": row.is_active if row else False,
        "is_connected": bool(row and row.is_active),
        "credential_1_masked": _mask_credential(row.credential_1) if row else None,
        "credential_2_masked": _mask_credential(row.credential_2) if row else None,
        "credential_3_masked": _mask_credential(row.credential_3) if row else None,
        "credential_4_masked": _mask_credential(row.credential_4) if row else None,
        "connected_at": row.connected_at.isoformat() if (row and row.connected_at) else None,
    }


@router.get("/integrations")
def list_integrations(
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    rows = db.query(PlatformIntegration).all()
    rows_by_platform = {
        (row.platform.value if hasattr(row.platform, "value") else str(row.platform)): row
        for row in rows
    }
    return [
        _format_integration(p, rows_by_platform.get(p.value))
        for p in PLATFORMS_ORDER
    ]


@router.put("/integrations/{platform}")
def update_integration(
    platform: PlatformType,
    body: IntegrationUpdate = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    existing = db.query(PlatformIntegration).filter(PlatformIntegration.platform == platform).first()
    now = datetime.now(timezone.utc)
    if not existing:
        existing = PlatformIntegration(
            platform=platform,
            is_active=True,
            credential_1=body.credential_1,
            credential_2=body.credential_2,
            credential_3=body.credential_3,
            credential_4=body.credential_4,
            connected_at=now,
        )
        db.add(existing)
    else:
        existing.is_active = True
        update_data = body.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(existing, field, value)
        existing.connected_at = now

    db.commit()
    db.refresh(existing)
    return _format_integration(platform, existing)


@router.delete("/integrations/{platform}")
def delete_integration(
    platform: PlatformType,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    existing = db.query(PlatformIntegration).filter(PlatformIntegration.platform == platform).first()
    if existing:
        db.delete(existing)
        db.commit()
    return {"platform": platform.value, "disconnected": True}


def _get_integration_or_404(db: Session, platform: PlatformType) -> PlatformIntegration:
    row = db.query(PlatformIntegration).filter(
        PlatformIntegration.platform == platform,
        PlatformIntegration.is_active == True,
    ).first()
    if not row:
        raise HTTPException(404, f"La integración con {platform.value} no está configurada o no está activa.")
    return row


@router.post("/integrations/{platform}/test")
def test_integration(
    platform: PlatformType,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _get_integration_or_404(db, platform)
    try:
        if platform == PlatformType.FACEBOOK:
            token = row.credential_3
            page_id = row.credential_4
            if not token:
                raise ValueError("Falta el Access Token de Facebook (campo 3).")
            info = sm.fb_verify_token(token)
            if page_id:
                try:
                    page = sm.fb_get_page_info(page_id, token)
                    info["page_name"] = page.get("name")
                    info["fan_count"] = page.get("fan_count")
                    info["followers_count"] = page.get("followers_count")
                except Exception:
                    pass
            return {"ok": True, "platform": "facebook", "detail": info}
        elif platform == PlatformType.INSTAGRAM:
            token = row.credential_1
            account_id = row.credential_2
            if not token or not account_id:
                raise ValueError("Faltan el Access Token o el Account ID de Instagram.")
            profile = sm.ig_get_account_info(account_id, token)
            return {"ok": True, "platform": "instagram", "detail": profile}
        else:
            raise HTTPException(422, f"Prueba de conexión no implementada para {platform.value}.")
    except Exception as exc:
        return {"ok": False, "platform": platform.value, "error": str(exc)}


@router.get("/integrations/facebook/stats")
def facebook_stats(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_integration_or_404(db, PlatformType.FACEBOOK)
    if not row.credential_3 or not row.credential_4:
        raise HTTPException(422, "Configuración incompleta: necesita Access Token y Page ID.")
    try:
        return {
            "page": sm.fb_get_page_info(row.credential_4, row.credential_3),
            "insights": sm.fb_get_page_insights(row.credential_4, row.credential_3),
            "recent_posts": sm.fb_get_recent_posts(row.credential_4, row.credential_3, limit=5),
        }
    except ValueError as exc:
        raise HTTPException(502, str(exc))


class FacebookPostBody(BaseModel):
    message: str
    link: str | None = None
    image_url: str | None = None


@router.post("/integrations/facebook/post")
def facebook_create_post(body: FacebookPostBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_integration_or_404(db, PlatformType.FACEBOOK)
    if not row.credential_3 or not row.credential_4:
        raise HTTPException(422, "Configuración incompleta: necesita Access Token y Page ID.")
    try:
        result = sm.fb_create_post(
            page_id=row.credential_4,
            access_token=row.credential_3,
            message=body.message,
            link=body.link,
            image_url=body.image_url,
        )
        return {"ok": True, "post_id": result.get("id"), "platform": "facebook"}
    except ValueError as exc:
        raise HTTPException(502, str(exc))


@router.get("/integrations/instagram/stats")
def instagram_stats(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_integration_or_404(db, PlatformType.INSTAGRAM)
    if not row.credential_1 or not row.credential_2:
        raise HTTPException(422, "Configuración incompleta: necesita Access Token y Account ID.")
    try:
        profile = sm.ig_get_account_info(row.credential_2, row.credential_1)
        try:
            insights = sm.ig_get_insights(row.credential_2, row.credential_1)
        except Exception:
            insights = {}
        media = sm.ig_get_recent_media(row.credential_2, row.credential_1, limit=6)
        return {"profile": profile, "insights": insights, "recent_media": media}
    except ValueError as exc:
        raise HTTPException(502, str(exc))


class InstagramPostBody(BaseModel):
    image_url: str
    caption: str


@router.post("/integrations/instagram/post")
def instagram_create_post(body: InstagramPostBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_integration_or_404(db, PlatformType.INSTAGRAM)
    if not row.credential_1 or not row.credential_2:
        raise HTTPException(422, "Configuración incompleta: necesita Access Token y Account ID.")
    try:
        result = sm.ig_create_post(
            ig_account_id=row.credential_2,
            access_token=row.credential_1,
            image_url=body.image_url,
            caption=body.caption,
        )
        return {"ok": True, "media_id": result.get("id"), "platform": "instagram"}
    except ValueError as exc:
        raise HTTPException(502, str(exc))


# ── Sincronización Masiva de Catálogo, Portadas WebP y Marketplace ───────────

def _sb_headers() -> dict[str, str]:
    key = settings.SUPABASE_SECRET_KEY
    if key.startswith("sb_"):
        return {"apikey": key}
    return {"apikey": key, "Authorization": f"Bearer {key}"}


def _upload_webp_to_supabase(raw_bytes: bytes, dest_key: str) -> str:
    from PIL import Image, ImageOps

    if not settings.SUPABASE_URL or not settings.SUPABASE_SECRET_KEY:
        raise HTTPException(503, "Supabase Storage no está configurado en el servidor.")
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw_bytes))).convert("RGB")
    if max(img.size) > 1200:
        img.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=84)
    bucket = settings.SUPABASE_STORAGE_BUCKET
    url = f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{dest_key}"
    resp = httpx.post(
        url,
        content=buf.getvalue(),
        headers={**_sb_headers(), "Content-Type": "image/webp", "x-upsert": "true"},
        timeout=25,
    )
    if resp.status_code not in (200, 201):
        raise HTTPException(502, f"Supabase Storage HTTP {resp.status_code}: {resp.text[:180]}")
    return f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{bucket}/{dest_key}"


@router.get("/integrations/catalog-sync/summary")
def catalog_sync_summary(
    q: str | None = Query(None, max_length=80),
    limit: int = Query(12, ge=1, le=50),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Resumen de sincronización de catálogo, portadas en Supabase y productos recientes."""
    total_active = db.query(Product).filter(Product.is_active.is_(True)).count()
    with_cover = db.query(Product).filter(Product.is_active.is_(True), Product.cover_url.is_not(None)).count()
    alp_imported = db.query(Product).filter(Product.sku.like("ALP-%"), Product.is_active.is_(True)).count()

    stmt = db.query(Product).filter(Product.is_active.is_(True))
    if q:
        like = f"%{q}%"
        stmt = stmt.filter(or_(Product.title.ilike(like), Product.sku.ilike(like), Product.publisher.ilike(like)))
    recent = stmt.order_by(Product.updated_at.desc(), Product.created_at.desc()).limit(limit).all()

    return {
        "total_active": total_active,
        "with_cover": with_cover,
        "without_cover": max(0, total_active - with_cover),
        "new_batch_count": alp_imported,
        "storage_configured": bool(settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY),
        "recent_products": [
            {
                "id": str(p.id),
                "sku": p.sku,
                "title": p.title,
                "publisher": p.publisher,
                "author": p.author,
                "price": int(p.price),
                "cover_url": p.cover_url,
                "stock": p.inventory.available() if p.inventory else 0,
            }
            for p in recent
        ],
    }


@router.post("/integrations/catalog-sync/import-file")
async def catalog_sync_import_file(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """
    Importa/actualiza productos masivamente desde:
      - Catalogo_Nuevas_Imagenes.xlsx (detecta hoja 'Importar_Tienda_Web' o 'Catalogo_Maestro_181')
      - Publicaciones_FB_Marketplace.xlsx
      - catalog_data.json / marketplace_posts.json
      - Cualquier Excel/CSV con columnas sku, titulo, precio, stock
    """
    raw = await file.read()
    fname = (file.filename or "").lower()
    rows_norm: list[dict] = []

    if fname.endswith(".json"):
        payload = json.loads(raw.decode("utf-8"))
        items = payload.get("items") or payload.get("posts") or (payload if isinstance(payload, list) else [])
        for it in items:
            if it.get("include_in_store") is False:
                continue
            sku = str(it.get("sku") or "").strip()
            obra = (it.get("titulo_obra") or "").strip()
            tomos = (it.get("tomos") or "").strip()
            title = (f"{obra} — {tomos}" if (obra and tomos and tomos.lower() != "tomo unico") else (obra or it.get("fb_titulo") or it.get("titulo") or "")).strip()
            price = int(it.get("precio_sugerido") or it.get("fb_precio") or it.get("precio") or 0)
            rows_norm.append({
                "sku": sku,
                "titulo": title[:200],
                "precio": price,
                "stock": int(it.get("stock") or 1),
                "autor": (it.get("autor") or "").strip() or None,
                "editorial": (it.get("editorial") or "").strip() or None,
                "categoria": (it.get("categoria_tienda") or it.get("tipo") or "Manga").strip(),
                "descripcion": (it.get("descripcion") or it.get("fb_descripcion") or "").strip() or None,
            })
    elif fname.endswith((".xlsx", ".xls", ".csv")):
        import pandas as pd

        if fname.endswith(".csv"):
            df = pd.read_csv(io.BytesIO(raw), dtype=str).fillna("")
        else:
            xls = pd.ExcelFile(io.BytesIO(raw))
            sheet = "Importar_Tienda_Web" if "Importar_Tienda_Web" in xls.sheet_names else xls.sheet_names[0]
            df = pd.read_excel(xls, sheet_name=sheet, dtype=str).fillna("")
        df.columns = [str(c).strip().lower() for c in df.columns]

        for _, r in df.iterrows():
            sku = str(r.get("sku") or "").strip()
            titulo = str(r.get("titulo") or r.get("título facebook marketplace") or r.get("título obra") or "").strip()
            raw_p = str(r.get("precio") or r.get("precio (clp)") or r.get("precio sugerido (clp)") or "0")
            digits = re.sub(r"[^\d]", "", raw_p)
            precio = int(digits) if digits else 0
            stock_s = re.sub(r"[^\d]", "", str(r.get("stock") or "1"))
            stock = int(stock_s) if stock_s else 1
            rows_norm.append({
                "sku": sku,
                "titulo": titulo[:200],
                "precio": precio,
                "stock": stock,
                "autor": str(r.get("autor") or "").strip() or None,
                "editorial": str(r.get("editorial") or "").strip() or None,
                "categoria": str(r.get("categoria") or r.get("categoría") or r.get("tipo") or "Manga").strip(),
                "descripcion": str(r.get("descripcion") or r.get("descripción completa (lista para copiar)") or "").strip() or None,
            })
    else:
        raise HTTPException(400, "Formato no soportado. Sube un archivo .xlsx, .csv o .json.")

    created = updated = skipped = 0
    for item in rows_norm:
        sku = item["sku"]
        if not sku or not item["titulo"] or item["precio"] <= 0:
            skipped += 1
            continue

        cat_name = item["categoria"] or "Manga"
        if cat_name.lower().startswith("mangas"):
            cat_name = "Manga"
        elif cat_name.lower().startswith("manhwas"):
            cat_name = "Manhwa"
        cat_slug = slugify(cat_name)
        category = db.scalar(select(Category).where(Category.slug == cat_slug))
        if not category:
            category = Category(name=cat_name, slug=cat_slug, is_active=True)
            db.add(category)
            db.flush()

        product = db.scalar(select(Product).where(Product.sku == sku))
        if product:
            product.title = item["titulo"]
            product.price = Decimal(item["precio"])
            product.author = item["autor"] or product.author
            product.publisher = item["editorial"] or product.publisher
            product.description = item["descripcion"] or product.description
            product.category_id = category.id
            product.is_active = True
            if product.inventory:
                product.inventory.quantity = item["stock"]
            updated += 1
        else:
            product = Product(
                sku=sku,
                title=item["titulo"],
                author=item["autor"],
                publisher=item["editorial"],
                description=item["descripcion"],
                price=Decimal(item["precio"]),
                category_id=category.id,
                is_active=True,
            )
            db.add(product)
            db.flush()
            db.add(Inventory(product_id=product.id, quantity=item["stock"], reserved=0))
            created += 1

    db.commit()
    return {"ok": True, "created": created, "updated": updated, "skipped": skipped, "processed": len(rows_norm)}


@router.post("/integrations/catalog-sync/upload-covers")
async def catalog_sync_upload_covers(
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """
    Sube un lote de portadas (.jpg/.png/.webp) o un archivo .zip con carpetas '<ID>_<Titulo>/foto_principal.jpg'
    o archivos '<SKU>.jpg' (ej. ALP-0200.jpg o 200_Manga.jpg), convirtiéndolas a WebP en Supabase Storage
    y enlazando cover_url automáticamente con cada producto.
    """
    entries: list[tuple[str, bytes]] = []
    for uf in files:
        raw = await uf.read()
        fn = uf.filename or ""
        if fn.lower().endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                for zi in zf.infolist():
                    if not zi.is_dir() and zi.filename.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
                        entries.append((zi.filename, zf.read(zi.filename)))
        elif fn.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
            entries.append((fn, raw))

    matched = unmatched = 0
    for path_name, img_bytes in entries:
        # Ignorar fotos secundarias de ráfaga (foto_2.jpg) para portada principal
        base = path_name.replace("\\", "/").split("/")[-1].lower()
        if base.startswith("foto_2"):
            continue

        product = None
        cid_num = None

        # Caso 1: SKU explícito en ruta o nombre (ej. ALP-0200.jpg)
        m_sku = re.search(r"(ALP-\d{4}|MP-[A-Z0-9-]+)", path_name, flags=re.IGNORECASE)
        if m_sku:
            sku_cand = m_sku.group(1).upper()
            product = db.scalar(select(Product).where(Product.sku == sku_cand))
            if sku_cand.startswith("ALP-"):
                cid_num = int(sku_cand.split("-")[1])

        # Caso 2: Carpeta tipo '<ID>_<Nombre>/foto_principal.jpg' o '<ID>_...'
        if not product:
            m_id = re.search(r"(?:^|/)(\d{1,4})_", path_name.replace("\\", "/"))
            if m_id:
                cid_num = int(m_id.group(1))
                sku_cand = f"ALP-{cid_num:04d}"
                product = db.scalar(select(Product).where(Product.sku == sku_cand))

        if not product:
            unmatched += 1
            continue

        dest_key = (
            f"carpetas/{cid_num}/foto_principal.webp"
            if cid_num is not None
            else f"{product.sku}.webp"
        )
        public_url = _upload_webp_to_supabase(img_bytes, dest_key)
        product.cover_url = public_url
        matched += 1

    db.commit()
    return {"ok": True, "matched": matched, "unmatched": unmatched, "total_files": len(entries)}


class CrossPublishBody(BaseModel):
    platforms: list[str] = ["facebook"]  # ["facebook", "instagram"]
    site_url: str | None = "https://alpacachino.com"


@router.post("/integrations/catalog-sync/publish-product/{product_id}")
def publish_catalog_product_to_social(
    product_id: str,
    body: CrossPublishBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Publica un producto existente del catálogo oficial directo en Facebook Page y/o Instagram Business."""
    import uuid as _uuid

    try:
        pid = _uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID de producto inválido")

    product = db.get(Product, pid)
    if not product:
        raise HTTPException(404, "Producto no encontrado")

    price_clp = f"${int(product.price):,}".replace(",", ".")
    site_base = (body.site_url or settings.PUBLIC_SITE_URL or "https://alpacachino.com").rstrip("/")
    prod_link = f"{site_base}/producto/{product.sku}"
    caption = (
        f"🦙 ¡Disponible en Alpacachino Store!\n\n"
        f"📚 {product.title}\n"
        f"{f'🏢 Editorial: {product.publisher}' + chr(10) if product.publisher else ''}"
        f"💰 Valor: {price_clp} CLP\n"
        f"✅ Entrega en metro a convenir (Santiago) y envíos a todo Chile.\n"
        f"🛍️ Reserva directo en nuestra web: {prod_link}\n\n"
        f"#manga #comics #alpacachinostore #animechile #mangachile"
    )

    results = {}
    for plat in body.platforms:
        if plat == "facebook":
            row = _get_integration_or_404(db, PlatformType.FACEBOOK)
            res = sm.fb_create_post(
                page_id=row.credential_4,
                access_token=row.credential_3,
                message=caption,
                link=prod_link,
                image_url=product.cover_url,
            )
            results["facebook"] = {"ok": True, "post_id": res.get("id")}
        elif plat == "instagram":
            if not product.cover_url:
                results["instagram"] = {"ok": False, "error": "El producto no tiene portada pública para Instagram."}
                continue
            row = _get_integration_or_404(db, PlatformType.INSTAGRAM)
            res = sm.ig_create_post(
                ig_account_id=row.credential_2,
                access_token=row.credential_1,
                image_url=product.cover_url,
                caption=caption,
            )
            results["instagram"] = {"ok": True, "media_id": res.get("id")}

    return {"ok": True, "sku": product.sku, "results": results}


# ── Puente de Control Remoto y Vista en Vivo del Bot Facebook Marketplace ────

class RemoteBotCommandBody(BaseModel):
    type: str  # SKIP_WAIT | PAUSE | RESUME | START_DAEMON | STOP_DAEMON | UPDATE_CONFIG
    payload: dict | None = None


@router.get("/integrations/marketplace-bot/state")
def get_marketplace_bot_remote_state(
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Devuelve telemetría en vivo, logs y URL del frame WebP de Chrome enviados por el PC local."""
    row = db.execute(
        text("SELECT telemetry_json, live_frame_url, heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")
    ).first()
    if not row:
        return {"pc_online": False, "heartbeat_at": None, "live_frame_url": None, "telemetry": {}}

    telemetry_raw, frame_url, hb = row
    pc_online = False
    hb_iso = None
    if hb:
        now_utc = datetime.now(timezone.utc)
        hb_utc = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
        pc_online = (now_utc - hb_utc).total_seconds() < 20.0
        hb_iso = hb_utc.isoformat()

    try:
        telemetry = json.loads(telemetry_raw or "{}")
    except Exception:
        telemetry = {}

    return {
        "pc_online": pc_online,
        "heartbeat_at": hb_iso,
        "live_frame_url": frame_url or (telemetry.get("live") or {}).get("live_frame_url"),
        "telemetry": telemetry,
    }


@router.post("/integrations/marketplace-bot/command")
def send_marketplace_bot_remote_command(
    body: RemoteBotCommandBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Encola un comando remoto en Supabase para que el PC local lo ejecute en < 2.5 segundos."""
    allowed = {"SKIP_WAIT", "PAUSE", "RESUME", "START_DAEMON", "STOP_DAEMON", "UPDATE_CONFIG", "CAPTURE_FRAME"}
    cmd_type = body.type.strip().upper()
    if cmd_type not in allowed:
        raise HTTPException(400, f"Comando no válido: {cmd_type}")

    row = db.execute(
        text("SELECT commands_queue_json FROM marketplace_bot_bridge WHERE id = 1")
    ).first()
    queue = []
    if row and row[0]:
        try:
            queue = json.loads(row[0])
        except Exception:
            queue = []
    queue.append({
        "type": cmd_type,
        "payload": body.payload or {},
        "queued_at": datetime.now(timezone.utc).isoformat(),
    })
    db.execute(
        text("UPDATE marketplace_bot_bridge SET commands_queue_json = :q WHERE id = 1"),
        {"q": json.dumps(queue, ensure_ascii=False)},
    )
    db.commit()
    return {"ok": True, "queued_command": cmd_type, "queue_size": len(queue)}