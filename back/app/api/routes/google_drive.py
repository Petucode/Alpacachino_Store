"""Integración y respaldo en tiempo real con Google Drive (AlpacachinoStore).

Principio: **La web manda**.
  - Mantiene las carpetas de `Imagenes_Alpacachino` (ID `1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j`)
    en sincronía con los productos activos de la tienda web.
  - Empareja productos `ALP-XXXX` y `MP-*` con sus carpetas numeradas existentes (`<num>_*`)
    extrayendo el número desde `SKU` o desde `/carpetas/<num>/` en `cover_url`.
  - Cuando un producto se vende o desactiva, mueve su carpeta automáticamente a la subcarpeta
    `Vendidos` dentro de `Imagenes_Alpacachino` (y lo devuelve si se reactiva).
  - Permite conciliar **Web ↔ Drive** en 1 clic: vincula carpetas existentes, limpia
    duplicados `MP-*` redundantes, mueve vendidos a `Vendidos` y sube solo lo faltante o cambiado.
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
from sqlalchemy import text
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import SessionLocal, get_db
from app.models.product import Product

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/integrations/google-drive", tags=["google-drive"])

DEFAULT_DRIVE_FOLDER_ID = "1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j"
VENDIDOS_FOLDER_NAME = "Vendidos"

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
    vendidos_folder_id text,
    last_reconcile_json text,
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
_sync_cancel_event = threading.Event()
_SYNC_ALL_STATE: dict = {
    "running": False,
    "job_type": None,  # "sync_all" | "reconcile"
    "total": 0,
    "done": 0,
    "synced": 0,
    "errors": 0,
    "current_sku": None,
    "phase": None,
    "started_at": None,
    "finished_at": None,
    "last_error": None,
    "excel_backed_up": False,
    "cancelled": False,
}


def ensure_drive_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_DRIVE_DDL))
    db.execute(text("ALTER TABLE google_drive_sync_config ADD COLUMN IF NOT EXISTS vendidos_folder_id text"))
    db.execute(text("ALTER TABLE google_drive_sync_config ADD COLUMN IF NOT EXISTS last_reconcile_json text"))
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
            "       last_sync_at, last_sync_status, last_error, updated_at, "
            "       vendidos_folder_id, last_reconcile_json "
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
            "vendidos_folder_id": None,
            "last_reconcile_json": None,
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
        "vendidos_folder_id": row[13],
        "last_reconcile_json": row[14],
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


def _product_catalog_num(sku: str, cover_url: str | None = None) -> str | None:
    """Devuelve el número de carpeta canónico (`10`, `206`, ...) para ALP-XXXX o MP-*."""
    m_alp = re.match(r"^ALP-0*(\d+)$", str(sku or "").strip(), flags=re.IGNORECASE)
    if m_alp:
        return m_alp.group(1)
    if cover_url:
        m_cov = re.search(r"/carpetas/(\d+)/", str(cover_url))
        if m_cov:
            return str(int(m_cov.group(1)))
    return None


def _default_folder_name(sku: str, title: str, cover_url: str | None = None) -> str:
    num = _product_catalog_num(sku, cover_url)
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
    """Genera el código Google Apps Script v2 listo para pegar (24/7 sin PC, soporta Vendidos y Conciliación)."""
    return f"""/**
 * Alpacachino Store — Puente Automático Google Drive v2 (Tiempo Real 24/7)
 * ========================================================================
 * Soporta: respaldo incremental, conciliación Web <-> Drive, limpieza de
 * duplicados MP-* y movimiento automático de vendidos a la carpeta "Vendidos".
 *
 * Pasos (1 sola vez, ~2 minutos, usando alpacachino.store@gmail.com):
 *   1. Ve a https://script.google.com/home/start y crea/abre tu proyecto.
 *   2. Borra todo Code.gs y pega este código completo.
 *   3. Si es primera vez: Implementar -> Nueva implementación -> Aplicación web.
 *      Si estás actualizando a v2: Implementar -> Gestionar implementaciones
 *      -> editar (lápiz) -> Nueva versión -> Implementar (mantiene la misma URL).
 *      - Ejecutar como: "Yo"
 *      - Quién tiene acceso: "Cualquier persona"
 *   4. Pega la URL /exec en Admin -> Integraciones -> Google Drive.
 */
const ROOT_FOLDER_ID = '{folder_id}';
const SECRET = '{secret}';
const VENDIDOS_NAME = 'Vendidos';

function jsonResp(obj) {{
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}}

function getOrCreateVendidos(root, createIfMissing) {{
  const it = root.getFoldersByName(VENDIDOS_NAME);
  if (it.hasNext()) return it.next();
  if (!createIfMissing) return null;
  return root.createFolder(VENDIDOS_NAME);
}}

