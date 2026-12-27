"""Integración y respaldo en tiempo real con Google Drive (AlpacachinoStore).

Soporta 3 modos de operación sin gastar créditos de IA:
  - ``apps_script`` (Recomendado 24/7): Google Apps Script Web App conectado a la
    carpeta ``Imagenes_Alpacachino``. Funciona desde Render incluso con el PC apagado.
  - ``oauth2``: API REST Google Drive v3 directa con refresh_token persistente.
  - ``pc_bridge``: Encola tareas ``DRIVE_SYNC_PRODUCT`` / ``DRIVE_SYNC_ALL`` al PC local.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import mimetypes
import re
import secrets
import threading
import uuid
from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import SessionLocal, get_db
from app.models.product import Product

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/integrations/google-drive", tags=["google-drive"])

DEFAULT_DRIVE_FOLDER_ID = "1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j"

_DRIVE_DDL = """
CREATE TABLE IF NOT EXISTS google_drive_sync_config (
    id integer PRIMARY KEY DEFAULT 1,
    folder_id text NOT NULL DEFAULT '1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j',
    mode text NOT NULL DEFAULT 'apps_script',
    webhook_url text,
    webhook_secret text NOT NULL,
    oauth_client_id text,
    oauth_client_secret text,
    oauth_refresh_token text,
    realtime_enabled boolean NOT NULL DEFAULT true,
    auto_backup_catalog boolean NOT NULL DEFAULT true,
    last_sync_at timestamptz,
    last_sync_status text,
    last_error text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS google_drive_product_sync (
    sku text PRIMARY KEY,
    product_id uuid,
    drive_folder_id text,
    drive_folder_name text,
    drive_folder_url text,
    cover_file_id text,
    synced_cover_url text,
    synced_original_url text,
    synced_gallery_count integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'pending',
    last_error text,
    last_synced_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_gdrive_prod_status ON google_drive_product_sync(status);
"""

_ddl_done = False
_sync_all_lock = threading.Lock()
_SYNC_ALL_STATE: dict = {
    "running": False,
    "total": 0,
    "done": 0,
    "synced": 0,
    "errors": 0,
    "current_sku": None,
    "started_at": None,
    "finished_at": None,
    "last_error": None,
    "excel_backed_up": False,
}


def ensure_drive_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_DRIVE_DDL))
    db.execute(text("ALTER TABLE google_drive_sync_config ENABLE ROW LEVEL SECURITY"))
    db.execute(text("ALTER TABLE google_drive_product_sync ENABLE ROW LEVEL SECURITY"))
    row = db.execute(text("SELECT id FROM google_drive_sync_config WHERE id = 1")).first()
    if not row:
        default_secret = secrets.token_hex(20)
        db.execute(
            text(
                "INSERT INTO google_drive_sync_config (id, folder_id, mode, webhook_secret) "
                "VALUES (1, :fid, 'apps_script', :sec) ON CONFLICT (id) DO NOTHING"
            ),
            {"fid": DEFAULT_DRIVE_FOLDER_ID, "sec": default_secret},
        )
    db.commit()
    _ddl_done = True


def _get_config(db: Session) -> dict:
    ensure_drive_tables(db)
    row = db.execute(
        text(
            "SELECT folder_id, mode, webhook_url, webhook_secret, "
            "       oauth_client_id, oauth_client_secret, oauth_refresh_token, "
            "       realtime_enabled, auto_backup_catalog, "
            "       last_sync_at, last_sync_status, last_error, updated_at "
            "FROM google_drive_sync_config WHERE id = 1"
        )
    ).first()
    if not row:
        sec = secrets.token_hex(20)
        db.execute(
            text(
                "INSERT INTO google_drive_sync_config (id, folder_id, mode, webhook_secret) "
                "VALUES (1, :fid, 'apps_script', :sec) ON CONFLICT (id) DO NOTHING"
            ),
            {"fid": DEFAULT_DRIVE_FOLDER_ID, "sec": sec},
        )
        db.commit()
        return {
            "folder_id": DEFAULT_DRIVE_FOLDER_ID,
            "mode": "apps_script",
            "webhook_url": None,
            "webhook_secret": sec,
            "oauth_client_id": None,
            "oauth_client_secret": None,
            "oauth_refresh_token": None,
            "realtime_enabled": True,
            "auto_backup_catalog": True,
            "last_sync_at": None,
            "last_sync_status": None,
            "last_error": None,
            "updated_at": None,
        }
    return {
        "folder_id": row[0] or DEFAULT_DRIVE_FOLDER_ID,
        "mode": row[1] or "apps_script",
        "webhook_url": row[2],
        "webhook_secret": row[3] or "",
        "oauth_client_id": row[4],
        "oauth_client_secret": row[5],
        "oauth_refresh_token": row[6],
        "realtime_enabled": bool(row[7]),
        "auto_backup_catalog": bool(row[8]),
        "last_sync_at": row[9].isoformat() if row[9] else None,
        "last_sync_status": row[10],
        "last_error": row[11],
        "updated_at": row[12].isoformat() if row[12] else None,
    }


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = str(val)
    return f"****{s[-4:]}" if len(s) > 4 else "****"


def _is_cloud_configured(cfg: dict) -> bool:
    mode = cfg.get("mode") or "apps_script"
    if mode == "apps_script":
        return bool((cfg.get("webhook_url") or "").strip().startswith("http"))
    if mode == "oauth2":
        return bool(cfg.get("oauth_client_id") and cfg.get("oauth_client_secret") and cfg.get("oauth_refresh_token"))
    return False


def _sanitize_folder_name(raw: str, max_len: int = 58) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", raw or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-_")
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .-_")
    return cleaned or "Producto_Alpacachino"


def _sku_numeric_id(sku: str) -> str | None:
    m = re.match(r"^ALP-0*(\d+)$", str(sku or "").strip(), flags=re.IGNORECASE)
    return m.group(1) if m else None


def _default_folder_name(sku: str, title: str) -> str:
    num = _sku_numeric_id(sku)
    prefix = num if num else sku
    return _sanitize_folder_name(f"{prefix}_{title}", max_len=58)


def _guess_ext_from_url(url: str, fallback: str = ".webp") -> str:
    clean = (url or "").split("?", 1)[0].lower()
    for ext in (".webp", ".jpg", ".jpeg", ".png"):
        if clean.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return fallback


def _build_ficha_text(product: Product, gallery_urls: list[str], orig_url: str | None) -> str:
    site = (settings.PUBLIC_SITE_URL or "https://alpacachino-store.vercel.app").rstrip("/")
    price_clp = f"${int(product.price or 0):,}".replace(",", ".")
    inv_qty = product.inventory.quantity if product.inventory else 0
    lines = [
        f"SKU: {product.sku}",
        f"Título: {product.title}",
        f"Editorial: {product.publisher or 'Sin especificar'}",
        f"Autor: {product.author or 'Sin especificar'}",
        f"Precio: {price_clp} CLP",
        f"Stock disponible: {inv_qty}",
        f"Estado web: {'Activo' if product.is_active else 'Inactivo / Vendido'}",
        f"Link tienda: {site}/producto/{product.sku}",
        f"Portada actual: {product.cover_url or '-'}",
    ]
    if orig_url and orig_url != product.cover_url:
        lines.append(f"Portada original (sin X): {orig_url}")
    if gallery_urls:
        lines.append(f"Fotos extra galería: {len(gallery_urls)}")
        for idx, g in enumerate(gallery_urls, start=2):
            lines.append(f"  Foto {idx}: {g}")
    lines.append(f"Último respaldo: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}")
    if product.description:
        lines.extend(["", "--- Descripción ---", product.description.strip()])
    return "\n".join(lines) + "\n"


def render_apps_script_code(folder_id: str, secret: str) -> str:
    """Genera el código Google Apps Script listo para pegar (24/7 sin PC)."""
    return f"""/**
 * Alpacachino Store — Puente Automático Google Drive (Tiempo Real 24/7)
 * =====================================================================
 * Instrucciones (1 sola vez, ~2 minutos):
 *   1. Ve a https://script.google.com/home/start y crea un "Nuevo proyecto".
 *   2. Borra todo el contenido de Code.gs y pega este archivo completo.
 *   3. Haz clic en "Implementar" -> "Nueva implementación" -> tipo "Aplicación web".
 *      - Ejecutar como: "Yo"
 *      - Quién tiene acceso: "Cualquier persona"
 *   4. Autoriza el acceso a Drive y copia la URL que termina en /exec.
 *   5. Pégala en Alpacachino Store -> Admin -> Integraciones -> Google Drive.
 */
const ROOT_FOLDER_ID = '{folder_id}';
const SECRET = '{secret}';

function jsonResp(obj) {{
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}}

function findOrCreateSubfolder(root, opts) {{
  // 1) Por ID guardado
  if (opts.existing_folder_id) {{
    try {{
      const f = DriveApp.getFolderById(opts.existing_folder_id);
      if (!f.isTrashed()) return f;
    }} catch (e) {{}}
  }}
  // 2) Buscar coincidencias en raíz sin duplicar (<num>_* o <SKU>_* o nombre exacto)
  const prefixes = [];
  if (opts.catalog_num) prefixes.push(String(opts.catalog_num) + '_');
  if (opts.sku) prefixes.push(String(opts.sku) + '_');
  const wantedName = opts.folder_name || (opts.sku + '_Producto');

  const it = root.getFolders();
  while (it.hasNext()) {{
    const f = it.next();
    const nm = f.getName();
    if (nm === wantedName || nm === opts.sku) return f;
    for (let i = 0; i < prefixes.length; i++) {{
      if (nm.indexOf(prefixes[i]) === 0) return f;
    }}
  }}
  return root.createFolder(wantedName);
}}

function upsertFiles(folder, files) {{
  const resultIds = {{}};
  for (let i = 0; i < files.length; i++) {{
    const item = files[i];
    const fname = item.name;
    const mime = item.mime_type || 'application/octet-stream';
    const bytes = Utilities.base64Decode(item.content_base64);
    const blob = Utilities.newBlob(bytes, mime, fname);

    // Eliminar versiones previas con el mismo nombre para no duplicar
    const existing = folder.getFilesByName(fname);
    while (existing.hasNext()) {{
      existing.next().setTrashed(true);
    }}
    const created = folder.createFile(blob);
    resultIds[fname] = created.getId();
  }}
  return resultIds;
}}

function doPost(e) {{
  try {{
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{{}}');
    if (body.secret !== SECRET) {{
      return jsonResp({{ ok: false, error: 'Secret inválido' }});
    }}
    const rootId = body.root_folder_id || ROOT_FOLDER_ID;
    const root = DriveApp.getFolderById(rootId);
    const action = body.action || 'ping';

    if (action === 'ping') {{
      let count = 0;
      const it = root.getFolders();
      while (it.hasNext()) {{ it.next(); count++; }}
      return jsonResp({{
        ok: true,
        folder_id: root.getId(),
        folder_name: root.getName(),
        folder_url: root.getUrl(),
        subfolders_count: count,
      }});
    }}

    if (action === 'list_children') {{
      const target = body.folder_id ? DriveApp.getFolderById(body.folder_id) : root;
      const items = [];
      const fit = target.getFolders();
      while (fit.hasNext()) {{
        const f = fit.next();
        items.push({{ id: f.getId(), name: f.getName(), mimeType: 'application/vnd.google-apps.folder' }});
      }}
      const fi = target.getFiles();
      while (fi.hasNext()) {{
        const f = fi.next();
        items.push({{ id: f.getId(), name: f.getName(), mimeType: f.getMimeType() }});
      }}
      return jsonResp({{ ok: true, items: items }});
    }}

    if (action === 'upsert_product') {{
      const sub = findOrCreateSubfolder(root, {{
        existing_folder_id: body.existing_folder_id || null,
        catalog_num: body.catalog_num || null,
        sku: body.sku || '',
        folder_name: body.folder_name || '',
      }});
      const ids = upsertFiles(sub, body.files || []);
      const coverId = ids['foto_principal.webp'] || ids['foto_principal.jpg'] || ids['foto_principal.png'] || null;
      return jsonResp({{
        ok: true,
        folder_id: sub.getId(),
        folder_name: sub.getName(),
        folder_url: sub.getUrl(),
        cover_file_id: coverId,
        file_ids: ids,
        uploaded_count: Object.keys(ids).length,
      }});
    }}

    if (action === 'upsert_root_file') {{
      let target = root;
      if (body.subfolder_name) {{
        const hits = root.getFoldersByName(body.subfolder_name);
        target = hits.hasNext() ? hits.next() : root.createFolder(body.subfolder_name);
      }}
      const ids = upsertFiles(target, body.files || []);
      return jsonResp({{
        ok: true,
        folder_id: target.getId(),
        folder_url: target.getUrl(),
        file_ids: ids,
      }});
    }}

    return jsonResp({{ ok: false, error: 'Acción desconocida: ' + action }});
  }} catch (err) {{
    return jsonResp({{ ok: false, error: String(err && err.message ? err.message : err) }});
  }}
}}
"""


def _post_apps_script(webhook_url: str, payload: dict) -> dict:
    url = (webhook_url or "").strip()
    if not url.startswith("http"):
        raise ValueError("URL de Apps Script no configurada.")
    resp = httpx.post(url, json=payload, follow_redirects=True, timeout=50)
    txt = resp.text or ""
    low_head = txt[:300].lower()
    if (
        resp.status_code == 403
        or "accounts.google.com" in str(resp.url)
        or (("<!doctype html" in low_head or "<html" in low_head) and "json" not in resp.headers.get("content-type", ""))
    ):
        raise ValueError(
            "Google devolvió acceso denegado (HTTP 403 / HTML). En Google Apps Script asegúrate de implementarlo "
            "con tu cuenta dueña de la carpeta (alpacachino.store@gmail.com) como "
            "Aplicación web → Ejecutar como: «Yo» → Quién tiene acceso: «Cualquier persona»."
        )
    if resp.status_code not in (200, 201):
        raise ValueError(f"Apps Script respondió HTTP {resp.status_code}: {txt[:220]}")
    try:
        data = resp.json()
    except Exception:
        raise ValueError(f"Respuesta no válida de Apps Script: {txt[:220]}")
    if not data.get("ok"):
        raise ValueError(str(data.get("error") or "Error desconocido en Apps Script"))
    return data


def _oauth2_get_access_token(cfg: dict) -> str:
    resp = httpx.post(
        "https://oauth2.googleapis.com/token",
        data={
            "client_id": cfg["oauth_client_id"],
            "client_secret": cfg["oauth_client_secret"],
            "refresh_token": cfg["oauth_refresh_token"],
            "grant_type": "refresh_token",
        },
        timeout=20,
    )
    if resp.status_code != 200:
        raise ValueError(f"Error refrescando token OAuth2 ({resp.status_code}): {resp.text[:220]}")
    return resp.json()["access_token"]


def _oauth2_req(access_token: str, method: str, url: str, **kwargs) -> dict:
    headers = dict(kwargs.pop("headers", {}))
    headers["Authorization"] = f"Bearer {access_token}"
    resp = httpx.request(method, url, headers=headers, timeout=45, **kwargs)
    if resp.status_code not in (200, 201):
        raise ValueError(f"Google Drive API HTTP {resp.status_code}: {resp.text[:220]}")
    return resp.json()


def _oauth2_find_or_create_folder(
    token: str,
    root_id: str,
    existing_folder_id: str | None,
    catalog_num: str | None,
    sku: str,
    folder_name: str,
) -> tuple[str, str, str]:
    if existing_folder_id:
        try:
            meta = _oauth2_req(
                token,
                "GET",
                f"https://www.googleapis.com/drive/v3/files/{existing_folder_id}",
                params={"fields": "id,name,trashed,webViewLink"},
            )
            if meta.get("id") and not meta.get("trashed"):
                return meta["id"], meta.get("name") or folder_name, meta.get("webViewLink") or f"https://drive.google.com/drive/folders/{meta['id']}"
        except Exception:
            pass

    data = _oauth2_req(
        token,
        "GET",
        "https://www.googleapis.com/drive/v3/files",
        params={
            "q": f"'{root_id}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
            "fields": "files(id,name,webViewLink)",
            "pageSize": 1000,
        },
    )
    prefixes = tuple(p for p in (f"{catalog_num}_" if catalog_num else "", f"{sku}_") if p)
    for f in data.get("files", []):
        nm = f.get("name") or ""
        if nm == folder_name or nm == sku or (prefixes and nm.startswith(prefixes)):
            fid = f["id"]
            return fid, nm, f.get("webViewLink") or f"https://drive.google.com/drive/folders/{fid}"

    created = _oauth2_req(
        token,
        "POST",
        "https://www.googleapis.com/drive/v3/files",
        params={"fields": "id,name,webViewLink"},
        json={"name": folder_name, "mimeType": "application/vnd.google-apps.folder", "parents": [root_id]},
    )
    fid = created["id"]
    return fid, created.get("name") or folder_name, created.get("webViewLink") or f"https://drive.google.com/drive/folders/{fid}"


def _oauth2_upsert_file(token: str, folder_id: str, name: str, mime_type: str, raw_bytes: bytes) -> str:
    q_name = name.replace("'", "\\'")
    found = _oauth2_req(
        token,
        "GET",
        "https://www.googleapis.com/drive/v3/files",
        params={"q": f"'{folder_id}' in parents and name = '{q_name}' and trashed = false", "fields": "files(id,name)"},
    )
    files = found.get("files", [])
    if files:
        fid = files[0]["id"]
        res = _oauth2_req(
            token,
            "PATCH",
            f"https://www.googleapis.com/upload/drive/v3/files/{fid}?uploadType=media",
            headers={"Content-Type": mime_type},
            content=raw_bytes,
        )
        return res["id"]

    boundary = "===AlpacachinoDriveBoundary==="
    meta = json.dumps({"name": name, "parents": [folder_id]}).encode("utf-8")
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + meta
        + f"\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n".encode("utf-8")
        + raw_bytes
        + f"\r\n--{boundary}--".encode("utf-8")
    )
    res = _oauth2_req(
        token,
        "POST",
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
        headers={"Content-Type": f"multipart/related; boundary={boundary}"},
        content=body,
    )
    return res["id"]


def _download_image_bytes(url: str) -> tuple[bytes, str] | None:
    if not url:
        return None
    resp = httpx.get(url, follow_redirects=True, timeout=25)
    if resp.status_code != 200 or not resp.content:
        return None
    ct = (resp.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    if not ct.startswith("image/"):
        ct = mimetypes.guess_type(url.split("?", 1)[0])[0] or "image/webp"
    return resp.content, ct


def _upsert_product_sync_row(
    db: Session,
    *,
    sku: str,
    product_id: uuid.UUID | None = None,
    drive_folder_id: str | None = None,
    drive_folder_name: str | None = None,
    drive_folder_url: str | None = None,
    cover_file_id: str | None = None,
    synced_cover_url: str | None = None,
    synced_original_url: str | None = None,
    synced_gallery_count: int = 0,
    status: str = "synced",
    last_error: str | None = None,
    mark_synced_now: bool = False,
) -> None:
    ensure_drive_tables(db)
    db.execute(
        text(
            "INSERT INTO google_drive_product_sync ("
            "  sku, product_id, drive_folder_id, drive_folder_name, drive_folder_url, "
            "  cover_file_id, synced_cover_url, synced_original_url, synced_gallery_count, "
            "  status, last_error, last_synced_at, updated_at"
            ") VALUES ("
            "  :sku, :pid, :fid, :fname, :furl, :cfid, :scov, :sorig, :gcnt, "
            "  :st, :err, CASE WHEN :ms THEN now() ELSE NULL END, now()"
            ") ON CONFLICT (sku) DO UPDATE SET "
            "  product_id = COALESCE(EXCLUDED.product_id, google_drive_product_sync.product_id), "
            "  drive_folder_id = COALESCE(EXCLUDED.drive_folder_id, google_drive_product_sync.drive_folder_id), "
            "  drive_folder_name = COALESCE(EXCLUDED.drive_folder_name, google_drive_product_sync.drive_folder_name), "
            "  drive_folder_url = COALESCE(EXCLUDED.drive_folder_url, google_drive_product_sync.drive_folder_url), "
            "  cover_file_id = COALESCE(EXCLUDED.cover_file_id, google_drive_product_sync.cover_file_id), "
            "  synced_cover_url = CASE WHEN EXCLUDED.status = 'synced' THEN EXCLUDED.synced_cover_url ELSE google_drive_product_sync.synced_cover_url END, "
            "  synced_original_url = CASE WHEN EXCLUDED.status = 'synced' THEN EXCLUDED.synced_original_url ELSE google_drive_product_sync.synced_original_url END, "
            "  synced_gallery_count = CASE WHEN EXCLUDED.status = 'synced' THEN EXCLUDED.synced_gallery_count ELSE google_drive_product_sync.synced_gallery_count END, "
            "  status = EXCLUDED.status, "
            "  last_error = EXCLUDED.last_error, "
            "  last_synced_at = CASE WHEN :ms THEN now() ELSE google_drive_product_sync.last_synced_at END, "
            "  updated_at = now()"
        ),
        {
            "sku": sku,
            "pid": product_id,
            "fid": drive_folder_id,
            "fname": drive_folder_name,
            "furl": drive_folder_url,
            "cfid": cover_file_id,
            "scov": synced_cover_url,
            "sorig": synced_original_url,
            "gcnt": synced_gallery_count,
            "st": status,
            "err": last_error,
            "ms": mark_synced_now,
        },
    )


def sync_product_to_drive(db: Session, sku: str) -> dict:
    """Sincroniza portada, original (si tiene X), galería y ficha de un producto hacia Google Drive."""
    from app.api.routes.products import _gallery_map_for, _originals_map_for

    cfg = _get_config(db)
    mode = cfg["mode"]
    product = (
        db.query(Product)
        .options(joinedload(Product.inventory))
        .filter(Product.sku == sku)
        .first()
    )
    if not product:
        raise HTTPException(404, f"Producto {sku} no encontrado")

    if not _is_cloud_configured(cfg):
        _upsert_product_sync_row(
            db,
            sku=product.sku,
            product_id=product.id,
            status="pending",
            last_error=None,
        )
        db.commit()
        return {"ok": False, "sku": sku, "queued_pc_only": True, "reason": "Modo nube no configurado aún."}

    existing = db.execute(
        text("SELECT drive_folder_id, drive_folder_name FROM google_drive_product_sync WHERE sku = :sku"),
        {"sku": sku},
    ).first()
    existing_fid = existing[0] if existing else None
    existing_fname = existing[1] if existing else None

    gallery_urls = _gallery_map_for(db, [product.id]).get(product.id, [])
    orig_url = _originals_map_for(db, [product.id]).get(product.id)

    files_payload: list[dict] = []
    if product.cover_url:
        dl = _download_image_bytes(product.cover_url)
        if dl:
            raw_b, mime_t = dl
            ext = _guess_ext_from_url(product.cover_url, ".webp")
            files_payload.append({"name": f"foto_principal{ext}", "mime_type": mime_t, "raw": raw_b})
    if orig_url and orig_url != product.cover_url:
        dl_o = _download_image_bytes(orig_url)
        if dl_o:
            raw_b, mime_t = dl_o
            ext = _guess_ext_from_url(orig_url, ".webp")
            files_payload.append({"name": f"foto_original{ext}", "mime_type": mime_t, "raw": raw_b})
    for idx, g_url in enumerate(gallery_urls, start=2):
        dl_g = _download_image_bytes(g_url)
        if dl_g:
            raw_b, mime_t = dl_g
            ext = _guess_ext_from_url(g_url, ".webp")
            files_payload.append({"name": f"foto_{idx}{ext}", "mime_type": mime_t, "raw": raw_b})

    ficha_txt = _build_ficha_text(product, gallery_urls, orig_url)
    files_payload.append({"name": "ficha_producto.txt", "mime_type": "text/plain; charset=utf-8", "raw": ficha_txt.encode("utf-8")})

    folder_name = existing_fname or _default_folder_name(product.sku, product.title)
    cat_num = _sku_numeric_id(product.sku)

    try:
        if mode == "apps_script":
            req_files = [
                {
                    "name": f["name"],
                    "mime_type": f["mime_type"],
                    "content_base64": base64.b64encode(f["raw"]).decode("ascii"),
                }
                for f in files_payload
            ]
            res = _post_apps_script(
                cfg["webhook_url"],
                {
                    "secret": cfg["webhook_secret"],
                    "root_folder_id": cfg["folder_id"],
                    "action": "upsert_product",
                    "existing_folder_id": existing_fid,
                    "catalog_num": cat_num,
                    "sku": product.sku,
                    "folder_name": folder_name,
                    "files": req_files,
                },
            )
            fid = res.get("folder_id")
            fname = res.get("folder_name") or folder_name
            furl = res.get("folder_url") or (f"https://drive.google.com/drive/folders/{fid}" if fid else None)
            cover_fid = res.get("cover_file_id")
        else:
            token = _oauth2_get_access_token(cfg)
            fid, fname, furl = _oauth2_find_or_create_folder(
                token, cfg["folder_id"], existing_fid, cat_num, product.sku, folder_name
            )
            cover_fid = None
            for f in files_payload:
                up_id = _oauth2_upsert_file(token, fid, f["name"], f["mime_type"], f["raw"])
                if f["name"].startswith("foto_principal"):
                    cover_fid = up_id

        _upsert_product_sync_row(
            db,
            sku=product.sku,
            product_id=product.id,
            drive_folder_id=fid,
            drive_folder_name=fname,
            drive_folder_url=furl,
            cover_file_id=cover_fid,
            synced_cover_url=product.cover_url,
            synced_original_url=orig_url,
            synced_gallery_count=len(gallery_urls),
            status="synced",
            last_error=None,
            mark_synced_now=True,
        )
        db.execute(
            text(
                "UPDATE google_drive_sync_config "
                "SET last_sync_at = now(), last_sync_status = 'ok', last_error = NULL, updated_at = now() "
                "WHERE id = 1"
            )
        )
        db.commit()
        return {
            "ok": True,
            "sku": product.sku,
            "folder_id": fid,
            "folder_name": fname,
            "folder_url": furl,
            "uploaded_files": len(files_payload),
        }
    except Exception as exc:
        err_msg = str(exc)[:300]
        _upsert_product_sync_row(
            db,
            sku=product.sku,
            product_id=product.id,
            drive_folder_id=existing_fid,
            drive_folder_name=existing_fname,
            status="error",
            last_error=err_msg,
        )
        db.execute(
            text(
                "UPDATE google_drive_sync_config "
                "SET last_sync_status = 'error', last_error = :err, updated_at = now() WHERE id = 1"
            ),
            {"err": err_msg},
        )
        db.commit()
        return {"ok": False, "sku": product.sku, "error": err_msg}


def _bg_sync_skus_worker(skus: list[str]) -> None:
    db = SessionLocal()
    try:
        for sku in skus:
            try:
                sync_product_to_drive(db, sku)
            except Exception as exc:
                logger.warning("Drive sync background error for %s: %s", sku, exc)
                db.rollback()
    finally:
        db.close()


def trigger_realtime_drive_sync(db: Session, skus: list[str], reason: str = "update") -> None:
    """Dispara respaldo en tiempo real a Drive sin bloquear ni fallar la petición principal."""
    clean_skus = list(dict.fromkeys([s.strip() for s in skus if s and s.strip()]))
    if not clean_skus:
        return
    try:
        cfg = _get_config(db)
        if not cfg.get("realtime_enabled", True):
            return

        # Marcar como pendientes si el archivo cambió
        for s in clean_skus:
            _upsert_product_sync_row(db, sku=s, status="pending", last_error=None)

        # Enviar al puente del PC local para espejo en Imagenes_Alpacachino/
        try:
            from app.api.routes.admin import _enqueue_bridge_command

            for s in clean_skus[:25]:
                _enqueue_bridge_command(db, "DRIVE_SYNC_PRODUCT", {"sku": s, "reason": reason})
            if len(clean_skus) > 25:
                _enqueue_bridge_command(db, "DRIVE_SYNC_ALL", {"only_pending": True, "reason": reason})
        except Exception:
            pass
        db.commit()

        # En paralelo, subir directo a Google Drive desde Render (24/7) si está configurado
        if _is_cloud_configured(cfg):
            threading.Thread(target=_bg_sync_skus_worker, args=(clean_skus,), daemon=True).start()
    except Exception as exc:
        logger.warning("trigger_realtime_drive_sync fallo (%s): %s", reason, exc)
        try:
            db.rollback()
        except Exception:
            pass


def _build_catalog_excel_bytes(db: Session) -> bytes:
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = openpyxl.Workbook()
    hdr_fill = PatternFill("solid", fgColor="1E293B")
    hdr_font = Font(color="FFFFFF", bold=True, size=11)

    ws1 = wb.active
    ws1.title = "Catalogo_Tienda_Actual"
    ws1.append([
        "SKU", "Título", "Categoría", "Editorial", "Autor", "Precio (CLP)",
        "Stock", "Activo", "Portada URL", "Carpeta Drive", "Marketplace URL",
        "Instagram URL", "Página FB URL", "Estado Drive",
    ])
    rows = db.execute(
        text(
            "SELECT p.sku, p.title, COALESCE(cat.name, ''), COALESCE(p.publisher, ''), COALESCE(p.author, ''), "
            "       p.price, COALESCE(inv.quantity, 0), p.is_active, COALESCE(p.cover_url, ''), "
            "       COALESCE(d.drive_folder_url, ''), "
            "       COALESCE((SELECT url FROM product_channel_posts c WHERE c.sku=p.sku AND c.channel='marketplace' LIMIT 1), ''), "
            "       COALESCE((SELECT url FROM product_channel_posts c WHERE c.sku=p.sku AND c.channel='instagram' LIMIT 1), ''), "
            "       COALESCE((SELECT url FROM product_channel_posts c WHERE c.sku=p.sku AND c.channel='facebook_page' LIMIT 1), ''), "
            "       COALESCE(d.status, 'pending') "
            "FROM products p "
            "LEFT JOIN categories cat ON cat.id = p.category_id "
            "LEFT JOIN inventory inv ON inv.product_id = p.id "
            "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku "
            "ORDER BY p.is_active DESC, p.sku ASC"
        )
    ).all()
    for r in rows:
        ws1.append([
            r[0], r[1], r[2], r[3], r[4], int(r[5] or 0), int(r[6] or 0),
            "Sí" if r[7] else "No", r[8], r[9], r[10], r[11], r[12], r[13],
        ])

    try:
        sold_rows = db.execute(
            text("SELECT fb_title, fb_price, sku, detected_at FROM fb_sold_listings ORDER BY detected_at DESC")
        ).all()
        ws2 = wb.create_sheet("Vendidos_Facebook")
        ws2.append(["Título FB", "Precio FB", "SKU Tienda", "Detectado el"])
        for sr in sold_rows:
            ws2.append([sr[0] or "", int(sr[1] or 0), sr[2] or "", str(sr[3] or "")])
    except Exception:
        pass

    for ws in wb.worksheets:
        ws.freeze_panes = "A2"
        for idx_c in range(1, ws.max_column + 1):
            cell = ws.cell(row=1, column=idx_c)
            cell.fill = hdr_fill
            cell.font = hdr_font
            cell.alignment = Alignment(horizontal="center", vertical="center")
            ws.column_dimensions[get_column_letter(idx_c)].width = 38 if idx_c in (2, 9, 10) else 18

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def backup_catalog_excel_to_drive(db: Session) -> dict:
    cfg = _get_config(db)
    if not _is_cloud_configured(cfg):
        return {"ok": False, "error": "Modo nube (Apps Script / OAuth2) no está configurado aún."}
    xlsx_bytes = _build_catalog_excel_bytes(db)
    fname = "Catalogo_Tienda_Actual.xlsx"
    mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    if cfg["mode"] == "apps_script":
        res = _post_apps_script(
            cfg["webhook_url"],
            {
                "secret": cfg["webhook_secret"],
                "root_folder_id": cfg["folder_id"],
                "action": "upsert_root_file",
                "files": [
                    {
                        "name": fname,
                        "mime_type": mime,
                        "content_base64": base64.b64encode(xlsx_bytes).decode("ascii"),
                    }
                ],
            },
        )
        return {"ok": True, "filename": fname, "folder_url": res.get("folder_url"), "file_ids": res.get("file_ids")}
    else:
        token = _oauth2_get_access_token(cfg)
        fid = _oauth2_upsert_file(token, cfg["folder_id"], fname, mime, xlsx_bytes)
        return {
            "ok": True,
            "filename": fname,
            "file_id": fid,
            "folder_url": f"https://drive.google.com/drive/folders/{cfg['folder_id']}",
        }


def _bg_sync_all_worker(only_pending: bool, include_catalog_excel: bool) -> None:
    with _sync_all_lock:
        _SYNC_ALL_STATE.update({
            "running": True,
            "total": 0,
            "done": 0,
            "synced": 0,
            "errors": 0,
            "current_sku": None,
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            "last_error": None,
            "excel_backed_up": False,
        })
    db = SessionLocal()
    try:
        ensure_drive_tables(db)
        if only_pending:
            rows = db.execute(
                text(
                    "SELECT p.sku FROM products p "
                    "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku "
                    "WHERE p.is_active = true AND p.cover_url IS NOT NULL "
                    "  AND (d.sku IS NULL OR d.status <> 'synced' OR d.synced_cover_url IS DISTINCT FROM p.cover_url) "
                    "ORDER BY p.sku ASC"
                )
            ).all()
        else:
            rows = db.execute(
                text("SELECT sku FROM products WHERE is_active = true AND cover_url IS NOT NULL ORDER BY sku ASC")
            ).all()
        skus = [r[0] for r in rows]
        with _sync_all_lock:
            _SYNC_ALL_STATE["total"] = len(skus)

        for sku in skus:
            with _sync_all_lock:
                _SYNC_ALL_STATE["current_sku"] = sku
            res = sync_product_to_drive(db, sku)
            with _sync_all_lock:
                _SYNC_ALL_STATE["done"] += 1
                if res.get("ok"):
                    _SYNC_ALL_STATE["synced"] += 1
                else:
                    _SYNC_ALL_STATE["errors"] += 1
                    _SYNC_ALL_STATE["last_error"] = res.get("error")

        if include_catalog_excel:
            try:
                xl_res = backup_catalog_excel_to_drive(db)
                with _sync_all_lock:
                    _SYNC_ALL_STATE["excel_backed_up"] = bool(xl_res.get("ok"))
            except Exception as exc:
                with _sync_all_lock:
                    _SYNC_ALL_STATE["last_error"] = f"Excel: {str(exc)[:200]}"
    except Exception as exc:
        with _sync_all_lock:
            _SYNC_ALL_STATE["last_error"] = str(exc)[:300]
    finally:
        with _sync_all_lock:
            _SYNC_ALL_STATE["running"] = False
            _SYNC_ALL_STATE["current_sku"] = None
            _SYNC_ALL_STATE["finished_at"] = datetime.now(timezone.utc).isoformat()
        db.close()


# ── Endpoints Admin ──────────────────────────────────────────────────────────

class DriveConfigUpdate(BaseModel):
    folder_id: str | None = None
    mode: str | None = None  # apps_script | oauth2 | pc_bridge
    webhook_url: str | None = None
    oauth_client_id: str | None = None
    oauth_client_secret: str | None = None
    oauth_refresh_token: str | None = None
    realtime_enabled: bool | None = None
    auto_backup_catalog: bool | None = None


class DriveSyncAllBody(BaseModel):
    only_pending: bool = True
    include_catalog_excel: bool = True


@router.get("/status")
def get_google_drive_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _get_config(db)

    stats_row = db.execute(
        text(
            "SELECT "
            "  COUNT(*) FILTER (WHERE p.is_active = true) AS total_active, "
            "  COUNT(*) FILTER (WHERE p.is_active = true AND d.status = 'synced' AND (d.synced_cover_url IS NOT DISTINCT FROM p.cover_url OR d.drive_folder_id IS NOT NULL)) AS synced_linked, "
            "  COUNT(*) FILTER (WHERE p.is_active = true AND d.status = 'synced' AND d.synced_cover_url IS NOT DISTINCT FROM p.cover_url) AS up_to_date, "
            "  COUNT(*) FILTER (WHERE p.is_active = true AND (d.sku IS NULL OR d.status = 'pending' OR d.synced_cover_url IS DISTINCT FROM p.cover_url)) AS pending, "
            "  COUNT(*) FILTER (WHERE p.is_active = true AND d.status = 'error') AS errors, "
            "  COALESCE(SUM(CASE WHEN p.is_active = true AND d.status = 'synced' THEN 1 + d.synced_gallery_count ELSE 0 END), 0) AS imgs_total "
            "FROM products p "
            "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku"
        )
    ).first()

    recent_rows = db.execute(
        text(
            "SELECT p.sku, p.title, p.cover_url, COALESCE(d.status, 'pending'), "
            "       d.drive_folder_url, d.drive_folder_name, d.last_synced_at, d.last_error, "
            "       d.synced_cover_url "
            "FROM products p "
            "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku "
            "WHERE p.is_active = true "
            "ORDER BY d.updated_at DESC NULLS LAST, p.updated_at DESC "
            "LIMIT 40"
        )
    ).all()

    recent_items = []
    for r in recent_rows:
        needs_upd = (r[3] != "synced") or (r[2] != r[8] and bool(r[2]))
        recent_items.append({
            "sku": r[0],
            "title": r[1],
            "cover_url": r[2],
            "status": r[3],
            "drive_folder_url": r[4],
            "drive_folder_name": r[5],
            "last_synced_at": r[6].isoformat() if r[6] else None,
            "last_error": r[7],
            "needs_update": needs_upd,
        })

    pc_online = False
    pc_drive_telemetry = {}
    try:
        br = db.execute(text("SELECT telemetry_json, heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")).first()
        if br:
            tel_raw, hb = br
            if hb:
                hb_utc = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
                pc_online = (datetime.now(timezone.utc) - hb_utc).total_seconds() < 20.0
            if tel_raw:
                pc_drive_telemetry = (json.loads(tel_raw) or {}).get("google_drive") or {}
    except Exception:
        pass

    with _sync_all_lock:
        batch_snapshot = dict(_SYNC_ALL_STATE)

    folder_id = cfg["folder_id"] or DEFAULT_DRIVE_FOLDER_ID
    return {
        "drive_folder_url": f"https://drive.google.com/drive/folders/{folder_id}",
        "cloud_configured": _is_cloud_configured(cfg),
        "config": {
            "folder_id": folder_id,
            "mode": cfg["mode"],
            "webhook_url": cfg["webhook_url"] or "",
            "webhook_secret": cfg["webhook_secret"],
            "oauth_client_id": cfg["oauth_client_id"] or "",
            "oauth_client_secret_masked": _mask(cfg["oauth_client_secret"]),
            "oauth_refresh_token_masked": _mask(cfg["oauth_refresh_token"]),
            "realtime_enabled": cfg["realtime_enabled"],
            "auto_backup_catalog": cfg["auto_backup_catalog"],
            "last_sync_at": cfg["last_sync_at"],
            "last_sync_status": cfg["last_sync_status"],
            "last_error": cfg["last_error"],
        },
        "apps_script_code": render_apps_script_code(folder_id, cfg["webhook_secret"]),
        "summary": {
            "total_active": int(stats_row[0] or 0) if stats_row else 0,
            "synced_linked": int(stats_row[1] or 0) if stats_row else 0,
            "up_to_date": int(stats_row[2] or 0) if stats_row else 0,
            "pending": int(stats_row[3] or 0) if stats_row else 0,
            "errors": int(stats_row[4] or 0) if stats_row else 0,
            "synced_images_total": int(stats_row[5] or 0) if stats_row else 0,
        },
        "batch_job": batch_snapshot,
        "pc_online": pc_online,
        "pc_drive_telemetry": pc_drive_telemetry,
        "recent_items": recent_items,
    }


@router.put("/config")
def update_google_drive_config(
    body: DriveConfigUpdate = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = _get_config(db)
    data = body.model_dump(exclude_unset=True)

    folder_id = (data.get("folder_id") or cfg["folder_id"]).strip()
    m_fid = re.search(r"/folders/([A-Za-z0-9_-]{15,})", folder_id)
    if m_fid:
        folder_id = m_fid.group(1)

    mode = (data.get("mode") or cfg["mode"]).strip().lower()
    if mode not in ("apps_script", "oauth2", "pc_bridge"):
        raise HTTPException(400, "Modo inválido. Usa apps_script, oauth2 o pc_bridge.")

    webhook_url = cfg["webhook_url"]
    if "webhook_url" in data:
        webhook_url = (data["webhook_url"] or "").strip() or None

    oauth_client_id = cfg["oauth_client_id"]
    if "oauth_client_id" in data and data["oauth_client_id"] is not None:
        oauth_client_id = data["oauth_client_id"].strip() or oauth_client_id

    oauth_client_secret = cfg["oauth_client_secret"]
    if "oauth_client_secret" in data and (data["oauth_client_secret"] or "").strip():
        oauth_client_secret = data["oauth_client_secret"].strip()

    oauth_refresh_token = cfg["oauth_refresh_token"]
    if "oauth_refresh_token" in data and (data["oauth_refresh_token"] or "").strip():
        oauth_refresh_token = data["oauth_refresh_token"].strip()

    realtime_enabled = cfg["realtime_enabled"] if data.get("realtime_enabled") is None else bool(data["realtime_enabled"])
    auto_backup_catalog = cfg["auto_backup_catalog"] if data.get("auto_backup_catalog") is None else bool(data["auto_backup_catalog"])

    db.execute(
        text(
            "UPDATE google_drive_sync_config SET "
            "  folder_id = :fid, mode = :mode, webhook_url = :wurl, "
            "  oauth_client_id = :cid, oauth_client_secret = :csec, oauth_refresh_token = :rtok, "
            "  realtime_enabled = :rt, auto_backup_catalog = :abc, updated_at = now() "
            "WHERE id = 1"
        ),
        {
            "fid": folder_id,
            "mode": mode,
            "wurl": webhook_url,
            "cid": oauth_client_id,
            "csec": oauth_client_secret,
            "rtok": oauth_refresh_token,
            "rt": realtime_enabled,
            "abc": auto_backup_catalog,
        },
    )
    db.commit()
    return {"ok": True, "mode": mode, "folder_id": folder_id, "realtime_enabled": realtime_enabled}


@router.post("/test")
def test_google_drive_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _get_config(db)
    mode = cfg["mode"]
    try:
        if mode == "apps_script":
            if not (cfg["webhook_url"] or "").strip().startswith("http"):
                return {
                    "ok": False,
                    "mode": mode,
                    "error": "Pega primero la URL /exec de tu Google Apps Script en Configurar Drive.",
                }
            res = _post_apps_script(
                cfg["webhook_url"],
                {
                    "secret": cfg["webhook_secret"],
                    "root_folder_id": cfg["folder_id"],
                    "action": "ping",
                },
            )
            return {
                "ok": True,
                "mode": mode,
                "folder_name": res.get("folder_name"),
                "folder_url": res.get("folder_url"),
                "subfolders_count": res.get("subfolders_count"),
                "detail": f"Carpeta «{res.get('folder_name')}» accesible ({res.get('subfolders_count', 0)} subcarpetas).",
            }
        elif mode == "oauth2":
            if not _is_cloud_configured(cfg):
                return {"ok": False, "mode": mode, "error": "Faltan Client ID, Client Secret o Refresh Token OAuth2."}
            token = _oauth2_get_access_token(cfg)
            meta = _oauth2_req(
                token,
                "GET",
                f"https://www.googleapis.com/drive/v3/files/{cfg['folder_id']}",
                params={"fields": "id,name,webViewLink"},
            )
            return {
                "ok": True,
                "mode": mode,
                "folder_name": meta.get("name"),
                "folder_url": meta.get("webViewLink"),
                "detail": f"Carpeta «{meta.get('name')}» accesible vía OAuth2.",
            }
        else:
            br = db.execute(text("SELECT heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")).first()
            pc_ok = False
            if br and br[0]:
                hb = br[0] if br[0].tzinfo else br[0].replace(tzinfo=timezone.utc)
                pc_ok = (datetime.now(timezone.utc) - hb).total_seconds() < 20.0
            return {
                "ok": pc_ok,
                "mode": mode,
                "detail": "PC local conectado y listo para respaldo." if pc_ok else None,
                "error": None if pc_ok else "El puente del PC local no está en línea en este momento.",
            }
    except Exception as exc:
        return {"ok": False, "mode": mode, "error": str(exc)[:300]}


@router.post("/sync-product/{sku}")
def sync_single_product_route(sku: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    sku_clean = sku.strip().upper()
    cfg = _get_config(db)
    # También encolar copia local en PC
    try:
        from app.api.routes.admin import _enqueue_bridge_command

        _enqueue_bridge_command(db, "DRIVE_SYNC_PRODUCT", {"sku": sku_clean, "reason": "manual"})
        db.commit()
    except Exception:
        db.rollback()

    if _is_cloud_configured(cfg):
        return sync_product_to_drive(db, sku_clean)
    return {
        "ok": True,
        "sku": sku_clean,
        "queued_pc_only": True,
        "message": f"Sincronización de {sku_clean} enviada al PC local. Configura Apps Script para respaldo 24/7 en la nube.",
    }


@router.post("/sync-all")
def sync_all_products_route(
    body: DriveSyncAllBody = Body(default=DriveSyncAllBody()),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = _get_config(db)
    pc_online = False
    try:
        from app.api.routes.admin import _enqueue_bridge_command

        pc_online = _enqueue_bridge_command(
            db,
            "DRIVE_SYNC_ALL",
            {"only_pending": body.only_pending, "include_catalog_excel": body.include_catalog_excel},
        )
        db.commit()
    except Exception:
        db.rollback()

    cloud_started = False
    if _is_cloud_configured(cfg):
        with _sync_all_lock:
            already = bool(_SYNC_ALL_STATE.get("running"))
        if not already:
            threading.Thread(
                target=_bg_sync_all_worker,
                args=(body.only_pending, body.include_catalog_excel),
                daemon=True,
            ).start()
            cloud_started = True

    return {
        "ok": True,
        "cloud_started": cloud_started,
        "cloud_configured": _is_cloud_configured(cfg),
        "pc_online": pc_online,
        "only_pending": body.only_pending,
    }


@router.post("/backup-catalog")
def backup_catalog_route(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _get_config(db)
    try:
        from app.api.routes.admin import _enqueue_bridge_command

        _enqueue_bridge_command(db, "DRIVE_BACKUP_CATALOG", {})
        db.commit()
    except Exception:
        db.rollback()
    if _is_cloud_configured(cfg):
        return backup_catalog_excel_to_drive(db)
    return {
        "ok": True,
        "queued_pc_only": True,
        "message": "Respaldo de Excel enviado al PC local. Configura Apps Script para subirlo directo desde Render.",
    }
