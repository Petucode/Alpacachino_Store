"""Integración bidireccional con n8n (Orquestador de Agentes y Webhooks).

Conecta Alpacachino Store con cualquier instancia de n8n (Cloud o Self-Hosted)
para crear agentes IA y encadenar las demás integraciones entre sí:
  - n8n -> Tienda (Bridge seguro con header `X-Alpacachino-N8N-Secret`):
      `GET  /api/n8n/context` (catálogo, permuta, pedidos, resumen)
      `POST /api/n8n/actions` (`gemini.prompt`, `antigravity.prompt`,
                               `whatsapp.send_message`, `telegram.send_message`,
                               `infra.verify_all`, `product.update_stock_price`,
                               `log.note`)
  - Tienda -> n8n (Admin JWT):
      Configuración, prueba API, listar/activar workflows, enviar 4 plantillas
      listas en 1 clic, gestionar rutas de eventos (webhooks salientes) y logs.

Seguridad:
  - Todos los endpoints `/admin/integrations/n8n/*` requieren `Depends(require_admin)`.
  - `/n8n/context` y `/n8n/actions` fallan cerrados sin `X-Alpacachino-N8N-Secret`
    válido verificado con `hmac.compare_digest`.
  - Validación anti-SSRF en URLs salientes.
  - RLS habilitado en las 3 tablas.
"""

from __future__ import annotations

import hmac
import ipaddress
import json
import secrets
import time
from typing import Optional
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db

router = APIRouter(tags=["n8n"])

_ADMIN_PREFIX = "/admin/integrations/n8n"

SUPPORTED_EVENTS = [
    {"id": "order.created", "label": "Nuevo pedido creado"},
    {"id": "product.sold", "label": "Producto marcado vendido"},
    {"id": "product.created", "label": "Nuevo producto publicado"},
    {"id": "inbox.message_received", "label": "Mensaje recibido (Inbox / RRSS)"},
    {"id": "permuta.offer_created", "label": "Nueva oferta de permuta"},
    {"id": "low_stock.alert", "label": "Alerta de stock bajo"},
    {"id": "infra.alert", "label": "Alerta de infraestructura"},
    {"id": "custom.manual", "label": "Disparo manual / personalizado"},
]