function findFolderIn(parent, opts) {{
  const prefixes = [];
  if (opts.catalog_num) prefixes.push(String(opts.catalog_num) + '_');
  if (opts.sku) prefixes.push(String(opts.sku) + '_');
  const wantedName = opts.folder_name || '';

  const it = parent.getFolders();
  let exactMatch = null;
  let prefixMatch = null;
  while (it.hasNext()) {{
    const f = it.next();
    const nm = f.getName();
    if (nm === VENDIDOS_NAME) continue;
    if (wantedName && nm === wantedName) {{ exactMatch = f; break; }}
    if (opts.sku && nm === opts.sku) {{ exactMatch = f; break; }}
    for (let i = 0; i < prefixes.length; i++) {{
      if (nm.indexOf(prefixes[i]) === 0) {{
        // Preferir carpeta numerada (<num>_*) antes que MP-*
        if (!prefixMatch || (i === 0 && opts.catalog_num)) prefixMatch = f;
        break;
      }}
    }}
  }}
  return exactMatch || prefixMatch;
}}

function findOrCreateSubfolder(root, opts) {{
  // 1) Por ID guardado
  if (opts.existing_folder_id) {{
    try {{
      const f = DriveApp.getFolderById(opts.existing_folder_id);
      if (!f.isTrashed()) {{
        if (opts.ensure_active) {{
          try {{ f.moveTo(root); }} catch (e) {{}}
        }}
        return f;
      }}
    }} catch (e) {{}}
  }}
  // 2) Buscar en raíz (priorizando <catalog_num>_* para no duplicar MP-*)
  const inRoot = findFolderIn(root, opts);
  if (inRoot) return inRoot;

  // 3) Si se pide asegurar activo, revisar si estaba en Vendidos y regresarlo
  if (opts.ensure_active) {{
    const vend = getOrCreateVendidos(root, false);
    if (vend) {{
      const inVend = findFolderIn(vend, opts);
      if (inVend) {{
        try {{ inVend.moveTo(root); }} catch (e) {{}}
        return inVend;
      }}
    }}
  }}
  return root.createFolder(opts.folder_name || (opts.sku + '_Producto'));
}}

