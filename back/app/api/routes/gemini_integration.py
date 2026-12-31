"""Integración con Google Gemini API (uso, cuota restante y consola multi-cuenta).

Permite conectar una o más API Keys de Google AI Studio (por ejemplo, cuentas
personales o de la tienda) para enviar prompts directamente a Gemini sin gastar
créditos de Antigravity, registrando en tiempo real tokens consumidos, costo USD
estimado y cuota/presupuesto restante por día y mes.

Seguridad:
  - Todos los endpoints requieren `Depends(require_admin)`.
  - La API Key real nunca se devuelve al frontend (solo enmascarada `****xxxx`).
  - Las tablas tienen RLS habilitado en Supabase.
"""

from __future__ import annotations

import base64
import io
import json
import queue
import re
import threading
import time
from datetime import datetime
from decimal import Decimal
from typing import Callable, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import SessionLocal, get_db

router = APIRouter(prefix="/admin/integrations/gemini", tags=["gemini"])

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"

# Catálogo actual de modelos no deprecados (verificado en vivo contra Google AI Studio).
MODEL_CATALOG: list[dict] = [
    {
        "id": "gemini-3.1-flash-lite",
        "label": "Gemini 3.1 Flash-Lite (Recomendado · Rápido y estable)",
        "tier": "free_and_paid",
        "speed": "Más rápido",
        "input_usd_per_1m": 0.25,
        "output_usd_per_1m": 1.50,
        "default_rpd_free": 1000,
        "note": "El más estable en plan gratuito para Visión multi-foto (23 tomos en ~4s), fichas y descripciones.",
    },
    {
        "id": "gemini-3.5-flash-lite",
        "label": "Gemini 3.5 Flash-Lite (Ultra rápido · Respaldo)",
        "tier": "free_and_paid",
        "speed": "Más rápido",
        "input_usd_per_1m": 0.30,
        "output_usd_per_1m": 2.50,
        "default_rpd_free": 1000,
        "note": "Muy económico y rápido; se usa automáticamente si 3.1 tiene alta demanda.",
    },
    {
        "id": "gemini-4-hydrogen",
        "label": "Gemini 4 Hydrogen (Mayor razonamiento)",
        "tier": "free_and_paid",
        "speed": "Moderado",
        "input_usd_per_1m": 1.50,
        "output_usd_per_1m": 7.50,
        "default_rpd_free": 250,
        "note": "Equilibrado para análisis complejos (puede presentar picos 503 temporales).",
    },
    {
        "id": "gemini-3.8-flash",
        "label": "Gemini 3.8 Flash (Agentes y código)",
        "tier": "free_and_paid",
        "speed": "Rápido",
        "input_usd_per_1m": 0.75,
        "output_usd_per_1m": 3.75,
        "default_rpd_free": 250,
        "note": "Excelente en razonamiento técnico y flujos largos.",
    },
    {
        "id": "gemini-4-neon",
        "label": "Gemini 4 Neon (Pro / Pago)",
        "tier": "paid_only",
        "speed": "Moderado",
        "input_usd_per_1m": 3.00,
        "output_usd_per_1m": 15.00,
        "default_rpd_free": 0,
        "note": "Razonamiento profundo (requiere API de pago).",
    },
    {
        "id": "gemini-4-carbon",
        "label": "Gemini 4 Carbon (Máxima profundidad)",
        "tier": "paid_only",
        "speed": "Profundo",
        "input_usd_per_1m": 4.00,
        "output_usd_per_1m": 20.00,
        "default_rpd_free": 0,
        "note": "Verificación profunda y análisis extenso (requiere API de pago).",
    },
]

_MODEL_PRICE_MAP: dict[str, tuple[float, float]] = {
    m["id"]: (float(m["input_usd_per_1m"]), float(m["output_usd_per_1m"]))
    for m in MODEL_CATALOG
}

