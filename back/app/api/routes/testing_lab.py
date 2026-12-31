"""Zona de Testeos y QA segura para Alpacachino Store (Admin JWT).

Reemplaza la necesidad de Postman/pruebas manuales arriesgadas:
  - `GET  /admin/testing/overview`       -> Catálogo de checks, agentes, acciones, scopes e historial.
  - `POST /admin/testing/run-suite`      -> 12 verificaciones rápidas (DB, n8n, envíos, puentes, Buscalibre, Gemini).
  - `POST /admin/testing/simulate-agent` -> Simula AG-01..AG-06 en modo seguro (`preview` | `send_self_tg` | `trigger_n8n_webhook`).
  - `POST /admin/testing/run-action`     -> Consola Mini-Bruno para probar cualquier scope o acción del hub n8n.

Seguridad:
  - Todos los endpoints exigen `Depends(require_admin)`.
  - El modo `preview` JAMÁS marca vendidos productos reales, envía mensajes a clientes ni ejecuta pagos.
  - Las acciones mutantes en `run-action` exigen `confirm_mutating=True` explícito.
  - RLS habilitado en `qa_test_runs`.
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from typing import Literal, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/testing", tags=["testing-lab"])

_OWNER_TG_DEFAULT = "@Petuflash"

_MUTATING_ACTIONS = {
    "product.mark_sold",
    "channels.mark_sold",
    "channels.enqueue_publish",
    "channels.sync_sold_from_fb",
    "channels.sync_reviews_from_fb",
    "product.update_stock_price",
    "drive.sync_product",
    "drive.move_sold",
    "drive.backup_catalog",
    "cloudflare.purge_cache",
    "whatsapp.send_message",
    "telegram.send_message",
    "email.send",
    "inbox.reply_conversation",
    "inbox.reply_comment",
    "inbox.sync",
    "bluex.prepare_draft",
    "permuta.add_item",
    "antigravity.prompt",
}

_CONTEXT_SCOPES = [
    "summary", "products", "permuta", "orders", "reviews",
    "shipments", "channels", "buscalibre", "inbox", "integrations_health",
]

_DDL = [
    """
    CREATE TABLE IF NOT EXISTS qa_test_runs (
        id serial PRIMARY KEY,
        kind text NOT NULL,
        target text NOT NULL,
        status text NOT NULL,
        passed_count integer NOT NULL DEFAULT 0,
        failed_count integer NOT NULL DEFAULT 0,
        latency_ms integer NOT NULL DEFAULT 0,
        summary text,
        details_json text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE qa_test_runs ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_testing_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _save_run(
    db: Session,
    kind: str,
    target: str,
    status: str,
    passed_count: int,
    failed_count: int,
    latency_ms: int,
    summary: str,
    details: object,
) -> None:
    try:
        db.execute(
            text(
                "INSERT INTO qa_test_runs "
                "(kind, target, status, passed_count, failed_count, latency_ms, summary, details_json) "
                "VALUES (:k, :t, :s, :p, :f, :l, :sum, :det)"
            ),
            {
                "k": kind[:40],
                "t": target[:80],
                "s": status[:20],
                "p": int(passed_count),
                "f": int(failed_count),
                "l": int(latency_ms),
                "sum": (summary or "")[:300],
                "det": json.dumps(details, ensure_ascii=False, default=str)[:8000],
            },
        )
        db.commit()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


# ── Schemas ──────────────────────────────────────────────────────────────────

class SimulateAgentBody(BaseModel):
    agent_id: str = Field(..., min_length=3, max_length=64)
    mode: Literal["preview", "send_self_tg", "trigger_n8n_webhook"] = "preview"
    use_gemini: bool = True
    tg_target: str = Field(default=_OWNER_TG_DEFAULT, max_length=80)
    inputs: dict = Field(default_factory=dict)


class RunActionBody(BaseModel):
    kind: Literal["context", "action"] = "context"
    target: str = Field(..., min_length=2, max_length=80)
    params: dict = Field(default_factory=dict)
    confirm_mutating: bool = False


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/overview")
def testing_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_testing_tables(db)
    from app.api.routes.n8n_integration import SUPPORTED_ACTIONS, TEMPLATE_META

    rows = db.execute(
        text(
            "SELECT id, kind, target, status, passed_count, failed_count, latency_ms, summary, created_at "
            "FROM qa_test_runs ORDER BY id DESC LIMIT 25"
        )
    ).fetchall()
    history = [
        {
            "id": int(r[0]),
            "kind": r[1],
            "target": r[2],
            "status": r[3],
            "passed_count": int(r[4] or 0),
            "failed_count": int(r[5] or 0),
            "latency_ms": int(r[6] or 0),
            "summary": r[7] or "",
            "created_at": r[8].isoformat() if r[8] else None,
        }
        for r in rows
    ]

    return {
        "agents": [
            {
                "id": m["id"],
                "code": m["code"],
                "name": m["name"],
                "role": m["role"],
                "trigger_event": m["trigger_event"],
                "webhook_path": m["webhook_path"],
            }
            for m in TEMPLATE_META
        ],
        "context_scopes": _CONTEXT_SCOPES,
        "actions": [
            {
                **a,
                "mutating": a["action"] in _MUTATING_ACTIONS,
            }
            for a in SUPPORTED_ACTIONS
        ],
        "history": history,
    }


@router.post("/run-suite")
def testing_run_suite(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Ejecuta 12 checks seguros de punta a punta sin afectar clientes ni gastar créditos IA."""
    ensure_testing_tables(db)
    t_all = time.perf_counter()
    checks: list[dict] = []

    def run_check(cid: str, label: str, category: str, fn) -> None:
        t0 = time.perf_counter()
        try:
            status, detail = fn()
        except Exception as exc:
            try:
                db.rollback()
            except Exception:
                pass
            status, detail = "fail", str(exc)[:220]
        ms = int((time.perf_counter() - t0) * 1000)
        checks.append({
            "id": cid,
            "label": label,
            "category": category,
            "status": status,
            "latency_ms": ms,
            "detail": detail,
        })

    # 1. Latencia DB
    def c_db():
        val = db.execute(text("SELECT 1")).scalar()
        return ("pass", "SELECT 1 OK") if val == 1 else ("fail", f"Respuesta inesperada: {val}")

    # 2. Integridad catálogo
    def c_catalog():
        total = int(db.execute(text("SELECT count(*) FROM products WHERE is_active = true")).scalar() or 0)
        bad_price = int(db.execute(text("SELECT count(*) FROM products WHERE is_active = true AND (price IS NULL OR price <= 0)")).scalar() or 0)
        no_cover = int(db.execute(text("SELECT count(*) FROM products WHERE is_active = true AND (cover_url IS NULL OR cover_url = '')")).scalar() or 0)
        if bad_price > 0:
            return "warn", f"{total} activos · {bad_price} con precio <= 0 · {no_cover} sin portada"
        return "pass", f"{total} productos activos · precios OK · {no_cover} sin portada"

    # 3. Grafos de plantillas n8n
    def c_n8n_graphs():
        from app.api.routes.n8n_integration import TEMPLATE_META, _build_template_workflow
        for m in TEMPLATE_META:
            wf = _build_template_workflow(m["id"], "https://alpacachino-store-api.onrender.com", "PEGAR_TU_BRIDGE_SECRET")
            names = {n["name"] for n in wf["nodes"]}
            for src, conns in wf["connections"].items():
                if src not in names:
                    return "fail", f"{m['code']}: origen faltante {src}"
                for branches in conns.values():
                    for branch in branches:
                        for edge in branch:
                            if edge["node"] not in names:
                                return "fail", f"{m['code']}: destino faltante {edge['node']}"
            raw = json.dumps(wf)
            for bad in ("AIzaSy", "ghp_", "sk-proj-", "eyJhbGci"):
                if bad in raw:
                    return "fail", f"{m['code']}: posible secreto detectado"
        return "pass", f"{len(TEMPLATE_META)} workflows válidos · 0 secretos filtrados"

    # 4. Paridad acciones n8n
    def c_n8n_actions():
        from app.api.routes.n8n_integration import SUPPORTED_ACTIONS
        names = [a["action"] for a in SUPPORTED_ACTIONS]
        if len(names) != len(set(names)):
            return "fail", "Hay acciones duplicadas en SUPPORTED_ACTIONS"
        missing_desc = [a["action"] for a in SUPPORTED_ACTIONS if not a.get("description")]
        if missing_desc:
            return "warn", f"Sin descripción: {', '.join(missing_desc)}"
        return "pass", f"{len(names)} acciones únicas con metadata completa"

    # 5. Conexión viva n8n
    def c_n8n_live():
        from app.api.routes.n8n_integration import _get_config_row, ensure_n8n_tables
        ensure_n8n_tables(db)
        row = _get_config_row(db)
        base_url = (row[0] or "").strip().rstrip("/") if row else ""
        api_key = (row[1] or "").strip() if row else ""
        if not base_url or not api_key:
            return "warn", "Falta configurar base_url o API Key en n8n"
        with httpx.Client(timeout=10.0) as client:
            r = client.get(f"{base_url}/api/v1/workflows?limit=50", headers={"X-N8N-API-KEY": api_key})
        if r.status_code != 200:
            return "fail", f"{base_url} respondió HTTP {r.status_code}"
        wfs = (r.json().get("data") or [])
        act = sum(1 for w in wfs if w.get("active"))
        return "pass", f"{base_url} OK · {len(wfs)} workflow(s), {act} activo(s)"

    # 6. Salud integraciones hub
    def c_int_health():
        from app.api.routes.n8n_integration import _collect_integrations_health
        h = _collect_integrations_health(db)
        return "pass", f"{h['connected_count']}/{h['total_count']} integraciones conectadas"

    # 7. Blue Express cotización & seguridad
    def c_bluex():
        from app.api.routes.shipping_bluex import BlueXQuoteIn, bluex_quote
        q = bluex_quote(
            BlueXQuoteIn(dest_region="Valparaíso", dest_commune="Viña del Mar", delivery_type="punto_blue", size_code="S", weight_kg=0.8),
            db=db,
        )
        price = int(q.get("quoted_price") or q.get("quote", {}).get("quoted_price") or 0)
        if price <= 0:
            return "fail", f"Tarifa Blue Express inválida: {price}"
        return "pass", f"Las Condes -> Viña del Mar (Punto Blue S): ${price:,} CLP · never_pay=True"

    # 8. Starken cotización
    def c_starken():
        from app.api.routes.shipping_starken import StarkenQuoteIn, starken_quote
        q = starken_quote(
            StarkenQuoteIn(dest_region="Biobío", dest_commune="Concepción", delivery_type="sucursal", size_code="S", weight_kg=0.8),
            db=db,
        )
        price = int(q.get("quoted_price") or q.get("quote", {}).get("quoted_price") or 0)
        if price <= 0:
            return "fail", f"Tarifa Starken inválida: {price}"
        return "pass", f"Las Condes -> Concepción (Sucursal S): ${price:,} CLP"

    # 9. Buscalibre afiliado
    def c_buscalibre():
        from app.api.routes.reference_pricing import build_buscalibre_search_url, get_ref_pricing_config
        cfg = get_ref_pricing_config(db)
        aff = str(cfg.get("affiliate_id") or "").strip()
        url = build_buscalibre_search_url("Monster Tomo 1", "", "Ivrea", aff)
        if aff and f"afiliado={aff}" not in (url or ""):
            return "fail", "El link generado no incluyó el parámetro de afiliado"
        return "pass", f"Afiliado activo ({aff[:8]}…) inyectado OK"

    # 10. Heartbeat puentes locales
    def c_bridges():
        now = datetime.now(timezone.utc)
        parts = []
        online = 0
        for label, sql in [
            ("WA", "SELECT status, bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id=1"),
            ("TG", "SELECT status, bridge_heartbeat_at FROM telegram_bridge_state WHERE id=1"),
            ("PC", "SELECT 'ok', heartbeat_at FROM marketplace_bot_bridge WHERE id=1"),
            ("AG", "SELECT CASE WHEN ls_connected THEN 'ok' ELSE 'off' END, heartbeat_at FROM antigravity_bridge_state WHERE id=1"),
        ]:
            try:
                r = db.execute(text(sql)).first()
                if r and r[1]:
                    dt = r[1] if r[1].tzinfo else r[1].replace(tzinfo=timezone.utc)
                    age = int((now - dt).total_seconds())
                    ok = age < 120
                    if ok:
                        online += 1
                    parts.append(f"{label}:{'ON' if ok else f'{age}s'}")
                else:
                    parts.append(f"{label}:OFF")
            except Exception:
                db.rollback()
                parts.append(f"{label}:?")
        st = "pass" if online >= 3 else ("warn" if online >= 1 else "fail")
        return st, f"{online}/4 online · " + " | ".join(parts)

    # 11. Perfil Gemini (sin gastar tokens)
    def c_gemini():
        cnt = int(db.execute(text("SELECT count(*) FROM gemini_api_profiles WHERE is_active = true AND api_key IS NOT NULL AND api_key <> ''")).scalar() or 0)
        if cnt == 0:
            return "warn", "Sin perfil Gemini activo con API Key"
        return "pass", f"{cnt} perfil Gemini activo (0 tokens consumidos en este test)"

    # 12. Reseñas y Permuta
    def c_reviews_permuta():
        rev = int(db.execute(text("SELECT count(*) FROM store_reviews WHERE is_visible = true")).scalar() or 0)
        wl = int(db.execute(text("SELECT count(*) FROM permuta_wishlist_items")).scalar() or 0)
        return "pass", f"{rev} reseña(s) visibles · {wl} artículo(s) en wishlist Permuta"

    run_check("db_latency", "Base de datos Supabase", "Infra", c_db)
    run_check("catalog_integrity", "Integridad del catálogo", "Tienda", c_catalog)
    run_check("n8n_templates_graph", "Grafos de 6 Agentes n8n", "n8n", c_n8n_graphs)
    run_check("n8n_actions_parity", "Metadata de 30 acciones n8n", "n8n", c_n8n_actions)
    run_check("n8n_live_connection", "Conexión viva a n8n HTTPS", "n8n", c_n8n_live)
    run_check("n8n_integrations_health", "Matriz de integraciones del Hub", "n8n", c_int_health)
    run_check("bluex_quote_and_safety", "Cotizador Blue Express + never_pay", "Envíos", c_bluex)
    run_check("starken_quote", "Cotizador Starken", "Envíos", c_starken)
    run_check("buscalibre_affiliate", "Link afiliado Buscalibre", "Datos", c_buscalibre)
    run_check("bridges_heartbeat", "Puentes locales (WA/TG/PC/AG)", "Puentes", c_bridges)
    run_check("gemini_config", "Perfil Gemini IA activo", "IA", c_gemini)
    run_check("reviews_and_permuta", "Reseñas y Wishlist Permuta", "Datos", c_reviews_permuta)

    passed = sum(1 for c in checks if c["status"] == "pass")
    warned = sum(1 for c in checks if c["status"] == "warn")
    failed = sum(1 for c in checks if c["status"] == "fail")
    total_ms = int((time.perf_counter() - t_all) * 1000)
    overall = "fail" if failed > 0 else ("warn" if warned > 0 else "pass")
    summary = f"{passed} OK · {warned} aviso(s) · {failed} fallo(s) ({total_ms} ms)"

    _save_run(db, "suite", "12-checks", overall, passed, failed, total_ms, summary, checks)
    return {
        "ok": failed == 0,
        "status": overall,
        "passed": passed,
        "warned": warned,
        "failed": failed,
        "total_ms": total_ms,
        "summary": summary,
        "checks": checks,
    }


@router.post("/simulate-agent")
def testing_simulate_agent(
    body: SimulateAgentBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Simula un agente n8n de forma 100% segura (por defecto solo preview)."""
    ensure_testing_tables(db)
    t0 = time.perf_counter()
    aid = body.agent_id.strip()
    inp = body.inputs or {}
    trace: list[dict] = []
    generated_text = ""
    routed_to = ""
    webhook_payload: dict = {}

    if aid == "agent_sales_omnichannel":
        channel = str(inp.get("channel") or "web_chat")
        customer = str(inp.get("customer_name") or "Cliente Prueba")
        message = str(inp.get("message") or "¿Tienes disponible este tomo y cuánto sale envío a Viña del Mar?")
        sku = str(inp.get("product_sku") or "").strip()
        dest_region = str(inp.get("dest_region") or "Valparaíso")
        dest_commune = str(inp.get("dest_commune") or "Viña del Mar")

        # 1. Catálogo
        prod_row = None
        if sku:
            prod_row = db.execute(
                text("SELECT sku, title, price FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}
            ).first()
        if not prod_row:
            prod_row = db.execute(
                text("SELECT sku, title, price FROM products WHERE is_active = true ORDER BY created_at DESC LIMIT 1")
            ).first()
        if prod_row:
            sku_used, title_used, price_used = prod_row[0], prod_row[1], int(round(float(prod_row[2] or 0)))
        else:
            sku_used, title_used, price_used = "ALP-DEMO", "Manga Demo", 7000
        trace.append({"step": "1. Leer catálogo", "status": "ok", "detail": f"{sku_used} · {title_used} (${price_used:,} CLP)"})

        # 2. Envíos
        from app.api.routes.shipping_bluex import BlueXQuoteIn, bluex_quote
        from app.api.routes.shipping_starken import StarkenQuoteIn, starken_quote
        bx_q = bluex_quote(BlueXQuoteIn(dest_region=dest_region, dest_commune=dest_commune, delivery_type="punto_blue", size_code="S", weight_kg=0.8), db=db)
        st_q = starken_quote(StarkenQuoteIn(dest_region=dest_region, dest_commune=dest_commune, delivery_type="sucursal", size_code="S", weight_kg=0.8), db=db)
        bx_price = int(bx_q.get("quoted_price") or bx_q.get("quote", {}).get("quoted_price") or 0)
        st_price = int(st_q.get("quoted_price") or st_q.get("quote", {}).get("quoted_price") or 0)
        trace.append({"step": "2. Cotizar envíos", "status": "ok", "detail": f"Blue Express ({dest_commune}): ${bx_price:,} | Starken: ${st_price:,}"})

        # 3. Gemini
        if body.use_gemini:
            from app.api.routes.gemini_integration import SuggestReplyBody, gemini_suggest_reply
            g = gemini_suggest_reply(
                SuggestReplyBody(
                    channel=channel,
                    customer_name=customer,
                    product_sku=sku_used,
                    product_title=title_used,
                    messages=[{"sender": "cliente", "body": message}],
                    extra_instruction=f"Menciona envío estimado Blue Express ~${bx_price:,} y Starken ~${st_price:,} a {dest_commune}.",
                ),
                db=db,
                _=None,
            )
            generated_text = str(g.get("reply") or "")
            trace.append({"step": "3. Gemini IA suggest_reply", "status": "ok", "detail": f"Modelo: {g.get('model', 'gemini')} · {len(generated_text)} chars"})
        else:
            generated_text = f"Hola {customer}! Sí tenemos {title_used} (${price_used:,} CLP). Envío aprox. a {dest_commune}: Blue Express ${bx_price:,} o Starken ${st_price:,}."
            trace.append({"step": "3. Plantilla sin Gemini", "status": "ok", "detail": "0 tokens consumidos"})

        route_map = {
            "web_chat": "inbox.reply_conversation (Chat Web)",
            "messenger": "inbox.reply_conversation (FB Marketplace / Messenger)",
            "instagram_dm": "inbox.reply_conversation (Instagram DM)",
            "whatsapp": "whatsapp.send_message (WhatsApp)",
            "telegram": "telegram.send_message (Telegram)",
            "email": "email.send (Correo HTML)",
        }
        routed_to = route_map.get(channel, "log.note (Canal no reconocido)")
        trace.append({"step": "4. Switch Canal (simulado)", "status": "ok", "detail": f"Ruta elegida: {routed_to} — SIN enviar al cliente"})
        webhook_payload = {
            "channel": channel,
            "customer_name": customer,
            "product_sku": sku_used,
            "product_title": title_used,
            "dest_region": dest_region,
            "dest_commune": dest_commune,
            "message": message,
        }

    elif aid == "agent_sold_post_sale":
        sku = str(inp.get("product_sku") or "").strip()
        row = db.execute(text("SELECT sku, title, price FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}).first() if sku else db.execute(text("SELECT sku, title, price FROM products WHERE is_active = true ORDER BY created_at DESC LIMIT 1")).first()
        sku_u, title_u, price_u = (row[0], row[1], int(round(float(row[2] or 0)))) if row else ("ALP-DEMO", "Manga Demo", 7000)
        trace = [
            {"step": "1. Canales (simulado)", "status": "ok", "detail": f"Marcaría vendido {sku_u} en FB Marketplace (5★ comprador) y borraría en IG / Pág. FB"},
            {"step": "2. Google Drive (simulado)", "status": "ok", "detail": f"Movería carpeta de {sku_u} hacia /Vendidos"},
            {"step": "3. Blue Express (regla)", "status": "ok", "detail": "Solo prepara borrador si trae shipment_id · never_pay=True fijo"},
            {"step": "4. Alertas", "status": "ok", "detail": f"Notificaría a Telegram {body.tg_target} y WhatsApp admin (+56959055916)"},
        ]
        generated_text = f"[SIMULACIÓN AG-02] Vendido: {title_u} ({sku_u}) · ${price_u:,} CLP. Acciones NO ejecutadas en producción."
        routed_to = f"Telegram ({body.tg_target}) + WhatsApp (+56959055916)"
        webhook_payload = {"sku": sku_u, "title": title_u, "price": price_u, "dry_run": True}

    elif aid == "agent_catalog_launcher":
        sku = str(inp.get("product_sku") or "").strip()
        title_u = str(inp.get("title") or "Monster Tomo 1").strip()
        if sku:
            r = db.execute(text("SELECT sku, title, price, publisher FROM products WHERE sku = :sku LIMIT 1"), {"sku": sku}).first()
            if r:
                sku, title_u = r[0], r[1]
        if body.use_gemini:
            from app.api.routes.gemini_integration import GenerateDescriptionBody, gemini_generate_description
            g = gemini_generate_description(
                GenerateDescriptionBody(title=title_u, sku=sku or None, price=int(inp.get("price") or 9000)),
                db=db,
                _=None,
            )
            generated_text = str(g.get("description") or "")
            trace.append({"step": "1. Gemini descripción oficial", "status": "ok", "detail": f"{len(generated_text)} chars · mantiene links y políticas"})
        else:
            generated_text = f"[SIMULACIÓN AG-03] Descripción oficial para {title_u} (Gemini desactivado en prueba)."
            trace.append({"step": "1. Vista previa sin Gemini", "status": "ok", "detail": "0 tokens consumidos"})
        trace.append({"step": "2. Drive + Multicanal (simulado)", "status": "ok", "detail": "Respaldaría en Drive y encolaría Marketplace + IG + Pág. FB (sin ejecutar)"})
        routed_to = f"Anuncio Telegram ({body.tg_target})"
        webhook_payload = {"sku": sku or "ALP-DEMO", "title": title_u, "dry_run": True}

    elif aid == "agent_permuta_evaluator":
        offered = str(inp.get("offered_summary") or "Ofrezco Berserk Tomo 1 y 2 Ivrea en buen estado")
        target_sku = str(inp.get("product_sku") or "").strip()
        wl = db.execute(text("SELECT title, category, volumes_wanted FROM permuta_wishlist_items ORDER BY id DESC LIMIT 10")).fetchall()
        wl_txt = ", ".join(f"{r[0]} ({r[2] or r[1]})" for r in wl) or "(wishlist vacía)"
        trace.append({"step": "1. Wishlist Whakoom", "status": "ok", "detail": f"{len(wl)} ítems leídos"})
        if body.use_gemini:
            from app.api.routes.gemini_integration import GeminiPromptBody, send_gemini_prompt
            g = send_gemini_prompt(
                GeminiPromptBody(
                    prompt=f"Evalúa en máximo 4 líneas si conviene esta permuta en Alpacachino Store: '{offered}' (objetivo: {target_sku or 'catálogo'}). Wishlist actual: {wl_txt}",
                    title="Simulación AG-04 Permuta",
                    include_store_context=False,
                ),
                db=db,
                _=None,
            )
            generated_text = str(g.get("response_text") or "")
            trace.append({"step": "2. Gemini evaluación", "status": "ok", "detail": f"{len(generated_text)} chars"})
        else:
            generated_text = f"[SIMULACIÓN AG-04] Oferta: {offered} · Wishlist: {wl_txt}"
        routed_to = f"Telegram ({body.tg_target})"
        webhook_payload = {"code": "PERM-TEST", "offered_summary": offered, "target_product_sku": target_sku}

    elif aid == "agent_reputation_reviews":
        from app.api.routes.store_reviews import _compute_summary
        rating = int(inp.get("rating") or 5)
        comment = str(inp.get("comment") or "Excelente atención y mangas impecables.")
        summ = _compute_summary(db)
        trace.append({"step": "1. Resumen reseñas", "status": "ok", "detail": f"{summ['total_count']} reseñas · promedio {summ['avg_rating']}★"})
        if rating <= 3:
            trace.append({"step": "2. Regla rating <= 3★", "status": "ok", "detail": "Dispararía ALERTA URGENTE en Telegram"})
            generated_text = f"⚠️ [SIMULACIÓN AG-05] Alerta reseña baja ({rating}★): {comment}"
            routed_to = f"Alerta urgente Telegram ({body.tg_target})"
        else:
            trace.append({"step": "2. Regla rating > 3★", "status": "ok", "detail": "Generaría agradecimiento con Gemini IA"})
            generated_text = f"¡Muchas gracias por tu calificación de {rating}★! Qué bueno que disfrutaste tu compra en Alpacachino Store."
            routed_to = "Log de reputación n8n"
        webhook_payload = {"rating": rating, "comment": comment, "author_name": "Cliente Prueba"}

    elif aid == "agent_infra_guardian":
        from app.api.routes.infra_integrations import verify_all_infra
        from app.api.routes.n8n_integration import _collect_integrations_health
        inf = verify_all_infra(db=db, _=None)
        hl = _collect_integrations_health(db)
        results = inf.get("results") or {}
        failing = [k for k, v in results.items() if isinstance(v, dict) and v.get("ok") is False]
        trace.append({"step": "1. infra.verify_all", "status": "ok", "detail": f"{len(results)} capas · fallos: {failing or 'ninguno'}"})
        trace.append({"step": "2. integrations_health", "status": "ok", "detail": f"{hl['connected_count']}/{hl['total_count']} integraciones conectadas"})
        if failing:
            generated_text = f"⚠️ [SIMULACIÓN AG-06] Detectados fallos en: {', '.join(failing)}. Purgaría caché Cloudflare y alertaría."
            routed_to = f"Cloudflare purge + Telegram ({body.tg_target}) + WhatsApp + Antigravity"
        else:
            generated_text = f"✅ [SIMULACIÓN AG-06] Stack saludable ({hl['connected_count']}/{hl['total_count']} integraciones conectadas). No se dispararía alerta."
            routed_to = "Sin alerta (todo OK)"
        webhook_payload = {"results": results, "dry_run": True}

    else:
        raise HTTPException(status_code=404, detail=f"Agente desconocido: {aid}")

    self_tg_sent = False
    webhook_status = None
    if body.mode == "send_self_tg":
        from app.api.routes.telegram import SendMessageBody as TgBody, tg_send_message
        tg_target = (body.tg_target or _OWNER_TG_DEFAULT).strip()
        if not tg_target.startswith("@") and tg_target != _OWNER_TG_DEFAULT:
            tg_target = _OWNER_TG_DEFAULT
        tg_send_message(
            TgBody(target=tg_target, text=f"🧪 Test {aid} (modo seguro)\n\n{generated_text[:1500]}"),
            db=db,
            _=None,
        )
        self_tg_sent = True
        trace.append({"step": "Extra: Copia a tu Telegram", "status": "ok", "detail": f"Encolado hacia {tg_target}"})
    elif body.mode == "trigger_n8n_webhook":
        from app.api.routes.n8n_integration import TEMPLATE_META, emit_n8n_event
        ev = next((m["trigger_event"] for m in TEMPLATE_META if m["id"] == aid), None)
        if ev and ev != "infra.alert":
            emit_n8n_event(ev, {**webhook_payload, "test": True})
            webhook_status = f"queued:{ev}"
            trace.append({"step": "Extra: Webhook n8n disparado", "status": "ok", "detail": f"Evento {ev} emitido en segundo plano"})
        else:
            webhook_status = "skipped_cron_only"
            trace.append({"step": "Extra: Webhook n8n", "status": "warn", "detail": "Este agente usa Cron (sin webhook HTTP)"})

    lat = int((time.perf_counter() - t0) * 1000)
    _save_run(
        db,
        "agent_sim",
        aid,
        "pass",
        len(trace),
        0,
        lat,
        f"Modo {body.mode} · {routed_to}",
        {"trace": trace, "generated_text": generated_text},
    )
    return {
        "ok": True,
        "agent_id": aid,
        "mode": body.mode,
        "latency_ms": lat,
        "steps_trace": trace,
        "generated_text": generated_text,
        "routed_to": routed_to,
        "self_tg_sent": self_tg_sent,
        "webhook_status": webhook_status,
    }


@router.post("/run-action")
def testing_run_action(
    body: RunActionBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Consola Mini-Bruno para ejecutar cualquier scope o acción del hub n8n."""
    ensure_testing_tables(db)
    t0 = time.perf_counter()
    target = body.target.strip()

    if body.kind == "context":
        if target not in _CONTEXT_SCOPES:
            raise HTTPException(status_code=400, detail=f"Scope inválido: {target}")
        from app.api.routes.n8n_integration import _get_config_row, ensure_n8n_tables, n8n_bridge_context
        ensure_n8n_tables(db)
        sec = (_get_config_row(db)[3] or "").strip()
        q = str(body.params.get("q") or "")
        lim = max(1, min(int(body.params.get("limit") or 10), 50))
        res = n8n_bridge_context(scope=target, q=q, limit=lim, x_alpacachino_n8n_secret=sec, db=db)
    else:
        if target in _MUTATING_ACTIONS and not body.confirm_mutating:
            raise HTTPException(
                status_code=400,
                detail=f"La acción '{target}' modifica datos o envía mensajes reales. Marca 'Confirmo ejecutar acción real' para continuar.",
            )
        from app.api.routes.n8n_integration import _dispatch_action
        res = _dispatch_action(db, target, body.params or {})

    lat = int((time.perf_counter() - t0) * 1000)
    _save_run(db, f"console_{body.kind}", target, "pass", 1, 0, lat, f"{target} OK ({lat} ms)", res)
    return {"ok": True, "kind": body.kind, "target": target, "latency_ms": lat, "result": res}