SUPPORTED_ACTIONS = [
    {
        "action": "gemini.prompt",
        "description": "Envía un prompt usando tu Gemini API Key configurada (con tracking de créditos/tokens).",
        "example": {"action": "gemini.prompt", "params": {"prompt": "Redacta un copy corto para Dragon Ball Super Tomo 9", "include_store_context": True}},
    },
    {
        "action": "antigravity.prompt",
        "description": "Encola un trabajo remoto en el puente local de Antigravity.",
        "example": {"action": "antigravity.prompt", "params": {"title": "Tarea desde n8n", "prompt": "Revisa el último error en logs", "model": "flash"}},
    },
    {
        "action": "whatsapp.send_message",
        "description": "Envía un mensaje por el puente local de WhatsApp Multi-Dispositivo.",
        "example": {"action": "whatsapp.send_message", "params": {"jid_or_phone": "+56912345678", "text": "Hola! Te confirmamos tu pedido."}},
    },
    {
        "action": "telegram.send_message",
        "description": "Envía un mensaje o alerta por el puente local de Telegram.",
        "example": {"action": "telegram.send_message", "params": {"target": "@alpacachino_canal", "text": "Nuevo tomo disponible!"}},
    },
    {
        "action": "infra.verify_all",
        "description": "Verifica en vivo FastAPI, Render, Vercel y Cloudflare.",
        "example": {"action": "infra.verify_all", "params": {}},
    },
    {
        "action": "product.update_stock_price",
        "description": "Actualiza precio y/o stock disponible de un producto por SKU.",
        "example": {"action": "product.update_stock_price", "params": {"sku": "ALP-0243", "price": 7000, "stock": 1}},
    },
    {
        "action": "log.note",
        "description": "Registra una nota de auditoría de un agente en el historial de n8n.",
        "example": {"action": "log.note", "params": {"event": "agent.decision", "note": "Se respondió consulta de permuta"}},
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
    # Asegurar fila id=1 con bridge_secret aleatorio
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
            return json.dumps(obj, ensure_ascii=False)[:600]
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


# ── Plantillas listas para n8n ───────────────────────────────────────────────

TEMPLATE_META = [
    {
        "id": "agent_sales_permuta",
        "name": "🤖 Agente Ventas y Permuta (Gemini + Catálogo + WhatsApp)",
        "description": "Recibe una consulta por webhook, lee tu catálogo real, redacta respuesta con Gemini IA y la envía por WhatsApp.",
        "integrations": ["n8n", "Catálogo", "Gemini IA", "WhatsApp"],
    },
    {
        "id": "omnichannel_product_launch",
        "name": "📢 Lanzamiento de Producto (Gemini Copy + Telegram)",
        "description": "Al recibir product.created, genera copy atractivo para RRSS con Gemini IA y lo envía a tu canal/chat de Telegram.",
        "integrations": ["n8n", "Gemini IA", "Telegram"],
    },
    {
        "id": "infra_monitor_24_7",
        "name": "🛡️ Monitor Stack 24/7 (FastAPI/Render/Vercel/Cloudflare → Alerta)",
        "description": "Cada 30 minutos verifica las 4 capas de infraestructura y avisa por Telegram si alguna falla.",
        "integrations": ["n8n", "Infra", "Telegram"],
    },
    {
        "id": "sold_sync_orchestrator",
        "name": "🏷️ Orquestador de Venta (Producto Vendido → Telegram + Log)",
        "description": "Cuando se dispara product.sold, notifica por Telegram y deja registro de auditoría en Alpacachino Store.",
        "integrations": ["n8n", "Telegram", "Logs"],
    },
]


def _build_template_workflow(template_id: str, api_base: str, secret_value: str) -> dict:
    ctx_url = f"{api_base}/api/n8n/context"
    act_url = f"{api_base}/api/n8n/actions"
    hdr = {"name": "X-Alpacachino-N8N-Secret", "value": secret_value}

    if template_id == "agent_sales_permuta":
        return {
            "name": "Alpacachino - Agente Ventas y Permuta (Gemini + WhatsApp)",
            "nodes": [
                {
                    "id": "wh1",
                    "name": "Webhook Consulta",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [220, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-ventas-agente", "responseMode": "onReceived"},
                },
                {
                    "id": "ctx1",
                    "name": "Leer Catalogo",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [460, 300],
                    "parameters": {
                        "method": "GET",
                        "url": f"{ctx_url}?scope=products&limit=15",
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                    },
                },
                {
                    "id": "gem1",
                    "name": "Gemini Redactar Respuesta",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [700, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'gemini.prompt', params: { prompt: 'Responde brevemente como vendedor de Alpacachino Store Chile a: ' + ($json.body?.message || 'Consulta de catalogo'), include_store_context: true } }) }}",
                    },
                },
                {
                    "id": "wa1",
                    "name": "Enviar WhatsApp",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [940, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'whatsapp.send_message', params: { jid_or_phone: $('Webhook Consulta').item.json.body?.phone || '+56900000000', text: $json.result?.response_text || 'Hola! En un momento te respondemos.' } }) }}",
                    },
                },
            ],
            "connections": {
                "Webhook Consulta": {"main": [[{"node": "Leer Catalogo", "type": "main", "index": 0}]]},
                "Leer Catalogo": {"main": [[{"node": "Gemini Redactar Respuesta", "type": "main", "index": 0}]]},
                "Gemini Redactar Respuesta": {"main": [[{"node": "Enviar WhatsApp", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if template_id == "omnichannel_product_launch":
        return {
            "name": "Alpacachino - Lanzamiento de Producto (Gemini + Telegram)",
            "nodes": [
                {
                    "id": "wh2",
                    "name": "Webhook Nuevo Producto",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [220, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-producto-nuevo", "responseMode": "onReceived"},
                },
                {
                    "id": "gem2",
                    "name": "Gemini Generar Copy",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [480, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'gemini.prompt', params: { prompt: 'Redacta un post corto para Instagram/Telegram promocionando: ' + ($json.body?.data?.title || 'Nuevo manga disponible') + ' a $' + ($json.body?.data?.price || 'consultar') + ' CLP.', include_store_context: false } }) }}",
                    },
                },
                {
                    "id": "tg2",
                    "name": "Publicar en Telegram",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [740, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_CHAT_O_CANAL', text: $json.result?.response_text || 'Nuevo producto!' } }) }}",
                    },
                },
            ],
            "connections": {
                "Webhook Nuevo Producto": {"main": [[{"node": "Gemini Generar Copy", "type": "main", "index": 0}]]},
                "Gemini Generar Copy": {"main": [[{"node": "Publicar en Telegram", "type": "main", "index": 0}]]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if template_id == "infra_monitor_24_7":
        return {
            "name": "Alpacachino - Monitor Stack 24/7",
            "nodes": [
                {
                    "id": "sch3",
                    "name": "Cada 30 minutos",
                    "type": "n8n-nodes-base.scheduleTrigger",
                    "typeVersion": 1.2,
                    "position": [220, 300],
                    "parameters": {"rule": {"interval": [{"field": "minutes", "minutesInterval": 30}]}},
                },
                {
                    "id": "chk3",
                    "name": "Verificar Stack Infra",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [460, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={\"action\":\"infra.verify_all\",\"params\":{}}",
                    },
                },
                {
                    "id": "if3",
                    "name": "Hay algun fallo?",
                    "type": "n8n-nodes-base.if",
                    "typeVersion": 2,
                    "position": [700, 300],
                    "parameters": {
                        "conditions": {
                            "options": {"caseSensitive": True, "typeValidation": "loose"},
                            "conditions": [
                                {
                                    "id": "c1",
                                    "leftValue": "={{ Object.values($json.result?.results || {}).some(r => r.ok === false) }}",
                                    "rightValue": True,
                                    "operator": {"type": "boolean", "operation": "true", "singleValue": True},
                                }
                            ],
                            "combinator": "and",
                        }
                    },
                },
                {
                    "id": "tg3",
                    "name": "Alerta Telegram",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [940, 240],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '⚠️ Alerta Alpacachino Stack: ' + JSON.stringify($json.result?.results || {}) } }) }}",
                    },
                },
            ],
            "connections": {
                "Cada 30 minutos": {"main": [[{"node": "Verificar Stack Infra", "type": "main", "index": 0}]]},
                "Verificar Stack Infra": {"main": [[{"node": "Hay algun fallo?", "type": "main", "index": 0}]]},
                "Hay algun fallo?": {"main": [[{"node": "Alerta Telegram", "type": "main", "index": 0}], []]},
            },
            "settings": {"executionOrder": "v1"},
        }

    if template_id == "sold_sync_orchestrator":
        return {
            "name": "Alpacachino - Orquestador Producto Vendido",
            "nodes": [
                {
                    "id": "wh4",
                    "name": "Webhook Producto Vendido",
                    "type": "n8n-nodes-base.webhook",
                    "typeVersion": 2,
                    "position": [220, 300],
                    "parameters": {"httpMethod": "POST", "path": "alpacachino-producto-vendido", "responseMode": "onReceived"},
                },
                {
                    "id": "tg4",
                    "name": "Notificar Telegram",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [480, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'telegram.send_message', params: { target: 'REEMPLAZAR_TU_CHAT_ID', text: '🏷️ Vendido: ' + ($json.body?.data?.title || 'Producto') + ' (' + ($json.body?.data?.sku || '') + ')' } }) }}",
                    },
                },
                {
                    "id": "log4",
                    "name": "Registrar Log",
                    "type": "n8n-nodes-base.httpRequest",
                    "typeVersion": 4.2,
                    "position": [740, 300],
                    "parameters": {
                        "method": "POST",
                        "url": act_url,
                        "sendHeaders": True,
                        "headerParameters": {"parameters": [hdr]},
                        "sendBody": True,
                        "specifyBody": "json",
                        "jsonBody": "={{ JSON.stringify({ action: 'log.note', params: { event: 'product.sold.notified', note: 'Notificado a Telegram desde n8n' } }) }}",
                    },
                },
            ],
            "connections": {
                "Webhook Producto Vendido": {"main": [[{"node": "Notificar Telegram", "type": "main", "index": 0}]]},
                "Notificar Telegram": {"main": [[{"node": "Registrar Log", "type": "main", "index": 0}]]},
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
            "FROM n8n_execution_logs ORDER BY id DESC LIMIT 30"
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
        },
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
            w_resp = client.get(f"{base_url}/api/v1/workflows?limit=50", headers=headers)
            if w_resp.status_code == 200:
                for w in (w_resp.json().get("data") or []):
                    workflows.append(
                        {
                            "id": str(w.get("id")),
                            "name": w.get("name"),
                            "active": bool(w.get("active")),
                            "updatedAt": w.get("updatedAt"),
                            "nodes_count": len(w.get("nodes") or []),
                        }
                    )
            else:
                error_msg = f"n8n workflows HTTP {w_resp.status_code}: {_extract_error(w_resp)}"

            e_resp = client.get(f"{base_url}/api/v1/executions?limit=20", headers=headers)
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
    return {"ok": True, "workflow_id": created.get("id"), "name": created.get("name", wf["name"])}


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
    scope: str = Query("summary", pattern="^(summary|products|permuta|orders)$"),
    q: str = Query(""),
    limit: int = Query(20, ge=1, le=100),
    x_alpacachino_n8n_secret: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    _verify_bridge_secret(db, x_alpacachino_n8n_secret)
    t0 = time.perf_counter()

    if scope == "summary":
        active_products = int(db.execute(text("SELECT count(*) FROM products WHERE is_active = true")).scalar() or 0)
        orders_30d = int(
            db.execute(text("SELECT count(*) FROM orders WHERE created_at >= now() - interval '30 days'")).scalar() or 0
        )
        permuta_cnt = 0
        try:
            permuta_cnt = int(db.execute(text("SELECT count(*) FROM permuta_wishlist_items")).scalar() or 0)
        except Exception:
            pass
        result = {
            "scope": "summary",
            "active_products": active_products,
            "orders_last_30_days": orders_30d,
            "permuta_items": permuta_cnt,
        }
    elif scope == "products":
        sql = (
            "SELECT p.id, p.sku, p.title, p.price, COALESCE(i.quantity - i.reserved, 0) AS available "
            "FROM products p LEFT JOIN inventory i ON i.product_id = p.id "
            "WHERE p.is_active = true "
        )
        params: dict = {"lim": limit}
        if q.strip():
            sql += "AND (p.title ILIKE :q OR p.sku ILIKE :q) "
            params["q"] = f"%{q.strip()}%"
        sql += "ORDER BY p.created_at DESC LIMIT :lim"
        rows = db.execute(text(sql), params).fetchall()
        result = {
            "scope": "products",
            "items": [
                {"id": str(r[0]), "sku": r[1], "title": r[2], "price": float(r[3] or 0), "available": int(r[4] or 0)}
                for r in rows
            ],
        }
    elif scope == "permuta":
        try:
            rows = db.execute(
                text("SELECT id, title, category, notes FROM permuta_wishlist_items ORDER BY id DESC LIMIT :lim"),
                {"lim": limit},
            ).fetchall()
            result = {
                "scope": "permuta",
                "items": [{"id": int(r[0]), "title": r[1], "category": r[2], "notes": r[3]} for r in rows],
            }
        except Exception:
            result = {"scope": "permuta", "items": []}
    else:
        rows = db.execute(
            text("SELECT id, status, total, created_at FROM orders ORDER BY id DESC LIMIT :lim"),
            {"lim": limit},
        ).fetchall()
        result = {
            "scope": "orders",
            "items": [
                {
                    "id": int(r[0]),
                    "status": r[1],
                    "total": float(r[2] or 0),
                    "created_at": r[3].isoformat() if r[3] else None,
                }
                for r in rows
            ],
        }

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

    if action == "infra.verify_all":
        from app.api.routes.infra_integrations import verify_all_infra
        return verify_all_infra(db=db, _=None)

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

    if action == "log.note":
        return {"event": str(params.get("event") or "agent.note"), "note": str(params.get("note") or "")}

    raise HTTPException(
        status_code=400,
        detail=f"Acción no soportada: '{action}'. Usa: {', '.join(a['action'] for a in SUPPORTED_ACTIONS)}",
    )