_LINKS = {
    "api_keys": "https://aistudio.google.com/apikey",
    "usage_dashboard": "https://aistudio.google.com/usage",
    "pricing": "https://ai.google.dev/gemini-api/docs/pricing",
}

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS gemini_api_profiles (
        id serial PRIMARY KEY,
        label text NOT NULL DEFAULT 'Cuenta Principal Gemini',
        api_key text,
        tier text NOT NULL DEFAULT 'free',
        default_model text NOT NULL DEFAULT 'gemini-4-hydrogen',
        system_instruction text,
        daily_request_limit integer NOT NULL DEFAULT 250,
        daily_token_limit integer NOT NULL DEFAULT 1000000,
        monthly_budget_usd numeric(10,4) NOT NULL DEFAULT 5.0000,
        external_used_usd numeric(10,4) NOT NULL DEFAULT 0.0000,
        is_active boolean NOT NULL DEFAULT false,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        available_models_json text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO gemini_api_profiles (
        label, tier, default_model, daily_request_limit, daily_token_limit,
        monthly_budget_usd, is_active, is_connected
    )
    SELECT 'Cuenta Principal Gemini', 'free', 'gemini-4-hydrogen', 250, 1000000, 5.0000, true, false
    WHERE NOT EXISTS (SELECT 1 FROM gemini_api_profiles)
    """,
    """
    CREATE TABLE IF NOT EXISTS gemini_usage_logs (
        id serial PRIMARY KEY,
        profile_id integer NOT NULL DEFAULT 1,
        model text NOT NULL,
        title text,
        prompt_preview text,
        response_text text,
        prompt_tokens integer NOT NULL DEFAULT 0,
        output_tokens integer NOT NULL DEFAULT 0,
        thought_tokens integer NOT NULL DEFAULT 0,
        total_tokens integer NOT NULL DEFAULT 0,
        estimated_cost_usd numeric(12,6) NOT NULL DEFAULT 0,
        latency_ms integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'ok',
        error_message text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE gemini_api_profiles ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE gemini_usage_logs ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_gemini_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _mask_key(key: str | None) -> str | None:
    if not key:
        return None
    s = key.strip()
    if not s:
        return None
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _safe_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        v = json.loads(raw)
        if isinstance(v, list):
            return [str(x) for x in v if x]
        return []
    except Exception:
        return []


def _to_float(val: object, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, Decimal):
        return float(val)
    try:
        return float(str(val))
    except Exception:
        return default


def _estimate_cost_usd(
    model: str,
    prompt_tokens: int,
    output_tokens: int,
    thought_tokens: int,
    tier: str,
) -> float:
    if tier == "free":
        return 0.0
    in_price, out_price = _MODEL_PRICE_MAP.get(model, (1.50, 7.50))
    cost = (prompt_tokens / 1_000_000.0) * in_price + (
        (output_tokens + thought_tokens) / 1_000_000.0
    ) * out_price
    return round(cost, 6)


def _estimate_paid_equivalent_usd(
    model: str,
    prompt_tokens: int,
    output_tokens: int,
    thought_tokens: int,
) -> float:
    in_price, out_price = _MODEL_PRICE_MAP.get(model, (1.50, 7.50))
    cost = (prompt_tokens / 1_000_000.0) * in_price + (
        (output_tokens + thought_tokens) / 1_000_000.0
    ) * out_price
    return round(cost, 6)


def _build_store_context(db: Session) -> str:
    parts: list[str] = [
        "Contexto en vivo de Alpacachino Store (tienda chilena de mangas, cómics y coleccionables):"
    ]
    try:
        total_active = db.execute(
            text("SELECT count(*) FROM products WHERE is_active = true")
        ).scalar() or 0
        parts.append(f"- Productos activos en web: {int(total_active)}")
    except Exception:
        pass

    try:
        low_stock = db.execute(
            text(
                "SELECT count(*) FROM inventory i "
                "JOIN products p ON p.id = i.product_id "
                "WHERE p.is_active = true AND (i.quantity - i.reserved) <= 1"
            )
        ).scalar() or 0
        parts.append(f"- Productos con stock bajo (<=1): {int(low_stock)}")
    except Exception:
        pass

    try:
        rows = db.execute(
            text(
                "SELECT title, price, sku FROM products "
                "WHERE is_active = true ORDER BY created_at DESC LIMIT 10"
            )
        ).fetchall()
        if rows:
            sample = "; ".join(
                f"{r[0]} (${int(_to_float(r[1])):,} CLP, {r[2]})".replace(",", ".")
                for r in rows
            )
            parts.append(f"- Últimos productos publicados: {sample}")
    except Exception:
        pass

    try:
        orders_count = db.execute(
            text("SELECT count(*) FROM orders WHERE created_at >= now() - interval '30 days'")
        ).scalar() or 0
        parts.append(f"- Pedidos últimos 30 días: {int(orders_count)}")
    except Exception:
        pass

    try:
        permuta_count = db.execute(
            text("SELECT count(*) FROM permuta_wishlist_items")
        ).scalar() or 0
        parts.append(f"- Artículos en lista de Permuta/Whakoom: {int(permuta_count)}")
    except Exception:
        pass

    return "\n".join(parts)


def _fetch_profile_row(db: Session, profile_id: int | None = None):
    if profile_id is not None:
        return db.execute(
            text(
                "SELECT id, label, api_key, tier, default_model, system_instruction, "
                "daily_request_limit, daily_token_limit, monthly_budget_usd, external_used_usd, "
                "is_active, is_connected, last_test_ok, last_test_detail, available_models_json, updated_at "
                "FROM gemini_api_profiles WHERE id = :pid"
            ),
            {"pid": profile_id},
        ).fetchone()
    row = db.execute(
        text(
            "SELECT id, label, api_key, tier, default_model, system_instruction, "
            "daily_request_limit, daily_token_limit, monthly_budget_usd, external_used_usd, "
            "is_active, is_connected, last_test_ok, last_test_detail, available_models_json, updated_at "
            "FROM gemini_api_profiles WHERE is_active = true ORDER BY id ASC LIMIT 1"
        )
    ).fetchone()
    if row is None:
        row = db.execute(
            text(
                "SELECT id, label, api_key, tier, default_model, system_instruction, "
                "daily_request_limit, daily_token_limit, monthly_budget_usd, external_used_usd, "
                "is_active, is_connected, last_test_ok, last_test_detail, available_models_json, updated_at "
                "FROM gemini_api_profiles ORDER BY id ASC LIMIT 1"
            )
        ).fetchone()
    return row


def _serialize_profile(row, today_requests: int = 0) -> dict:
    daily_limit = int(row[6] or 0)
    return {
        "id": int(row[0]),
        "label": row[1],
        "has_api_key": bool(row[2] and str(row[2]).strip()),
        "api_key_masked": _mask_key(row[2]),
        "tier": row[3] or "free",
        "default_model": row[4] or "gemini-4-hydrogen",
        "system_instruction": row[5] or "",
        "daily_request_limit": daily_limit,
        "daily_token_limit": int(row[7] or 0),
        "monthly_budget_usd": round(_to_float(row[8], 5.0), 4),
        "external_used_usd": round(_to_float(row[9], 0.0), 4),
        "is_active": bool(row[10]),
        "is_connected": bool(row[11]),
        "last_test_ok": row[12],
        "last_test_detail": row[13],
        "available_models": _safe_list(row[14]),
        "updated_at": row[15].isoformat() if row[15] else None,
        "today_requests": today_requests,
        "remaining_requests_today": max(0, daily_limit - today_requests),
    }


def _compute_usage_summary(db: Session, profile_row) -> dict:
    pid = int(profile_row[0])
    tier = profile_row[3] or "free"
    daily_request_limit = int(profile_row[6] or 0)
    daily_token_limit = int(profile_row[7] or 0)
    monthly_budget_usd = _to_float(profile_row[8], 5.0)
    external_used_usd = _to_float(profile_row[9], 0.0)

    today = db.execute(
        text(
            "SELECT "
            "  count(*) AS total_reqs, "
            "  count(*) FILTER (WHERE status = 'ok') AS ok_reqs, "
            "  count(*) FILTER (WHERE status = 'rate_limited') AS rl_reqs, "
            "  COALESCE(sum(prompt_tokens), 0) AS p_tok, "
            "  COALESCE(sum(output_tokens), 0) AS o_tok, "
            "  COALESCE(sum(thought_tokens), 0) AS th_tok, "
            "  COALESCE(sum(total_tokens), 0) AS t_tok, "
            "  COALESCE(sum(estimated_cost_usd), 0) AS cost "
            "FROM gemini_usage_logs "
            "WHERE profile_id = :pid "
            "  AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
        ),
        {"pid": pid},
    ).fetchone()

    month = db.execute(
        text(
            "SELECT "
            "  count(*) AS total_reqs, "
            "  COALESCE(sum(total_tokens), 0) AS t_tok, "
            "  COALESCE(sum(estimated_cost_usd), 0) AS cost "
            "FROM gemini_usage_logs "
            "WHERE profile_id = :pid "
            "  AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
        ),
        {"pid": pid},
    ).fetchone()

    today_requests = int(today[0] or 0) if today else 0
    today_ok = int(today[1] or 0) if today else 0
    today_rl = int(today[2] or 0) if today else 0
    today_prompt_tokens = int(today[3] or 0) if today else 0
    today_output_tokens = int(today[4] or 0) if today else 0
    today_thought_tokens = int(today[5] or 0) if today else 0
    today_total_tokens = int(today[6] or 0) if today else 0
    today_cost_usd = round(_to_float(today[7], 0.0) if today else 0.0, 6)

    month_requests = int(month[0] or 0) if month else 0
    month_total_tokens = int(month[1] or 0) if month else 0
    month_cost_usd = round(_to_float(month[2], 0.0) if month else 0.0, 6)

    remaining_requests_today = max(0, daily_request_limit - today_requests)
    pct_requests_used = (
        min(100.0, round((today_requests / daily_request_limit) * 100.0, 1))
        if daily_request_limit > 0
        else 0.0
    )

    remaining_tokens_today = max(0, daily_token_limit - today_total_tokens)
    pct_tokens_used = (
        min(100.0, round((today_total_tokens / daily_token_limit) * 100.0, 1))
        if daily_token_limit > 0
        else 0.0
    )

    total_month_usd = round(month_cost_usd + external_used_usd, 6)
    remaining_budget_usd = max(0.0, round(monthly_budget_usd - total_month_usd, 6))
    pct_budget_used = (
        min(100.0, round((total_month_usd / monthly_budget_usd) * 100.0, 1))
        if monthly_budget_usd > 0
        else 0.0
    )

    if tier == "free":
        remaining_pct_primary = round(max(0.0, 100.0 - max(pct_requests_used, pct_tokens_used)), 1)
    else:
        remaining_pct_primary = round(max(0.0, 100.0 - pct_budget_used), 1)

    return {
        "profile_id": pid,
        "tier": tier,
        "today_requests": today_requests,
        "today_ok_requests": today_ok,
        "today_rate_limited": today_rl,
        "today_prompt_tokens": today_prompt_tokens,
        "today_output_tokens": today_output_tokens,
        "today_thought_tokens": today_thought_tokens,
        "today_total_tokens": today_total_tokens,
        "today_cost_usd": today_cost_usd,
        "month_requests": month_requests,
        "month_total_tokens": month_total_tokens,
        "month_cost_usd": month_cost_usd,
        "external_used_usd": round(external_used_usd, 4),
        "total_month_usd": total_month_usd,
        "daily_request_limit": daily_request_limit,
        "remaining_requests_today": remaining_requests_today,
        "pct_requests_used": pct_requests_used,
        "daily_token_limit": daily_token_limit,
        "remaining_tokens_today": remaining_tokens_today,
        "pct_tokens_used": pct_tokens_used,
        "monthly_budget_usd": round(monthly_budget_usd, 4),
        "remaining_budget_usd": remaining_budget_usd,
        "pct_budget_used": pct_budget_used,
        "remaining_pct_primary": remaining_pct_primary,
    }


def _compute_global_usage(db: Session) -> dict:
    today = db.execute(
        text(
            "SELECT count(*), COALESCE(sum(total_tokens), 0), COALESCE(sum(estimated_cost_usd), 0) "
            "FROM gemini_usage_logs "
            "WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
        )
    ).fetchone()
    month = db.execute(
        text(
            "SELECT count(*), COALESCE(sum(total_tokens), 0), COALESCE(sum(estimated_cost_usd), 0) "
            "FROM gemini_usage_logs "
            "WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
        )
    ).fetchone()
    return {
        "today_requests": int(today[0] or 0) if today else 0,
        "today_total_tokens": int(today[1] or 0) if today else 0,
        "today_cost_usd": round(_to_float(today[2], 0.0) if today else 0.0, 6),
        "month_requests": int(month[0] or 0) if month else 0,
        "month_total_tokens": int(month[1] or 0) if month else 0,
        "month_cost_usd": round(_to_float(month[2], 0.0) if month else 0.0, 6),
    }


def _fetch_recent_logs(db: Session, limit: int = 30) -> list[dict]:
    rows = db.execute(
        text(
            "SELECT l.id, l.profile_id, p.label, l.model, l.title, l.prompt_preview, "
            "l.response_text, l.prompt_tokens, l.output_tokens, l.thought_tokens, "
            "l.total_tokens, l.estimated_cost_usd, l.latency_ms, l.status, l.error_message, l.created_at "
            "FROM gemini_usage_logs l "
            "LEFT JOIN gemini_api_profiles p ON p.id = l.profile_id "
            "ORDER BY l.id DESC LIMIT :lim"
        ),
        {"lim": limit},
    ).fetchall()
    return [
        {
            "id": int(r[0]),
            "profile_id": int(r[1]),
            "profile_label": r[2] or f"Perfil #{r[1]}",
            "model": r[3],
            "title": r[4],
            "prompt_preview": r[5] or "",
            "response_text": r[6] or "",
            "prompt_tokens": int(r[7] or 0),
            "output_tokens": int(r[8] or 0),
            "thought_tokens": int(r[9] or 0),
            "total_tokens": int(r[10] or 0),
            "estimated_cost_usd": round(_to_float(r[11], 0.0), 6),
            "latency_ms": int(r[12] or 0),
            "status": r[13] or "ok",
            "error_message": r[14],
            "created_at": r[15].isoformat() if r[15] else None,
        }
        for r in rows
    ]


def _extract_google_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        err = data.get("error") if isinstance(data, dict) else None
        if isinstance(err, dict):
            msg = err.get("message")
            if msg:
                return str(msg)[:400]
    except Exception:
        pass
    return (resp.text or f"HTTP {resp.status_code}")[:400]


def _extract_json_payload(raw_text: str) -> dict | list:
    """Extrae JSON limpio incluso si Gemini lo envuelve en ```json ... ``` o texto breve."""
    s = (raw_text or "").strip()
    if not s:
        raise ValueError("Respuesta vacía de Gemini.")
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", s, flags=re.IGNORECASE)
    if fence:
        s = fence.group(1).strip()
    try:
        return json.loads(s)
    except Exception:
        pass
    first_obj = s.find("{")
    last_obj = s.rfind("}")
    first_arr = s.find("[")
    last_arr = s.rfind("]")
    candidates: list[str] = []
    if first_obj != -1 and last_obj > first_obj:
        candidates.append(s[first_obj : last_obj + 1])
    if first_arr != -1 and last_arr > first_arr:
        candidates.append(s[first_arr : last_arr + 1])
    candidates.sort(key=len, reverse=True)
    for cand in candidates:
        try:
            return json.loads(cand)
        except Exception:
            continue
    raise ValueError("Gemini no devolvió un JSON válido.")


FAST_FALLBACK_MODELS: list[str] = [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite-preview",
    "gemini-3-flash-preview",
    "gemini-4-hydrogen",
]

_PUBLISHER_ALIASES: dict[str, str] = {
    "editorial ivrea": "Ivrea Arg",
    "ivrea argentina": "Ivrea Arg",
    "ivrea": "Ivrea Arg",
    "ivrea españa": "Ivrea Esp",
    "ivrea espana": "Ivrea Esp",
    "panini manga": "Panini Mex",
    "panini manga mexico": "Panini Mex",
    "panini mexico": "Panini Mex",
    "panini méxico": "Panini Mex",
    "panini argentina": "Panini Arg",
    "panini españa": "Panini Esp",
    "panini espana": "Panini Esp",
    "panini comics": "Panini Mex",
    "viz": "VIZ Media",
    "norma editorial": "Norma",
    "planeta comic": "Planeta",
    "planeta cómic": "Planeta",
    "ecc ediciones": "ECC",
    "milky way ediciones": "Milky Way",
    "image": "Image Comics",
    "dc": "DC Comics",
    "marvel comics": "Marvel",
    "dark horse comics": "Dark Horse",
    "boom studios": "BOOM! Studios",
    "boom": "BOOM! Studios",
    "ovni": "Ovni Press",
}


def _normalize_publisher_name(raw: str | None) -> str | None:
    s = str(raw or "").strip()
    if not s:
        return None
    low = re.sub(r"\s+", " ", s.lower())
    return _PUBLISHER_ALIASES.get(low, s[:120])


def _flatten_vision_payload(parsed: dict | list, fallback_title: str) -> tuple[list[dict], str, str | None, str | None]:
    """Acepta objeto único, lista de objetos con `items`, o lista plana de tomos."""
    series_title = (fallback_title or "").strip()
    author: str | None = None
    category_hint: str | None = None
    raw_items: list[dict] = []

    if isinstance(parsed, dict):
        series_title = str(parsed.get("series_title") or series_title).strip()
        author = str(parsed.get("author") or "").strip() or None
        category_hint = str(parsed.get("category_hint") or "").strip() or None
        items = parsed.get("items") or []
        if isinstance(items, list):
            raw_items = [x for x in items if isinstance(x, dict)]
    elif isinstance(parsed, list):
        for el in parsed:
            if not isinstance(el, dict):
                continue
            if not series_title and el.get("series_title"):
                series_title = str(el["series_title"]).strip()
            if not author and el.get("author"):
                author = str(el["author"]).strip() or None
            if not category_hint and el.get("category_hint"):
                category_hint = str(el["category_hint"]).strip() or None
            if isinstance(el.get("items"), list):
                raw_items.extend([x for x in el["items"] if isinstance(x, dict)])
            elif el.get("volume_label"):
                raw_items.append(el)
    return raw_items, series_title, author, category_hint


def _download_image_as_inline_part(url: str) -> tuple[dict, int, str] | None:
    """Descarga y comprime una imagen a JPEG <=1280px. Devuelve (part, kb, 'WxH')."""
    raw_url = (url or "").strip()
    if not raw_url or not raw_url.startswith(("http://", "https://")):
        return None
    try:
        from PIL import Image, ImageOps

        with httpx.Client(timeout=20.0, follow_redirects=True) as client:
            r = client.get(raw_url)
        if r.status_code != 200 or not r.content:
            return None
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(r.content))).convert("RGB")
        im.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
        w, h = im.size
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=84)
        jb = buf.getvalue()
        b64 = base64.b64encode(jb).decode("ascii")
        return (
            {"inline_data": {"mime_type": "image/jpeg", "data": b64}},
            max(1, round(len(jb) / 1024)),
            f"{w}×{h}",
        )
    except Exception:
        return None


def _num_from_label(label: str) -> int:
    m = re.search(r"(\d{1,4})", str(label or ""))
    return int(m.group(1)) if m else 999999


