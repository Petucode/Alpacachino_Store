"""Integración bidireccional total con n8n (Hub de Agentes IA e Integraciones).

Conecta TODAS las integraciones de Alpacachino Store con cualquier instancia de
n8n (Cloud o Self-Hosted) para crear agentes IA y orquestar flujos automáticos:
  - n8n -> Tienda (Bridge seguro con header `X-Alpacachino-N8N-Secret`):
      `GET  /api/n8n/context`  (10 scopes: summary, products, permuta, orders,
                                reviews, shipments, channels, buscalibre,
                                inbox, integrations_health)
      `POST /api/n8n/actions`  (26 acciones sobre Gemini, Antigravity, WhatsApp,
                                Telegram, Email, Canales FB/IG/Yapo/Pulga/TikTok/
                                Amazon, Google Drive, Blue Express SIN pagar,
                                Starken, Express Uber/Rappi/PedidosYa, Buscalibre,
                                Whakoom/Permuta, Reseñas, Cloudflare e Infra)
  - Tienda -> n8n (Automático en background thread + Admin JWT):
      `emit_n8n_event(event_type, data)` dispara los webhooks activos en
      `n8n_event_routes` sin bloquear ni romper ningún endpoint de la tienda.
      6 modelos de Agentes IA listos para enviar en 1 clic (`push-all`),
      descargar como `.json` o visualizar en diagramas interactivos + Mermaid.

Seguridad:
  - Todos los endpoints `/admin/integrations/n8n/*` requieren `Depends(require_admin)`.
  - `/n8n/context` y `/n8n/actions` fallan cerrados sin `X-Alpacachino-N8N-Secret`
    válido verificado con `hmac.compare_digest`.
  - Validación anti-SSRF en URLs salientes.
  - Blue Express `bluex.prepare_draft` SIEMPRE mantiene `never_pay=True`.
  - RLS habilitado en las 3 tablas.
"""

from __future__ import annotations

import hmac
import ipaddress
import json
import secrets
import threading
import time
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import SessionLocal, get_db

router = APIRouter(tags=["n8n"])

_ADMIN_PREFIX = "/admin/integrations/n8n"

SUPPORTED_EVENTS = [
    {"id": "order.created", "label": "Nuevo pedido creado"},
    {"id": "product.sold", "label": "Producto marcado vendido"},
    {"id": "product.created", "label": "Nuevo producto publicado"},
    {"id": "inbox.message_received", "label": "Mensaje recibido (Inbox / Web Chat)"},
    {"id": "permuta.offer_created", "label": "Nueva oferta de permuta"},
    {"id": "review.created", "label": "Nueva reseña publicada en la tienda"},
    {"id": "shipment.quoted", "label": "Nueva cotización / envío Blue Express"},
    {"id": "shipment.draft_ready", "label": "Borrador Blue Express listo para aprobar"},
    {"id": "low_stock.alert", "label": "Alerta de stock bajo"},
    {"id": "infra.alert", "label": "Alerta de infraestructura"},
    {"id": "custom.manual", "label": "Disparo manual / personalizado"},
]