function upsertFiles(folder, files) {{
  const resultIds = {{}};
  for (let i = 0; i < files.length; i++) {{
    const item = files[i];
    const fname = item.name;
    const mime = item.mime_type || 'application/octet-stream';
    const bytes = Utilities.base64Decode(item.content_base64);
    const blob = Utilities.newBlob(bytes, mime, fname);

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
      while (it.hasNext()) {{
        const f = it.next();
        if (f.getName() !== VENDIDOS_NAME) count++;
      }}
      const vend = getOrCreateVendidos(root, false);
      let vendCount = 0;
      if (vend) {{
        const vit = vend.getFolders();
        while (vit.hasNext()) {{ vit.next(); vendCount++; }}
      }}
      return jsonResp({{
        ok: true,
        version: 2,
        folder_id: root.getId(),
        folder_name: root.getName(),
        folder_url: root.getUrl(),
        subfolders_count: count,
        vendidos_folder_id: vend ? vend.getId() : null,
        vendidos_folder_url: vend ? vend.getUrl() : null,
        vendidos_count: vendCount,
      }});
    }}

    if (action === 'list_all_folders') {{
      const active = [];
      const it = root.getFolders();
      while (it.hasNext()) {{
        const f = it.next();
        const nm = f.getName();
        if (nm === VENDIDOS_NAME || nm === '_Catalogo_y_Herramientas') continue;
        active.push({{ id: f.getId(), name: nm, url: f.getUrl() }});
      }}
      const vend = getOrCreateVendidos(root, false);
      const sold = [];
      if (vend) {{
        const vit = vend.getFolders();
        while (vit.hasNext()) {{
          const f = vit.next();
          sold.push({{ id: f.getId(), name: f.getName(), url: f.getUrl() }});
        }}
      }}
      return jsonResp({{
        ok: true,
        active_folders: active,
        sold_folders: sold,
        vendidos_folder_id: vend ? vend.getId() : null,
        vendidos_folder_url: vend ? vend.getUrl() : null,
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

    if (action === 'move_to_sold') {{
      const vend = getOrCreateVendidos(root, true);
      let sub = null;
      if (body.existing_folder_id) {{
        try {{
          const f = DriveApp.getFolderById(body.existing_folder_id);
          if (!f.isTrashed()) sub = f;
        }} catch (e) {{}}
      }}
      if (!sub) {{
        sub = findFolderIn(root, {{ catalog_num: body.catalog_num, sku: body.sku, folder_name: body.folder_name }});
      }}
      if (!sub) {{
        sub = findFolderIn(vend, {{ catalog_num: body.catalog_num, sku: body.sku, folder_name: body.folder_name }});
      }}
      if (!sub) {{
        return jsonResp({{
          ok: true,
          moved: false,
          not_found: true,
          vendidos_folder_id: vend.getId(),
          vendidos_folder_url: vend.getUrl(),
        }});
      }}
      sub.moveTo(vend);
      if (body.files && body.files.length > 0) {{
        upsertFiles(sub, body.files);
      }}
      return jsonResp({{
        ok: true,
        moved: true,
        folder_id: sub.getId(),
        folder_name: sub.getName(),
        folder_url: sub.getUrl(),
        vendidos_folder_id: vend.getId(),
        vendidos_folder_url: vend.getUrl(),
      }});
    }}

    if (action === 'move_to_active') {{
      const vend = getOrCreateVendidos(root, false);
      let sub = null;
      if (body.existing_folder_id) {{
        try {{
          const f = DriveApp.getFolderById(body.existing_folder_id);
          if (!f.isTrashed()) sub = f;
        }} catch (e) {{}}
      }}
      if (!sub && vend) {{
        sub = findFolderIn(vend, {{ catalog_num: body.catalog_num, sku: body.sku, folder_name: body.folder_name }});
      }}
      if (!sub) {{
        return jsonResp({{ ok: true, moved: false, not_found: true }});
      }}
      sub.moveTo(root);
      return jsonResp({{
        ok: true,
        moved: true,
        folder_id: sub.getId(),
        folder_name: sub.getName(),
        folder_url: sub.getUrl(),
      }});
    }}

    if (action === 'trash_folders') {{
      const ids = body.folder_ids || [];
      let trashed = 0;
      for (let i = 0; i < ids.length; i++) {{
        try {{
          const f = DriveApp.getFolderById(ids[i]);
          if (f.getId() !== root.getId() && f.getName() !== VENDIDOS_NAME && !f.isTrashed()) {{
            f.setTrashed(true);
            trashed++;
          }}
        }} catch (e) {{}}
      }}
      return jsonResp({{ ok: true, trashed: trashed }});
    }}

    if (action === 'upsert_product') {{
      const sub = findOrCreateSubfolder(root, {{
        existing_folder_id: body.existing_folder_id || null,
        catalog_num: body.catalog_num || null,
        sku: body.sku || '',
        folder_name: body.folder_name || '',
        ensure_active: body.ensure_active !== false,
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
    resp = httpx.post(url, json=payload, follow_redirects=True, timeout=60)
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


def _oauth2_get_or_create_vendidos(token: str, root_id: str, create_if_missing: bool = True) -> tuple[str | None, str | None]:
    res = _oauth2_req(
        token,
        "GET",
        "https://www.googleapis.com/drive/v3/files",
        params={
            "q": f"'{root_id}' in parents and name = '{VENDIDOS_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
            "fields": "files(id,name,webViewLink)",
        },
    )
    files = res.get("files", [])
    if files:
        fid = files[0]["id"]
        return fid, files[0].get("webViewLink") or f"https://drive.google.com/drive/folders/{fid}"
    if not create_if_missing:
        return None, None
    created = _oauth2_req(
        token,
        "POST",
        "https://www.googleapis.com/drive/v3/files",
        params={"fields": "id,name,webViewLink"},
        json={"name": VENDIDOS_FOLDER_NAME, "mimeType": "application/vnd.google-apps.folder", "parents": [root_id]},
    )
    fid = created["id"]
    return fid, created.get("webViewLink") or f"https://drive.google.com/drive/folders/{fid}"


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
    num_prefix = f"{catalog_num}_" if catalog_num else ""
    sku_prefix = f"{sku}_"
    best = None
    for f in data.get("files", []):
        nm = f.get("name") or ""
        if nm == VENDIDOS_FOLDER_NAME:
            continue
        if nm == folder_name or nm == sku:
            best = f
            break
        if num_prefix and nm.startswith(num_prefix):
            best = f
            break
        if nm.startswith(sku_prefix) and best is None:
            best = f
    if best:
        fid = best["id"]
        return fid, best.get("name") or folder_name, best.get("webViewLink") or f"https://drive.google.com/drive/folders/{fid}"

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


def _oauth2_move_folder(token: str, file_id: str, to_parent_id: str, from_parent_id: str) -> None:
    _oauth2_req(
        token,
        "PATCH",
        f"https://www.googleapis.com/drive/v3/files/{file_id}",
        params={"addParents": to_parent_id, "removeParents": from_parent_id, "fields": "id,parents"},
    )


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
            "  synced_cover_url = CASE WHEN EXCLUDED.status IN ('synced', 'sold') AND EXCLUDED.synced_cover_url IS NOT NULL THEN EXCLUDED.synced_cover_url ELSE google_drive_product_sync.synced_cover_url END, "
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

    cat_num = _product_catalog_num(product.sku, product.cover_url)
    folder_name = existing_fname or _default_folder_name(product.sku, product.title, product.cover_url)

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
                    "ensure_active": bool(product.is_active),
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
            status="synced" if product.is_active else "sold",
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


def move_product_to_sold_in_drive(db: Session, sku: str) -> dict:
    """Mueve la carpeta de un producto vendido/inactivo hacia la subcarpeta 'Vendidos' en Google Drive."""
    cfg = _get_config(db)
    product = (
        db.query(Product)
        .options(joinedload(Product.inventory))
        .filter(Product.sku == sku)
        .first()
    )
    if not product:
        return {"ok": False, "sku": sku, "error": "Producto no encontrado"}

    existing = db.execute(
        text("SELECT drive_folder_id, drive_folder_name, drive_folder_url FROM google_drive_product_sync WHERE sku = :sku"),
        {"sku": sku},
    ).first()
    existing_fid = existing[0] if existing else None
    existing_fname = existing[1] if existing else None
    existing_furl = existing[2] if existing else None

    if not _is_cloud_configured(cfg):
        _upsert_product_sync_row(
            db,
            sku=sku,
            product_id=product.id,
            drive_folder_id=existing_fid,
            drive_folder_name=existing_fname,
            drive_folder_url=existing_furl,
            status="sold",
            last_error=None,
        )
        db.commit()
        return {"ok": False, "sku": sku, "queued_pc_only": True}

    cat_num = _product_catalog_num(product.sku, product.cover_url)
    folder_name = existing_fname or _default_folder_name(product.sku, product.title, product.cover_url)
    ficha_txt = _build_ficha_text(product, [], None)

    try:
        vend_id = cfg.get("vendidos_folder_id")
        if cfg["mode"] == "apps_script":
            res = _post_apps_script(
                cfg["webhook_url"],
                {
                    "secret": cfg["webhook_secret"],
                    "root_folder_id": cfg["folder_id"],
                    "action": "move_to_sold",
                    "existing_folder_id": existing_fid,
                    "catalog_num": cat_num,
                    "sku": product.sku,
                    "folder_name": folder_name,
                    "files": [
                        {
                            "name": "ficha_producto.txt",
                            "mime_type": "text/plain; charset=utf-8",
                            "content_base64": base64.b64encode(ficha_txt.encode("utf-8")).decode("ascii"),
                        }
                    ],
                },
            )
            vend_id = res.get("vendidos_folder_id") or vend_id
            fid = res.get("folder_id") or existing_fid
            fname = res.get("folder_name") or existing_fname
            furl = res.get("folder_url") or existing_furl
            moved = bool(res.get("moved"))
        else:
            token = _oauth2_get_access_token(cfg)
            vend_id, _ = _oauth2_get_or_create_vendidos(token, cfg["folder_id"], create_if_missing=True)
            fid = existing_fid
            fname = existing_fname
            furl = existing_furl
            moved = False
            if fid and vend_id:
                _oauth2_move_folder(token, fid, vend_id, cfg["folder_id"])
                _oauth2_upsert_file(token, fid, "ficha_producto.txt", "text/plain; charset=utf-8", ficha_txt.encode("utf-8"))
                moved = True

        if vend_id:
            db.execute(
                text("UPDATE google_drive_sync_config SET vendidos_folder_id = :vid, last_sync_at = now(), updated_at = now() WHERE id = 1"),
                {"vid": vend_id},
            )
        _upsert_product_sync_row(
            db,
            sku=product.sku,
            product_id=product.id,
            drive_folder_id=fid,
            drive_folder_name=fname,
            drive_folder_url=furl,
            synced_cover_url=product.cover_url,
            status="sold",
            last_error=None,
            mark_synced_now=True,
        )
        db.commit()
        return {"ok": True, "sku": sku, "moved": moved, "vendidos_folder_id": vend_id, "folder_url": furl}
    except Exception as exc:
        err_msg = str(exc)[:280]
        _upsert_product_sync_row(
            db,
            sku=sku,
            product_id=product.id,
            drive_folder_id=existing_fid,
            drive_folder_name=existing_fname,
            status="error",
            last_error=err_msg,
        )
        db.commit()
        return {"ok": False, "sku": sku, "error": err_msg}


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


def _bg_move_sold_worker(skus: list[str]) -> None:
    db = SessionLocal()
    try:
        for sku in skus:
            try:
                move_product_to_sold_in_drive(db, sku)
            except Exception as exc:
                logger.warning("Drive move_to_sold error for %s: %s", sku, exc)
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
        for s in clean_skus:
            _upsert_product_sync_row(db, sku=s, status="pending", last_error=None)
        try:
            from app.api.routes.admin import _enqueue_bridge_command

            for s in clean_skus[:25]:
                _enqueue_bridge_command(db, "DRIVE_SYNC_PRODUCT", {"sku": s, "reason": reason})
            if len(clean_skus) > 25:
                _enqueue_bridge_command(db, "DRIVE_SYNC_ALL", {"only_pending": True, "reason": reason})
        except Exception:
            pass
        db.commit()

        if _is_cloud_configured(cfg):
            threading.Thread(target=_bg_sync_skus_worker, args=(clean_skus,), daemon=True).start()
    except Exception as exc:
        logger.warning("trigger_realtime_drive_sync fallo (%s): %s", reason, exc)
        try:
            db.rollback()
        except Exception:
            pass


def trigger_realtime_drive_sold(db: Session, skus: list[str]) -> None:
    """Mueve automáticamente productos vendidos/desactivados hacia la carpeta 'Vendidos' en Drive y PC."""
    clean_skus = list(dict.fromkeys([s.strip() for s in skus if s and s.strip()]))
    if not clean_skus:
        return
    try:
        cfg = _get_config(db)
        if not cfg.get("realtime_enabled", True):
            return
        for s in clean_skus:
            _upsert_product_sync_row(db, sku=s, status="sold", last_error=None)
        try:
            from app.api.routes.admin import _enqueue_bridge_command

            for s in clean_skus[:25]:
                _enqueue_bridge_command(db, "DRIVE_MOVE_SOLD", {"sku": s})
        except Exception:
            pass
        db.commit()

        if _is_cloud_configured(cfg):
            threading.Thread(target=_bg_move_sold_worker, args=(clean_skus,), daemon=True).start()
    except Exception as exc:
        logger.warning("trigger_realtime_drive_sold fallo: %s", exc)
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


def _list_drive_folders(cfg: dict) -> tuple[list[dict], list[dict], str | None]:
    """Devuelve (active_folders, sold_folders, vendidos_folder_id) desde Drive."""
    if cfg["mode"] == "apps_script":
        res = _post_apps_script(
            cfg["webhook_url"],
            {
                "secret": cfg["webhook_secret"],
                "root_folder_id": cfg["folder_id"],
                "action": "list_all_folders",
            },
        )
        return res.get("active_folders") or [], res.get("sold_folders") or [], res.get("vendidos_folder_id")

    token = _oauth2_get_access_token(cfg)
    active_res = _oauth2_req(
        token,
        "GET",
        "https://www.googleapis.com/drive/v3/files",
        params={
            "q": f"'{cfg['folder_id']}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
            "fields": "files(id,name,webViewLink)",
            "pageSize": 1000,
        },
    )
    active = [
        {"id": f["id"], "name": f["name"], "url": f.get("webViewLink") or f"https://drive.google.com/drive/folders/{f['id']}"}
        for f in active_res.get("files", [])
        if f["name"] not in (VENDIDOS_FOLDER_NAME, "_Catalogo_y_Herramientas")
    ]
    vend_id, _ = _oauth2_get_or_create_vendidos(token, cfg["folder_id"], create_if_missing=False)
    sold: list[dict] = []
    if vend_id:
        sold_res = _oauth2_req(
            token,
            "GET",
            "https://www.googleapis.com/drive/v3/files",
            params={
                "q": f"'{vend_id}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
                "fields": "files(id,name,webViewLink)",
                "pageSize": 1000,
            },
        )
        sold = [
            {"id": f["id"], "name": f["name"], "url": f.get("webViewLink") or f"https://drive.google.com/drive/folders/{f['id']}"}
            for f in sold_res.get("files", [])
        ]
    return active, sold, vend_id


def _bg_reconcile_worker(sync_missing_images: bool, clean_duplicates: bool, move_sold: bool) -> None:
    _sync_cancel_event.clear()
    with _sync_all_lock:
        _SYNC_ALL_STATE.update({
            "running": True,
            "job_type": "reconcile",
            "total": 0,
            "done": 0,
            "synced": 0,
            "errors": 0,
            "current_sku": None,
            "phase": "Listando carpetas de Google Drive…",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            "last_error": None,
            "excel_backed_up": False,
            "cancelled": False,
        })
    db = SessionLocal()
    report = {
        "at": datetime.now(timezone.utc).isoformat(),
        "linked_existing": 0,
        "uploaded_missing": 0,
        "moved_to_sold": 0,
        "moved_to_active": 0,
        "duplicates_trashed": 0,
        "errors": 0,
    }
    try:
        cfg = _get_config(db)
        if not _is_cloud_configured(cfg):
            raise ValueError("Configura primero Google Apps Script v2 u OAuth2.")

        active_folders, sold_folders, vend_id = _list_drive_folders(cfg)
        if vend_id:
            db.execute(
                text("UPDATE google_drive_sync_config SET vendidos_folder_id = :vid WHERE id = 1"),
                {"vid": vend_id},
            )
            db.commit()

        # Indexar por número de carpeta (<num>_*) y por SKU (MP-*_*)
        by_num_active: dict[str, dict] = {}
        by_sku_active: dict[str, list[dict]] = {}
        for f in active_folders:
            nm = f["name"]
            m_n = re.match(r"^(\d+)_", nm)
            if m_n:
                by_num_active[str(int(m_n.group(1)))] = f
            m_s = re.match(r"^((?:MP|ALP)-[A-Z0-9-]+)", nm, flags=re.IGNORECASE)
            if m_s:
                by_sku_active.setdefault(m_s.group(1).upper(), []).append(f)

        by_num_sold: dict[str, dict] = {}
        by_sku_sold: dict[str, list[dict]] = {}
        for f in sold_folders:
            nm = f["name"]
            m_n = re.match(r"^(\d+)_", nm)
            if m_n:
                by_num_sold[str(int(m_n.group(1)))] = f
            m_s = re.match(r"^((?:MP|ALP)-[A-Z0-9-]+)", nm, flags=re.IGNORECASE)
            if m_s:
                by_sku_sold.setdefault(m_s.group(1).upper(), []).append(f)

        rows = db.execute(
            text(
                "SELECT p.id, p.sku, p.title, p.is_active, p.cover_url, "
                "       d.drive_folder_id, d.synced_cover_url, d.status "
                "FROM products p "
                "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku "
                "ORDER BY p.is_active DESC, p.sku ASC"
            )
        ).all()
        with _sync_all_lock:
            _SYNC_ALL_STATE["total"] = len(rows)
            _SYNC_ALL_STATE["phase"] = "Conciliando productos Web ↔ Drive…"

        duplicate_ids: list[str] = []
        for r in rows:
            if _sync_cancel_event.is_set():
                with _sync_all_lock:
                    _SYNC_ALL_STATE["cancelled"] = True
                break
            pid, sku, title, is_active, cover_url, existing_fid, synced_cov, d_status = r
            with _sync_all_lock:
                _SYNC_ALL_STATE["current_sku"] = sku

            cat_num = _product_catalog_num(sku, cover_url)
            canonical_active = by_num_active.get(cat_num) if cat_num else None
            canonical_sold = by_num_sold.get(cat_num) if cat_num else None
            sku_dup_active = by_sku_active.get(sku.upper(), [])
            sku_dup_sold = by_sku_sold.get(sku.upper(), [])

            # Detectar duplicados MP-* cuando ya existe carpeta numerada canónica
            if clean_duplicates and (canonical_active or canonical_sold) and sku.upper().startswith("MP-"):
                for df in sku_dup_active:
                    if df["id"] != (canonical_active or {}).get("id"):
                        duplicate_ids.append(df["id"])

            matched_active = canonical_active or (sku_dup_active[0] if sku_dup_active else None)
            matched_sold = canonical_sold or (sku_dup_sold[0] if sku_dup_sold else None)

            if is_active:
                if matched_active:
                    _upsert_product_sync_row(
                        db,
                        sku=sku,
                        product_id=pid,
                        drive_folder_id=matched_active["id"],
                        drive_folder_name=matched_active["name"],
                        drive_folder_url=matched_active["url"],
                        synced_cover_url=cover_url if not synced_cov else synced_cov,
                        status="synced",
                        last_error=None,
                        mark_synced_now=True,
                    )
                    db.commit()
                    report["linked_existing"] += 1
                    # Subir solo si cambió la portada después de haber sido sincronizada
                    if sync_missing_images and cover_url and synced_cov and synced_cov != cover_url:
                        res_u = sync_product_to_drive(db, sku)
                        if res_u.get("ok"):
                            report["uploaded_missing"] += 1
                        else:
                            report["errors"] += 1
                elif matched_sold:
                    # Estaba en Vendidos pero en la Web está activo -> devolver a raíz
                    try:
                        if cfg["mode"] == "apps_script":
                            _post_apps_script(
                                cfg["webhook_url"],
                                {
                                    "secret": cfg["webhook_secret"],
                                    "root_folder_id": cfg["folder_id"],
                                    "action": "move_to_active",
                                    "existing_folder_id": matched_sold["id"],
                                },
                            )
                        else:
                            token = _oauth2_get_access_token(cfg)
                            if vend_id:
                                _oauth2_move_folder(token, matched_sold["id"], cfg["folder_id"], vend_id)
                        _upsert_product_sync_row(
                            db,
                            sku=sku,
                            product_id=pid,
                            drive_folder_id=matched_sold["id"],
                            drive_folder_name=matched_sold["name"],
                            drive_folder_url=matched_sold["url"],
                            synced_cover_url=cover_url,
                            status="synced",
                            last_error=None,
                            mark_synced_now=True,
                        )
                        db.commit()
                        report["moved_to_active"] += 1
                    except Exception:
                        report["errors"] += 1
                elif sync_missing_images and cover_url:
                    res_s = sync_product_to_drive(db, sku)
                    if res_s.get("ok"):
                        report["uploaded_missing"] += 1
                    else:
                        report["errors"] += 1
            else:
                # Producto inactivo / vendido en la web
                if matched_sold:
                    _upsert_product_sync_row(
                        db,
                        sku=sku,
                        product_id=pid,
                        drive_folder_id=matched_sold["id"],
                        drive_folder_name=matched_sold["name"],
                        drive_folder_url=matched_sold["url"],
                        synced_cover_url=cover_url,
                        status="sold",
                        last_error=None,
                        mark_synced_now=True,
                    )
                    db.commit()
                    report["linked_existing"] += 1
                elif move_sold and matched_active:
                    _upsert_product_sync_row(
                        db,
                        sku=sku,
                        product_id=pid,
                        drive_folder_id=matched_active["id"],
                        drive_folder_name=matched_active["name"],
                        drive_folder_url=matched_active["url"],
                        status="pending",
                    )
                    db.commit()
                    res_m = move_product_to_sold_in_drive(db, sku)
                    if res_m.get("ok"):
                        report["moved_to_sold"] += 1
                    else:
                        report["errors"] += 1

            with _sync_all_lock:
                _SYNC_ALL_STATE["done"] += 1
                _SYNC_ALL_STATE["synced"] = report["linked_existing"] + report["uploaded_missing"] + report["moved_to_sold"]
                _SYNC_ALL_STATE["errors"] = report["errors"]

        # Limpiar duplicados MP-* explícitos (solo si existe carpeta canónica numerada)
        if clean_duplicates and duplicate_ids and not _sync_cancel_event.is_set():
            with _sync_all_lock:
                _SYNC_ALL_STATE["phase"] = f"Limpiando {len(duplicate_ids)} carpeta(s) duplicada(s)…"
            uniq_dups = list(dict.fromkeys(duplicate_ids))
            try:
                if cfg["mode"] == "apps_script":
                    tr = _post_apps_script(
                        cfg["webhook_url"],
                        {
                            "secret": cfg["webhook_secret"],
                            "root_folder_id": cfg["folder_id"],
                            "action": "trash_folders",
                            "folder_ids": uniq_dups,
                        },
                    )
                    report["duplicates_trashed"] = int(tr.get("trashed") or 0)
                else:
                    token = _oauth2_get_access_token(cfg)
                    for did in uniq_dups:
                        _oauth2_req(token, "PATCH", f"https://www.googleapis.com/drive/v3/files/{did}", json={"trashed": True})
                        report["duplicates_trashed"] += 1
            except Exception as exc:
                with _sync_all_lock:
                    _SYNC_ALL_STATE["last_error"] = f"Duplicados: {str(exc)[:180]}"

        db.execute(
            text(
                "UPDATE google_drive_sync_config "
                "SET last_reconcile_json = :rj, last_sync_at = now(), last_sync_status = 'ok', last_error = NULL, updated_at = now() "
                "WHERE id = 1"
            ),
            {"rj": json.dumps(report, ensure_ascii=False)},
        )
        db.commit()
    except Exception as exc:
        err_s = str(exc)[:300]
        with _sync_all_lock:
            _SYNC_ALL_STATE["last_error"] = err_s
        db.execute(
            text("UPDATE google_drive_sync_config SET last_sync_status = 'error', last_error = :e, updated_at = now() WHERE id = 1"),
            {"e": err_s},
        )
        db.commit()
    finally:
        with _sync_all_lock:
            _SYNC_ALL_STATE["running"] = False
            _SYNC_ALL_STATE["current_sku"] = None
            _SYNC_ALL_STATE["phase"] = None
            _SYNC_ALL_STATE["finished_at"] = datetime.now(timezone.utc).isoformat()
        db.close()


def _bg_sync_all_worker(only_pending: bool, include_catalog_excel: bool) -> None:
    _sync_cancel_event.clear()
    with _sync_all_lock:
        _SYNC_ALL_STATE.update({
            "running": True,
            "job_type": "sync_all",
            "total": 0,
            "done": 0,
            "synced": 0,
            "errors": 0,
            "current_sku": None,
            "phase": "Preparando lista de productos…",
            "started_at": datetime.now(timezone.utc).isoformat(),
            "finished_at": None,
            "last_error": None,
            "excel_backed_up": False,
            "cancelled": False,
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
                    "  AND (d.sku IS NULL OR d.status NOT IN ('synced') OR d.synced_cover_url IS DISTINCT FROM p.cover_url) "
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
            _SYNC_ALL_STATE["phase"] = "Respaldando imágenes hacia Google Drive…"

        for sku in skus:
            if _sync_cancel_event.is_set():
                with _sync_all_lock:
                    _SYNC_ALL_STATE["cancelled"] = True
                break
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

        if include_catalog_excel and not _sync_cancel_event.is_set():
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
            _SYNC_ALL_STATE["phase"] = None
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


class DriveReconcileBody(BaseModel):
    sync_missing_images: bool = True
    clean_duplicates: bool = True
    move_sold: bool = True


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
            "  COUNT(*) FILTER (WHERE p.is_active = false AND d.status = 'sold') AS in_vendidos, "
            "  COUNT(*) FILTER (WHERE p.is_active = false) AS total_inactive, "
            "  COALESCE(SUM(CASE WHEN p.is_active = true AND d.status = 'synced' THEN 1 + d.synced_gallery_count ELSE 0 END), 0) AS imgs_total "
            "FROM products p "
            "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku"
        )
    ).first()

    recent_rows = db.execute(
        text(
            "SELECT p.sku, p.title, p.cover_url, COALESCE(d.status, 'pending'), "
            "       d.drive_folder_url, d.drive_folder_name, d.last_synced_at, d.last_error, "
            "       d.synced_cover_url, p.is_active "
            "FROM products p "
            "LEFT JOIN google_drive_product_sync d ON d.sku = p.sku "
            "ORDER BY d.updated_at DESC NULLS LAST, p.updated_at DESC "
            "LIMIT 50"
        )
    ).all()

    recent_items = []
    for r in recent_rows:
        is_act = bool(r[9])
        needs_upd = is_act and ((r[3] != "synced") or (r[2] != r[8] and bool(r[2])))
        recent_items.append({
            "sku": r[0],
            "title": r[1],
            "cover_url": r[2],
            "status": r[3],
            "is_active": is_act,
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

    last_rec = None
    if cfg.get("last_reconcile_json"):
        try:
            last_rec = json.loads(cfg["last_reconcile_json"])
        except Exception:
            last_rec = None

    folder_id = cfg["folder_id"] or DEFAULT_DRIVE_FOLDER_ID
    vend_id = cfg.get("vendidos_folder_id")
    cloud_ok = _is_cloud_configured(cfg)
    return {
        "drive_folder_url": f"https://drive.google.com/drive/folders/{folder_id}",
        "vendidos_folder_url": f"https://drive.google.com/drive/folders/{vend_id}" if vend_id else None,
        "cloud_configured": cloud_ok,
        "connected_at": cfg["updated_at"] if cloud_ok else None,
        "config": {
            "folder_id": folder_id,
            "mode": cfg["mode"],
            "webhook_url": cfg["webhook_url"] or "",
            "webhook_url_masked": _mask(cfg["webhook_url"]),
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
            "in_vendidos": int(stats_row[5] or 0) if stats_row else 0,
            "total_inactive": int(stats_row[6] or 0) if stats_row else 0,
            "synced_images_total": int(stats_row[7] or 0) if stats_row else 0,
        },
        "last_reconcile": last_rec,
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


@router.delete("/disconnect")
def disconnect_google_drive(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_drive_tables(db)
    db.execute(
        text(
            "UPDATE google_drive_sync_config SET "
            "  webhook_url = NULL, oauth_client_id = NULL, oauth_client_secret = NULL, "
            "  oauth_refresh_token = NULL, realtime_enabled = false, last_sync_status = NULL, "
            "  last_error = NULL, updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True, "disconnected": True}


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
            if res.get("vendidos_folder_id"):
                db.execute(
                    text("UPDATE google_drive_sync_config SET vendidos_folder_id = :vid WHERE id = 1"),
                    {"vid": res["vendidos_folder_id"]},
                )
                db.commit()
            ver = res.get("version") or 1
            extra_v = f", Vendidos: {res.get('vendidos_count', 0)}" if ver >= 2 else " (actualiza el Apps Script a v2 para activar Vendidos/Conciliar)"
            return {
                "ok": True,
                "mode": mode,
                "version": ver,
                "folder_name": res.get("folder_name"),
                "folder_url": res.get("folder_url"),
                "subfolders_count": res.get("subfolders_count"),
                "detail": f"Carpeta «{res.get('folder_name')}» conectada ({res.get('subfolders_count', 0)} subcarpetas{extra_v}).",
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


@router.post("/reconcile")
def reconcile_google_drive_route(
    body: DriveReconcileBody = Body(default=DriveReconcileBody()),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = _get_config(db)
    if not _is_cloud_configured(cfg):
        return {"ok": False, "cloud_configured": False, "error": "Configura primero Google Apps Script v2 u OAuth2."}
    with _sync_all_lock:
        already = bool(_SYNC_ALL_STATE.get("running"))
    if already:
        return {"ok": True, "cloud_started": False, "message": "Ya hay una operación en curso."}
    threading.Thread(
        target=_bg_reconcile_worker,
        args=(body.sync_missing_images, body.clean_duplicates, body.move_sold),
        daemon=True,
    ).start()
    return {"ok": True, "cloud_started": True, "cloud_configured": True}


@router.post("/cancel-sync")
def cancel_google_drive_sync(_=Depends(require_admin)):
    _sync_cancel_event.set()
    return {"ok": True, "cancelling": True}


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