def call_gemini_core(
    db: Session,
    *,
    parts: list[dict],
    system_instruction: str,
    title: str,
    prompt_preview: str,
    model: str | None = None,
    profile_id: int | None = None,
    response_mime_type: str | None = None,
    use_google_search: bool = False,
    temperature: float = 0.3,
    max_output_tokens: int = 3072,
    prefer_fast: bool = False,
    allow_fallback: bool = True,
    on_event: Optional[Callable[[dict], None]] = None,
) -> dict:
    """Núcleo reutilizable con fallback automático multi-modelo, protección free-tier y traza en vivo."""
    trace: list[dict] = []

    def _emit(stage: str, status: str, message: str, **extra) -> None:
        evt = {
            "ts": datetime.now().strftime("%H:%M:%S"),
            "stage": stage,
            "status": status,
            "message": message,
            **extra,
        }
        trace.append(evt)
        if on_event is not None:
            try:
                on_event(evt)
            except Exception:
                pass

    ensure_gemini_tables(db)
    row = _fetch_profile_row(db, profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")
    pid = int(row[0])
    api_key = (row[2] or "").strip()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="No hay API Key de Gemini configurada. Ve a Admin → Gemini IA → Google AI Studio (API Keys).",
        )

    tier = str(row[3] or "free")
    db_default = str(row[4] or "gemini-3.1-flash-lite").strip()
    if db_default.startswith("models/"):
        db_default = db_default[len("models/") :]

    raw_order: list[str] = []
    if model and model.strip():
        raw_order.append(model.strip().replace("models/", ""))
    elif prefer_fast:
        raw_order.extend(["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", db_default])
    else:
        raw_order.append(db_default)
    if allow_fallback:
        raw_order.extend(FAST_FALLBACK_MODELS)

    candidates_models: list[str] = []
    for m_id in raw_order:
        if m_id and m_id not in candidates_models:
            candidates_models.append(m_id)

    effective_search = bool(use_google_search)
    if use_google_search and tier == "free":
        effective_search = False
        _emit(
            "grounding",
            "info",
            "Plan gratuito Gemini: omitiendo herramienta Google Search (cuota 0 en free tier) para evitar error 429.",
        )

    preview = (prompt_preview or title).strip().replace("\n", " ")[:240]
    attempts_summary: list[str] = []
    last_status = 502
    last_error = "No se obtuvo respuesta de ningún modelo Gemini."

    for attempt_idx, chosen_model in enumerate(candidates_models):
        # Si Google Search falla por 429 en plan pago, reintentamos una vez sin search
        search_modes = [True, False] if effective_search else [False]
        for search_on in search_modes:
            gen_cfg: dict = {
                "temperature": temperature,
                "maxOutputTokens": max_output_tokens,
            }
            if response_mime_type and not search_on:
                gen_cfg["responseMimeType"] = response_mime_type

            req_body: dict = {
                "contents": [{"role": "user", "parts": parts}],
                "systemInstruction": {"parts": [{"text": system_instruction}]},
                "generationConfig": gen_cfg,
            }
            if search_on:
                req_body["tools"] = [{"google_search": {}}]

            tag = f"{chosen_model}{' + Search' if search_on else ''}"
            _emit(
                "model_request",
                "running",
                f"Consultando {tag} (intento {attempt_idx + 1}/{len(candidates_models)})…",
                model=chosen_model,
            )

            url = f"{GEMINI_API_BASE}/models/{chosen_model}:generateContent"
            t0 = time.perf_counter()
            try:
                with httpx.Client(timeout=35.0) as client:
                    resp = client.post(
                        url,
                        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                        json=req_body,
                    )
            except Exception as exc:
                latency_ms = int((time.perf_counter() - t0) * 1000)
                err_str = f"Timeout/red: {str(exc)[:140]}"
                attempts_summary.append(f"{tag}→timeout")
                last_status = 504
                last_error = err_str
                db.execute(
                    text(
                        "INSERT INTO gemini_usage_logs ("
                        "  profile_id, model, title, prompt_preview, latency_ms, status, error_message"
                        ") VALUES (:pid, :model, :title, :preview, :lat, 'error', :err)"
                    ),
                    {"pid": pid, "model": chosen_model, "title": title[:120], "preview": preview, "lat": latency_ms, "err": err_str[:400]},
                )
                db.commit()
                _emit("model_retry", "warn", f"{tag} sin respuesta ({latency_ms} ms): {err_str} → cambiando de modelo…", model=chosen_model)
                break

            latency_ms = int((time.perf_counter() - t0) * 1000)
            if resp.status_code != 200:
                err_msg = _extract_google_error(resp)
                st_label = "rate_limited" if resp.status_code == 429 else "error"
                attempts_summary.append(f"{tag}→{resp.status_code}")
                last_status = 429 if resp.status_code == 429 else (503 if resp.status_code == 503 else 502)
                last_error = f"{tag} respondió HTTP {resp.status_code}: {err_msg[:200]}"
                db.execute(
                    text(
                        "INSERT INTO gemini_usage_logs ("
                        "  profile_id, model, title, prompt_preview, latency_ms, status, error_message"
                        ") VALUES (:pid, :model, :title, :preview, :lat, :st, :err)"
                    ),
                    {"pid": pid, "model": chosen_model, "title": title[:120], "preview": preview, "lat": latency_ms, "st": st_label, "err": err_msg[:400]},
                )
                db.commit()
                if search_on and resp.status_code == 429:
                    _emit("model_retry", "warn", f"{tag} devolvió 429 en Google Search ({latency_ms} ms) → reintentando sin Search…", model=chosen_model)
                    continue
                if resp.status_code in (429, 404, 500, 502, 503, 504):
                    _emit("model_retry", "warn", f"{tag} devolvió HTTP {resp.status_code} ({latency_ms} ms) → probando siguiente modelo…", model=chosen_model)
                    break
                # Error 400/401/403 real (clave mala, etc.)
                _emit("model_error", "error", f"{tag} HTTP {resp.status_code}: {err_msg[:200]}", model=chosen_model)
                raise HTTPException(status_code=502, detail=last_error)

            data = resp.json()
            candidates = data.get("candidates") or []
            text_chunks: list[str] = []
            grounding_urls: list[str] = []
            if candidates and isinstance(candidates[0], dict):
                content = candidates[0].get("content") or {}
                for p in content.get("parts") or []:
                    if not isinstance(p, dict) or p.get("thought") is True:
                        continue
                    if p.get("text"):
                        text_chunks.append(str(p["text"]))
                gmeta = candidates[0].get("groundingMetadata") or {}
                for ch in gmeta.get("groundingChunks") or []:
                    if isinstance(ch, dict):
                        web_uri = ((ch.get("web") or {}).get("uri") or "").strip()
                        if web_uri and web_uri not in grounding_urls:
                            grounding_urls.append(web_uri)

            response_text = "\n".join(text_chunks).strip()
            if not response_text:
                attempts_summary.append(f"{tag}→empty")
                _emit("model_retry", "warn", f"{tag} respondió vacío ({latency_ms} ms) → probando siguiente modelo…", model=chosen_model)
                break

            meta = data.get("usageMetadata") or {}
            prompt_tokens = int(meta.get("promptTokenCount") or 0)
            output_tokens = int(meta.get("candidatesTokenCount") or 0)
            thought_tokens = int(meta.get("thoughtsTokenCount") or 0)
            total_tokens = int(meta.get("totalTokenCount") or (prompt_tokens + output_tokens + thought_tokens))
            estimated_cost_usd = _estimate_cost_usd(chosen_model, prompt_tokens, output_tokens, thought_tokens, tier)
            paid_equiv_usd = _estimate_paid_equivalent_usd(chosen_model, prompt_tokens, output_tokens, thought_tokens)

            db.execute(
                text(
                    "INSERT INTO gemini_usage_logs ("
                    "  profile_id, model, title, prompt_preview, response_text, "
                    "  prompt_tokens, output_tokens, thought_tokens, total_tokens, "
                    "  estimated_cost_usd, latency_ms, status"
                    ") VALUES ("
                    "  :pid, :model, :title, :preview, :resp, "
                    "  :p_tok, :o_tok, :th_tok, :t_tok, "
                    "  :cost, :lat, 'ok'"
                    ")"
                ),
                {
                    "pid": pid,
                    "model": chosen_model,
                    "title": title[:120],
                    "preview": preview,
                    "resp": response_text[:8000],
                    "p_tok": prompt_tokens,
                    "o_tok": output_tokens,
                    "th_tok": thought_tokens,
                    "t_tok": total_tokens,
                    "cost": estimated_cost_usd,
                    "lat": latency_ms,
                },
            )
            db.commit()

            _emit(
                "model_ok",
                "ok",
                f"Respuesta OK de {tag} en {latency_ms} ms ({total_tokens} tokens · ${estimated_cost_usd:.5f})",
                model=chosen_model,
                latency_ms=latency_ms,
                total_tokens=total_tokens,
            )

            return {
                "text": response_text,
                "grounding_urls": grounding_urls,
                "model": chosen_model,
                "fallback_used": chosen_model != candidates_models[0],
                "used_google_search": search_on,
                "trace": trace,
                "usage": {
                    "prompt_tokens": prompt_tokens,
                    "output_tokens": output_tokens,
                    "thought_tokens": thought_tokens,
                    "total_tokens": total_tokens,
                    "estimated_cost_usd": estimated_cost_usd,
                    "paid_equivalent_usd": paid_equiv_usd,
                    "latency_ms": latency_ms,
                },
                "remaining": _compute_usage_summary(db, row),
            }

    if allow_fallback:
        try:
            from app.api.routes.ollama_integration import try_ollama_fallback

            ollama_res = try_ollama_fallback(
                db,
                parts=parts,
                system_instruction=system_instruction,
                title=title,
                prompt_preview=preview,
                response_mime_type=response_mime_type,
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                last_status=last_status,
                trace=trace,
                emit_fn=_emit,
                remaining_summary=_compute_usage_summary(db, row),
            )
            if ollama_res is not None:
                return ollama_res
        except Exception:
            pass

    detail_full = f"{last_error} | Intentos: {', '.join(attempts_summary)}"
    _emit("model_error", "error", detail_full)
    raise HTTPException(status_code=last_status, detail=detail_full)


# ── Schemas ──────────────────────────────────────────────────────────────────

class GeminiProfileCreateBody(BaseModel):
    label: str = Field(..., min_length=1, max_length=100)
    api_key: Optional[str] = Field(default=None, max_length=300)
    tier: str = Field(default="free", pattern="^(free|paid)$")
    default_model: str = Field(default="gemini-4-hydrogen", min_length=2, max_length=100)
    system_instruction: Optional[str] = Field(default=None, max_length=4000)
    daily_request_limit: int = Field(default=250, ge=1, le=1_000_000)
    daily_token_limit: int = Field(default=1_000_000, ge=1000, le=1_000_000_000)
    monthly_budget_usd: float = Field(default=5.0, ge=0.0, le=100_000.0)
    external_used_usd: float = Field(default=0.0, ge=0.0, le=100_000.0)
    activate: bool = True


class GeminiProfileUpdateBody(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=100)
    api_key: Optional[str] = Field(default=None, max_length=300)
    tier: Optional[str] = Field(default=None, pattern="^(free|paid)$")
    default_model: Optional[str] = Field(default=None, min_length=2, max_length=100)
    system_instruction: Optional[str] = Field(default=None, max_length=4000)
    daily_request_limit: Optional[int] = Field(default=None, ge=1, le=1_000_000)
    daily_token_limit: Optional[int] = Field(default=None, ge=1000, le=1_000_000_000)
    monthly_budget_usd: Optional[float] = Field(default=None, ge=0.0, le=100_000.0)
    external_used_usd: Optional[float] = Field(default=None, ge=0.0, le=100_000.0)


class GeminiHistoryTurn(BaseModel):
    role: str = Field(..., pattern="^(user|model)$")
    text: str = Field(..., min_length=1, max_length=16000)


class GeminiPromptBody(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=16000)
    model: Optional[str] = Field(default=None, max_length=100)
    title: Optional[str] = Field(default=None, max_length=140)
    system_instruction: Optional[str] = Field(default=None, max_length=4000)
    include_store_context: bool = True
    history: list[GeminiHistoryTurn] = Field(default_factory=list)
    temperature: Optional[float] = Field(default=0.7, ge=0.0, le=2.0)
    max_output_tokens: Optional[int] = Field(default=2048, ge=64, le=8192)
    profile_id: Optional[int] = None


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/status")
def gemini_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_gemini_tables(db)
    active_row = _fetch_profile_row(db)
    if active_row is None:
        raise HTTPException(status_code=500, detail="No se pudo inicializar el perfil de Gemini.")

    # Conteo de solicitudes hoy por perfil
    counts_rows = db.execute(
        text(
            "SELECT profile_id, count(*) FROM gemini_usage_logs "
            "WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' "
            "GROUP BY profile_id"
        )
    ).fetchall()
    today_map = {int(r[0]): int(r[1]) for r in counts_rows}

    all_rows = db.execute(
        text(
            "SELECT id, label, api_key, tier, default_model, system_instruction, "
            "daily_request_limit, daily_token_limit, monthly_budget_usd, external_used_usd, "
            "is_active, is_connected, last_test_ok, last_test_detail, available_models_json, updated_at "
            "FROM gemini_api_profiles ORDER BY id ASC"
        )
    ).fetchall()

    profiles = [_serialize_profile(r, today_map.get(int(r[0]), 0)) for r in all_rows]
    active_profile = _serialize_profile(active_row, today_map.get(int(active_row[0]), 0))
    usage = _compute_usage_summary(db, active_row)
    global_usage = _compute_global_usage(db)
    recent_logs = _fetch_recent_logs(db, limit=30)

    return {
        "active_profile": active_profile,
        "profiles": profiles,
        "usage": usage,
        "global_usage": global_usage,
        "model_catalog": MODEL_CATALOG,
        "recent_logs": recent_logs,
        "links": _LINKS,
    }