SUPPORTED_ACTIONS = [
    # ── IA (Gemini + Antigravity) ──
    {
        "action": "gemini.prompt",
        "category": "IA",
        "description": "Envía un prompt usando tu Gemini API Key (0 créditos de Antigravity).",
        "example": {"action": "gemini.prompt", "params": {"prompt": "Redacta un copy corto para Dragon Ball Super Tomo 9", "include_store_context": True}},
    },
    {
        "action": "ollama.prompt",
        "category": "IA",
        "description": "Envía un prompt directamente a Ollama local en tu PC (0 créditos, privado y sin límite de cuota).",
        "example": {"action": "ollama.prompt", "params": {"prompt": "Redacta un copy corto para Dragon Ball Super Tomo 9", "model": "mistral:7b"}},
    },
    {
        "action": "gemini.generate_description",
        "category": "IA",
        "description": "Genera descripción comercial manteniendo la plantilla oficial de Alpacachino Store y sus links.",
        "example": {"action": "gemini.generate_description", "params": {"sku": "ALP-0243"}},
    },
    {
        "action": "gemini.suggest_reply",
        "category": "IA",
        "description": "Redacta una respuesta contextual usando stock real y políticas de envío de la tienda.",
        "example": {"action": "gemini.suggest_reply", "params": {"channel": "whatsapp", "product_sku": "ALP-0243", "messages": [{"sender": "cliente", "body": "¿Sigue disponible y cuánto sale el envío?"}]}},
    },
    {
        "action": "gemini.enrich_series",
        "category": "IA",
        "description": "Obtiene sinopsis, autor, demografía y datos de la serie con Gemini IA.",
        "example": {"action": "gemini.enrich_series", "params": {"title": "To Your Eternity", "publisher": "Panini"}},
    },
    {
        "action": "antigravity.prompt",
        "category": "IA",
        "description": "Encola un trabajo técnico remoto en el puente local de Antigravity.",
        "example": {"action": "antigravity.prompt", "params": {"title": "Revisión desde n8n", "prompt": "Revisa el último fallo de infraestructura", "model": "flash"}},
    },
    # ── Mensajería & Correo ──
    {
        "action": "whatsapp.send_message",
        "category": "Mensajería",
        "description": "Envía un mensaje por el puente local de WhatsApp Multi-Dispositivo.",
        "example": {"action": "whatsapp.send_message", "params": {"jid_or_phone": "+56912345678", "text": "Hola! Te confirmamos tu consulta en Alpacachino Store."}},
    },
    {
        "action": "telegram.send_message",
        "category": "Mensajería",
        "description": "Envía un mensaje o alerta por el puente local de Telegram.",
        "example": {"action": "telegram.send_message", "params": {"target": "@alpacachino_canal", "text": "Nuevo tomo disponible!"}},
    },
    {
        "action": "email.send",
        "category": "Mensajería",
        "description": "Envía un correo HTML con plantilla de Alpacachino Store usando la cuenta principal configurada.",
        "example": {"action": "email.send", "params": {"to": "cliente@ejemplo.cl", "subject": "Gracias por tu compra en Alpacachino Store", "body_text": "Tu pedido ya está registrado.", "cta_label": "Ver tienda", "cta_url": "https://alpacachino.com"}},
    },
    {
        "action": "inbox.reply_conversation",
        "category": "Mensajería",
        "description": "Responde una conversación en Chat Web, Facebook Marketplace/Messenger o Instagram DM.",
        "example": {"action": "inbox.reply_conversation", "params": {"conversation_id": 1, "body": "Hola! Sí está disponible. Hacemos envíos por Blue Express y Starken."}},
    },
    {
        "action": "inbox.reply_comment",
        "category": "Mensajería",
        "description": "Encola respuesta a un comentario en una publicación de Facebook o Instagram.",
        "example": {"action": "inbox.reply_comment", "params": {"comment_id": 1, "body": "Hola! Te escribimos por interno con los detalles."}},
    },
    {
        "action": "inbox.sync",
        "category": "Mensajería",
        "description": "Encola sincronización de conversaciones y comentarios desde Messenger e Instagram DM.",
        "example": {"action": "inbox.sync", "params": {"scope": "all"}},
    },
    # ── Catálogo & Canales Multicanal ──
    {
        "action": "product.update_stock_price",
        "category": "Catálogo y Canales",
        "description": "Actualiza precio y/o stock disponible de un producto por SKU.",
        "example": {"action": "product.update_stock_price", "params": {"sku": "ALP-0243", "price": 7000, "stock": 1}},
    },
    {
        "action": "product.mark_sold",
        "category": "Catálogo y Canales",
        "description": "Marca un producto vendido en web, Marketplace (califica 5★), elimina IG/Pág. FB y mueve a Drive Vendidos.",
        "example": {"action": "product.mark_sold", "params": {"sku": "ALP-0243", "rate_buyer": True, "rating_stars": 5}},
    },
    {
        "action": "channels.enqueue_publish",
        "category": "Catálogo y Canales",
        "description": "Encola publicación en Marketplace, Instagram, Página FB, Yapo, Pulga, TikTok o Amazon.",
        "example": {"action": "channels.enqueue_publish", "params": {"skus": ["ALP-0243"], "channels": ["marketplace", "instagram", "facebook_page"]}},
    },
    {
        "action": "channels.mark_sold",
        "category": "Catálogo y Canales",
        "description": "Sincroniza estado vendido en Marketplace (con calificación 5★) y elimina en Instagram / Página FB.",
        "example": {"action": "channels.mark_sold", "params": {"sku": "ALP-0243", "rate_buyer": True, "rating_stars": 5}},
    },
    {
        "action": "channels.sync_sold_from_fb",
        "category": "Catálogo y Canales",
        "description": "Encola revisión de ventas realizadas directamente en Facebook Marketplace.",
        "example": {"action": "channels.sync_sold_from_fb", "params": {}},
    },
    {
        "action": "channels.sync_reviews_from_fb",
        "category": "Catálogo y Canales",
        "description": "Encola sincronización de reseñas de entregas desde Facebook Marketplace.",
        "example": {"action": "channels.sync_reviews_from_fb", "params": {}},
    },
    # ── Envíos (Blue Express, Starken, Express) ──
    {
        "action": "bluex.quote",
        "category": "Envíos",
        "description": "Cotiza envío Blue Express desde el punto fijo en Las Condes (Av. Apoquindo 7068).",
        "example": {"action": "bluex.quote", "params": {"dest_region": "Valparaíso", "dest_commune": "Viña del Mar", "delivery_type": "punto_blue", "size_code": "S", "weight_kg": 0.8}},
    },
    {
        "action": "bluex.prepare_draft",
        "category": "Envíos",
        "description": "Crea/toma un envío y encola borrador en app.bluex.cl deteniéndose SIEMPRE antes de pagar (never_pay=True).",
        "example": {"action": "bluex.prepare_draft", "params": {"shipment_id": 1}},
    },
    {
        "action": "starken.quote",
        "category": "Envíos",
        "description": "Cotiza envío Starken (sucursal o domicilio, por pagar o pagado).",
        "example": {"action": "starken.quote", "params": {"dest_region": "Biobío", "dest_commune": "Concepción", "delivery_type": "sucursal", "size_code": "S", "weight_kg": 0.8}},
    },
    {
        "action": "express.quote",
        "category": "Envíos",
        "description": "Cotiza envío rápido en RM (Uber Envíos, Rappi Envíos y PedidosYa Envíos).",
        "example": {"action": "express.quote", "params": {"dest_address": "Av. Providencia 1200, Providencia", "weight_kg": 0.8}},
    },
    # ── Google Drive, Permuta, Buscalibre & Reseñas ──
    {
        "action": "drive.sync_product",
        "category": "Respaldo y Datos",
        "description": "Respalda en tiempo real la carpeta e imágenes de un producto en Google Drive.",
        "example": {"action": "drive.sync_product", "params": {"sku": "ALP-0243"}},
    },
    {
        "action": "drive.move_sold",
        "category": "Respaldo y Datos",
        "description": "Mueve la carpeta de un producto vendido a la subcarpeta 'Vendidos' en Google Drive.",
        "example": {"action": "drive.move_sold", "params": {"sku": "ALP-0243"}},
    },
    {
        "action": "drive.backup_catalog",
        "category": "Respaldo y Datos",
        "description": "Genera y sube el respaldo Excel del catálogo completo a Google Drive.",
        "example": {"action": "drive.backup_catalog", "params": {}},
    },
    {
        "action": "permuta.add_item",
        "category": "Respaldo y Datos",
        "description": "Agrega un artículo buscado a la lista de Permuta / Whakoom.",
        "example": {"action": "permuta.add_item", "params": {"title": "Vagabond Tomo 1", "category": "manga", "volumes_wanted": "1", "estimated_trade_value_clp": 10000}},
    },
    {
        "action": "buscalibre.build_link",
        "category": "Respaldo y Datos",
        "description": "Construye link de búsqueda o producto de Buscalibre con tu ID de afiliado.",
        "example": {"action": "buscalibre.build_link", "params": {"title": "Monster Tomo 1", "publisher": "Ivrea"}},
    },
    {
        "action": "reviews.list",
        "category": "Respaldo y Datos",
        "description": "Consulta el resumen y últimas reseñas visibles de la tienda.",
        "example": {"action": "reviews.list", "params": {"limit": 10}},
    },
    # ── Infraestructura & Auditoría ──
    {
        "action": "infra.verify_all",
        "category": "Infraestructura",
        "description": "Verifica en vivo FastAPI, Render, Vercel, Cloudflare y Namecheap.",
        "example": {"action": "infra.verify_all", "params": {}},
    },
    {
        "action": "cloudflare.purge_cache",
        "category": "Infraestructura",
        "description": "Purga completamente el caché CDN de alpacachino.com en Cloudflare.",
        "example": {"action": "cloudflare.purge_cache", "params": {}},
    },
    {
        "action": "log.note",
        "category": "Infraestructura",
        "description": "Registra una nota de auditoría de un agente en el historial de n8n.",
        "example": {"action": "log.note", "params": {"event": "agent.decision", "note": "Decisión registrada por agente"}},
    },
    {
        "action": "datascience.insights",
        "category": "Respaldo y Datos",
        "description": "Devuelve outliers de precio (Z-Score/IQR), productos estancados (Bayesiano) y consenso Multi-Agente MAS.",
        "example": {"action": "datascience.insights", "params": {}},
    },
    {
        "action": "vision.audit_covers",
        "category": "Respaldo y Datos",
        "description": "Audita portadas reales (Luminancia PDI, nitidez Laplaciana, paleta Median-Cut y duplicados dHash).",
        "example": {"action": "vision.audit_covers", "params": {"limit": 12}},
    },
]

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS n8n_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        base_url text,
        api_key text,
        webhook_base_url text,
        bridge_secret text NOT NULL,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        notes text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS n8n_event_routes (
        id serial PRIMARY KEY,
        name text NOT NULL,
        event_type text NOT NULL,
        webhook_url text NOT NULL,
        http_method text NOT NULL DEFAULT 'POST',
        is_active boolean NOT NULL DEFAULT true,
        description text,
        last_triggered_at timestamptz,
        last_status_code integer,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS n8n_execution_logs (
        id serial PRIMARY KEY,
        direction text NOT NULL,
        event_or_action text NOT NULL,
        target_url text,
        status text NOT NULL DEFAULT 'ok',
        http_status integer,
        latency_ms integer NOT NULL DEFAULT 0,
        payload_preview text,
        response_preview text,
        error_message text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE n8n_integration_config ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE n8n_event_routes ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE n8n_execution_logs ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_n8n_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    exists = db.execute(text("SELECT 1 FROM n8n_integration_config WHERE id = 1")).scalar()
    if not exists:
        db.execute(
            text("INSERT INTO n8n_integration_config (id, bridge_secret) VALUES (1, :sec)"),
            {"sec": secrets.token_urlsafe(32)},
        )
    db.commit()
    _ddl_done = True


# ── Helpers ──────────────────────────────────────────────────────────────────

def _mask_secret(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if not s:
        return None
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _validate_external_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="La URL debe empezar con https:// o http://.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="URL sin hostname válido.")
    if host in ("localhost", "0.0.0.0", "::1") or host.endswith((".local", ".internal")):
        raise HTTPException(
            status_code=400,
            detail="No se permiten URLs locales/internas desde el servidor. Para n8n local usa Cloudflare Tunnel.",
        )
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise HTTPException(status_code=400, detail="No se permiten IPs privadas o locales.")
    except ValueError:
        pass
    return url.rstrip("/")


def _api_base_url() -> str:
    base = (settings.PUBLIC_API_URL or "").strip().rstrip("/")
    if not base or "localhost" in base or "127.0.0.1" in base:
        return "https://alpacachino-store-api.onrender.com"
    return base


def _extract_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict) and data.get("message"):
            return str(data["message"])[:300]
    except Exception:
        pass
    return (resp.text or f"HTTP {resp.status_code}")[:300]


def _get_config_row(db: Session):
    return db.execute(
        text(
            "SELECT base_url, api_key, webhook_base_url, bridge_secret, is_connected, "
            "last_test_ok, last_test_detail, notes, updated_at "
            "FROM n8n_integration_config WHERE id = 1"
        )
    ).fetchone()


def _existing_public_tables(db: Session) -> set[str]:
    try:
        rows = db.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        ).fetchall()
        return {str(r[0]) for r in rows}
    except Exception:
        return set()


def _safe_scalar(db: Session, sql: str, params: dict | None = None, default=0):
    try:
        val = db.execute(text(sql), params or {}).scalar()
        return default if val is None else val
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return default


def _log_exec(
    db: Session,
    direction: str,
    event_or_action: str,
    target_url: str | None = None,
    status: str = "ok",
    http_status: int | None = None,
    latency_ms: int = 0,
    payload: object = None,
    response: object = None,
    error_message: str | None = None,
) -> None:
    def _prev(obj: object) -> str | None:
        if obj is None:
            return None
        if isinstance(obj, str):
            return obj[:600]
        try:
            return json.dumps(obj, ensure_ascii=False, default=str)[:600]
        except Exception:
            return str(obj)[:600]

    db.execute(
        text(
            "INSERT INTO n8n_execution_logs ("
            "  direction, event_or_action, target_url, status, http_status, "
            "  latency_ms, payload_preview, response_preview, error_message"
            ") VALUES ("
            "  :dir, :ev, :url, :st, :hs, :lat, :pp, :rp, :err"
            ")"
        ),
        {
            "dir": direction,
            "ev": event_or_action[:120],
            "url": (target_url or "")[:400] or None,
            "st": status,
            "hs": http_status,
            "lat": int(latency_ms or 0),
            "pp": _prev(payload),
            "rp": _prev(response),
            "err": (error_message or "")[:400] or None,
        },
    )
    db.commit()


# ── Emisor automático no-bloqueante (Tienda -> n8n) ──────────────────────────

def _emit_n8n_event_worker(event_type: str, data: dict) -> None:
    db = SessionLocal()
    try:
        ensure_n8n_tables(db)
        rows = db.execute(
            text(
                "SELECT id, webhook_url, http_method "
                "FROM n8n_event_routes "
                "WHERE is_active = true AND event_type = :ev"
            ),
            {"ev": event_type},
        ).fetchall()
        if not rows:
            return

        payload = {
            "event": event_type,
            "source": "alpacachino-store",
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "data": data,
        }
        with httpx.Client(timeout=15.0) as client:
            for route_id, raw_url, method in rows:
                t0 = time.perf_counter()
                try:
                    url = _validate_external_url(str(raw_url or ""))
                except HTTPException as exc:
                    _log_exec(
                        db,
                        "outbound",
                        event_type,
                        str(raw_url or ""),
                        status="error",
                        http_status=exc.status_code,
                        latency_ms=0,
                        payload=payload,
                        error_message=str(exc.detail),
                    )
                    continue
                try:
                    resp = client.request(
                        method if method in ("POST", "PUT") else "POST",
                        url,
                        json=payload,
                    )
                    lat = int((time.perf_counter() - t0) * 1000)
                    ok = 200 <= resp.status_code < 400
                    db.execute(
                        text(
                            "UPDATE n8n_event_routes "
                            "SET last_triggered_at = now(), last_status_code = :sc "
                            "WHERE id = :id"
                        ),
                        {"sc": resp.status_code, "id": int(route_id)},
                    )
                    _log_exec(
                        db,
                        "outbound",
                        event_type,
                        url,
                        status="ok" if ok else "error",
                        http_status=resp.status_code,
                        latency_ms=lat,
                        payload=payload,
                        response=resp.text[:500],
                        error_message=None if ok else _extract_error(resp),
                    )
                except Exception as exc:
                    lat = int((time.perf_counter() - t0) * 1000)
                    try:
                        _log_exec(
                            db,
                            "outbound",
                            event_type,
                            url,
                            status="error",
                            latency_ms=lat,
                            payload=payload,
                            error_message=str(exc)[:350],
                        )
                    except Exception:
                        pass
    except Exception:
        pass
    finally:
        try:
            db.close()
        except Exception:
            pass


def emit_n8n_event(event_type: str, data: dict) -> None:
    """Dispara en segundo plano todas las rutas webhook n8n suscritas al evento."""
    try:
        t = threading.Thread(
            target=_emit_n8n_event_worker,
            args=(str(event_type), dict(data or {})),
            daemon=True,
        )
        t.start()
    except Exception:
        pass


# ── Matriz de salud de TODAS las integraciones ───────────────────────────────

def _collect_integrations_health(db: Session) -> dict:
    tables = _existing_public_tables(db)
    items: list[dict] = []

    def add(iid: str, name: str, category: str, connected: bool, detail: str) -> None:
        items.append({
            "id": iid,
            "name": name,
            "category": category,
            "connected": bool(connected),
            "detail": detail,
        })

    # IA
    if "gemini_api_profiles" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM gemini_api_profiles WHERE is_connected = true OR (api_key IS NOT NULL AND api_key <> '')", default=0))
        add("gemini", "Gemini IA Studio", "IA", cnt > 0, f"{cnt} perfil(es) con API Key" if cnt > 0 else "Sin API Key activa")
    else:
        add("gemini", "Gemini IA Studio", "IA", False, "Tabla no creada")

    if "ollama_integration_config" in tables:
        conn = bool(_safe_scalar(db, "SELECT is_connected FROM ollama_integration_config WHERE id = 1", default=False))
        mdl = str(_safe_scalar(db, "SELECT default_model FROM ollama_integration_config WHERE id = 1", default="mistral:7b") or "mistral:7b")
        fb = bool(_safe_scalar(db, "SELECT fallback_on_gemini_error FROM ollama_integration_config WHERE id = 1", default=True))
        add("ollama", "Ollama Local (PC)", "IA", conn, f"Modelo {mdl} · respaldo Gemini {'ON' if fb else 'OFF'}" if conn else "Puente local sin verificar")
    else:
        add("ollama", "Ollama Local (PC)", "IA", False, "Sin inicializar")

    if "antigravity_bridge_state" in tables:
        ls = bool(_safe_scalar(db, "SELECT ls_connected FROM antigravity_bridge_state WHERE id = 1", default=False))
        hb = _safe_scalar(db, "SELECT heartbeat_at FROM antigravity_bridge_state WHERE id = 1", default=None)
        online = False
        if hb:
            try:
                online = (datetime.now(timezone.utc) - hb).total_seconds() < 120
            except Exception:
                online = ls
        add("antigravity", "Antigravity Remoto", "IA", online or ls, "Puente local online" if online else "Sin heartbeat reciente")
    else:
        add("antigravity", "Antigravity Remoto", "IA", False, "Sin inicializar")

    # Mensajería y Correo
    if "whatsapp_bridge_state" in tables:
        st = str(_safe_scalar(db, "SELECT status FROM whatsapp_bridge_state WHERE id = 1", default="disconnected") or "disconnected")
        phone = str(_safe_scalar(db, "SELECT phone_number FROM whatsapp_bridge_state WHERE id = 1", default="") or "")
        add("whatsapp", "WhatsApp Multi-Disp.", "Mensajería", st == "connected", f"Conectado {phone}".strip() if st == "connected" else f"Estado: {st}")
    else:
        add("whatsapp", "WhatsApp Multi-Disp.", "Mensajería", False, "Sin inicializar")

    if "telegram_bridge_state" in tables:
        st = str(_safe_scalar(db, "SELECT status FROM telegram_bridge_state WHERE id = 1", default="disconnected") or "disconnected")
        user = str(_safe_scalar(db, "SELECT connected_username FROM telegram_bridge_state WHERE id = 1", default="") or "")
        add("telegram", "Telegram Puente", "Mensajería", st == "connected", f"@{user}" if (st == "connected" and user) else f"Estado: {st}")
    else:
        add("telegram", "Telegram Puente", "Mensajería", False, "Sin inicializar")

    if "email_integration_accounts" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM email_integration_accounts WHERE (webhook_url IS NOT NULL AND webhook_url <> '') OR (app_password IS NOT NULL AND app_password <> '')", default=0))
        add("email", "Correo / Gmail", "Mensajería", cnt > 0, f"{cnt} cuenta(s) configurada(s)" if cnt > 0 else "Sin cuentas activas")
    else:
        add("email", "Correo / Gmail", "Mensajería", False, "Sin inicializar")

    # Canales & Catálogo
    if "marketplace_bot_bridge" in tables:
        hb = _safe_scalar(db, "SELECT heartbeat_at FROM marketplace_bot_bridge WHERE id = 1", default=None)
        online = False
        if hb:
            try:
                online = (datetime.now(timezone.utc) - hb).total_seconds() < 120
            except Exception:
                online = False
        add("pc_bridge_channels", "Puente PC (FB MP / IG / Pág. FB)", "Canales", online, "Bot local online" if online else "Bot local offline")
    else:
        add("pc_bridge_channels", "Puente PC (FB MP / IG / Pág. FB)", "Canales", False, "Sin inicializar")

    if "yapo_integration_config" in tables:
        em = str(_safe_scalar(db, "SELECT account_email FROM yapo_integration_config WHERE id = 1", default="") or "")
        add("yapo", "Yapo.cl", "Canales", bool(em), em if em else "Listo para configurar")
    if "pulga_integration_config" in tables:
        em = str(_safe_scalar(db, "SELECT account_email FROM pulga_integration_config WHERE id = 1", default="") or "")
        add("pulga", "Pulga.cl", "Canales", bool(em), em if em else "Listo para configurar")
    if "tiktok_integration_config" in tables:
        tok = bool(_safe_scalar(db, "SELECT (access_token IS NOT NULL AND access_token <> '') FROM tiktok_integration_config WHERE id = 1", default=False))
        add("tiktok", "TikTok Shop / Posts", "Canales", tok, "Token activo" if tok else "Sin OAuth activo")
    if "amazon_integration_config" in tables:
        sid = bool(_safe_scalar(db, "SELECT (seller_id IS NOT NULL AND seller_id <> '') FROM amazon_integration_config WHERE id = 1", default=False))
        add("amazon", "Amazon SP-API", "Canales", sid, "Seller ID configurado" if sid else "Listo para configurar")
    if "mercado_libre_oauth_state" in tables:
        ml = int(_safe_scalar(db, "SELECT count(*) FROM mercado_libre_oauth_state", default=0))
        add("mercado_libre", "Mercado Libre", "Canales", ml > 0, f"{ml} estado(s) OAuth" if ml > 0 else "OAuth pendiente")

    # Envíos
    if "blue_express_integration_config" in tables:
        st = str(_safe_scalar(db, "SELECT session_status FROM blue_express_integration_config WHERE id = 1", default="disconnected") or "disconnected")
        add("blue_express", "Blue Express (Las Condes)", "Envíos", True, f"Cotizador activo · Sesión portal: {st}")
    else:
        add("blue_express", "Blue Express (Las Condes)", "Envíos", True, "Cotizador activo (origen fijo Apoquindo 7068)")
    add("starken", "Starken", "Envíos", True, "Cotizador y sucursales activos")
    if "express_delivery_configs" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM express_delivery_configs WHERE (client_id IS NOT NULL AND client_id <> '') OR (extra_token IS NOT NULL AND extra_token <> '')", default=0))
        add("express_couriers", "Uber / Rappi / PedidosYa", "Envíos", True, f"Estimador RM activo ({cnt} API live)" if cnt else "Estimador RM activo (sin API live)")

    # Respaldo y Datos
    if "google_drive_sync_config" in tables:
        ok_drv = bool(_safe_scalar(db, "SELECT ((webhook_url IS NOT NULL AND webhook_url <> '') OR (oauth_refresh_token IS NOT NULL AND oauth_refresh_token <> '')) FROM google_drive_sync_config WHERE id = 1", default=False))
        add("google_drive", "Google Drive", "Datos", ok_drv, "Sincronización tiempo real activa" if ok_drv else "Sin Apps Script / OAuth")
    if "reference_pricing_config" in tables:
        aff = str(_safe_scalar(db, "SELECT affiliate_id FROM reference_pricing_config WHERE id = 1", default="") or "")
        add("buscalibre", "Buscalibre Afiliado", "Datos", bool(aff), f"Afiliado {aff[:8]}…" if aff else "Sin ID afiliado")
    if "permuta_wishlist_items" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM permuta_wishlist_items", default=0))
        add("whakoom_permuta", "Whakoom / Permuta", "Datos", True, f"{cnt} artículo(s) en wishlist")
    if "store_reviews" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM store_reviews WHERE is_visible = true", default=0))
        add("reviews", "Reseñas Web + FB MP", "Datos", True, f"{cnt} reseña(s) visibles")

    # Pagos & Ads
    if "paypal_integration_config" in tables:
        conn = bool(_safe_scalar(db, "SELECT is_connected FROM paypal_integration_config WHERE id = 1", default=False))
        add("paypal", "PayPal", "Pagos y Ads", conn, "Conectado" if conn else "Sin credenciales")
    if "ads_platform_configs" in tables:
        cnt = int(_safe_scalar(db, "SELECT count(*) FROM ads_platform_configs WHERE is_connected = true", default=0))
        add("ads", "Meta / Social Ads", "Pagos y Ads", cnt > 0, f"{cnt} plataforma(s) conectada(s)" if cnt else "Listo para futuro uso")

    # Infraestructura
    infra_map = {
        "cloudflare": "Cloudflare DNS/CDN",
        "namecheap": "Namecheap Dominio",
        "vercel": "Vercel Frontend",
        "render": "Render API",
        "fastapi": "FastAPI Backend",
    }
    if "infra_integration_configs" in tables:
        rows = db.execute(text("SELECT provider, last_check_ok, api_token, public_url FROM infra_integration_configs")).fetchall()
        seen = set()
        for prov, last_ok, tok, purl in rows:
            seen.add(prov)
            lbl = infra_map.get(prov, str(prov).title())
            is_ok = bool(last_ok) or bool(tok) or (prov == "fastapi")
            add(prov, lbl, "Infraestructura", is_ok, "Verificado OK" if last_ok else ("Token guardado" if tok else ("Online" if purl else "Pendiente")))
        for prov, lbl in infra_map.items():
            if prov not in seen:
                add(prov, lbl, "Infraestructura", prov == "fastapi", "Activo" if prov == "fastapi" else "Pendiente")
    if "supabase_integration_config" in tables:
        add("supabase", "Supabase PostgreSQL", "Infraestructura", True, "DB conectada")
    if "github_integration_config" in tables:
        tok = bool(_safe_scalar(db, "SELECT (personal_access_token IS NOT NULL AND personal_access_token <> '') FROM github_integration_config WHERE id = 1", default=False))
        add("github", "GitHub (Petucode)", "Infraestructura", tok, "PAT configurado" if tok else "Repo conectado localmente")

    # Propio n8n
    n8n_row = _get_config_row(db)
    n8n_ok = bool(n8n_row and n8n_row[1] and str(n8n_row[1]).strip())
    add("n8n", "n8n Orquestador", "Orquestación", n8n_ok, "API conectada" if n8n_ok else "Bridge activo (falta API Key)")

    connected_count = sum(1 for x in items if x["connected"])
    return {
        "connected_count": connected_count,
        "total_count": len(items),
        "integrations": items,
    }


# ── 6 Modelos de Agentes IA listos para n8n ──────────────────────────────────

_TEMPLATE_ALIASES = {
    "agent_sales_permuta": "agent_sales_omnichannel",
    "omnichannel_product_launch": "agent_catalog_launcher",
    "infra_monitor_24_7": "agent_infra_guardian",
    "sold_sync_orchestrator": "agent_sold_post_sale",
}

TEMPLATE_META = [
    {
        "id": "agent_sales_omnichannel",
        "code": "AG-01",
        "name": "🤖 Agente Ventas & Atención Omnicanal 24/7",
        "role": "Atiende consultas de TODOS los canales (Chat Web, FB Marketplace/Messenger, Instagram DM, WhatsApp, Telegram y Correo) leyendo catálogo real, cotizando envíos y respondiendo con Gemini IA.",
        "trigger_event": "inbox.message_received",
        "trigger_label": "Webhook · inbox.message_received",
        "webhook_path": "alpacachino-ventas-agente",
        "json_filename": "01_agente_ventas_omnicanal.json",
        "description": "Recibe consultas de cualquier canal, lee stock/precios reales, cotiza Blue Express y Starken, redacta respuesta con Gemini IA y la envía de vuelta al mismo canal mediante un Switch automático.",
        "integrations": ["n8n", "Chat Web", "FB Marketplace", "Instagram DM", "WhatsApp", "Telegram", "Correo", "Blue Express", "Starken", "Gemini IA"],
        "steps": [
            {"id": "wh1", "label": "Consulta entrante", "kind": "trigger", "integration": "Todos los canales", "action_or_endpoint": "POST /webhook/alpacachino-ventas-agente"},
            {"id": "ctx1", "label": "Leer catálogo", "kind": "context", "integration": "Catálogo", "action_or_endpoint": "GET /api/n8n/context?scope=products"},
            {"id": "bx1", "label": "Cotizar Blue Express", "kind": "action", "integration": "Blue Express", "action_or_endpoint": "bluex.quote"},
            {"id": "st1", "label": "Cotizar Starken", "kind": "action", "integration": "Starken", "action_or_endpoint": "starken.quote"},
            {"id": "gem1", "label": "Redactar respuesta", "kind": "ai", "integration": "Gemini IA", "action_or_endpoint": "gemini.suggest_reply"},
            {"id": "sw1", "label": "Switch por canal", "kind": "condition", "integration": "Router", "action_or_endpoint": "web / messenger / ig / wa / tg / email"},
            {"id": "out1", "label": "Responder en canal", "kind": "action", "integration": "Omnicanal", "action_or_endpoint": "inbox.reply_conversation / wa / tg / email"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Webhook: inbox.message_received"] --> B["GET Catálogo real"]',
            '  B --> C["Blue Express + Starken Quote"]',
            '  C --> D["Gemini IA: suggest_reply"]',
            '  D --> E{"Switch por canal"}',
            '  E -->|Web / FB MP / IG DM| F["inbox.reply_conversation"]',
            '  E -->|WhatsApp| G["whatsapp.send_message"]',
            '  E -->|Telegram| H["telegram.send_message"]',
            '  E -->|Correo| I["email.send"]',
            '  E -->|Otro| J["log.note"]',
        ]),
    },
    {
        "id": "agent_sold_post_sale",
        "code": "AG-02",
        "name": "🏷️ Agente Orquestador de Venta & Post-Venta",
        "role": "Al venderse un producto sincroniza canales (FB 5★ / borra IG), mueve a Drive Vendidos, prepara borrador Blue Express SIN pagar y avisa.",
        "trigger_event": "product.sold",
        "trigger_label": "Webhook · product.sold",
        "webhook_path": "alpacachino-producto-vendido",
        "json_filename": "02_agente_venta_postventa.json",
        "description": "Automatiza toda la post-venta: confirma baja en Marketplace/IG/Página FB, archiva la carpeta en Google Drive/Vendidos, prepara borrador Blue Express (never_pay=True) si hay shipment_id, avisa por Telegram y deja auditoría.",
        "integrations": ["n8n", "FB Marketplace 5★", "Instagram", "Google Drive", "Blue Express (sin pagar)", "Telegram", "Email"],
        "steps": [
            {"id": "wh2", "label": "Producto vendido", "kind": "trigger", "integration": "Tienda Web", "action_or_endpoint": "POST /webhook/alpacachino-producto-vendido"},
            {"id": "ch2", "label": "FB 5★ / Borrar IG", "kind": "action", "integration": "Canales", "action_or_endpoint": "channels.mark_sold"},
            {"id": "drv2", "label": "Mover a Vendidos", "kind": "action", "integration": "Google Drive", "action_or_endpoint": "drive.move_sold"},
            {"id": "if2", "label": "¿Tiene envío BX?", "kind": "condition", "integration": "Regla", "action_or_endpoint": "shipment_id presente"},
            {"id": "bx2", "label": "Borrador sin pagar", "kind": "action", "integration": "Blue Express", "action_or_endpoint": "bluex.prepare_draft (never_pay)"},
            {"id": "tg2", "label": "Avisar venta", "kind": "action", "integration": "Telegram", "action_or_endpoint": "telegram.send_message"},
            {"id": "log2", "label": "Auditoría venta", "kind": "context", "integration": "Logs n8n", "action_or_endpoint": "log.note"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Webhook: product.sold"] --> B["Canales: FB 5 estrellas + borra IG"]',
            '  B --> C["Google Drive: mover a Vendidos"]',
            '  C --> D{"¿Trae shipment_id?"}',
            '  D -->|Si| E["Blue Express: borrador (SIN pagar)"]',
            '  D -->|No| F["Telegram: notificar venta"]',
            '  E --> F',
            '  F --> G["Registrar log de auditoría"]',
        ]),
    },
    {
        "id": "agent_catalog_launcher",
        "code": "AG-03",
        "name": "📚 Agente Catalogador & Publicador Multicanal",
        "role": "Cada producto nuevo se enriquece con Gemini IA, arma la plantilla oficial, se respalda en Drive y se encola en Marketplace, IG y Pág. FB.",
        "trigger_event": "product.created",
        "trigger_label": "Webhook · product.created",
        "webhook_path": "alpacachino-producto-nuevo",
        "json_filename": "03_agente_catalogador_multicanal.json",
        "description": "Reduce al mínimo el trabajo manual: obtiene sinopsis con Gemini IA, arma la descripción oficial conservando links y políticas, respalda en Google Drive, encola Marketplace/IG/Página FB y anuncia en Telegram.",
        "integrations": ["n8n", "Gemini IA", "Google Drive", "Marketplace", "Instagram", "Página FB", "Telegram"],
        "steps": [
            {"id": "wh3", "label": "Producto creado", "kind": "trigger", "integration": "Tienda Web", "action_or_endpoint": "POST /webhook/alpacachino-producto-nuevo"},
            {"id": "enr3", "label": "Sinopsis de serie", "kind": "ai", "integration": "Gemini IA", "action_or_endpoint": "gemini.enrich_series"},
            {"id": "dsc3", "label": "Descripción oficial", "kind": "ai", "integration": "Gemini IA", "action_or_endpoint": "gemini.generate_description"},
            {"id": "drv3", "label": "Respaldar carpeta", "kind": "action", "integration": "Google Drive", "action_or_endpoint": "drive.sync_product"},
            {"id": "pub3", "label": "Encolar 3 canales", "kind": "action", "integration": "Multicanal", "action_or_endpoint": "channels.enqueue_publish"},
            {"id": "tg3", "label": "Anunciar estreno", "kind": "action", "integration": "Telegram", "action_or_endpoint": "telegram.send_message"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Webhook: product.created"] --> B["Gemini IA: enrich_series"]',
            '  B --> C["Gemini IA: generate_description"]',
            '  C --> D["Google Drive: sync_product"]',
            '  D --> E["Encolar MP + IG + Pág. FB"]',
            '  E --> F["Telegram: anuncio lanzamiento"]',
        ]),
    },
    {
        "id": "agent_permuta_evaluator",
        "code": "AG-04",
        "name": "🤝 Agente Evaluador de Permutas (Whakoom)",
        "role": "Evalúa automáticamente cada propuesta de permuta comparándola con tu Wishlist de Whakoom y el catálogo real.",
        "trigger_event": "permuta.offer_created",
        "trigger_label": "Webhook · permuta.offer_created",
        "webhook_path": "alpacachino-permuta-oferta",
        "json_filename": "04_agente_evaluador_permutas.json",
        "description": "Cuando un cliente propone un trueque en /permuta, lee tu lista deseada de Whakoom y tu inventario, pide a Gemini IA un análisis de conveniencia y te manda la recomendación a Telegram.",
        "integrations": ["n8n", "Whakoom / Permuta", "Catálogo", "Gemini IA", "Telegram"],
        "steps": [
            {"id": "wh4", "label": "Oferta de permuta", "kind": "trigger", "integration": "Permuta Web", "action_or_endpoint": "POST /webhook/alpacachino-permuta-oferta"},
            {"id": "wl4", "label": "Leer Wishlist", "kind": "context", "integration": "Whakoom", "action_or_endpoint": "GET /api/n8n/context?scope=permuta"},
            {"id": "pr4", "label": "Leer Catálogo", "kind": "context", "integration": "Catálogo", "action_or_endpoint": "GET /api/n8n/context?scope=products"},
            {"id": "gem4", "label": "Evaluar trueque", "kind": "ai", "integration": "Gemini IA", "action_or_endpoint": "gemini.prompt"},
            {"id": "tg4", "label": "Recomendar a admin", "kind": "action", "integration": "Telegram", "action_or_endpoint": "telegram.send_message"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Webhook: permuta.offer_created"] --> B["GET Wishlist Whakoom"]',
            '  B --> C["GET Catálogo Alpacachino"]',
            '  C --> D["Gemini IA: evaluar conveniencia"]',
            '  D --> E["Telegram: enviar análisis"]',
        ]),
    },
    {
        "id": "agent_reputation_reviews",
        "code": "AG-05",
        "name": "⭐ Agente Reputación & Reseñas (Web + FB MP)",
        "role": "Sincroniza reseñas de Marketplace cada 12h y reacciona al instante ante nuevas calificaciones en la tienda.",
        "trigger_event": "review.created",
        "trigger_label": "Cron 12h + Webhook · review.created",
        "webhook_path": "alpacachino-resenas",
        "json_filename": "05_agente_reputacion_resenas.json",
        "description": "Mantiene actualizadas las reseñas de entregas de Facebook Marketplace, alerta por Telegram si llega una calificación <= 3 estrellas y redacta agradecimientos personalizados con Gemini IA para reseñas positivas.",
        "integrations": ["n8n", "Reseñas Web", "FB Marketplace", "Gemini IA", "Telegram"],
        "steps": [
            {"id": "tr5", "label": "Reseña / Cada 12h", "kind": "trigger", "integration": "Cron + Web", "action_or_endpoint": "POST /webhook/alpacachino-resenas"},
            {"id": "sy5", "label": "Sync reseñas FB", "kind": "action", "integration": "Marketplace", "action_or_endpoint": "channels.sync_reviews_from_fb"},
            {"id": "rd5", "label": "Leer resumen", "kind": "context", "integration": "Reseñas", "action_or_endpoint": "reviews.list"},
            {"id": "if5", "label": "¿Rating <= 3★?", "kind": "condition", "integration": "Regla", "action_or_endpoint": "rating <= 3"},
            {"id": "al5", "label": "Alerta urgente", "kind": "action", "integration": "Telegram", "action_or_endpoint": "telegram.send_message"},
            {"id": "gem5", "label": "Agradecimiento IA", "kind": "ai", "integration": "Gemini IA", "action_or_endpoint": "gemini.prompt"},
            {"id": "lg5", "label": "Registrar log", "kind": "context", "integration": "Logs n8n", "action_or_endpoint": "log.note"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Webhook review.created / Cron 12h"] --> B["Sync reseñas FB Marketplace"]',
            '  B --> C["GET Resumen reseñas"]',
            '  C --> D{"¿Rating menor o igual a 3?"}',
            '  D -->|Si| E["Telegram: alerta inmediata"]',
            '  D -->|No| F["Gemini IA: borrador agradecimiento"]',
            '  F --> G["Registrar log de reputación"]',
        ]),
    },
    {
        "id": "agent_infra_guardian",
        "code": "AG-06",
        "name": "🛡️ Agente Guardián 24/7 (Infra & Integraciones)",
        "role": "Monitorea cada 30 min FastAPI, Render, Vercel, Cloudflare, Namecheap y la salud de las 20+ integraciones.",
        "trigger_event": "infra.alert",
        "trigger_label": "Cron · Cada 30 minutos",
        "webhook_path": "alpacachino-infra-guardian",
        "json_filename": "06_agente_guardian_infra.json",
        "description": "Revisa todo el stack en vivo; si detecta una caída, purga caché CDN de Cloudflare si aplica, envía alerta inmediata a Telegram y encola diagnóstico en Antigravity Remoto.",
        "integrations": ["n8n", "FastAPI", "Render", "Vercel", "Cloudflare", "Telegram", "Antigravity"],
        "steps": [
            {"id": "sc6", "label": "Cada 30 minutos", "kind": "trigger", "integration": "Schedule", "action_or_endpoint": "Cron */30 * * * *"},
            {"id": "chk6", "label": "Verificar stack", "kind": "action", "integration": "Infra", "action_or_endpoint": "infra.verify_all"},
            {"id": "hl6", "label": "Salud integraciones", "kind": "context", "integration": "Hub", "action_or_endpoint": "GET /api/n8n/context?scope=integrations_health"},
            {"id": "if6", "label": "¿Hay algún fallo?", "kind": "condition", "integration": "Regla", "action_or_endpoint": "results.ok === false"},
            {"id": "cf6", "label": "Purgar caché CDN", "kind": "action", "integration": "Cloudflare", "action_or_endpoint": "cloudflare.purge_cache"},
            {"id": "tg6", "label": "Alerta Telegram", "kind": "action", "integration": "Telegram", "action_or_endpoint": "telegram.send_message"},
            {"id": "ag6", "label": "Diagnóstico remoto", "kind": "ai", "integration": "Antigravity", "action_or_endpoint": "antigravity.prompt"},
        ],
        "mermaid": "\n".join([
            "flowchart LR",
            '  A["Cron: cada 30 min"] --> B["infra.verify_all"]',
            '  B --> C["GET integrations_health"]',
            '  C --> D{"¿Algún servicio caído?"}',
            '  D -->|Si| E["Cloudflare: purge_cache"]',
            '  E --> F["Telegram: alerta crítica"]',
            '  F --> G["Antigravity: encolar diagnóstico"]',
        ]),
    },
]


def _build_template_workflow(template_id: str, api_base: str, secret_value: str) -> dict:
    tid = _TEMPLATE_ALIASES.get(template_id, template_id)
    ctx_url = f"{api_base}/api/n8n/context"
    act_url = f"{api_base}/api/n8n/actions"
    hdr = {"name": "X-Alpacachino-N8N-Secret", "value": secret_value}

    def http_post(nid: str, name: str, pos: list[int], json_body: str) -> dict:
        return {
            "id": nid,
            "name": name,
            "type": "n8n-nodes-base.httpRequest",
            "typeVersion": 4.2,
            "position": pos,
            "parameters": {
                "method": "POST",
                "url": act_url,
                "sendHeaders": True,
                "headerParameters": {"parameters": [hdr]},
                "sendBody": True,
                "specifyBody": "json",
                "jsonBody": json_body,
            },
        }

    def http_get(nid: str, name: str, pos: list[int], url: str) -> dict:
        return {
            "id": nid,
            "name": name,
            "type": "n8n-nodes-base.httpRequest",
            "typeVersion": 4.2,
            "position": pos,
            "parameters": {
                "method": "GET",
                "url": url,
                "sendHeaders": True,
                "headerParameters": {"parameters": [hdr]},
            },
        }

    if tid == "agent_sales_omnichannel":
        def _bool_rule(rid: str, expr: str, out_key: str) -> dict:
            return {
                "conditions": {
                    "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose", "version": 2},
                    "conditions": [
                        {
                            "id": rid,
                            "leftValue": expr,
                            "rightValue": True,
                            "operator": {"type": "boolean", "operation": "true", "singleValue": True},
                        }
                    ],
                    "combinator": "and",
                },
                "renameOutput": True,
                "outputKey": out_key,
            }

        return {
            "name": "Alpacachino - AG-01 Agente Ventas y Atencion Omnicanal",
            "nodes": [
                {
                    "id": "wh1",
                    "name": "Webhook Consulta",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [160, 320],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-ventas-agente", "responseMode": "onReceived"},
                },
                http_get("ctx1", "Leer Catalogo", [360, 320], f"{ctx_url}?scope=products&limit=20"),
                http_post(
                    "bx1",
                    "Cotizar Blue Express",
                    [560, 320],
                    "={{ JSON.stringify({ action: 'bluex.quote', params: { dest_region: $('Webhook Consulta').item.json.body?.data?.dest_region || 'Región Metropolitana', dest_commune: $('Webhook Consulta').item.json.body?.data?.dest_commune || 'Providencia', delivery_type: 'punto_blue', size_code: 'S', weight_kg: 0.8 } }) }}",
                ),
                http_post(
                    "st1",
                    "Cotizar Starken",
                    [760, 320],
                    "={{ JSON.stringify({ action: 'starken.quote', params: { dest_region: $('Webhook Consulta').item.json.body?.data?.dest_region || 'Región Metropolitana', dest_commune: $('Webhook Consulta').item.json.body?.data?.dest_commune || 'Providencia', delivery_type: 'sucursal', size_code: 'S', weight_kg: 0.8 } }) }}",
                ),
                http_post(
                    "gem1",
                    "Gemini Sugerir Respuesta",
                    [960, 320],
                    "={{ JSON.stringify({ action: 'gemini.suggest_reply', params: { channel: $('Webhook Consulta').item.json.body?.data?.channel || 'web_chat', customer_name: $('Webhook Consulta').item.json.body?.data?.customer_name || 'Cliente', product_sku: $('Webhook Consulta').item.json.body?.data?.product_sku || '', product_title: $('Webhook Consulta').item.json.body?.data?.product_title || '', messages: [{ sender: 'cliente', body: $('Webhook Consulta').item.json.body?.data?.message || 'Hola, consulta de disponibilidad y envío' }] } }) }}",
                ),
                {
                    "id": "sw1",
                    "name": "Switch Canal",
                    "type": "n8n-nodes-base.switch",
                    "typeVersion": 3.2,
                    "position": [1180, 320],
                    "parameters": {
                        "rules": {
                            "values": [
                                _bool_rule("r_inbox", "={{ ['web_chat','messenger','instagram_dm'].includes($('Webhook Consulta').item.json.body?.data?.channel || '') }}", "Web_FB_IG"),
                                _bool_rule("r_wa", "={{ ($('Webhook Consulta').item.json.body?.data?.channel || '') === 'whatsapp' }}", "WhatsApp"),
                                _bool_rule("r_tg", "={{ ($('Webhook Consulta').item.json.body?.data?.channel || '') === 'telegram' }}", "Telegram"),
                                _bool_rule("r_em", "={{ ($('Webhook Consulta').item.json.body?.data?.channel || '') === 'email' }}", "Email"),
                            ]
                        },
                        "options": {"fallbackOutput": "extra"},
                    },
                },
                http_post(
                    "ib1",
                    "Responder Inbox Web FB IG",
                    [1440, 80],
                    "={{ JSON.stringify({ action: 'inbox.reply_conversation', params: { conversation_id: $('Webhook Consulta').item.json.body?.data?.conversation_id, body: $('Gemini Sugerir Respuesta').item.json.result?.reply || 'Hola! Ya revisamos tu consulta.' } }) }}",
                ),
                http_post(
                    "wa1",
                    "Enviar WhatsApp",
                    [1440, 220],
                    "={{ JSON.stringify({ action: 'whatsapp.send_message', params: { jid_or_phone: $('Webhook Consulta').item.json.body?.data?.jid_or_phone || $('Webhook Consulta').item.json.body?.data?.phone || '+56959055916', text: $('Gemini Sugerir Respuesta').item.json.result?.reply || 'Hola! Ya revisamos tu consulta.' } }) }}",
                ),
                http_post(
                    "tg1",
                    "Enviar Telegram",
                    [1440, 360],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: String($('Webhook Consulta').item.json.body?.data?.chat_id || $('Webhook Consulta').item.json.body?.data?.target || 'REEMPLAZAR_TU_CHAT_ID'), text: $('Gemini Sugerir Respuesta').item.json.result?.reply || 'Hola! Ya revisamos tu consulta.' } }) }}",
                ),
                http_post(
                    "em1",
                    "Enviar Correo",
                    [1440, 500],
                    "={{ JSON.stringify({ action: 'email.send', params: { to: $('Webhook Consulta').item.json.body?.data?.to || $('Webhook Consulta').item.json.body?.data?.email || '', subject: 'Respuesta de Alpacachino Store', body_text: $('Gemini Sugerir Respuesta').item.json.result?.reply || 'Hola! Ya revisamos tu consulta.' } }) }}",
                ),
                http_post(
                    "lg1",
                    "Registrar Log",
                    [1440, 640],
                    "={{ JSON.stringify({ action: 'log.note', params: { event: 'ag01.unrouted_channel', note: JSON.stringify($('Webhook Consulta').item.json.body?.data || {}) } }) }}",
                ),
            ],
            "connections": {
                "Webhook Consulta": {"main": [[{"node": "Leer Catalogo", "type": "main", "index": 0}]]},
                "Leer Catalogo": {"main": [[{"node": "Cotizar Blue Express", "type": "main", "index": 0}]]},
                "Cotizar Blue Express": {"main": [[{"node": "Cotizar Starken", "type": "main", "index": 0}]]},
                "Cotizar Starken": {"main": [[{"node": "Gemini Sugerir Respuesta", "type": "main", "index": 0}]]},
                "Gemini Sugerir Respuesta": {"main": [[{"node": "Switch Canal", "type": "main", "index": 0}]]},
                "Switch Canal": {
                    "main": [
                        [{"node": "Responder Inbox Web FB IG", "type": "main", "index": 0}],
                        [{"node": "Enviar WhatsApp", "type": "main", "index": 0}],
                        [{"node": "Enviar Telegram", "type": "main", "index": 0}],
                        [{"node": "Enviar Correo", "type": "main", "index": 0}],
                        [{"node": "Registrar Log", "type": "main", "index": 0}],
                    ]
                },
            },
            "settings": {"executionOrder": "v1"},
        }

    if tid == "agent_sold_post_sale":
        return {
            "name": "Alpacachino - AG-02 Orquestador Venta y Post-Venta",
            "nodes": [
                {
                    "id": "wh2",
                    "name": "Webhook Producto Vendido",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [180, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-producto-vendido", "responseMode": "onReceived"},
                },
                http_post(
                    "ch2",
                    "Sincronizar Canales FB 5 Estrellas",
                    [400, 300],
                    "={{ JSON.stringify({ action: 'channels.mark_sold', params: { sku: $json.body?.data?.sku || '', rate_buyer: true, rating_stars: 5, buyer_name: $json.body?.data?.buyer_name || '' } }) }}",
                ),
                http_post(
                    "drv2",
                    "Mover a Drive Vendidos",
                    [620, 300],
                    "={{ JSON.stringify({ action: 'drive.move_sold', params: { sku: $('Webhook Producto Vendido').item.json.body?.data?.sku || '' } }) }}",
                ),
                {
                    "id": "if2",
                    "name": "Tiene Envio BlueX?",
                    "type": "n8n-nodes-base.if",
                    "typeVersion": 2,
                    "position": [840, 300],
                    "parameters": {
                        "conditions": {
                            "options": {"caseSensitive": True, "typeValidation": "loose"},
                            "conditions": [
                                {
                                    "id": "c_bx",
                                    "leftValue": "={{ Boolean($('Webhook Producto Vendido').item.json.body?.data?.shipment_id) }}",
                                    "rightValue": True,
                                    "operator": {"type": "boolean", "operation": "true", "singleValue": True},
                                }
                            ],
                            "combinator": "and",
                        }
                    },
                },
                http_post(
                    "bx2",
                    "Preparar Borrador BX Sin Pagar",
                    [1060, 200],
                    "={{ JSON.stringify({ action: 'bluex.prepare_draft', params: { shipment_id: $('Webhook Producto Vendido').item.json.body?.data?.shipment_id } }) }}",
                ),
                http_post(
                    "tg2",
                    "Notificar Telegram",
                    [1280, 220],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '🏷️ Vendido: ' + ($('Webhook Producto Vendido').item.json.body?.data?.title || 'Producto') + ' (' + ($('Webhook Producto Vendido').item.json.body?.data?.sku || '') + ') · Sync canales + Drive Vendidos OK.' } }) }}",
                ),
                http_post(
                    "wa2",
                    "Notificar WhatsApp Admin",
                    [1280, 400],
                    "={{ JSON.stringify({ action: 'whatsapp.send_message', params: { jid_or_phone: '+56959055916', text: '🏷️ Vendido: ' + ($('Webhook Producto Vendido').item.json.body?.data?.title || 'Producto') + ' (' + ($('Webhook Producto Vendido').item.json.body?.data?.sku || '') + ') · Sync canales + Drive Vendidos OK.' } }) }}",
                ),
                http_post(
                    "log2",
                    "Registrar Log",
                    [1500, 300],
                    "={{ JSON.stringify({ action: 'log.note', params: { event: 'product.sold.orchestrated', note: 'Post-venta ejecutada para ' + ($('Webhook Producto Vendido').item.json.body?.data?.sku || '') } }) }}",
                ),
            ],
            "connections": {
                "Webhook Producto Vendido": {"main": [[{"node": "Sincronizar Canales FB 5 Estrellas", "type": "main", "index": 0}]]},
                "Sincronizar Canales FB 5 Estrellas": {"main": [[{"node": "Mover a Drive Vendidos", "type": "main", "index": 0}]]},
                "Mover a Drive Vendidos": {"main": [[{"node": "Tiene Envio BlueX?", "type": "main", "index": 0}]]},
                "Tiene Envio BlueX?": {
                    "main": [
                        [{"node": "Preparar Borrador BX Sin Pagar", "type": "main", "index": 0}],
                        [
                            {"node": "Notificar Telegram", "type": "main", "index": 0},
                            {"node": "Notificar WhatsApp Admin", "type": "main", "index": 0},
                        ],
                    ]
                },
                "Preparar Borrador BX Sin Pagar": {
                    "main": [[
                        {"node": "Notificar Telegram", "type": "main", "index": 0},
                        {"node": "Notificar WhatsApp Admin", "type": "main", "index": 0},
                    ]]
                },
                "Notificar Telegram": {"main": [[{"node": "Registrar Log", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if tid == "agent_catalog_launcher":
        return {
            "name": "Alpacachino - AG-03 Catalogador y Publicador Multicanal",
            "nodes": [
                {
                    "id": "wh3",
                    "name": "Webhook Nuevo Producto",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [180, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-producto-nuevo", "responseMode": "onReceived"},
                },
                http_post(
                    "enr3",
                    "Gemini Enriquecer Serie",
                    [400, 300],
                    "={{ JSON.stringify({ action: 'gemini.enrich_series', params: { title: $json.body?.data?.title || 'Manga', publisher: $json.body?.data?.publisher || '' } }) }}",
                ),
                http_post(
                    "dsc3",
                    "Gemini Descripcion Oficial",
                    [620, 300],
                    "={{ JSON.stringify({ action: 'gemini.generate_description', params: { sku: $('Webhook Nuevo Producto').item.json.body?.data?.sku || '' } }) }}",
                ),
                http_post(
                    "drv3",
                    "Respaldar en Google Drive",
                    [840, 300],
                    "={{ JSON.stringify({ action: 'drive.sync_product', params: { sku: $('Webhook Nuevo Producto').item.json.body?.data?.sku || '' } }) }}",
                ),
                http_post(
                    "pub3",
                    "Encolar Canales MP IG PagFB",
                    [1060, 300],
                    "={{ JSON.stringify({ action: 'channels.enqueue_publish', params: { skus: [$('Webhook Nuevo Producto').item.json.body?.data?.sku || ''], channels: ['marketplace', 'instagram', 'facebook_page'] } }) }}",
                ),
                http_post(
                    "tg3",
                    "Anunciar en Telegram",
                    [1280, 300],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_CHAT_O_CANAL', text: '📚 Nuevo en tienda: ' + ($('Webhook Nuevo Producto').item.json.body?.data?.title || 'Nuevo manga') + ' · $' + ($('Webhook Nuevo Producto').item.json.body?.data?.price || '') + ' CLP' } }) }}",
                ),
            ],
            "connections": {
                "Webhook Nuevo Producto": {"main": [[{"node": "Gemini Enriquecer Serie", "type": "main", "index": 0}]]},
                "Gemini Enriquecer Serie": {"main": [[{"node": "Gemini Descripcion Oficial", "type": "main", "index": 0}]]},
                "Gemini Descripcion Oficial": {"main": [[{"node": "Respaldar en Google Drive", "type": "main", "index": 0}]]},
                "Respaldar en Google Drive": {"main": [[{"node": "Encolar Canales MP IG PagFB", "type": "main", "index": 0}]]},
                "Encolar Canales MP IG PagFB": {"main": [[{"node": "Anunciar en Telegram", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if tid == "agent_permuta_evaluator":
        return {
            "name": "Alpacachino - AG-04 Evaluador de Permutas Whakoom",
            "nodes": [
                {
                    "id": "wh4",
                    "name": "Webhook Oferta Permuta",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [180, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-permuta-oferta", "responseMode": "onReceived"},
                },
                http_get("wl4", "Leer Wishlist Permuta", [400, 300], f"{ctx_url}?scope=permuta&limit=30"),
                http_get("pr4", "Leer Catalogo", [620, 300], f"{ctx_url}?scope=products&limit=20"),
                http_post(
                    "gem4",
                    "Gemini Evaluar Trueque",
                    [840, 300],
                    "={{ JSON.stringify({ action: 'gemini.prompt', params: { prompt: 'Evalúa brevemente si conviene aceptar esta permuta en Alpacachino Store: ' + JSON.stringify($('Webhook Oferta Permuta').item.json.body?.data || {}) + ' | Wishlist: ' + JSON.stringify($('Leer Wishlist Permuta').item.json.wishlist?.slice(0, 12) || []), include_store_context: false } }) }}",
                ),
                http_post(
                    "tg4",
                    "Enviar Analisis Telegram",
                    [1060, 300],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '🤝 Nueva permuta (' + ($('Webhook Oferta Permuta').item.json.body?.data?.code || '') + '): ' + ($json.result?.response_text || 'Revisar en admin.') } }) }}",
                ),
            ],
            "connections": {
                "Webhook Oferta Permuta": {"main": [[{"node": "Leer Wishlist Permuta", "type": "main", "index": 0}]]},
                "Leer Wishlist Permuta": {"main": [[{"node": "Leer Catalogo", "type": "main", "index": 0}]]},
                "Leer Catalogo": {"main": [[{"node": "Gemini Evaluar Trueque", "type": "main", "index": 0}]]},
                "Gemini Evaluar Trueque": {"main": [[{"node": "Enviar Analisis Telegram", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if tid == "agent_reputation_reviews":
        return {
            "name": "Alpacachino - AG-05 Reputacion y Resenas",
            "nodes": [
                {
                    "id": "wh5",
                    "name": "Webhook Nueva Resena",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [180, 220],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-resenas", "responseMode": "onReceived"},
                },
                {
                    "id": "sc5",
                    "name": "Cada 12 Horas",
                    "type": "n8n-nodes-base.scheduleTrigger",
                    "typeVersion": 1.2,
                    "position": [180, 400],
                    "parameters": {"rule": {"interval": [{"field": "hours", "hoursInterval": 12}]}},
                },
                http_post("sy5", "Sync Resenas FB MP", [420, 300], "={\"action\":\"channels.sync_reviews_from_fb\",\"params\":{}}"),
                http_post("rd5", "Leer Resumen Resenas", [640, 300], "={\"action\":\"reviews.list\",\"params\":{\"limit\":10}}"),
                {
                    "id": "if5",
                    "name": "Rating menor o igual a 3?",
                    "type": "n8n-nodes-base.if",
                    "typeVersion": 2,
                    "position": [860, 300],
                    "parameters": {
                        "conditions": {
                            "options": {"caseSensitive": True, "typeValidation": "loose"},
                            "conditions": [
                                {
                                    "id": "c_rev",
                                    "leftValue": "={{ Number($('Webhook Nueva Resena').item.json.body?.data?.rating || 5) <= 3 }}",
                                    "rightValue": True,
                                    "operator": {"type": "boolean", "operation": "true", "singleValue": True},
                                }
                            ],
                            "combinator": "and",
                        }
                    },
                },
                http_post(
                    "al5",
                    "Alerta Telegram Resena Baja",
                    [1100, 200],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '⚠️ Reseña <= 3★ recibida en Alpacachino Store: ' + JSON.stringify($('Webhook Nueva Resena').item.json.body?.data || {}) } }) }}",
                ),
                http_post(
                    "gem5",
                    "Gemini Borrador Agradecimiento",
                    [1100, 400],
                    "={{ JSON.stringify({ action: 'gemini.prompt', params: { prompt: 'Redacta un breve mensaje de agradecimiento por esta reseña positiva en Alpacachino Store: ' + ($('Webhook Nueva Resena').item.json.body?.data?.comment || '5 estrellas'), include_store_context: false } }) }}",
                ),
                http_post(
                    "lg5",
                    "Registrar Log Reputacion",
                    [1340, 400],
                    "={{ JSON.stringify({ action: 'log.note', params: { event: 'reviews.checked', note: $json.result?.response_text || 'Resumen de reseñas revisado' } }) }}",
                ),
            ],
            "connections": {
                "Webhook Nueva Resena": {"main": [[{"node": "Sync Resenas FB MP", "type": "main", "index": 0}]]},
                "Cada 12 Horas": {"main": [[{"node": "Sync Resenas FB MP", "type": "main", "index": 0}]]},
                "Sync Resenas FB MP": {"main": [[{"node": "Leer Resumen Resenas", "type": "main", "index": 0}]]},
                "Leer Resumen Resenas": {"main": [[{"node": "Rating menor o igual a 3?", "type": "main", "index": 0}]]},
                "Rating menor o igual a 3?": {
                    "main": [
                        [{"node": "Alerta Telegram Resena Baja", "type": "main", "index": 0}],
                        [{"node": "Gemini Borrador Agradecimiento", "type": "main", "index": 0}],
                    ]
                },
                "Gemini Borrador Agradecimiento": {"main": [[{"node": "Registrar Log Reputacion", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if tid == "agent_infra_guardian":
        return {
            "name": "Alpacachino - AG-06 Guardian Stack 24/7",
            "nodes": [
                {
                    "id": "sc6",
                    "name": "Cada 30 minutos",
                    "type": "n8n-nodes-base.scheduleTrigger",
                    "typeVersion": 1.2,
                    "position": [180, 300],
                    "parameters": {"rule": {"interval": [{"field": "minutes", "minutesInterval": 30}]}},
                },
                http_post("chk6", "Verificar Stack Infra", [400, 300], "={\"action\":\"infra.verify_all\",\"params\":{}}"),
                http_get("hl6", "Salud Integraciones", [620, 300], f"{ctx_url}?scope=integrations_health"),
                {
                    "id": "if6",
                    "name": "Hay algun fallo?",
                    "type": "n8n-nodes-base.if",
                    "typeVersion": 2,
                    "position": [840, 300],
                    "parameters": {
                        "conditions": {
                            "options": {"caseSensitive": True, "typeValidation": "loose"},
                            "conditions": [
                                {
                                    "id": "c_inf",
                                    "leftValue": "={{ Object.values($('Verificar Stack Infra').item.json.result?.results || {}).some(r => r.ok === false) }}",
                                    "rightValue": True,
                                    "operator": {"type": "boolean", "operation": "true", "singleValue": True},
                                }
                            ],
                            "combinator": "and",
                        }
                    },
                },
                http_post("cf6", "Purgar Cache Cloudflare", [1060, 220], "={\"action\":\"cloudflare.purge_cache\",\"params\":{}}"),
                http_post(
                    "tg6",
                    "Alerta Telegram",
                    [1280, 180],
                    "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '⚠️ Alerta Stack Alpacachino: ' + JSON.stringify($('Verificar Stack Infra').item.json.result?.results || {}) } }) }}",
                ),
                http_post(
                    "wa6",
                    "Alerta WhatsApp Admin",
                    [1280, 340],
                    "={{ JSON.stringify({ action: 'whatsapp.send_message', params: { jid_or_phone: '+56959055916', text: '⚠️ Alerta Stack Alpacachino: ' + JSON.stringify($('Verificar Stack Infra').item.json.result?.results || {}) } }) }}",
                ),
                http_post(
                    "ag6",
                    "Encolar Diagnostico Antigravity",
                    [1500, 220],
                    "={{ JSON.stringify({ action: 'antigravity.prompt', params: { title: 'Fallo Stack detectado por n8n', prompt: 'Revisa este reporte de fallo: ' + JSON.stringify($('Verificar Stack Infra').item.json.result?.results || {}), model: 'flash' } }) }}",
                ),
            ],
            "connections": {
                "Cada 30 minutos": {"main": [[{"node": "Verificar Stack Infra", "type": "main", "index": 0}]]},
                "Verificar Stack Infra": {"main": [[{"node": "Salud Integraciones", "type": "main", "index": 0}]]},
                "Salud Integraciones": {"main": [[{"node": "Hay algun fallo?", "type": "main", "index": 0}]]},
                "Hay algun fallo?": {"main": [[{"node": "Purgar Cache Cloudflare", "type": "main", "index": 0}], []]},
                "Purgar Cache Cloudflare": {
                    "main": [[
                        {"node": "Alerta Telegram", "type": "main", "index": 0},
                        {"node": "Alerta WhatsApp Admin", "type": "main", "index": 0},
                    ]]
                },
                "Alerta Telegram": {"main": [[{"node": "Encolar Diagnostico Antigravity", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    raise HTTPException(status_code=404, detail="Plantilla n8n no encontrada.")


# ── Schemas ──────────────────────────────────────────────────────────────────

class N8nConfigUpdateBody(BaseModel):
    base_url: Optional[str] = Field(default=None, max_length=400)
    api_key: Optional[str] = Field(default=None, max_length=500)
    webhook_base_url: Optional[str] = Field(default=None, max_length=400)
    notes: Optional[str] = Field(default=None, max_length=2000)


class N8nWorkflowToggleBody(BaseModel):
    active: bool


class N8nEventRouteCreateBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    event_type: str = Field(..., min_length=2, max_length=80)
    webhook_url: str = Field(..., min_length=8, max_length=500)
    http_method: str = Field(default="POST", pattern="^(POST|PUT)$")
    is_active: bool = True
    description: Optional[str] = Field(default=None, max_length=400)


class N8nEventRouteUpdateBody(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    event_type: Optional[str] = Field(default=None, min_length=2, max_length=80)
    webhook_url: Optional[str] = Field(default=None, min_length=8, max_length=500)
    is_active: Optional[bool] = None
    description: Optional[str] = Field(default=None, max_length=400)


class N8nTriggerBody(BaseModel):
    payload: dict = Field(default_factory=dict)


class N8nActionBody(BaseModel):
    action: str = Field(..., min_length=2, max_length=80)
    params: dict = Field(default_factory=dict)


# ── Autenticación del bridge n8n -> Tienda ───────────────────────────────────

def _verify_bridge_secret(
    db: Session,
    header_secret: str | None,
) -> None:
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    expected = (row[3] or "").strip() if row else ""
    provided = (header_secret or "").strip()
    if not expected or not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(
            status_code=403,
            detail="Header X-Alpacachino-N8N-Secret inválido o ausente.",
        )


# ── Endpoints Admin (/admin/integrations/n8n/*) ──────────────────────────────

@router.get(f"{_ADMIN_PREFIX}/status")
def n8n_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    api_base = _api_base_url()

    routes_rows = db.execute(
        text(
            "SELECT id, name, event_type, webhook_url, http_method, is_active, "
            "description, last_triggered_at, last_status_code, created_at "
            "FROM n8n_event_routes ORDER BY id DESC"
        )
    ).fetchall()
    event_routes = [
        {
            "id": int(r[0]),
            "name": r[1],
            "event_type": r[2],
            "webhook_url": r[3],
            "http_method": r[4],
            "is_active": bool(r[5]),
            "description": r[6] or "",
            "last_triggered_at": r[7].isoformat() if r[7] else None,
            "last_status_code": r[8],
            "created_at": r[9].isoformat() if r[9] else None,
        }
        for r in routes_rows
    ]

    logs_rows = db.execute(
        text(
            "SELECT id, direction, event_or_action, target_url, status, http_status, "
            "latency_ms, payload_preview, response_preview, error_message, created_at "
            "FROM n8n_execution_logs ORDER BY id DESC LIMIT 40"
        )
    ).fetchall()
    recent_logs = [
        {
            "id": int(r[0]),
            "direction": r[1],
            "event_or_action": r[2],
            "target_url": r[3],
            "status": r[4],
            "http_status": r[5],
            "latency_ms": int(r[6] or 0),
            "payload_preview": r[7],
            "response_preview": r[8],
            "error_message": r[9],
            "created_at": r[10].isoformat() if r[10] else None,
        }
        for r in logs_rows
    ]

    integrations_matrix = _collect_integrations_health(db)

    return {
        "config": {
            "base_url": row[0] or "",
            "has_api_key": bool(row[1] and str(row[1]).strip()),
            "api_key_masked": _mask_secret(row[1]),
            "webhook_base_url": row[2] or "",
            "bridge_secret_masked": _mask_secret(row[3]),
            "is_connected": bool(row[4]),
            "last_test_ok": row[5],
            "last_test_detail": row[6],
            "notes": row[7] or "",
            "updated_at": row[8].isoformat() if row[8] else None,
        },
        "bridge_urls": {
            "context_url": f"{api_base}/api/n8n/context",
            "actions_url": f"{api_base}/api/n8n/actions",
            "secret_header": "X-Alpacachino-N8N-Secret",
            "context_scopes": [
                "summary", "products", "permuta", "orders", "reviews",
                "shipments", "channels", "buscalibre", "inbox", "integrations_health",
            ],
        },
        "integrations_matrix": integrations_matrix,
        "event_routes": event_routes,
        "recent_logs": recent_logs,
        "templates": TEMPLATE_META,
        "supported_actions": SUPPORTED_ACTIONS,
        "supported_events": SUPPORTED_EVENTS,
    }


@router.put(f"{_ADMIN_PREFIX}/config")
def n8n_update_config(
    body: N8nConfigUpdateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = row[0] or ""
    if body.base_url is not None:
        base_url = _validate_external_url(body.base_url) if body.base_url.strip() else ""
    api_key = row[1]
    is_connected = bool(row[4])
    if body.api_key is not None and body.api_key.strip():
        api_key = body.api_key.strip()
        is_connected = bool(base_url)
    wh_base = row[2] or ""
    if body.webhook_base_url is not None:
        wh_base = _validate_external_url(body.webhook_base_url) if body.webhook_base_url.strip() else ""
    notes = body.notes.strip() if body.notes is not None else (row[7] or "")

    db.execute(
        text(
            "UPDATE n8n_integration_config SET "
            "  base_url = :base, api_key = :key, webhook_base_url = :wh, "
            "  is_connected = :conn, notes = :notes, updated_at = now() "
            "WHERE id = 1"
        ),
        {"base": base_url, "key": api_key, "wh": wh_base, "conn": is_connected, "notes": notes},
    )
    db.commit()
    return {"ok": True}


@router.delete(f"{_ADMIN_PREFIX}/config")
def n8n_disconnect(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    db.execute(
        text(
            "UPDATE n8n_integration_config SET "
            "  api_key = NULL, is_connected = false, last_test_ok = NULL, "
            "  last_test_detail = 'Desconectado', updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True}


@router.get(f"{_ADMIN_PREFIX}/bridge-secret")
def n8n_reveal_bridge_secret(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    return {"bridge_secret": row[3]}


@router.post(f"{_ADMIN_PREFIX}/rotate-secret")
def n8n_rotate_bridge_secret(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    new_sec = secrets.token_urlsafe(32)
    db.execute(
        text("UPDATE n8n_integration_config SET bridge_secret = :sec, updated_at = now() WHERE id = 1"),
        {"sec": new_sec},
    )
    db.commit()
    return {"ok": True, "bridge_secret": new_sec}


@router.post(f"{_ADMIN_PREFIX}/test")
def n8n_test_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = (row[0] or "").strip().rstrip("/")
    api_key = (row[1] or "").strip()
    if not base_url or not api_key:
        raise HTTPException(status_code=400, detail="Primero guarda la URL base de n8n y tu API Key.")

    _validate_external_url(base_url)
    url = f"{base_url}/api/v1/workflows?limit=50"
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(url, headers={"X-N8N-API-KEY": api_key, "Accept": "application/json"})
    except Exception as exc:
        detail = f"Error de red conectando a n8n: {exc}"[:300]
        db.execute(
            text("UPDATE n8n_integration_config SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"),
            {"d": detail},
        )
        db.commit()
        return {"ok": False, "detail": detail}

    if resp.status_code != 200:
        detail = f"n8n HTTP {resp.status_code}: {_extract_error(resp)}"[:300]
        db.execute(
            text("UPDATE n8n_integration_config SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"),
            {"d": detail},
        )
        db.commit()
        return {"ok": False, "detail": detail}

    data = resp.json()
    wfs = data.get("data") if isinstance(data, dict) else []
    count = len(wfs) if isinstance(wfs, list) else 0
    detail = f"Conexión OK · {count} workflow(s) detectado(s)"
    db.execute(
        text(
            "UPDATE n8n_integration_config SET is_connected = true, last_test_ok = true, "
            "last_test_detail = :d, updated_at = now() WHERE id = 1"
        ),
        {"d": detail},
    )
    db.commit()
    return {"ok": True, "detail": detail, "workflows_count": count}


@router.get(f"{_ADMIN_PREFIX}/workflows")
def n8n_list_workflows(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = (row[0] or "").strip().rstrip("/")
    api_key = (row[1] or "").strip()
    if not base_url or not api_key:
        return {"connected": False, "workflows": [], "executions": []}

    _validate_external_url(base_url)
    headers = {"X-N8N-API-KEY": api_key, "Accept": "application/json"}
    workflows: list[dict] = []
    executions: list[dict] = []
    error_msg: str | None = None
    try:
        with httpx.Client(timeout=15.0) as client:
            w_resp = client.get(f"{base_url}/api/v1/workflows?limit=100", headers=headers)
            if w_resp.status_code == 200:
                for w in (w_resp.json().get("data") or []):
                    wid = str(w.get("id"))
                    workflows.append(
                        {
                            "id": wid,
                            "name": w.get("name"),
                            "active": bool(w.get("active")),
                            "updatedAt": w.get("updatedAt"),
                            "nodes_count": len(w.get("nodes") or []),
                            "editor_url": f"{base_url}/workflow/{wid}",
                        }
                    )
            else:
                error_msg = f"n8n workflows HTTP {w_resp.status_code}: {_extract_error(w_resp)}"

            e_resp = client.get(f"{base_url}/api/v1/executions?limit=25", headers=headers)
            if e_resp.status_code == 200:
                for ex in (e_resp.json().get("data") or []):
                    executions.append(
                        {
                            "id": str(ex.get("id")),
                            "workflowId": str(ex.get("workflowId") or ""),
                            "status": ex.get("status") or ("success" if ex.get("finished") else "running"),
                            "startedAt": ex.get("startedAt"),
                            "stoppedAt": ex.get("stoppedAt"),
                            "mode": ex.get("mode"),
                        }
                    )
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {"connected": True, "error": error_msg, "workflows": workflows, "executions": executions}


@router.post(f"{_ADMIN_PREFIX}/workflows/{{workflow_id}}/toggle")
def n8n_toggle_workflow(
    workflow_id: str,
    body: N8nWorkflowToggleBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = (row[0] or "").strip().rstrip("/")
    api_key = (row[1] or "").strip()
    if not base_url or not api_key:
        raise HTTPException(status_code=400, detail="Conecta tu instancia de n8n primero.")
    _validate_external_url(base_url)
    action = "activate" if body.active else "deactivate"
    with httpx.Client(timeout=15.0) as client:
        resp = client.post(
            f"{base_url}/api/v1/workflows/{workflow_id}/{action}",
            headers={"X-N8N-API-KEY": api_key, "Accept": "application/json"},
        )
    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"n8n rechazó {action}: {_extract_error(resp)}")
    return {"ok": True, "active": body.active}


@router.get(f"{_ADMIN_PREFIX}/templates/{{template_id}}")
def n8n_get_template(template_id: str, _=Depends(require_admin)):
    return _build_template_workflow(template_id, _api_base_url(), "PEGAR_TU_BRIDGE_SECRET")


@router.post(f"{_ADMIN_PREFIX}/templates/{{template_id}}/push")
def n8n_push_template(template_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = (row[0] or "").strip().rstrip("/")
    api_key = (row[1] or "").strip()
    bridge_secret = (row[3] or "").strip()
    if not base_url or not api_key:
        raise HTTPException(status_code=400, detail="Conecta tu URL y API Key de n8n primero (o descarga el JSON).")
    _validate_external_url(base_url)

    wf = _build_template_workflow(template_id, _api_base_url(), bridge_secret)
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            f"{base_url}/api/v1/workflows",
            headers={"X-N8N-API-KEY": api_key, "Content-Type": "application/json", "Accept": "application/json"},
            json=wf,
        )
    if resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"n8n no pudo crear el workflow ({resp.status_code}): {_extract_error(resp)}")
    created = resp.json() if resp.text else {}
    wid = created.get("id")
    return {
        "ok": True,
        "workflow_id": wid,
        "name": created.get("name", wf["name"]),
        "editor_url": f"{base_url}/workflow/{wid}" if wid else base_url,
    }


@router.post(f"{_ADMIN_PREFIX}/templates/push-all")
def n8n_push_all_templates(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Instala los 6 modelos de Agentes IA en n8n y registra sus webhooks sin duplicar."""
    ensure_n8n_tables(db)
    row = _get_config_row(db)
    base_url = (row[0] or "").strip().rstrip("/")
    api_key = (row[1] or "").strip()
    wh_base = ((row[2] or "").strip().rstrip("/")) or base_url
    bridge_secret = (row[3] or "").strip()
    if not base_url or not api_key:
        raise HTTPException(status_code=400, detail="Primero conecta tu URL base y API Key de n8n.")
    _validate_external_url(base_url)
    if wh_base:
        _validate_external_url(wh_base)

    headers = {"X-N8N-API-KEY": api_key, "Content-Type": "application/json", "Accept": "application/json"}
    existing_names: set[str] = set()
    created: list[dict] = []
    skipped: list[str] = []
    errors: list[dict] = []

    with httpx.Client(timeout=25.0) as client:
        try:
            list_resp = client.get(f"{base_url}/api/v1/workflows?limit=100", headers=headers)
            if list_resp.status_code == 200:
                for w in (list_resp.json().get("data") or []):
                    if w.get("name"):
                        existing_names.add(str(w["name"]).strip().lower())
        except Exception:
            pass

        api_base = _api_base_url()
        for meta in TEMPLATE_META:
            wf = _build_template_workflow(meta["id"], api_base, bridge_secret)
            if wf["name"].strip().lower() in existing_names:
                skipped.append(meta["code"])
                continue
            try:
                resp = client.post(f"{base_url}/api/v1/workflows", headers=headers, json=wf)
                if resp.status_code in (200, 201):
                    data = resp.json() if resp.text else {}
                    wid = data.get("id")
                    created.append({
                        "code": meta["code"],
                        "id": meta["id"],
                        "workflow_id": wid,
                        "name": data.get("name", wf["name"]),
                        "editor_url": f"{base_url}/workflow/{wid}" if wid else base_url,
                    })
                    existing_names.add(wf["name"].strip().lower())
                else:
                    errors.append({"code": meta["code"], "error": _extract_error(resp)})
            except Exception as exc:
                errors.append({"code": meta["code"], "error": str(exc)[:200]})

    # Auto-crear rutas de webhook salientes para los agentes basados en evento
    routes_created = 0
    if wh_base:
        existing_routes = {
            (str(r[0]), str(r[1]).rstrip("/"))
            for r in db.execute(text("SELECT event_type, webhook_url FROM n8n_event_routes")).fetchall()
        }
        for meta in TEMPLATE_META:
            ev = meta["trigger_event"]
            if ev == "infra.alert":
                continue  # AG-06 es solo Cron
            wh_url = f"{wh_base}/webhook/{meta['webhook_path']}"
            if (ev, wh_url.rstrip("/")) in existing_routes:
                continue
            db.execute(
                text(
                    "INSERT INTO n8n_event_routes (name, event_type, webhook_url, http_method, is_active, description) "
                    "VALUES (:n, :ev, :url, 'POST', true, :desc)"
                ),
                {
                    "n": f"{meta['code']} · {meta['name'][:60]}",
                    "ev": ev,
                    "url": wh_url,
                    "desc": f"Auto-registrado para {meta['json_filename']}",
                },
            )
            routes_created += 1
        db.commit()

    return {
        "ok": len(errors) == 0,
        "created": created,
        "skipped": skipped,
        "routes_created": routes_created,
        "errors": errors,
    }


@router.post(f"{_ADMIN_PREFIX}/event-routes")
def n8n_create_event_route(
    body: N8nEventRouteCreateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_n8n_tables(db)
    clean_url = _validate_external_url(body.webhook_url)
    rid = db.execute(
        text(
            "INSERT INTO n8n_event_routes (name, event_type, webhook_url, http_method, is_active, description) "
            "VALUES (:n, :ev, :url, :m, :act, :desc) RETURNING id"
        ),
        {
            "n": body.name.strip(),
            "ev": body.event_type.strip(),
            "url": clean_url,
            "m": body.http_method,
            "act": body.is_active,
            "desc": (body.description or "").strip() or None,
        },
    ).scalar()
    db.commit()
    return {"ok": True, "id": int(rid)}


@router.patch(f"{_ADMIN_PREFIX}/event-routes/{{route_id}}")
def n8n_update_event_route(
    route_id: int,
    body: N8nEventRouteUpdateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_n8n_tables(db)
    row = db.execute(
        text("SELECT name, event_type, webhook_url, is_active, description FROM n8n_event_routes WHERE id = :id"),
        {"id": route_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Ruta de evento no encontrada.")
    new_url = _validate_external_url(body.webhook_url) if body.webhook_url else row[2]
    db.execute(
        text(
            "UPDATE n8n_event_routes SET name = :n, event_type = :ev, webhook_url = :url, "
            "is_active = :act, description = :desc WHERE id = :id"
        ),
        {
            "n": body.name.strip() if body.name is not None else row[0],
            "ev": body.event_type.strip() if body.event_type is not None else row[1],
            "url": new_url,
            "act": body.is_active if body.is_active is not None else bool(row[3]),
            "desc": body.description.strip() if body.description is not None else (row[4] or None),
            "id": route_id,
        },
    )
    db.commit()
    return {"ok": True}


@router.delete(f"{_ADMIN_PREFIX}/event-routes/{{route_id}}")
def n8n_delete_event_route(route_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    db.execute(text("DELETE FROM n8n_event_routes WHERE id = :id"), {"id": route_id})
    db.commit()
    return {"ok": True}


@router.post(f"{_ADMIN_PREFIX}/event-routes/{{route_id}}/trigger")
def n8n_trigger_event_route(
    route_id: int,
    body: N8nTriggerBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_n8n_tables(db)
    row = db.execute(
        text("SELECT name, event_type, webhook_url, http_method FROM n8n_event_routes WHERE id = :id"),
        {"id": route_id},
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Ruta de evento no encontrada.")
    url = _validate_external_url(row[2])
    payload = body.payload or {
        "event": row[1],
        "source": "alpacachino-store",
        "test": True,
        "data": {"sku": "ALP-DEMO", "title": "Prueba desde Admin", "price": 6500},
    }
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.request(row[3] or "POST", url, json=payload)
        lat = int((time.perf_counter() - t0) * 1000)
        ok = 200 <= resp.status_code < 400
        db.execute(
            text("UPDATE n8n_event_routes SET last_triggered_at = now(), last_status_code = :sc WHERE id = :id"),
            {"sc": resp.status_code, "id": route_id},
        )
        _log_exec(
            db, "outbound", row[1], url,
            status="ok" if ok else "error",
            http_status=resp.status_code,
            latency_ms=lat,
            payload=payload,
            response=resp.text[:500],
            error_message=None if ok else _extract_error(resp),
        )
        return {"ok": ok, "status_code": resp.status_code, "latency_ms": lat}
    except Exception as exc:
        lat = int((time.perf_counter() - t0) * 1000)
        _log_exec(
            db, "outbound", row[1], url,
            status="error", latency_ms=lat, payload=payload, error_message=str(exc),
        )
        raise HTTPException(status_code=502, detail=f"No se pudo disparar webhook n8n: {exc}")


@router.post(f"{_ADMIN_PREFIX}/logs/clear")
def n8n_clear_logs(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_n8n_tables(db)
    db.execute(text("DELETE FROM n8n_execution_logs"))
    db.commit()
    return {"ok": True}


# ── Bridge seguro n8n -> Alpacachino Store ───────────────────────────────────

@router.get("/n8n/context")
def n8n_bridge_context(
    scope: str = Query(
        "summary",
        pattern="^(summary|products|permuta|orders|reviews|shipments|channels|buscalibre|inbox|integrations_health)$",
    ),
    q: str = Query(""),
    limit: int = Query(20, ge=1, le=100),
    x_alpacachino_n8n_secret: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    _verify_bridge_secret(db, x_alpacachino_n8n_secret)
    t0 = time.perf_counter()
    tables = _existing_public_tables(db)

    if scope == "summary":
        result = {
            "scope": "summary",
            "active_products": int(_safe_scalar(db, "SELECT count(*) FROM products WHERE is_active = true", default=0)),
            "orders_last_30_days": int(_safe_scalar(db, "SELECT count(*) FROM orders WHERE created_at >= now() - interval '30 days'", default=0)),
            "permuta_items": int(_safe_scalar(db, "SELECT count(*) FROM permuta_wishlist_items", default=0)) if "permuta_wishlist_items" in tables else 0,
            "permuta_offers_pending": int(_safe_scalar(db, "SELECT count(*) FROM permuta_trade_offers WHERE status = 'pendiente'", default=0)) if "permuta_trade_offers" in tables else 0,
            "reviews_count": int(_safe_scalar(db, "SELECT count(*) FROM store_reviews WHERE is_visible = true", default=0)) if "store_reviews" in tables else 0,
            "reviews_avg": round(float(_safe_scalar(db, "SELECT AVG(rating) FROM store_reviews WHERE is_visible = true", default=5.0)), 1) if "store_reviews" in tables else 5.0,
            "shipments_count": int(_safe_scalar(db, "SELECT count(*) FROM blue_express_shipments", default=0)) if "blue_express_shipments" in tables else 0,
            "unread_inbox": int(_safe_scalar(db, "SELECT COALESCE(SUM(unread_count), 0) FROM omnichannel_conversations", default=0)) if "omnichannel_conversations" in tables else 0,
            "channels_published": int(_safe_scalar(db, "SELECT count(*) FROM product_channel_posts WHERE status = 'published'", default=0)) if "product_channel_posts" in tables else 0,
        }
    elif scope == "products":
        sql = (
            "SELECT p.id, p.sku, p.title, p.price, p.publisher, COALESCE(p.sale_mode, 'separable'), "
            "COALESCE(i.quantity - i.reserved, 0) AS available, p.cover_url "
            "FROM products p LEFT JOIN inventory i ON i.product_id = p.id "
            "WHERE p.is_active = true "
        )
        params: dict = {"lim": limit}
        if q.strip():
            sql += "AND (p.title ILIKE :q OR p.sku ILIKE :q OR COALESCE(p.publisher, '') ILIKE :q) "
            params["q"] = f"%{q.strip()}%"
        sql += "ORDER BY p.created_at DESC LIMIT :lim"
        rows = db.execute(text(sql), params).fetchall()
        result = {
            "scope": "products",
            "items": [
                {
                    "id": str(r[0]),
                    "sku": r[1],
                    "title": r[2],
                    "price": float(r[3] or 0),
                    "publisher": r[4],
                    "sale_mode": r[5],
                    "available": int(r[6] or 0),
                    "cover_url": r[7],
                }
                for r in rows
            ],
        }
    elif scope == "permuta":
        wishlist = []
        offers = []
        if "permuta_wishlist_items" in tables:
            wrows = db.execute(
                text("SELECT id, title, category, volumes_wanted, estimated_trade_value_clp, notes FROM permuta_wishlist_items ORDER BY id DESC LIMIT :lim"),
                {"lim": limit},
            ).fetchall()
            wishlist = [
                {"id": int(r[0]), "title": r[1], "category": r[2], "volumes_wanted": r[3], "estimated_trade_value_clp": r[4], "notes": r[5]}
                for r in wrows
            ]
        if "permuta_trade_offers" in tables:
            orows = db.execute(
                text(
                    "SELECT id, code, customer_name, customer_contact, offered_summary, "
                    "offered_estimated_clp, cash_difference_clp, target_product_sku, status, created_at "
                    "FROM permuta_trade_offers ORDER BY id DESC LIMIT :lim"
                ),
                {"lim": limit},
            ).fetchall()
            offers = [
                {
                    "id": int(r[0]),
                    "code": r[1],
                    "customer_name": r[2],
                    "customer_contact": r[3],
                    "offered_summary": r[4],
                    "offered_estimated_clp": int(r[5] or 0),
                    "cash_difference_clp": int(r[6] or 0),
                    "target_product_sku": r[7],
                    "status": r[8],
                    "created_at": r[9].isoformat() if r[9] else None,
                }
                for r in orows
            ]
        result = {"scope": "permuta", "wishlist": wishlist, "offers": offers, "items": wishlist}
    elif scope == "orders":
        rows = db.execute(
            text("SELECT id, status, total, created_at FROM orders ORDER BY id DESC LIMIT :lim"),
            {"lim": limit},
        ).fetchall()
        result = {
            "scope": "orders",
            "items": [
                {"id": int(r[0]), "status": r[1], "total": float(r[2] or 0), "created_at": r[3].isoformat() if r[3] else None}
                for r in rows
            ],
        }
    elif scope == "reviews":
        from app.api.routes.store_reviews import _compute_summary, _serialize_review, ensure_store_reviews_table
        ensure_store_reviews_table(db)
        rows = db.execute(
            text(
                "SELECT id, source, author_name, author_avatar_url, rating, review_date_label, "
                "review_date, highlights_json, comment, likes_count, verified_delivery, is_visible, created_at "
                "FROM store_reviews WHERE is_visible = true ORDER BY review_date DESC, id DESC LIMIT :lim"
            ),
            {"lim": limit},
        ).fetchall()
        result = {"scope": "reviews", "summary": _compute_summary(db), "items": [_serialize_review(r) for r in rows]}
    elif scope == "shipments":
        items = []
        if "blue_express_shipments" in tables:
            rows = db.execute(
                text(
                    "SELECT id, code, dest_region, dest_commune, recipient_name, quoted_price, status, bx_draft_status, created_at "
                    "FROM blue_express_shipments ORDER BY id DESC LIMIT :lim"
                ),
                {"lim": limit},
            ).fetchall()
            items = [
                {
                    "id": int(r[0]),
                    "code": r[1],
                    "dest_region": r[2],
                    "dest_commune": r[3],
                    "recipient_name": r[4],
                    "quoted_price": int(r[5] or 0),
                    "status": r[6],
                    "bx_draft_status": r[7],
                    "created_at": r[8].isoformat() if r[8] else None,
                }
                for r in rows
            ]
        result = {"scope": "shipments", "items": items}
    elif scope == "channels":
        summary_counts: list[dict] = []
        recent_posts: list[dict] = []
        if "product_channel_posts" in tables:
            srows = db.execute(
                text("SELECT channel, status, count(*) FROM product_channel_posts GROUP BY channel, status ORDER BY channel, status")
            ).fetchall()
            summary_counts = [{"channel": r[0], "status": r[1], "count": int(r[2] or 0)} for r in srows]
            rrows = db.execute(
                text("SELECT sku, channel, status, url, updated_at FROM product_channel_posts ORDER BY updated_at DESC NULLS LAST LIMIT :lim"),
                {"lim": limit},
            ).fetchall()
            recent_posts = [
                {"sku": r[0], "channel": r[1], "status": r[2], "url": r[3], "updated_at": r[4].isoformat() if r[4] else None}
                for r in rrows
            ]
        result = {"scope": "channels", "summary": summary_counts, "items": recent_posts}
    elif scope == "buscalibre":
        from app.api.routes.reference_pricing import get_ref_pricing_config
        cfg = get_ref_pricing_config(db)
        watchlist = []
        if "buscalibre_watchlist" in tables:
            rows = db.execute(
                text("SELECT * FROM buscalibre_watchlist ORDER BY id DESC LIMIT :lim"),
                {"lim": limit},
            ).mappings().fetchall()
            watchlist = [{k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in dict(r).items()} for r in rows]
        result = {
            "scope": "buscalibre",
            "affiliate_id": cfg.get("affiliate_id"),
            "show_on_catalog": cfg.get("show_on_catalog"),
            "watchlist": watchlist,
        }
    elif scope == "inbox":
        items = []
        if "omnichannel_conversations" in tables:
            rows = db.execute(
                text(
                    "SELECT id, channel, customer_name, product_sku, last_message, unread_count, updated_at "
                    "FROM omnichannel_conversations ORDER BY updated_at DESC NULLS LAST LIMIT :lim"
                ),
                {"lim": limit},
            ).fetchall()
            items = [
                {
                    "id": int(r[0]),
                    "channel": r[1],
                    "customer_name": r[2],
                    "product_sku": r[3],
                    "last_message_preview": r[4],
                    "unread_count": int(r[5] or 0),
                    "updated_at": r[6].isoformat() if r[6] else None,
                }
                for r in rows
            ]
        result = {"scope": "inbox", "items": items}
    else:
        result = {"scope": "integrations_health", **_collect_integrations_health(db)}

    lat = int((time.perf_counter() - t0) * 1000)
    _log_exec(db, "inbound", f"context.{scope}", "/api/n8n/context", status="ok", http_status=200, latency_ms=lat, payload={"q": q, "limit": limit})
    return result


@router.post("/n8n/actions")
def n8n_bridge_action(
    body: N8nActionBody,
    x_alpacachino_n8n_secret: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    _verify_bridge_secret(db, x_alpacachino_n8n_secret)
    action = body.action.strip()
    params = body.params or {}
    t0 = time.perf_counter()

    try:
        result = _dispatch_action(db, action, params)
    except HTTPException as exc:
        lat = int((time.perf_counter() - t0) * 1000)
        _log_exec(db, "inbound", action, "/api/n8n/actions", status="error", http_status=exc.status_code, latency_ms=lat, payload=params, error_message=str(exc.detail))
        raise
    except Exception as exc:
        lat = int((time.perf_counter() - t0) * 1000)
        _log_exec(db, "inbound", action, "/api/n8n/actions", status="error", http_status=500, latency_ms=lat, payload=params, error_message=str(exc))
        raise HTTPException(status_code=500, detail=f"Error ejecutando {action}: {exc}")

    lat = int((time.perf_counter() - t0) * 1000)
    _log_exec(db, "inbound", action, "/api/n8n/actions", status="ok", http_status=200, latency_ms=lat, payload=params, response=result)
    return {"ok": True, "action": action, "result": result}


def _dispatch_action(db: Session, action: str, params: dict) -> dict:
    # ── IA ───────────────────────────────────────────────────────────────────
    if action == "gemini.prompt":
        from app.api.routes.gemini_integration import GeminiPromptBody, send_gemini_prompt
        prompt_text = str(params.get("prompt") or "").strip()
        if not prompt_text:
            raise HTTPException(status_code=422, detail="Falta params.prompt")
        g_body = GeminiPromptBody(
            prompt=prompt_text,
            model=params.get("model"),
            title=params.get("title") or "Agente n8n",
            include_store_context=bool(params.get("include_store_context", True)),
        )
        return send_gemini_prompt(g_body, db=db, _=None)

    if action == "gemini.generate_description":
        from app.api.routes.gemini_integration import GenerateDescriptionBody, gemini_generate_description
        sku = str(params.get("sku") or "").strip()
        title = str(params.get("title") or "").strip()
        author = params.get("author")
        publisher = params.get("publisher")
        price = float(params.get("price") or 0)
        sale_mode = params.get("sale_mode")
        sell_separately = bool(params.get("sell_separately", True))
        current_desc = params.get("current_description")
        lot_items = list(params.get("lot_items") or [])
        series_info = params.get("series_info")

        if sku:
            prod = db.execute(
                text(
                    "SELECT id, title, author, publisher, price, COALESCE(sell_separately, true), "
                    "COALESCE(sale_mode, 'separable'), description "
                    "FROM products WHERE sku = :sku LIMIT 1"
                ),
                {"sku": sku},
            ).fetchone()
            if not prod:
                raise HTTPException(status_code=404, detail=f"Producto no encontrado para SKU {sku}")
            pid, title, author, publisher, p_price, sell_separately, sale_mode, current_desc = prod
            price = float(p_price or 0)
            if not lot_items:
                lrows = db.execute(
                    text(
                        "SELECT volume_label, publisher, language, unit_price, is_sold "
                        "FROM product_lot_items WHERE product_id = :pid ORDER BY position ASC"
                    ),
                    {"pid": pid},
                ).fetchall()
                lot_items = [
                    {"volume_label": r[0], "publisher": r[1], "language": r[2], "unit_price": r[3], "is_sold": bool(r[4])}
                    for r in lrows
                ]

        if not title:
            raise HTTPException(status_code=422, detail="Falta params.sku o params.title")

        return gemini_generate_description(
            GenerateDescriptionBody(
                title=title,
                sku=sku or None,
                author=author,
                publisher=publisher,
                price=price,
                lot_items=lot_items,
                series_info=series_info,
                current_description=current_desc,
                sell_separately=bool(sell_separately),
                sale_mode=sale_mode,
                model=params.get("model"),
            ),
            db=db,
            _=None,
        )

    if action == "gemini.suggest_reply":
        from app.api.routes.gemini_integration import SuggestReplyBody, gemini_suggest_reply
        return gemini_suggest_reply(
            SuggestReplyBody(
                channel=str(params.get("channel") or "whatsapp"),
                customer_name=params.get("customer_name"),
                product_title=params.get("product_title"),
                product_sku=params.get("product_sku"),
                subject=params.get("subject"),
                messages=list(params.get("messages") or []),
                tone=str(params.get("tone") or "amable"),
                extra_instruction=params.get("extra_instruction"),
                model=params.get("model"),
            ),
            db=db,
            _=None,
        )

    if action == "gemini.enrich_series":
        from app.api.routes.gemini_integration import EnrichSeriesBody, gemini_enrich_series
        title = str(params.get("title") or "").strip()
        if not title:
            raise HTTPException(status_code=422, detail="Falta params.title")
        return gemini_enrich_series(
            EnrichSeriesBody(
                title=title,
                publisher=params.get("publisher"),
                category_name=params.get("category_name"),
                volume_labels=list(params.get("volume_labels") or []),
                model=params.get("model"),
            ),
            db=db,
            _=None,
        )

    if action == "antigravity.prompt":
        from app.api.routes.antigravity_integration import ensure_antigravity_tables
        ensure_antigravity_tables(db)
        prompt_text = str(params.get("prompt") or "").strip()
        if not prompt_text:
            raise HTTPException(status_code=422, detail="Falta params.prompt")
        model = str(params.get("model") or "flash")
        if model not in ("flash_lite", "flash", "pro"):
            model = "flash"
        job_id = db.execute(
            text(
                "INSERT INTO antigravity_remote_jobs (job_type, title, prompt_text, model, tags, status) "
                "VALUES ('create_prompt', :title, :prompt, :model, 'n8n', 'queued') RETURNING id"
            ),
            {"title": str(params.get("title") or "Prompt desde n8n")[:120], "prompt": prompt_text, "model": model},
        ).scalar()
        db.commit()
        return {"job_id": int(job_id), "status": "queued"}

    # ── Mensajería & Correo ──────────────────────────────────────────────────
    if action == "whatsapp.send_message":
        from app.api.routes.whatsapp import SendMessageBody as WaSendBody, wa_send_message
        jid_or_phone = str(params.get("jid_or_phone") or "").strip()
        msg_text = str(params.get("text") or "").strip()
        if not jid_or_phone or not msg_text:
            raise HTTPException(status_code=422, detail="Faltan params.jid_or_phone o params.text")
        return wa_send_message(
            WaSendBody(
                jid_or_phone=jid_or_phone,
                text=msg_text,
                image_url=params.get("image_url"),
                product_sku=params.get("product_sku"),
            ),
            db=db,
            _=None,
        )

    if action == "telegram.send_message":
        from app.api.routes.telegram import SendMessageBody as TgSendBody, tg_send_message
        target = str(params.get("target") or "").strip()
        msg_text = str(params.get("text") or "").strip()
        if not target or not msg_text:
            raise HTTPException(status_code=422, detail="Faltan params.target o params.text")
        return tg_send_message(
            TgSendBody(
                target=target,
                text=msg_text,
                image_url=params.get("image_url"),
                product_sku=params.get("product_sku"),
            ),
            db=db,
            _=None,
        )

    if action == "email.send":
        from app.api.routes.email_integration import render_store_html_email, send_via_primary_integration
        to_addr = str(params.get("to") or "").strip()
        subject = str(params.get("subject") or "").strip()
        body_text = str(params.get("body_text") or "").strip()
        if not to_addr or not subject or not body_text:
            raise HTTPException(status_code=422, detail="Faltan params.to, params.subject o params.body_text")
        html_body = render_store_html_email(
            subject=subject,
            body_text=body_text,
            cta_label=str(params.get("cta_label") or "Ir a Alpacachino Store"),
            cta_url=str(params.get("cta_url") or "https://alpacachino.com"),
        )
        sent = send_via_primary_integration(to=to_addr, subject=subject, body_text=body_text, html_body=html_body)
        return {"ok": bool(sent), "to": to_addr, "subject": subject}

    if action == "inbox.reply_conversation":
        from app.api.routes.omnichannel_inbox import AdminReplyBody, admin_reply_conversation
        conv_id = params.get("conversation_id")
        body_txt = str(params.get("body") or "").strip()
        if not conv_id or not body_txt:
            raise HTTPException(status_code=422, detail="Faltan params.conversation_id o params.body")
        return admin_reply_conversation(int(conv_id), AdminReplyBody(body=body_txt), db=db, _=None)

    if action == "inbox.reply_comment":
        from app.api.routes.omnichannel_inbox import AdminReplyBody, admin_reply_comment
        comment_id = params.get("comment_id")
        body_txt = str(params.get("body") or "").strip()
        if not comment_id or not body_txt:
            raise HTTPException(status_code=422, detail="Faltan params.comment_id o params.body")
        return admin_reply_comment(int(comment_id), AdminReplyBody(body=body_txt), db=db, _=None)

    if action == "inbox.sync":
        from app.api.routes.omnichannel_inbox import AdminSyncBody, admin_trigger_inbox_sync
        scope_val = str(params.get("scope") or "all")
        if scope_val not in ("all", "messenger", "instagram_dm", "comments"):
            scope_val = "all"
        return admin_trigger_inbox_sync(AdminSyncBody(scope=scope_val), db=db, _=None)

    # ── Catálogo & Canales ───────────────────────────────────────────────────
    if action == "product.update_stock_price":
        sku = str(params.get("sku") or "").strip()
        if not sku:
            raise HTTPException(status_code=422, detail="Falta params.sku")
        prod = db.execute(text("SELECT id, title, price FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}).fetchone()
        if not prod:
            raise HTTPException(status_code=404, detail=f"Producto no encontrado para SKU {sku}")
        pid = prod[0]
        updated_fields: dict = {}
        if params.get("price") is not None:
            new_price = int(float(params["price"]))
            if new_price <= 0:
                raise HTTPException(status_code=422, detail="price debe ser > 0")
            db.execute(text("UPDATE products SET price = :p WHERE id = :id"), {"p": new_price, "id": pid})
            updated_fields["price"] = new_price
        if params.get("stock") is not None:
            new_stock = max(0, int(params["stock"]))
            db.execute(
                text("UPDATE inventory SET quantity = :q WHERE product_id = :id"),
                {"q": new_stock, "id": pid},
            )
            updated_fields["stock"] = new_stock
        db.commit()
        return {"sku": sku, "title": prod[1], "updated": updated_fields}

    if action == "product.mark_sold":
        from app.api.routes.products import MarkSoldBody, mark_product_sold
        sku = str(params.get("sku") or "").strip()
        if not sku:
            raise HTTPException(status_code=422, detail="Falta params.sku")
        prod = db.execute(text("SELECT id FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}).fetchone()
        if not prod:
            raise HTTPException(status_code=404, detail=f"Producto no encontrado para SKU {sku}")
        return mark_product_sold(
            str(prod[0]),
            MarkSoldBody(
                rate_buyer=bool(params.get("rate_buyer", True)),
                buyer_name=params.get("buyer_name"),
                rating_stars=int(params.get("rating_stars") or 5),
            ),
            db=db,
            _=None,
        )

    if action == "channels.enqueue_publish":
        from app.api.routes.admin_channels import ChannelPublishBody, channels_publish
        skus = [str(s).strip() for s in (params.get("skus") or []) if str(s).strip()] or None
        chans = [str(c).strip() for c in (params.get("channels") or ["marketplace", "instagram", "facebook_page"]) if str(c).strip()]
        return channels_publish(
            ChannelPublishBody(
                skus=skus,
                channels=chans,
                batch_size=int(params.get("batch_size") or 6),
                only_if_published_in=params.get("only_if_published_in"),
            ),
            db=db,
            _=None,
        )

    if action == "channels.mark_sold":
        from app.api.routes.admin_channels import mark_skus_sold
        sku = str(params.get("sku") or "").strip()
        if not sku:
            raise HTTPException(status_code=422, detail="Falta params.sku")
        title = str(params.get("title") or "").strip()
        if not title:
            row = db.execute(text("SELECT title FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}).fetchone()
            title = str(row[0]) if row else sku
        return mark_skus_sold(
            db,
            [
                {
                    "sku": sku,
                    "title": title,
                    "rate_buyer": bool(params.get("rate_buyer", True)),
                    "buyer_name": params.get("buyer_name"),
                    "rating_stars": int(params.get("rating_stars") or 5),
                }
            ],
        )

    if action == "channels.sync_sold_from_fb":
        from app.api.routes.admin import _enqueue_bridge_command
        pc_online = _enqueue_bridge_command(db, "SYNC_SOLD_FROM_FB", {})
        db.commit()
        return {"ok": True, "pc_online": pc_online, "queued_command": "SYNC_SOLD_FROM_FB"}

    if action == "channels.sync_reviews_from_fb":
        from app.api.routes.store_reviews import admin_sync_facebook_reviews
        return admin_sync_facebook_reviews(db=db, _=None)

    # ── Envíos ───────────────────────────────────────────────────────────────
    if action == "bluex.quote":
        from app.api.routes.shipping_bluex import BlueXQuoteIn, bluex_quote
        dest_region = str(params.get("dest_region") or "").strip()
        dest_commune = str(params.get("dest_commune") or "").strip()
        if not dest_region or not dest_commune:
            raise HTTPException(status_code=422, detail="Faltan params.dest_region o params.dest_commune")
        return bluex_quote(
            BlueXQuoteIn(
                dest_region=dest_region,
                dest_commune=dest_commune,
                delivery_type=str(params.get("delivery_type") or "punto_blue"),
                service_type=str(params.get("service_type") or "estandar"),
                size_code=str(params.get("size_code") or "S"),
                weight_kg=float(params.get("weight_kg") or 0.8),
                length_cm=float(params.get("length_cm") or 25),
                width_cm=float(params.get("width_cm") or 20),
                height_cm=float(params.get("height_cm") or 8),
                coupon_code=params.get("coupon_code"),
            ),
            db=db,
        )

    if action == "bluex.prepare_draft":
        from app.api.routes.shipping_bluex import (
            BlueXShipmentCreate,
            _insert_shipment,
            bluex_prepare_shipment_draft,
        )
        sid = params.get("shipment_id")
        if not sid:
            dest_region = str(params.get("dest_region") or "").strip()
            dest_commune = str(params.get("dest_commune") or "").strip()
            if not dest_region or not dest_commune:
                raise HTTPException(status_code=422, detail="Indica params.shipment_id o bien dest_region + dest_commune")
            created = _insert_shipment(
                db,
                BlueXShipmentCreate(
                    dest_region=dest_region,
                    dest_commune=dest_commune,
                    delivery_type=str(params.get("delivery_type") or "punto_blue"),
                    service_type="estandar",
                    size_code=str(params.get("size_code") or "S"),
                    weight_kg=float(params.get("weight_kg") or 0.8),
                    recipient_name=params.get("recipient_name"),
                    recipient_phone=params.get("recipient_phone"),
                    recipient_email=params.get("recipient_email"),
                    dest_street=params.get("dest_street"),
                    dest_number=params.get("dest_number"),
                    pickup_point_name=params.get("pickup_point_name"),
                    coupon_code=params.get("coupon_code"),
                ),
                is_admin=True,
            )
            sid = created["shipment"]["id"]
        res = bluex_prepare_shipment_draft(int(sid), db=db, _=None)
        return {**res, "shipment_id": int(sid), "never_pay": True}

    if action == "starken.quote":
        from app.api.routes.shipping_starken import StarkenQuoteIn, starken_quote
        dest_region = str(params.get("dest_region") or "").strip()
        dest_commune = str(params.get("dest_commune") or "").strip()
        if not dest_region or not dest_commune:
            raise HTTPException(status_code=422, detail="Faltan params.dest_region o params.dest_commune")
        return starken_quote(
            StarkenQuoteIn(
                dest_region=dest_region,
                dest_commune=dest_commune,
                delivery_type=str(params.get("delivery_type") or "sucursal"),
                service_type=str(params.get("service_type") or "normal"),
                payment_mode=str(params.get("payment_mode") or "por_pagar"),
                size_code=str(params.get("size_code") or "S"),
                weight_kg=float(params.get("weight_kg") or 0.8),
                length_cm=float(params.get("length_cm") or 25),
                width_cm=float(params.get("width_cm") or 20),
                height_cm=float(params.get("height_cm") or 8),
            ),
            db=db,
        )

    if action == "express.quote":
        from app.api.routes.shipping_express import ExpressQuoteBody, express_quote
        dest_address = str(params.get("dest_address") or "").strip()
        if not dest_address:
            raise HTTPException(status_code=422, detail="Falta params.dest_address")
        return express_quote(
            ExpressQuoteBody(
                dest_address=dest_address,
                dest_commune=params.get("dest_commune"),
                weight_kg=float(params.get("weight_kg") or 0.8),
                vehicle_type="auto" if params.get("vehicle_type") == "auto" else "moto",
            ),
            db=db,
        )

    # ── Google Drive, Permuta, Buscalibre & Reseñas ──────────────────────────
    if action == "drive.sync_product":
        from app.api.routes.google_drive import sync_product_to_drive
        sku = str(params.get("sku") or "").strip()
        if not sku:
            raise HTTPException(status_code=422, detail="Falta params.sku")
        return sync_product_to_drive(db, sku)

    if action == "drive.move_sold":
        from app.api.routes.google_drive import move_product_to_sold_in_drive
        sku = str(params.get("sku") or "").strip()
        if not sku:
            raise HTTPException(status_code=422, detail="Falta params.sku")
        return move_product_to_sold_in_drive(db, sku)

    if action == "drive.backup_catalog":
        from app.api.routes.google_drive import backup_catalog_excel_to_drive
        return backup_catalog_excel_to_drive(db)

    if action == "permuta.add_item":
        from app.api.routes.whakoom_permuta import _whakoom_search_url, ensure_whakoom_tables
        ensure_whakoom_tables(db)
        title = str(params.get("title") or "").strip()
        if not title:
            raise HTTPException(status_code=422, detail="Falta params.title")
        cat = str(params.get("category") or "manga").strip()
        iid = db.execute(
            text(
                "INSERT INTO permuta_wishlist_items "
                "(title, category, author_or_brand, publisher_preference, volumes_wanted, whakoom_url, estimated_trade_value_clp, notes) "
                "VALUES (:t, :c, :a, :p, :v, :u, :val, :n) RETURNING id"
            ),
            {
                "t": title,
                "c": cat,
                "a": params.get("author_or_brand"),
                "p": params.get("publisher_preference"),
                "v": params.get("volumes_wanted"),
                "u": _whakoom_search_url(title),
                "val": params.get("estimated_trade_value_clp"),
                "n": params.get("notes"),
            },
        ).scalar()
        db.commit()
        return {"ok": True, "id": int(iid), "title": title}

    if action == "buscalibre.build_link":
        from app.api.routes.reference_pricing import build_buscalibre_search_url, ensure_buscalibre_affiliate_url, get_ref_pricing_config
        cfg = get_ref_pricing_config(db)
        aff = cfg.get("affiliate_id") or "eca8fc2a1ffd96a20372"
        raw_url = str(params.get("url") or "").strip()
        if raw_url:
            link = ensure_buscalibre_affiliate_url(raw_url, aff)
        else:
            title = str(params.get("title") or "").strip()
            if not title:
                raise HTTPException(status_code=422, detail="Falta params.title o params.url")
            link = build_buscalibre_search_url(
                title=title,
                volume_label=str(params.get("volume_label") or ""),
                publisher=params.get("publisher"),
                affiliate_id=aff,
            )
        return {"ok": True, "affiliate_id": aff, "url": link}

    if action == "reviews.list":
        from app.api.routes.store_reviews import _compute_summary, _serialize_review, ensure_store_reviews_table
        ensure_store_reviews_table(db)
        lim = max(1, min(int(params.get("limit") or 10), 50))
        rows = db.execute(
            text(
                "SELECT id, source, author_name, author_avatar_url, rating, review_date_label, "
                "review_date, highlights_json, comment, likes_count, verified_delivery, is_visible, created_at "
                "FROM store_reviews WHERE is_visible = true ORDER BY review_date DESC, id DESC LIMIT :lim"
            ),
            {"lim": lim},
        ).fetchall()
        return {"summary": _compute_summary(db), "items": [_serialize_review(r) for r in rows]}

    # ── Infraestructura & Auditoría ──────────────────────────────────────────
    if action == "infra.verify_all":
        from app.api.routes.infra_integrations import verify_all_infra
        return verify_all_infra(db=db, _=None)

    if action == "cloudflare.purge_cache":
        from app.api.routes.infra_integrations import cloudflare_purge_cache
        return cloudflare_purge_cache(db=db, _=None)

    if action == "log.note":
        return {"event": str(params.get("event") or "agent.note"), "note": str(params.get("note") or "")}

    if action == "datascience.insights":
        from app.api.routes.data_science import ds_overview
        return ds_overview(db=db, _=None)

    if action == "vision.audit_covers":
        from app.api.routes.vision_dl import vision_audit_covers
        lim = max(4, min(int(params.get("limit") or 12), 24))
        return vision_audit_covers(limit=lim, db=db, _=None)

    if action == "ollama.prompt":
        from app.api.routes.ollama_integration import call_ollama_chat
        prompt_text = str(params.get("prompt") or "").strip()
        if not prompt_text:
            raise HTTPException(status_code=400, detail="Falta parámetro 'prompt' para ollama.prompt.")
        try:
            return call_ollama_chat(
                db,
                prompt=prompt_text,
                system_instruction=str(params.get("system_instruction") or ""),
                model=str(params.get("model")).strip() if params.get("model") else None,
                response_mime_type="application/json" if params.get("response_json") else None,
                temperature=float(params.get("temperature", 0.3)),
                max_output_tokens=int(params.get("max_output_tokens", 1024)),
                title=str(params.get("title") or "n8n ollama.prompt"),
                source="n8n",
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc))

    raise HTTPException(
        status_code=400,
        detail=f"Acción no soportada: '{action}'. Usa: {', '.join(a['action'] for a in SUPPORTED_ACTIONS)}",
    )