@router.post("/profiles")
def create_gemini_profile(
    body: GeminiProfileCreateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    clean_key = body.api_key.strip() if body.api_key and body.api_key.strip() else None
    is_connected = bool(clean_key)

    if body.activate:
        db.execute(text("UPDATE gemini_api_profiles SET is_active = false"))

    new_id = db.execute(
        text(
            "INSERT INTO gemini_api_profiles ("
            "  label, api_key, tier, default_model, system_instruction, "
            "  daily_request_limit, daily_token_limit, monthly_budget_usd, external_used_usd, "
            "  is_active, is_connected, updated_at"
            ") VALUES ("
            "  :label, :api_key, :tier, :default_model, :system_instruction, "
            "  :daily_request_limit, :daily_token_limit, :monthly_budget_usd, :external_used_usd, "
            "  :is_active, :is_connected, now()"
            ") RETURNING id"
        ),
        {
            "label": body.label.strip(),
            "api_key": clean_key,
            "tier": body.tier,
            "default_model": body.default_model.strip(),
            "system_instruction": body.system_instruction.strip() if body.system_instruction else None,
            "daily_request_limit": body.daily_request_limit,
            "daily_token_limit": body.daily_token_limit,
            "monthly_budget_usd": body.monthly_budget_usd,
            "external_used_usd": body.external_used_usd,
            "is_active": bool(body.activate),
            "is_connected": is_connected,
        },
    ).scalar()
    db.commit()

    row = _fetch_profile_row(db, int(new_id))
    return {"ok": True, "profile": _serialize_profile(row, 0)}


def _apply_profile_update(db: Session, row, body: GeminiProfileUpdateBody) -> dict:
    pid = int(row[0])
    new_label = body.label.strip() if body.label is not None else row[1]
    new_key = row[2]
    new_connected = bool(row[11])
    if body.api_key is not None and body.api_key.strip():
        new_key = body.api_key.strip()
        new_connected = True

    new_tier = body.tier if body.tier is not None else (row[3] or "free")
    new_model = (
        body.default_model.strip()
        if body.default_model is not None and body.default_model.strip()
        else (row[4] or "gemini-4-hydrogen")
    )
    new_sys = (
        body.system_instruction.strip()
        if body.system_instruction is not None
        else (row[5] or "")
    )
    new_rpd = body.daily_request_limit if body.daily_request_limit is not None else int(row[6] or 250)
    new_tpd = body.daily_token_limit if body.daily_token_limit is not None else int(row[7] or 1_000_000)
    new_budget = (
        body.monthly_budget_usd
        if body.monthly_budget_usd is not None
        else _to_float(row[8], 5.0)
    )
    new_ext = (
        body.external_used_usd
        if body.external_used_usd is not None
        else _to_float(row[9], 0.0)
    )

    db.execute(
        text(
            "UPDATE gemini_api_profiles SET "
            "  label = :label, api_key = :api_key, tier = :tier, default_model = :default_model, "
            "  system_instruction = :sys_inst, daily_request_limit = :rpd, daily_token_limit = :tpd, "
            "  monthly_budget_usd = :budget, external_used_usd = :ext_usd, "
            "  is_connected = :is_connected, updated_at = now() "
            "WHERE id = :pid"
        ),
        {
            "label": new_label,
            "api_key": new_key,
            "tier": new_tier,
            "default_model": new_model,
            "sys_inst": new_sys or None,
            "rpd": new_rpd,
            "tpd": new_tpd,
            "budget": new_budget,
            "ext_usd": new_ext,
            "is_connected": new_connected,
            "pid": pid,
        },
    )
    db.commit()
    updated = _fetch_profile_row(db, pid)
    return _serialize_profile(updated, 0)


@router.put("/config")
def update_active_gemini_config(
    body: GeminiProfileUpdateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db)
    if row is None:
        raise HTTPException(status_code=404, detail="No existe perfil de Gemini.")
    profile = _apply_profile_update(db, row, body)
    return {"ok": True, "profile": profile}


@router.put("/profiles/{profile_id}")
def update_gemini_profile(
    profile_id: int,
    body: GeminiProfileUpdateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db, profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")
    profile = _apply_profile_update(db, row, body)
    return {"ok": True, "profile": profile}


@router.post("/profiles/{profile_id}/activate")
def activate_gemini_profile(
    profile_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db, profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")
    db.execute(
        text("UPDATE gemini_api_profiles SET is_active = (id = :pid), updated_at = now()"),
        {"pid": profile_id},
    )
    db.commit()
    updated = _fetch_profile_row(db, profile_id)
    return {"ok": True, "active_profile": _serialize_profile(updated, 0)}


@router.delete("/profiles/{profile_id}")
def delete_gemini_profile(
    profile_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    total = int(db.execute(text("SELECT count(*) FROM gemini_api_profiles")).scalar() or 0)
    row = _fetch_profile_row(db, profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")

    if total <= 1:
        db.execute(
            text(
                "UPDATE gemini_api_profiles SET "
                "  api_key = NULL, is_connected = false, last_test_ok = NULL, "
                "  last_test_detail = 'Desconectado', available_models_json = NULL, "
                "  updated_at = now() "
                "WHERE id = :pid"
            ),
            {"pid": profile_id},
        )
        db.commit()
        return {"ok": True, "mode": "disconnected"}

    was_active = bool(row[10])
    db.execute(text("DELETE FROM gemini_api_profiles WHERE id = :pid"), {"pid": profile_id})
    if was_active:
        first_id = db.execute(
            text("SELECT id FROM gemini_api_profiles ORDER BY id ASC LIMIT 1")
        ).scalar()
        if first_id is not None:
            db.execute(
                text("UPDATE gemini_api_profiles SET is_active = (id = :fid)"),
                {"fid": int(first_id)},
            )
    db.commit()
    return {"ok": True, "mode": "deleted"}


@router.post("/test")
def test_gemini_connection(
    profile_id: Optional[int] = Query(default=None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db, profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")
    pid = int(row[0])
    api_key = (row[2] or "").strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="Primero guarda una API Key de Google AI Studio.")

    url = f"{GEMINI_API_BASE}/models?pageSize=100"
    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.get(url, headers={"x-goog-api-key": api_key})
    except Exception as exc:
        detail = f"Error de red al conectar con Gemini API: {exc}"[:300]
        db.execute(
            text(
                "UPDATE gemini_api_profiles SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = :pid"
            ),
            {"d": detail, "pid": pid},
        )
        db.commit()
        return {"ok": False, "detail": detail, "models_count": 0, "models": []}

    if resp.status_code != 200:
        err_msg = _extract_google_error(resp)
        if resp.status_code in (400, 401, 403):
            detail = f"API Key inválida o sin permisos ({resp.status_code}): {err_msg}"
        elif resp.status_code == 429:
            detail = f"Cuota alcanzada temporalmente (429): {err_msg}"
        else:
            detail = f"Error HTTP {resp.status_code}: {err_msg}"
        db.execute(
            text(
                "UPDATE gemini_api_profiles SET last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = :pid"
            ),
            {"d": detail[:300], "pid": pid},
        )
        db.commit()
        return {"ok": False, "detail": detail, "models_count": 0, "models": []}

    payload = resp.json()
    raw_models = payload.get("models", []) if isinstance(payload, dict) else []
    usable: list[str] = []
    for m in raw_models:
        if not isinstance(m, dict):
            continue
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        name = str(m.get("name") or "")
        model_id = name.replace("models/", "").strip()
        if not model_id or not model_id.startswith("gemini-"):
            continue
        # Excluir generaciones antiguas deprecadas del selector principal
        if model_id.startswith(("gemini-1.0", "gemini-1.5", "gemini-2.0", "gemini-2.5")):
            continue
        usable.append(model_id)

    # Ordenar poniendo primero Gemini 4 y Gemini 3.x
    def _sort_key(mid: str) -> tuple[int, str]:
        if mid.startswith("gemini-4-"):
            return (0, mid)
        if mid.startswith("gemini-3."):
            return (1, mid)
        return (2, mid)

    usable = sorted(set(usable), key=_sort_key)
    detail = f"Conexión OK · {len(usable)} modelos disponibles"
    db.execute(
        text(
            "UPDATE gemini_api_profiles SET "
            "  is_connected = true, last_test_ok = true, last_test_detail = :d, "
            "  available_models_json = :mjson, updated_at = now() "
            "WHERE id = :pid"
        ),
        {"d": detail, "mjson": json.dumps(usable[:60]), "pid": pid},
    )
    db.commit()
    return {"ok": True, "detail": detail, "models_count": len(usable), "models": usable[:60]}


@router.post("/prompt")
def send_gemini_prompt(
    body: GeminiPromptBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db, body.profile_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Perfil de Gemini no encontrado.")

    pid = int(row[0])
    api_key = (row[2] or "").strip()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="No hay API Key configurada en la cuenta activa. Agrégala en 'API Keys y Cuotas'.",
        )

    tier = row[3] or "free"
    model = (body.model or row[4] or "gemini-4-hydrogen").strip()
    if model.startswith("models/"):
        model = model[len("models/"):]

    # Construir instrucciones de sistema combinadas
    sys_parts: list[str] = []
    profile_sys = (row[5] or "").strip()
    if profile_sys:
        sys_parts.append(profile_sys)
    if body.system_instruction and body.system_instruction.strip():
        sys_parts.append(body.system_instruction.strip())
    if body.include_store_context:
        sys_parts.append(_build_store_context(db))
    if not sys_parts:
        sys_parts.append(
            "Eres el asistente de IA de Alpacachino Store. Responde en español de forma clara, útil y concisa."
        )

    # Construir conversación multi-turno (máximo últimos 10 turnos)
    contents: list[dict] = []
    for turn in body.history[-10:]:
        contents.append({"role": turn.role, "parts": [{"text": turn.text}]})
    contents.append({"role": "user", "parts": [{"text": body.prompt}]})

    req_body: dict = {
        "contents": contents,
        "systemInstruction": {"parts": [{"text": "\n\n".join(sys_parts)}]},
        "generationConfig": {
            "temperature": body.temperature if body.temperature is not None else 0.7,
            "maxOutputTokens": body.max_output_tokens if body.max_output_tokens is not None else 2048,
        },
    }

    prompt_preview = body.prompt.strip().replace("\n", " ")[:240]
    title = (body.title.strip() if body.title else prompt_preview[:80]) or "Consulta Gemini"
    url = f"{GEMINI_API_BASE}/models/{model}:generateContent"

    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=90.0) as client:
            resp = client.post(
                url,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=req_body,
            )
    except Exception as exc:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        err_str = f"Error de conexión con Gemini: {exc}"[:400]
        db.execute(
            text(
                "INSERT INTO gemini_usage_logs ("
                "  profile_id, model, title, prompt_preview, latency_ms, status, error_message"
                ") VALUES (:pid, :model, :title, :preview, :lat, 'error', :err)"
            ),
            {
                "pid": pid,
                "model": model,
                "title": title,
                "preview": prompt_preview,
                "lat": latency_ms,
                "err": err_str,
            },
        )
        db.commit()
        raise HTTPException(status_code=502, detail=err_str)

    latency_ms = int((time.perf_counter() - t0) * 1000)

    if resp.status_code == 429:
        err_msg = _extract_google_error(resp)
        db.execute(
            text(
                "INSERT INTO gemini_usage_logs ("
                "  profile_id, model, title, prompt_preview, latency_ms, status, error_message"
                ") VALUES (:pid, :model, :title, :preview, :lat, 'rate_limited', :err)"
            ),
            {
                "pid": pid,
                "model": model,
                "title": title,
                "preview": prompt_preview,
                "lat": latency_ms,
                "err": err_msg,
            },
        )
        db.commit()
        raise HTTPException(
            status_code=429,
            detail=(
                "Límite de cuota de Gemini alcanzado (429). Prueba cambiar a "
                "Gemini 3.5 Flash-Lite o cambiar a otra cuenta/API key."
            ),
        )

    if resp.status_code != 200:
        err_msg = _extract_google_error(resp)
        db.execute(
            text(
                "INSERT INTO gemini_usage_logs ("
                "  profile_id, model, title, prompt_preview, latency_ms, status, error_message"
                ") VALUES (:pid, :model, :title, :preview, :lat, 'error', :err)"
            ),
            {
                "pid": pid,
                "model": model,
                "title": title,
                "preview": prompt_preview,
                "lat": latency_ms,
                "err": err_msg,
            },
        )
        db.commit()
        raise HTTPException(status_code=502, detail=f"Gemini respondió HTTP {resp.status_code}: {err_msg}")

    data = resp.json()
    candidates = data.get("candidates") or []
    text_chunks: list[str] = []
    if candidates and isinstance(candidates[0], dict):
        content = candidates[0].get("content") or {}
        parts = content.get("parts") or []
        for p in parts:
            if not isinstance(p, dict):
                continue
            if p.get("thought") is True:
                continue
            if p.get("text"):
                text_chunks.append(str(p["text"]))
    response_text = "\n".join(text_chunks).strip()
    if not response_text:
        finish_reason = candidates[0].get("finishReason") if candidates else "UNKNOWN"
        response_text = f"(Gemini no devolvió texto visible · motivo: {finish_reason})"

    meta = data.get("usageMetadata") or {}
    prompt_tokens = int(meta.get("promptTokenCount") or 0)
    output_tokens = int(meta.get("candidatesTokenCount") or 0)
    thought_tokens = int(meta.get("thoughtsTokenCount") or 0)
    total_tokens = int(meta.get("totalTokenCount") or (prompt_tokens + output_tokens + thought_tokens))
    estimated_cost_usd = _estimate_cost_usd(model, prompt_tokens, output_tokens, thought_tokens, tier)
    paid_equiv_usd = _estimate_paid_equivalent_usd(model, prompt_tokens, output_tokens, thought_tokens)

    log_id = db.execute(
        text(
            "INSERT INTO gemini_usage_logs ("
            "  profile_id, model, title, prompt_preview, response_text, "
            "  prompt_tokens, output_tokens, thought_tokens, total_tokens, "
            "  estimated_cost_usd, latency_ms, status"
            ") VALUES ("
            "  :pid, :model, :title, :preview, :resp, "
            "  :p_tok, :o_tok, :th_tok, :t_tok, "
            "  :cost, :lat, 'ok'"
            ") RETURNING id"
        ),
        {
            "pid": pid,
            "model": model,
            "title": title,
            "preview": prompt_preview,
            "resp": response_text,
            "p_tok": prompt_tokens,
            "o_tok": output_tokens,
            "th_tok": thought_tokens,
            "t_tok": total_tokens,
            "cost": estimated_cost_usd,
            "lat": latency_ms,
        },
    ).scalar()
    db.commit()

    return {
        "ok": True,
        "log_id": int(log_id),
        "profile_id": pid,
        "model": model,
        "response_text": response_text,
        "usage": {
            "prompt_tokens": prompt_tokens,
            "output_tokens": output_tokens,
            "thought_tokens": thought_tokens,
            "total_tokens": total_tokens,
            "estimated_cost_usd": estimated_cost_usd,
            "paid_equivalent_usd": paid_equiv_usd,
            "latency_ms": latency_ms,
        },
        "remaining": _compute_usage_summary(db, row),
    }


@router.delete("/logs/{log_id}")
def delete_gemini_log(
    log_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    res = db.execute(text("DELETE FROM gemini_usage_logs WHERE id = :lid"), {"lid": log_id})
    db.commit()
    if res.rowcount == 0:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
    return {"ok": True}


@router.post("/logs/clear")
def clear_gemini_logs(
    profile_id: Optional[int] = Query(default=None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_gemini_tables(db)
    if profile_id is not None:
        db.execute(text("DELETE FROM gemini_usage_logs WHERE profile_id = :pid"), {"pid": profile_id})
    else:
        db.execute(text("DELETE FROM gemini_usage_logs"))
    db.commit()
    return {"ok": True}


# ── 5 Superpoderes Gemini API (0 créditos Antigravity) ───────────────────────

class AnalyzeLotPhotosBody(BaseModel):
    photo_urls: list[str] = Field(..., min_length=1, max_length=10)
    title: str = Field(default="", max_length=200)
    publisher: str = Field(default="", max_length=120)
    price: float = Field(default=0, ge=0)
    model: Optional[str] = Field(default=None, max_length=100)


class EnrichSeriesBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    publisher: Optional[str] = Field(default=None, max_length=120)
    category_name: Optional[str] = Field(default=None, max_length=80)
    volume_labels: list[str] = Field(default_factory=list)
    model: Optional[str] = Field(default=None, max_length=100)


class BuscalibreVolumeIn(BaseModel):
    volume_label: str = Field(..., min_length=1, max_length=80)
    publisher: Optional[str] = Field(default=None, max_length=120)
    language: Optional[str] = Field(default="Español", max_length=30)


class BuscalibreLookupBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    publisher: Optional[str] = Field(default=None, max_length=120)
    volume_labels: list[str] = Field(default_factory=list)
    volumes: list[BuscalibreVolumeIn] = Field(default_factory=list)
    model: Optional[str] = Field(default=None, max_length=100)


class GenerateDescriptionBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    sku: Optional[str] = Field(default=None, max_length=60)
    author: Optional[str] = Field(default=None, max_length=120)
    publisher: Optional[str] = Field(default=None, max_length=120)
    price: float = Field(default=0, ge=0)
    lot_items: list[dict] = Field(default_factory=list)
    series_info: Optional[dict] = None
    ref_total_price: Optional[int] = Field(default=None, ge=0)
    savings_percent: Optional[int] = Field(default=None, ge=0)
    current_description: Optional[str] = None
    sell_separately: bool = True
    sale_mode: Optional[str] = Field(default=None, max_length=24)
    model: Optional[str] = Field(default=None, max_length=100)


class SuggestReplyBody(BaseModel):
    channel: str = Field(default="chat", max_length=40)
    customer_name: Optional[str] = Field(default=None, max_length=120)
    product_title: Optional[str] = Field(default=None, max_length=200)
    product_sku: Optional[str] = Field(default=None, max_length=60)
    subject: Optional[str] = Field(default=None, max_length=240)
    messages: list[dict] = Field(default_factory=list)
    tone: str = Field(default="amable", max_length=40)
    extra_instruction: Optional[str] = Field(default=None, max_length=400)
    model: Optional[str] = Field(default=None, max_length=100)


def _run_analyze_lot_photos(
    db: Session,
    body: AnalyzeLotPhotosBody,
    on_event: Optional[Callable[[dict], None]] = None,
) -> dict:
    trace: list[dict] = []

    def _emit(stage: str, status: str, message: str, progress: int | None = None, **extra) -> None:
        evt: dict = {
            "ts": datetime.now().strftime("%H:%M:%S"),
            "stage": stage,
            "status": status,
            "message": message,
            **extra,
        }
        if progress is not None:
            evt["progress"] = progress
        trace.append(evt)
        if on_event is not None:
            try:
                on_event(evt)
            except Exception:
                pass

    clean_urls = [u.strip() for u in body.photo_urls if u and u.strip()][:10]
    if not clean_urls:
        raise HTTPException(status_code=400, detail="Debes enviar al menos una URL de foto válida.")

    parts: list[dict] = [
        {
            "text": (
                f"Analiza estas {len(clean_urls)} foto(s) de un producto/pack de Alpacachino Store.\n"
                f"Contexto actual (opcional): título='{body.title}', editorial='{body.publisher}'.\n"
                "Lee CADA tomo, lomo o portada visible en CADA foto (no omitas ninguno). "
                "Indica en qué foto aparece (`photo_index`, empezando en 0) y las coordenadas normalizadas "
                "(`mark_x`, `mark_y` entre 0.0 y 1.0, siendo 0,0 la esquina superior izquierda) del centro aproximado de ese tomo "
                "para poder tacharlo con una X si se vende.\n"
                "Responde EXCLUSIVAMENTE UN SOLO objeto JSON válido con esta estructura exacta:\n"
                '{"series_title":"...", "author":"...", "category_hint":"Manga|Cómic|Novela gráfica", '
                '"items":[{"volume_label":"Tomo 1","publisher":"Panini Mex","language":"Español",'
                '"condition":"Buen estado","details":null,"photo_index":0,"mark_x":0.25,"mark_y":0.35}]}'
            )
        }
    ]
    loaded_indices: list[int] = []
    total_urls = len(clean_urls)
    for idx, u in enumerate(clean_urls):
        pct_start = int(5 + (idx / total_urls) * 40)
        _emit("photo_download", "running", f"Descargando y optimizando Foto {idx + 1}/{total_urls}…", progress=pct_start)
        dl = _download_image_as_inline_part(u)
        if dl is not None:
            img_part, kb, dims = dl
            parts.append({"text": f"--- FOTO {idx + 1} (photo_index={idx}) ---"})
            parts.append(img_part)
            loaded_indices.append(idx)
            pct_done = int(5 + ((idx + 1) / total_urls) * 40)
            _emit("photo_download", "ok", f"Foto {idx + 1}/{total_urls} lista ({dims} · {kb} KB JPEG)", progress=pct_done)
        else:
            _emit("photo_download", "warn", f"No se pudo descargar Foto {idx + 1}/{total_urls}; continuando con el resto.")

    if not loaded_indices:
        raise HTTPException(status_code=400, detail="No se pudo descargar ninguna foto para analizar.")

    sys_inst = (
        "Eres un experto catalogador de mangas y cómics en Chile (Alpacachino Store). "
        "Reconoces con precisión logotipos editoriales (Ivrea Arg, Ivrea Esp, Panini Mex, Panini Arg, Panini Esp, "
        "Norma, Planeta, ECC, Milky Way, Ovni Press, VIZ Media, Seven Seas, Kodansha, Image Comics, DC Comics, Marvel, Dark Horse). "
        "Devuelve SOLO un único objeto JSON estricto sin explicaciones ni markdown."
    )

    def _forward_evt(evt: dict) -> None:
        if evt.get("stage") == "model_request":
            evt = {**evt, "progress": 60}
        elif evt.get("stage") == "model_ok":
            evt = {**evt, "progress": 88}
        trace.append(evt)
        if on_event is not None:
            try:
                on_event(evt)
            except Exception:
                pass

    res = call_gemini_core(
        db,
        parts=parts,
        system_instruction=sys_inst,
        title=f"Visión tomos: {body.title[:45] or 'Pack'} ({len(loaded_indices)} foto/s)",
        prompt_preview=f"Análisis visual multi-foto ({len(loaded_indices)} fotos) de {body.title or 'producto'}",
        model=body.model,
        response_mime_type="application/json",
        temperature=0.15,
        max_output_tokens=4096,
        prefer_fast=True,
        allow_fallback=True,
        on_event=_forward_evt,
    )
    try:
        parsed = _extract_json_payload(res["text"])
    except Exception as exc:
        _emit("parse", "error", f"JSON inválido recibido de Gemini: {exc}")
        raise HTTPException(status_code=502, detail=f"Gemini no devolvió JSON válido: {exc}")

    raw_items, series_title, author, category_hint = _flatten_vision_payload(parsed, body.title)

    valid_conditions = {"Nuevo", "Como nuevo", "Buen estado", "Con detalles"}
    valid_langs = {"Español", "Inglés", "Japonés"}
    max_pidx = len(clean_urls) - 1
    seen: set[tuple[str, str]] = set()
    clean_items: list[dict] = []

    for it in raw_items:
        lbl = str(it.get("volume_label") or "").strip()[:80]
        if not lbl:
            continue
        pub = _normalize_publisher_name(it.get("publisher") or body.publisher)
        key = (lbl.lower(), (pub or "").lower())
        if key in seen:
            continue
        seen.add(key)

        lang = str(it.get("language") or "Español").strip()
        if lang not in valid_langs:
            lang = "Inglés" if "engl" in lang.lower() or "ingl" in lang.lower() else "Japonés" if "jap" in lang.lower() else "Español"
        cond = str(it.get("condition") or "Buen estado").strip()
        if cond not in valid_conditions:
            cond = "Buen estado"

        try:
            pidx = max(0, min(max_pidx, int(it.get("photo_index") or 0)))
        except Exception:
            pidx = 0
        try:
            mx = round(max(0.02, min(0.98, float(it["mark_x"]))), 4) if it.get("mark_x") is not None else None
        except Exception:
            mx = None
        try:
            my = round(max(0.02, min(0.98, float(it["mark_y"]))), 4) if it.get("mark_y") is not None else None
        except Exception:
            my = None

        clean_items.append(
            {
                "volume_label": lbl,
                "publisher": pub,
                "language": lang,
                "unit_price": 0,
                "condition": cond,
                "details": str(it.get("details") or "").strip()[:280] or None,
                "is_sold": False,
                "mark_x": mx,
                "mark_y": my,
                "mark_size": 0.14,
                "photo_index": pidx,
            }
        )

    clean_items.sort(key=lambda x: (_num_from_label(x["volume_label"]), x["volume_label"]))
    if body.price and body.price > 0 and clean_items:
        unit = max(500, int(round(body.price / len(clean_items) / 500.0) * 500))
        for item in clean_items:
            item["unit_price"] = unit
    for pos, item in enumerate(clean_items):
        item["position"] = pos

    counts_by_photo: dict[int, int] = {}
    for item in clean_items:
        counts_by_photo[item["photo_index"]] = counts_by_photo.get(item["photo_index"], 0) + 1
    breakdown = ", ".join(f"Foto {k + 1}: {v}" for k, v in sorted(counts_by_photo.items()))
    _emit("parse", "ok", f"Detectados {len(clean_items)} tomo(s) en {len(loaded_indices)} foto(s) ({breakdown or 'sin datos'}).", progress=100)

    return {
        "ok": True,
        "series_title": series_title,
        "author": author,
        "category_hint": category_hint,
        "items": clean_items,
        "photos_analyzed": len(loaded_indices),
        "model": res["model"],
        "fallback_used": res.get("fallback_used", False),
        "trace": trace,
        "usage": res["usage"],
        "remaining": res["remaining"],
    }


@router.post("/analyze-lot-photos")
def gemini_analyze_lot_photos(
    body: AnalyzeLotPhotosBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Analiza 1 a 10 fotos de un lote/pack con Gemini Vision y devuelve todos los tomos, editorial, idioma y coordenadas (x, y)."""
    return _run_analyze_lot_photos(db, body)


@router.post("/analyze-lot-photos/stream")
def gemini_analyze_lot_photos_stream(
    body: AnalyzeLotPhotosBody,
    _=Depends(require_admin),
):
    """Mismo análisis multi-foto con eventos SSE en vivo para ver descarga, reintentos y errores en tiempo real."""
    q: queue.Queue = queue.Queue()

    def _worker() -> None:
        db = SessionLocal()
        try:
            result = _run_analyze_lot_photos(db, body, on_event=lambda ev: q.put({"type": "event", "event": ev}))
            q.put({"type": "result", "data": result})
        except HTTPException as exc:
            q.put({"type": "error", "status_code": exc.status_code, "detail": str(exc.detail)})
        except Exception as exc:
            q.put({"type": "error", "status_code": 500, "detail": str(exc)[:300]})
        finally:
            db.close()
            q.put(None)

    threading.Thread(target=_worker, daemon=True).start()

    def _gen():
        while True:
            item = q.get()
            if item is None:
                break
            yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/health-check")
def gemini_health_check(
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Prueba preguntas fáciles en vivo contra los principales modelos de tu API Key para ver cuáles responden 200 OK."""
    ensure_gemini_tables(db)
    row = _fetch_profile_row(db)
    if row is None or not (row[2] or "").strip():
        raise HTTPException(status_code=400, detail="Primero configura tu API Key de Gemini.")
    api_key = str(row[2]).strip()
    test_models = [
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite-preview",
        "gemini-3-flash-preview",
        "gemini-4-hydrogen",
    ]
    results: list[dict] = []
    recommended: str | None = None

    for m in test_models:
        t0 = time.perf_counter()
        try:
            with httpx.Client(timeout=15.0) as client:
                r = client.post(
                    f"{GEMINI_API_BASE}/models/{m}:generateContent",
                    headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                    json={
                        "contents": [{"role": "user", "parts": [{"text": "Responde exactamente la palabra OK"}]}],
                        "generationConfig": {"maxOutputTokens": 32, "temperature": 0},
                    },
                )
            ms = int((time.perf_counter() - t0) * 1000)
            if r.status_code == 200:
                cands = r.json().get("candidates") or []
                parts = ((cands[0].get("content") or {}).get("parts") or []) if cands else []
                reply = " ".join(str(p.get("text", "")) for p in parts if not p.get("thought")).strip()
                ok = bool(reply)
                item = {"model": m, "ok": ok, "status_code": 200, "latency_ms": ms, "reply": reply[:40], "detail": "OK" if ok else "Respondió vacío"}
                if ok and recommended is None:
                    recommended = m
            else:
                item = {"model": m, "ok": False, "status_code": r.status_code, "latency_ms": ms, "reply": "", "detail": _extract_google_error(r)[:180]}
        except Exception as exc:
            ms = int((time.perf_counter() - t0) * 1000)
            item = {"model": m, "ok": False, "status_code": 0, "latency_ms": ms, "reply": "", "detail": f"Timeout/red: {str(exc)[:140]}"}
        results.append(item)

    return {"ok": True, "recommended_model": recommended, "results": results}


@router.post("/enrich-series")
def gemini_enrich_series(
    body: EnrichSeriesBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Completa sinopsis en español, autor, géneros, tomos totales, estado y enlaces editoriales usando Gemini + Google Search."""
    from app.api.routes.series_info import build_series_links

    vols_txt = ", ".join(body.volume_labels[:25]) if body.volume_labels else ""
    prompt = (
        f"Busca información editorial exacta para la obra: '{body.title}' "
        f"(editorial: '{body.publisher or 'desconocida'}', categoría: '{body.category_name or 'Manga/Cómic'}')."
        + (f" Los tomos disponibles en el pack son: {vols_txt}." if vols_txt else "")
        + "\nDevuelve EXCLUSIVAMENTE un objeto JSON válido con estas claves:\n"
        '{"synopsis":"sinopsis atractiva en español de 2-3 frases (max 350 caracteres), sin spoilers", '
        '"author":"nombre del autor/guionista", '
        '"genres":"Acción, Fantasía, Drama", '
        '"total_volumes": 25, '
        '"series_status":"Finalizada|En publicación|En pausa|Tomo único", '
        '"edition_region":"México|Argentina|España|Inglés / USA|Chile / Latam", '
        '"whakoom_url":"https://www.whakoom.com/... o null", '
        '"listadomanga_url":"https://www.listadomanga.es/... o null", '
        '"comics_db_url":"https://leagueofcomicgeeks.com/... o null", '
        '"anilist_url":"https://anilist.co/... o null"}'
    )
    res = call_gemini_core(
        db,
        parts=[{"text": prompt}],
        system_instruction=(
            "Eres un editor bibliográfico de mangas y cómics en español. "
            "Usa Google Search para confirmar total de tomos, autor y estado real. "
            "No inventes URLs: usa solo enlaces reales encontrados o null. Devuelve solo JSON válido."
        ),
        title=f"Ficha serie: {body.title[:45]}",
        prompt_preview=prompt[:200],
        model=body.model,
        use_google_search=True,
        temperature=0.25,
        max_output_tokens=2048,
        prefer_fast=True,
    )
    try:
        parsed = _extract_json_payload(res["text"])
        if not isinstance(parsed, dict):
            parsed = {}
    except Exception:
        parsed = {}

    fallback = build_series_links(body.title, body.publisher, body.category_name)

    def _safe_url(val: object, domain_hint: str, fb: str | None) -> str | None:
        s = str(val or "").strip()
        if s.startswith("https://") and domain_hint in s.lower():
            return s
        return fb

    total_vols = None
    try:
        tv = parsed.get("total_volumes")
        if tv is not None and int(tv) > 0:
            total_vols = min(500, int(tv))
    except Exception:
        total_vols = None

    series_info = {
        "synopsis": str(parsed.get("synopsis") or "").strip()[:1900] or None,
        "genres": str(parsed.get("genres") or "").strip()[:280] or None,
        "total_volumes": total_vols,
        "series_status": str(parsed.get("series_status") or "").strip()[:60] or None,
        "edition_region": str(parsed.get("edition_region") or fallback.get("edition_region") or "").strip()[:60] or None,
        "whakoom_url": _safe_url(parsed.get("whakoom_url"), "whakoom.com", fallback.get("whakoom_url")),
        "listadomanga_url": _safe_url(parsed.get("listadomanga_url"), "listadomanga.es", fallback.get("listadomanga_url")),
        "comics_db_url": _safe_url(parsed.get("comics_db_url"), "leagueofcomicgeeks.com", fallback.get("comics_db_url")),
        "anilist_url": _safe_url(parsed.get("anilist_url"), "anilist.co", None),
        "source": "gemini",
    }
    return {
        "ok": True,
        "series_info": series_info,
        "author": str(parsed.get("author") or "").strip() or None,
        "model": res["model"],
        "trace": res.get("trace", []),
        "usage": res["usage"],
        "remaining": res["remaining"],
    }


def _discover_indexed_buscalibre_urls(series_title: str, publishers: list[str]) -> list[dict]:
    """Busca (best-effort, máximo 2 consultas cortas) URLs reales /libro-.../p/... indexadas de buscalibre.cl."""
    import urllib.parse

    clean_series = (series_title or "").split("—")[0].split(" - ")[0]
    clean_series = re.sub(r"\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*\d+.*$", "", clean_series, flags=re.IGNORECASE).strip()
    if not clean_series:
        return []

    queries: list[str] = []
    uniq_pubs = []
    for p in publishers:
        pc = re.sub(r"\b(?:arg|esp|mex|comics|editorial)\b", "", (p or ""), flags=re.IGNORECASE).strip()
        if pc and pc.lower() not in [x.lower() for x in uniq_pubs]:
            uniq_pubs.append(pc)
    if uniq_pubs:
        for pc in uniq_pubs[:2]:
            queries.append(f"buscalibre.cl {clean_series} {pc}")
    else:
        queries.append(f"buscalibre.cl {clean_series}")

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "es-CL,es;q=0.9",
    }
    found: list[dict] = []
    seen: set[str] = set()
    for q in queries:
        try:
            with httpx.Client(timeout=8.0, follow_redirects=True) as client:
                r = client.get("https://espanol.search.yahoo.com/search", params={"p": q}, headers=headers)
            if r.status_code != 200 or not r.text:
                continue
            for m in re.finditer(r"buscalibre\.cl%2flibro-[^\"'\s<>&/]+%2fp%2f\d+|buscalibre\.cl/libro-[^\"'\s<>&/]+/p/\d+", r.text, flags=re.IGNORECASE):
                raw_u = urllib.parse.unquote(m.group(0))
                full_u = raw_u if raw_u.startswith("http") else f"https://www.{raw_u.lstrip('/')}"
                full_u = full_u.split("?")[0]
                if full_u not in seen and "/libro-" in full_u.lower() and "/p/" in full_u.lower():
                    seen.add(full_u)
                    found.append({"url": full_u, "slug": full_u.split("/libro-", 1)[-1].split("/p/")[0]})
                    if len(found) >= 15:
                        return found
        except Exception:
            continue
    return found


@router.post("/buscalibre-lookup")
def gemini_buscalibre_lookup(
    body: BuscalibreLookupBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Busca precios CLP, URLs directas verificadas /p/ y consultas precisas por tomo en Buscalibre Chile usando Gemini."""
    import urllib.parse
    from app.api.routes.reference_pricing import (
        build_buscalibre_search_url,
        ensure_buscalibre_affiliate_url,
        get_ref_pricing_config,
    )

    cfg = get_ref_pricing_config(db)
    aff_id = cfg.get("affiliate_id") or "eca8fc2a1ffd96a20372"

    vol_specs: list[dict] = []
    if body.volumes:
        for v in body.volumes[:25]:
            lbl = (v.volume_label or "").strip()
            if lbl:
                vol_specs.append(
                    {
                        "volume_label": lbl,
                        "publisher": (v.publisher or body.publisher or "").strip(),
                        "language": (v.language or "Español").strip(),
                    }
                )
    else:
        for vl in body.volume_labels[:25]:
            lbl = (vl or "").strip()
            if lbl:
                vol_specs.append({"volume_label": lbl, "publisher": (body.publisher or "").strip(), "language": "Español"})

    if not vol_specs:
        vol_specs = [{"volume_label": "Tomo único", "publisher": (body.publisher or "").strip(), "language": "Español"}]

    pubs_in = [vs["publisher"] for vs in vol_specs if vs.get("publisher")]
    indexed_cands = _discover_indexed_buscalibre_urls(body.title, pubs_in)
    cand_urls_set = {c["url"].rstrip("/").lower() for c in indexed_cands}

    spec_lines = [
        f"- {vs['volume_label']} (Editorial: {vs['publisher'] or 'desconocida'} · Idioma: {vs['language']})"
        for vs in vol_specs
    ]
    cands_block = ""
    if indexed_cands:
        cands_block = (
            "\nEnlaces directos REALES `/p/` encontrados en índice público (úsalos en `ref_url` SOLO si coinciden exactamente con el tomo y editorial):\n"
            + "\n".join(f"- {c['url']}" for c in indexed_cands)
            + "\n"
        )

    prompt = (
        f"Serie: '{body.title}'\nTomos a buscar en Buscalibre Chile (buscalibre.cl):\n"
        + "\n".join(spec_lines)
        + cands_block
        + "\nReferencia de mercado Chile: Ivrea Arg ~$11.990, Panini Mex ~$11.990, Norma/Planeta ~$14.990, VIZ/Kodansha ~$15.990-$16.990, Image/DC/Marvel ~$18.990-$19.990.\n"
        "Para cada tomo devuelve:\n"
        "- `ref_price`: precio CLP realista en Buscalibre Chile (entero).\n"
        "- `ref_url`: link directo REAL `https://www.buscalibre.cl/libro-.../p/...` SOLO si apareció en Google Search o en la lista de arriba (si no, null).\n"
        "- `search_query`: consulta óptima para `buscalibre.cl/libros/search?q=...` (sin palabras basura como 'Arg' o 'Mex', usa número de tomo y editorial limpia, o idioma si es inglés).\n"
        "Responde EXCLUSIVAMENTE un JSON válido:\n"
        '{"items":[{"volume_label":"Tomo 1","ref_price":11990,"ref_url":null,"search_query":"To Your Eternity 01 Ivrea","note":"ok"}]}'
    )
    res = call_gemini_core(
        db,
        parts=[{"text": prompt}],
        system_instruction=(
            "Eres un investigador de precios y catálogo de Buscalibre Chile. "
            "Si cuentas con Google Search, verifica precios y URLs reales /p/ en buscalibre.cl. "
            "NUNCA inventes una URL /libro-.../p/... que no esté en los resultados reales o en los candidatos proporcionados. Solo JSON válido."
        ),
        title=f"Buscalibre: {body.title[:45]} ({len(vol_specs)} tomo/s)",
        prompt_preview=prompt[:200],
        model=body.model,
        response_mime_type="application/json",
        use_google_search=True,
        temperature=0.15,
        max_output_tokens=3072,
        prefer_fast=True,
    )
    try:
        parsed = _extract_json_payload(res["text"])
        raw_items = parsed.get("items", []) if isinstance(parsed, dict) else (parsed if isinstance(parsed, list) else [])
    except Exception:
        raw_items = []

    grounding_bl = [u for u in res.get("grounding_urls", []) if "buscalibre.cl" in u.lower()]
    allowed_exact_urls = cand_urls_set | {u.split("?")[0].rstrip("/").lower() for u in grounding_bl if "/p/" in u.lower()}

    by_label: dict[str, dict] = {}
    for it in raw_items:
        if not isinstance(it, dict):
            continue
        vl = str(it.get("volume_label") or "").strip()
        if vl:
            by_label[vl.lower()] = it

    out_items: list[dict] = []
    direct_matches = 0
    for vs in vol_specs:
        vl = vs["volume_label"]
        tomo_pub = vs["publisher"] or body.publisher
        found = by_label.get(vl.lower())
        if not found:
            n_target = _num_from_label(vl)
            if n_target < 999999:
                for k, cand in by_label.items():
                    if _num_from_label(k) == n_target:
                        found = cand
                        break
        ref_price: int | None = None
        verified_direct_url: str | None = None
        search_q = ""
        note = ""
        if found:
            try:
                rp = int(round(float(found.get("ref_price")))) if found.get("ref_price") is not None else None
                if rp and 500 <= rp <= 500000:
                    ref_price = rp
            except Exception:
                ref_price = None
            ru = str(found.get("ref_url") or "").strip().split("?")[0]
            if ru.startswith("https://") and "/libro-" in ru.lower() and "/p/" in ru.lower() and ru.rstrip("/").lower() in allowed_exact_urls:
                verified_direct_url = ru
            search_q = str(found.get("search_query") or "").strip()[:120]
            note = str(found.get("note") or "")[:120]

        if verified_direct_url:
            direct_matches += 1
            final_url = ensure_buscalibre_affiliate_url(verified_direct_url, aff_id)
        elif search_q:
            final_url = f"https://www.buscalibre.cl/libros/search?q={urllib.parse.quote(search_q)}&afiliado={urllib.parse.quote(aff_id)}"
        else:
            final_url = build_buscalibre_search_url(body.title, vl, tomo_pub, affiliate_id=aff_id)

        out_items.append(
            {
                "volume_label": vl,
                "ref_price": ref_price,
                "ref_url": final_url,
                "is_exact_url": bool(verified_direct_url),
                "ref_source": "buscalibre_exact" if verified_direct_url else "gemini_buscalibre",
                "note": note,
            }
        )

    trace = list(res.get("trace", []))
    trace.append(
        {
            "ts": datetime.now().strftime("%H:%M:%S"),
            "stage": "buscalibre_links",
            "status": "ok" if direct_matches > 0 else "info",
            "message": (
                f"Enlaces listos: {direct_matches} directo(s) /p/ verificados · "
                f"{len(out_items) - direct_matches} búsqueda(s) optimizadas por Gemini con afiliado"
                + (f" (índice público: {len(indexed_cands)} candidato/s)" if indexed_cands else "")
            ),
        }
    )

    return {
        "ok": True,
        "affiliate_id": aff_id,
        "items": out_items,
        "direct_matches": direct_matches,
        "grounding_buscalibre_urls": [ensure_buscalibre_affiliate_url(u, aff_id) for u in grounding_bl[:15]],
        "used_google_search": res.get("used_google_search", False),
        "model": res["model"],
        "trace": trace,
        "usage": res["usage"],
        "remaining": res["remaining"],
    }


ALPACACHINO_SEP = "‐---------------------------------"
ALPACACHINO_IG_URL = "https://www.instagram.com/alpacachino_store?igsh=MXBiY2hodjl3bWRubA=="
ALPACACHINO_MARKETPLACE_URL = "https://www.facebook.com/marketplace/profile/1146411844/?ref=permalink&mibextid=dXMIcH"
ALPACACHINO_FB_PAGE_URL = "https://www.facebook.com/profile.php?id=61595944425685"
ALPACACHINO_WHATSAPP_URL = "https://chat.whatsapp.com/FNyxEV3qlxrJ4jiUUHlmbn"
ALPACACHINO_PERMUTA_URL = "https://docs.google.com/document/d/17ZQZh1RYpFP8quO-3CG_R3krA5nUmtX2btYYxa21vpw/edit?usp=drivesdk"
ALPACACHINO_DESC_MAX_CHARS = 2120


def _fmt_clp(value: int) -> str:
    return f"${int(value):,}".replace(",", ".")


def _strip_trailing_hashtags_and_seps(text_block: str) -> str:
    lines = text_block.rstrip().splitlines()
    while lines:
        s = lines[-1].strip()
        if not s:
            lines.pop()
            continue
        if re.fullmatch(r"[\-‐–—=]{5,}", s):
            lines.pop()
            continue
        tokens = s.split()
        if tokens and all(t.startswith("#") and len(t) > 1 for t in tokens):
            lines.pop()
            continue
        break
    return "\n".join(lines).rstrip()


def _build_alpacachino_footer(sku: Optional[str], current_description: Optional[str]) -> str:
    """Preserva el bloque oficial de links/políticas de Alpacachino Store (o lo reconstruye si falta)."""
    from app.core.config import settings

    site_url = (settings.PUBLIC_SITE_URL or "https://alpacachino-store.vercel.app").rstrip("/")
    sku_clean = (sku or "").strip()
    store_url = f"{site_url}/producto/{sku_clean}" if sku_clean else f"{site_url}/"

    cur = (current_description or "").strip()
    marker = "REGALOS Y MAS!"
    if cur and marker in cur and ("chat.whatsapp.com" in cur or "instagram.com" in cur):
        tail = _strip_trailing_hashtags_and_seps(cur[cur.index(marker) :])
        if sku_clean and "/producto/" not in tail:
            tail = re.sub(
                re.escape(site_url) + r"/?(?=\s|$)",
                store_url,
                tail,
                count=1,
            )
        if "61595944425685" not in tail and "página de facebook" not in tail.lower() and "pagina de facebook" not in tail.lower():
            fb_page_block = f"Página de Facebook:\n{ALPACACHINO_FB_PAGE_URL}\n{ALPACACHINO_SEP}\n"
            wa_match = re.search(r"(?im)^WhatsApp\s+community\b", tail)
            if wa_match:
                tail = tail[: wa_match.start()] + fb_page_block + tail[wa_match.start() :]
            else:
                mp_match = re.search(r"(?im)^Medios\s+de\s+Pago:", tail)
                if mp_match:
                    tail = tail[: mp_match.start()] + fb_page_block + tail[mp_match.start() :]
                else:
                    tail = f"{tail}\n{ALPACACHINO_SEP}\n{fb_page_block.rstrip()}"
        return tail

    return "\n".join([
        "REGALOS Y MAS!",
        "Pagina de instagram:",
        "Alpacachino_store",
        ALPACACHINO_IG_URL,
        ALPACACHINO_SEP,
        "Tienda Web Oficial:",
        store_url,
        ALPACACHINO_SEP,
        "Marketplace ",
        ALPACACHINO_MARKETPLACE_URL,
        ALPACACHINO_SEP,
        "Página de Facebook:",
        ALPACACHINO_FB_PAGE_URL,
        ALPACACHINO_SEP,
        "WhatsApp community ",
        ALPACACHINO_WHATSAPP_URL,
        ALPACACHINO_SEP,
        "Permuta:",
        ALPACACHINO_PERMUTA_URL,
        ALPACACHINO_SEP,
        "Medios de Pago:",
        "Efectivo",
        "Deposito",
        "Mercado pago",
        "Crypto",
        "Paypal",
        "Permuta, Permuta + otro medio",
    ])


def _clean_gemini_intro(raw_intro: str) -> str:
    """Elimina duplicados de [Santiago], precios, links o hashtags si Gemini los incluyó en intro."""
    s = (raw_intro or "").strip()
    if "REGALOS Y MAS!" in s:
        s = s[: s.index("REGALOS Y MAS!")].strip()
    clean_lines: list[str] = []
    for ln in s.splitlines():
        st = ln.strip()
        if not st:
            if clean_lines and clean_lines[-1] != "":
                clean_lines.append("")
            continue
        if re.match(r"^\[santiago\]\s*$", st, flags=re.IGNORECASE):
            continue
        if re.match(r"^(valor\s+a|precio\s+total:|info:|entregas\s+y\s+env[ií]os:|detalle\s+por\s+tomo:)", st, flags=re.IGNORECASE):
            continue
        if re.fullmatch(r"[\-‐–—=]{5,}", st):
            continue
        tokens = st.split()
        if tokens and all(t.startswith("#") and len(t) > 1 for t in tokens):
            continue
        if re.search(r"https?://", st):
            continue
        clean_lines.append(st)
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(clean_lines).strip())
    return out.strip()


def _normalize_hashtags(raw: object, title: str, publisher: Optional[str]) -> str:
    tags: list[str] = []
    seen: set[str] = set()

    def _add(tag: str) -> None:
        t = re.sub(r"[^0-9A-Za-zÁÉÍÓÚáéíóúÑñ_]", "", tag.lstrip("#"))
        if not t:
            return
        key = t.lower()
        if key in seen:
            return
        seen.add(key)
        tags.append(f"#{t}")

    _add("AlpacachinoStore")
    if isinstance(raw, list):
        for item in raw:
            _add(str(item))
    elif isinstance(raw, str):
        found = re.findall(r"#[0-9A-Za-zÁÉÍÓÚáéíóúÑñ_]+", raw)
        if found:
            for item in found:
                _add(item)
        else:
            for tok in re.split(r"[\s,]+", raw):
                _add(tok)

    # Completar con etiquetas seguras si Gemini devolvió menos de 5
    title_slug = re.sub(r"[^0-9A-Za-zÁÉÍÓÚáéíóúÑñ]", "", title.split("—")[0].split("-")[0])[:24]
    pub_slug = re.sub(r"[^0-9A-Za-zÁÉÍÓÚáéíóúÑñ]", "", (publisher or ""))[:24]
    for fallback in (title_slug, pub_slug, "MangasChile", "ComicsChile", "ColeccionistasChile"):
        if len(tags) >= 5:
            break
        if fallback:
            _add(fallback)
    return " ".join(tags[:5])


def _assemble_alpacachino_description(
    *,
    title: str,
    author: Optional[str],
    publisher: Optional[str],
    price_clp: int,
    sell_separately: bool,
    sale_mode: Optional[str] = None,
    avail: list[dict],
    series_info: dict,
    ref_total_price: Optional[int],
    savings_percent: Optional[int],
    sku: Optional[str],
    current_description: Optional[str],
    intro: str,
    hashtags: str,
) -> str:
    """Ensambla la plantilla oficial de Alpacachino Store conservando SIEMPRE links y políticas."""
    include_ref = bool(series_info.get("include_ref_price_in_desc", True))
    include_info = bool(series_info.get("include_series_info_in_desc", True))
    synopsis_full = re.sub(r"\s+", " ", str(series_info.get("synopsis") or "")).strip()
    sm = (
        sale_mode
        if sale_mode in ("separable", "lot_only", "single_volume")
        else ("lot_only" if not sell_separately else "separable")
    )
    eff_sell_sep = sm != "lot_only"

    intro_clean = _clean_gemini_intro(intro)
    if not intro_clean:
        intro_clean = (
            "Tengo este tomo único (historia completa) a la venta"
            if sm == "single_volume"
            else (
                "Tengo este lote a la venta"
                if len(avail) >= 2
                else "Tengo este ejemplar disponible en Alpacachino Store"
            )
        )

    header_lines: list[str] = ["[Santiago]", intro_clean]
    if price_clp > 0:
        header_lines.append(f"Valor a {_fmt_clp(price_clp)}")
    if sm == "single_volume":
        header_lines.append("📘 Tomo único — Historia completa (venta individual).")
    elif len(avail) > 1 or sm == "lot_only":
        header_lines.append(
            "✅ Modalidad de venta: disponibles juntos o por separado."
            if eff_sell_sep
            else "⚠️ Modalidad de venta: SOLO lote completo (no se venden tomos por separado)."
        )
    header_lines.extend([
        "También acepto permutas, abajo dejo lista",
        "Entrego en estación de metro a convenir",
        "Hago envíos con previo deposito (Blue Express / Starken a todo Chile).",
        "Todos los mangas van con bolsitas",
        "Puedo hacer link de mercado pago! Asi puedes pagar en cuotas pedir envio etc (19% extra) :D",
        "Info:",
    ])

    vol_lines: list[str] = []
    if avail:
        for it in avail[:30]:
            lbl = str(it.get("volume_label") or "Tomo").strip()
            pub = str(it.get("publisher") or "").strip()
            lang = str(it.get("language") or "Español").strip()
            up = int(round(float(it.get("unit_price") or 0)))
            cond = str(it.get("condition") or "Buen estado").strip()
            det = str(it.get("details") or "").strip()
            meta_parts = [x for x in (pub, lang if lang and lang.lower() != "español" else "") if x]
            meta = f" ({' · '.join(meta_parts)})" if meta_parts else ""
            p_txt = f" — {_fmt_clp(up)}" if (up > 0 and (eff_sell_sep or len(avail) <= 1)) else ""
            d_txt = f" ({cond}: {det})" if det else (f" ({cond})" if cond and cond != "Buen estado" else "")
            vol_lines.append(f"• {lbl}{meta}{p_txt}{d_txt}")
        if len(avail) > 30:
            vol_lines.append(f"• … y {len(avail) - 30} tomo(s) más")
    else:
        summary_bits = [title.strip()]
        if author and author.strip():
            summary_bits.append(author.strip())
        if publisher and publisher.strip():
            summary_bits.append(publisher.strip())
        summary_bits.append("Buen estado")
        if price_clp > 0:
            summary_bits.append(_fmt_clp(price_clp))
        vol_lines = [", ".join(summary_bits)]

    ref_line = ""
    if include_ref and ref_total_price and int(ref_total_price) > price_clp > 0:
        ref_val = int(ref_total_price)
        diff = ref_val - price_clp
        pct = int(savings_percent) if (savings_percent and savings_percent > 0) else int(round((diff / ref_val) * 100))
        ref_line = f"💰 Referencia Buscalibre: {_fmt_clp(ref_val)} (ahorras {_fmt_clp(diff)} · -{pct}% vs tienda)"

    footer = _build_alpacachino_footer(sku, current_description)
    tags_line = _normalize_hashtags(hashtags, title, publisher)

    def _render(cur_intro: str, cur_vol_lines: list[str], cur_synopsis: str) -> str:
        cur_header = list(header_lines)
        cur_header[1] = cur_intro
        info_parts: list[str] = []
        if avail:
            info_parts.append("Detalle por tomo:\n" + "\n".join(cur_vol_lines))
        else:
            info_parts.append("\n".join(cur_vol_lines))
        if ref_line:
            info_parts.append(ref_line)
        if cur_synopsis:
            info_parts.append(f"📖 Sobre la serie: {cur_synopsis}")
        parts = [
            "\n".join(cur_header),
            ALPACACHINO_SEP,
            "\n\n".join(info_parts),
            ALPACACHINO_SEP,
            footer,
        ]
        if tags_line:
            parts.append(f"\n{tags_line}")
        return "\n".join(parts).strip()

    cur_intro = intro_clean
    cur_vols = list(vol_lines)
    cur_syn = synopsis_full[:320] if (include_info and synopsis_full) else ""
    out = _render(cur_intro, cur_vols, cur_syn)

    # Recorta primero la sinopsis, luego la intro y finalmente la lista larga; NUNCA el footer/links.
    if len(out) > ALPACACHINO_DESC_MAX_CHARS and cur_syn:
        overflow = len(out) - ALPACACHINO_DESC_MAX_CHARS
        keep = max(0, len(cur_syn) - overflow - 3)
        cur_syn = (cur_syn[:keep].rsplit(" ", 1)[0].rstrip(".,;:") + "…") if keep >= 50 else ""
        out = _render(cur_intro, cur_vols, cur_syn)

    if len(out) > ALPACACHINO_DESC_MAX_CHARS and len(cur_intro) > 90:
        overflow = len(out) - ALPACACHINO_DESC_MAX_CHARS
        keep = max(70, len(cur_intro) - overflow - 3)
        cur_intro = cur_intro[:keep].rsplit(" ", 1)[0].rstrip(".,;:") + "…"
        out = _render(cur_intro, cur_vols, cur_syn)

    while len(out) > ALPACACHINO_DESC_MAX_CHARS and len(cur_vols) > 3:
        cur_vols = cur_vols[:-2] + [f"• … y {len(avail) - (len(cur_vols) - 2)} tomo(s) más"]
        out = _render(cur_intro, cur_vols, cur_syn)

    return out


@router.post("/generate-description")
def gemini_generate_description(
    body: GenerateDescriptionBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Genera intro + hashtags con Gemini y ensambla SIEMPRE la plantilla oficial con links y políticas."""
    avail = [it for it in (body.lot_items or []) if not bool(it.get("is_sold"))]
    sold_count = sum(1 for it in (body.lot_items or []) if bool(it.get("is_sold")))
    si = body.series_info or {}
    price_clp = int(round(body.price))
    eff_sale_mode = (
        body.sale_mode
        if body.sale_mode in ("separable", "lot_only", "single_volume")
        else ("lot_only" if not body.sell_separately else "separable")
    )

    if eff_sale_mode == "single_volume":
        modality_ctx = "Modalidad: TOMO ÚNICO (historia completa en un solo volumen, venta individual). Destaca brevemente que es autoconclusivo / historia completa."
    elif len(avail) > 1 or eff_sale_mode == "lot_only":
        modality_ctx = (
            "Modalidad: disponibles juntos o por separado."
            if eff_sale_mode != "lot_only"
            else "Modalidad: solo lote completo."
        )
    else:
        modality_ctx = ""

    ctx_parts = [
        f"Producto: {body.title}",
        f"Autor: {body.author or 'No especificado'}",
        f"Editorial: {body.publisher or 'No especificada'}",
        f"Cantidad de tomos disponibles: {len(avail)}" if avail else "",
        f"Tomos ya vendidos (no mencionar como disponibles): {sold_count}" if sold_count else "",
        modality_ctx,
    ]
    if si.get("synopsis"):
        ctx_parts.append(f"Contexto de la obra: {str(si['synopsis'])[:300]}")

    prompt = (
        "Escribe SOLO un gancho comercial breve y 5 hashtags para Alpacachino Store (Chile) sobre:\n\n"
        + "\n".join([p for p in ctx_parts if p])
        + "\n\nDevuelve ÚNICAMENTE un JSON válido con esta forma exacta:\n"
        '{"intro": "1 párrafo breve y atractivo en español de Chile (máx 260 caracteres)", '
        '"hashtags": "#AlpacachinoStore #Tag2 #Tag3 #Tag4 #Tag5"}\n\n'
        "Reglas estrictas:\n"
        "- En `intro`: tono cercano y profesional de coleccionista en Chile (sin exagerar ni sonar spam). Menciona la obra, edición/autor/editorial si aplica.\n"
        "- En `intro` NO incluyas `[Santiago]`, precios, links, envíos, Metro, Mercado Pago, lista de tomos ni hashtags (el sistema agrega automáticamente toda la plantilla oficial con links y políticas).\n"
        "- En `hashtags`: exactamente 5 hashtags en una sola línea, empezando con `#AlpacachinoStore`."
    )
    res = call_gemini_core(
        db,
        parts=[{"text": prompt}],
        system_instruction="Eres el redactor comercial de Alpacachino Store (tienda chilena de mangas y cómics). Responde únicamente JSON válido.",
        title=f"Descripción: {body.title[:45]}",
        prompt_preview=prompt[:200],
        model=body.model,
        temperature=0.55,
        max_output_tokens=512,
        response_mime_type="application/json",
        prefer_fast=True,
    )

    intro = ""
    hashtags_raw: object = ""
    try:
        parsed = _extract_json_payload(res["text"])
        if isinstance(parsed, dict):
            intro = str(parsed.get("intro") or parsed.get("gancho") or parsed.get("description") or "").strip()
            hashtags_raw = parsed.get("hashtags") or ""
        else:
            intro = str(res["text"] or "").strip()
    except Exception:
        intro = str(res["text"] or "").strip()

    final_desc = _assemble_alpacachino_description(
        title=body.title,
        author=body.author,
        publisher=body.publisher,
        price_clp=price_clp,
        sell_separately=body.sell_separately,
        sale_mode=eff_sale_mode,
        avail=avail,
        series_info=si,
        ref_total_price=body.ref_total_price,
        savings_percent=body.savings_percent,
        sku=body.sku,
        current_description=body.current_description,
        intro=intro,
        hashtags=str(hashtags_raw) if not isinstance(hashtags_raw, list) else " ".join(str(x) for x in hashtags_raw),
    )
    return {
        "ok": True,
        "description": final_desc,
        "intro": _clean_gemini_intro(intro),
        "hashtags": _normalize_hashtags(hashtags_raw, body.title, body.publisher),
        "model": res["model"],
        "trace": res.get("trace", []),
        "usage": res["usage"],
        "remaining": res["remaining"],
    }


@router.post("/suggest-reply")
def gemini_suggest_reply(
    body: SuggestReplyBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    """Sugiere una respuesta lista para enviar en chat web, Marketplace, Instagram o Correo usando stock real de Supabase."""
    product_ctx = ""
    if body.product_sku:
        try:
            row = db.execute(
                text(
                    "SELECT p.id, p.title, p.price, p.publisher, p.is_active, COALESCE(i.quantity, 0), COALESCE(p.sell_separately, true), COALESCE(p.sale_mode, 'separable') "
                    "FROM products p LEFT JOIN inventory i ON i.product_id = p.id "
                    "WHERE p.sku = :sku LIMIT 1"
                ),
                {"sku": body.product_sku.strip()},
            ).fetchone()
            if row:
                pid, ptitle, pprice, ppub, pactive, pqty, psell_sep, psale_mode = row
                avail_vols = [
                    r[0]
                    for r in db.execute(
                        text("SELECT volume_label FROM product_lot_items WHERE product_id = :pid AND is_sold = false ORDER BY position ASC LIMIT 30"),
                        {"pid": pid},
                    ).fetchall()
                ]
                status_txt = "DISPONIBLE" if (pactive and int(pqty) > 0) else "VENDIDO / AGOTADO"
                if psale_mode == "single_volume":
                    mod_txt = "Tomo único — Historia completa (venta individual)"
                elif psale_mode == "lot_only" or not psell_sep:
                    mod_txt = "SOLO LOTE COMPLETO (NO se venden por separado)"
                else:
                    mod_txt = "Se venden juntos o por separado"
                product_ctx = (
                    f"Datos reales en tienda ({body.product_sku}): {ptitle} | Editorial: {ppub or '-'} | "
                    f"Precio: ${int(float(pprice or 0)):,} CLP | Estado: {status_txt} (stock {int(pqty)}) | Modalidad: {mod_txt}".replace(",", ".")
                )
                if avail_vols:
                    product_ctx += f" | Tomos disponibles: {', '.join(avail_vols)}"
        except Exception:
            pass

    history_lines = []
    for m in (body.messages or [])[-10:]:
        sender = str(m.get("sender") or m.get("role") or "cliente")
        txt = str(m.get("body") or m.get("text") or "").strip()
        if txt:
            history_lines.append(f"- {sender}: {txt[:400]}")

    prompt = (
        f"Canal: {body.channel} | Cliente: {body.customer_name or 'Cliente'}\n"
        + (f"Asunto: {body.subject}\n" if body.subject else "")
        + (f"Producto consultado: {body.product_title}\n" if body.product_title else "")
        + (f"{product_ctx}\n" if product_ctx else "")
        + f"Tono deseado: {body.tone}\n"
        + (f"Instrucción extra: {body.extra_instruction}\n" if body.extra_instruction else "")
        + "Conversación / mensaje:\n"
        + ("\n".join(history_lines) if history_lines else "(Sin historial previo)")
        + "\n\nRedacta UNA sola respuesta breve, clara y natural en español de Chile, lista para enviar directamente "
        "(sin comillas, sin explicar qué hiciste). Si preguntan por envíos, menciona Blue Express o Starken a todo Chile "
        "y entregas en Metro Santiago. Si el producto figura agotado, indícalo amablemente."
    )
    res = call_gemini_core(
        db,
        parts=[{"text": prompt}],
        system_instruction="Eres atención al cliente de Alpacachino Store (Chile). Responde breve, cercano, honesto y usando solo datos confirmados.",
        title=f"Respuesta ({body.channel}): {(body.customer_name or body.product_title or 'Cliente')[:35]}",
        prompt_preview=prompt[:200],
        model=body.model,
        temperature=0.55,
        max_output_tokens=1024,
        prefer_fast=True,
    )
    return {
        "ok": True,
        "reply": res["text"].strip(),
        "model": res["model"],
        "trace": res.get("trace", []),
        "usage": res["usage"],
        "remaining": res["remaining"],
    }
