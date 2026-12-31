"""Integración con Ollama Local + Respaldo Automático de Gemini (0 créditos).

Conecta la API de Alpacachino Store (Render) con la instancia local de Ollama
expuesta de forma segura mediante el puente autenticado (`ollama_bridge.py`) y
Cloudflare Tunnel (`https://ollama.alpacachino.com`).

Seguridad:
  - Todos los endpoints `/admin/integrations/ollama/*` requieren `require_admin`.
  - Validación anti-SSRF en `base_url` (solo HTTPS público o localhost/127.0.0.1).
  - El secreto `X-Alpacachino-Ollama-Secret` nunca se expone en texto plano.
  - RLS habilitado en `ollama_integration_config` y `ollama_usage_logs`.
"""

from __future__ import annotations

import ipaddress
import json
import time
from datetime import datetime, timezone
from typing import Callable, Optional
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/ollama", tags=["ollama"])

DEFAULT_OLLAMA_URL = "https://ollama.alpacachino.com"
DEFAULT_OLLAMA_MODEL = "mistral:7b"
SECRET_HEADER = "X-Alpacachino-Ollama-Secret"
FALLBACK_HTTP_STATUSES = frozenset({429, 500, 502, 503, 504})

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS ollama_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        base_url text NOT NULL DEFAULT 'https://ollama.alpacachino.com',
        auth_secret text,
        default_model text NOT NULL DEFAULT 'mistral:7b',
        fallback_on_gemini_error boolean NOT NULL DEFAULT true,
        timeout_seconds integer NOT NULL DEFAULT 45,
        system_instruction text,
        is_connected boolean NOT NULL DEFAULT false,
        installed_models_json text NOT NULL DEFAULT '[]',
        last_test_ok boolean,
        last_test_detail text,
        last_test_at timestamptz,
        total_requests integer NOT NULL DEFAULT 0,
        total_fallback_rescues integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE ollama_integration_config ENABLE ROW LEVEL SECURITY",
    """
    CREATE TABLE IF NOT EXISTS ollama_usage_logs (
        id serial PRIMARY KEY,
        source text NOT NULL DEFAULT 'manual',
        model text NOT NULL,
        title text,
        prompt_preview text,
        response_text text,
        prompt_tokens integer NOT NULL DEFAULT 0,
        output_tokens integer NOT NULL DEFAULT 0,
        latency_ms integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'ok',
        error_message text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE ollama_usage_logs ENABLE ROW LEVEL SECURITY",
]

_DEFAULT_SYSTEM_INSTRUCTION = (
    "Eres el asistente IA local de Alpacachino Store (tienda chilena de manga y cómics). "
    "Responde siempre en español claro, útil y conciso. "
    "Si se solicita JSON, responde únicamente JSON válido sin texto adicional ni bloques markdown."
)


# ── Helpers puros (testeables sin DB ni red) ─────────────────────────────────

def _mask_secret(secret: str | None) -> str | None:
    if not secret:
        return None
    s = str(secret).strip()
    if not s:
        return None
    if len(s) <= 8:
        return "•" * len(s)
    return f"{s[:4]}••••{s[-4:]}"


def _validate_ollama_url(url: str) -> str:
    """Valida la URL del puente Ollama evitando SSRF hacia IPs privadas/metadata."""
    raw = (url or "").strip().rstrip("/")
    if not raw:
        raise ValueError("La URL de Ollama no puede estar vacía.")
    parsed = urlparse(raw)
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("La URL de Ollama debe incluir un host válido.")

    if host in ("127.0.0.1", "localhost"):
        if scheme not in ("http", "https"):
            raise ValueError("Solo se permiten esquemas http/https para localhost.")
        return raw

    if scheme != "https":
        raise ValueError(
            "Para hosts remotos, la URL de Ollama debe usar HTTPS (ej: https://ollama.alpacachino.com)."
        )

    # Si el host es una IP literal, bloquear rangos privados, link-local y metadata
    try:
        ip = ipaddress.ip_address(host)
        if (
            ip.is_private
            or ip.is_link_local
            or ip.is_loopback
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise ValueError(f"Dirección IP no permitida para Ollama remoto: {host}")
    except ValueError as exc:
        if "no permitida" in str(exc):
            raise
        # Hostname normal (no IP literal)

    return raw


def should_trigger_ollama_fallback(
    last_status: int,
    parts: list[dict],
    fallback_enabled: bool,
    has_base_url: bool,
) -> tuple[bool, str]:
    """Determina si corresponde rescatar un fallo de Gemini usando Ollama local."""
    if not fallback_enabled:
        return False, "fallback_disabled"
    if not has_base_url:
        return False, "missing_base_url"
    for part in parts or []:
        if isinstance(part, dict) and ("inline_data" in part or "file_data" in part):
            return False, "vision_parts_not_supported"
    if int(last_status or 0) not in FALLBACK_HTTP_STATUSES:
        return False, f"status_not_retryable_{last_status}"
    return True, "ok"


def build_ollama_chat_payload(
    prompt: str,
    system_instruction: str,
    model: str,
    *,
    response_mime_type: str | None = None,
    temperature: float = 0.3,
    max_tokens: int = 2048,
    history: list[dict] | None = None,
) -> dict:
    """Construye el payload estándar para POST /api/chat de Ollama."""
    messages: list[dict] = []
    if system_instruction and system_instruction.strip():
        messages.append({"role": "system", "content": system_instruction.strip()})

    for turn in history or []:
        if not isinstance(turn, dict):
            continue
        raw_role = str(turn.get("role") or "user").strip().lower()
        role = "assistant" if raw_role in ("model", "assistant") else "user"
        content = str(turn.get("text") or turn.get("content") or "").strip()
        if content:
            messages.append({"role": role, "content": content})

    messages.append({"role": "user", "content": str(prompt or "").strip()})

    payload: dict = {
        "model": (model or DEFAULT_OLLAMA_MODEL).strip(),
        "stream": False,
        "messages": messages,
        "options": {
            "temperature": float(temperature),
            "num_predict": int(max_tokens),
        },
    }
    if (response_mime_type or "").strip().lower() == "application/json":
        payload["format"] = "json"
    return payload


def _parse_models_payload(raw_models: list[dict]) -> list[dict]:
    parsed: list[dict] = []
    for item in raw_models or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("model") or "").strip()
        if not name:
            continue
        size_bytes = int(item.get("size") or 0)
        details = item.get("details") or {}
        if not isinstance(details, dict):
            details = {}
        parsed.append(
            {
                "name": name,
                "size_gb": round(size_bytes / (1024**3), 2) if size_bytes > 0 else 0.0,
                "parameter_size": str(details.get("parameter_size") or ""),
                "quantization": str(details.get("quantization_level") or ""),
                "family": str(details.get("family") or ""),
                "context_length": int(details.get("context_length") or 0),
                "capabilities": list(item.get("capabilities") or []),
            }
        )
    return parsed


# ── DB helpers ───────────────────────────────────────────────────────────────

def ensure_ollama_tables(db: Session) -> None:
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.execute(
        text(
            "INSERT INTO ollama_integration_config (id, base_url, default_model, system_instruction) "
            "VALUES (1, :url, :model, :sys) "
            "ON CONFLICT (id) DO NOTHING"
        ),
        {
            "url": DEFAULT_OLLAMA_URL,
            "model": DEFAULT_OLLAMA_MODEL,
            "sys": _DEFAULT_SYSTEM_INSTRUCTION,
        },
    )
    db.commit()


def _fetch_config_row(db: Session):
    ensure_ollama_tables(db)
    return db.execute(
        text(
            "SELECT id, base_url, auth_secret, default_model, fallback_on_gemini_error, "
            "timeout_seconds, system_instruction, is_connected, installed_models_json, "
            "last_test_ok, last_test_detail, last_test_at, total_requests, "
            "total_fallback_rescues, updated_at "
            "FROM ollama_integration_config WHERE id = 1"
        )
    ).fetchone()


def _serialize_config(row) -> dict:
    raw_models = []
    try:
        raw_models = json.loads(row[8] or "[]")
        if not isinstance(raw_models, list):
            raw_models = []
    except Exception:
        raw_models = []
    return {
        "base_url": row[1] or DEFAULT_OLLAMA_URL,
        "has_auth_secret": bool(row[2] and str(row[2]).strip()),
        "auth_secret_masked": _mask_secret(row[2]),
        "default_model": row[3] or DEFAULT_OLLAMA_MODEL,
        "fallback_on_gemini_error": bool(row[4]),
        "timeout_seconds": int(row[5] or 45),
        "system_instruction": row[6] or _DEFAULT_SYSTEM_INSTRUCTION,
        "is_connected": bool(row[7]),
        "installed_models": raw_models,
        "last_test_ok": row[9],
        "last_test_detail": row[10],
        "last_test_at": row[11].isoformat() if row[11] else None,
        "total_requests": int(row[12] or 0),
        "total_fallback_rescues": int(row[13] or 0),
        "updated_at": row[14].isoformat() if row[14] else None,
    }


def _fetch_recent_logs(db: Session, limit: int = 25) -> list[dict]:
    rows = db.execute(
        text(
            "SELECT id, source, model, title, prompt_preview, response_text, "
            "prompt_tokens, output_tokens, latency_ms, status, error_message, created_at "
            "FROM ollama_usage_logs ORDER BY created_at DESC LIMIT :lim"
        ),
        {"lim": limit},
    ).fetchall()
    return [
        {
            "id": int(r[0]),
            "source": r[1] or "manual",
            "model": r[2] or "",
            "title": r[3] or "",
            "prompt_preview": r[4] or "",
            "response_text": r[5] or "",
            "prompt_tokens": int(r[6] or 0),
            "output_tokens": int(r[7] or 0),
            "latency_ms": int(r[8] or 0),
            "status": r[9] or "ok",
            "error_message": r[10],
            "created_at": r[11].isoformat() if r[11] else None,
        }
        for r in rows
    ]


def _build_auth_headers(auth_secret: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "AlpacachinoStore-API/1.0",
    }
    if auth_secret and str(auth_secret).strip():
        headers[SECRET_HEADER] = str(auth_secret).strip()
    return headers


# ── Runtime reusable helpers ─────────────────────────────────────────────────

def call_ollama_chat(
    db: Session,
    *,
    prompt: str,
    system_instruction: str = "",
    model: str | None = None,
    response_mime_type: str | None = None,
    temperature: float = 0.3,
    max_output_tokens: int = 2048,
    title: str = "Ollama Prompt",
    source: str = "manual",
    history: list[dict] | None = None,
    timeout_override: int | None = None,
) -> dict:
    """Ejecuta una consulta de texto en Ollama local vía puente autenticado."""
    row = _fetch_config_row(db)
    if row is None:
        raise RuntimeError("No se pudo cargar la configuración de Ollama.")

    base_url = _validate_ollama_url(row[1] or DEFAULT_OLLAMA_URL)
    auth_secret = (row[2] or "").strip()
    if not auth_secret and "127.0.0.1" not in base_url and "localhost" not in base_url:
        raise RuntimeError("Falta configurar el secreto del puente Ollama.")

    chosen_model = (model or row[3] or DEFAULT_OLLAMA_MODEL).strip()
    sys_inst = (system_instruction or row[6] or _DEFAULT_SYSTEM_INSTRUCTION).strip()
    timeout_s = max(5, min(int(timeout_override or row[5] or 45), 115))

    payload = build_ollama_chat_payload(
        prompt=prompt,
        system_instruction=sys_inst,
        model=chosen_model,
        response_mime_type=response_mime_type,
        temperature=temperature,
        max_tokens=max_output_tokens,
        history=history,
    )
    preview = (prompt or title).strip().replace("\n", " ")[:240]
    url = base_url.rstrip("/") + "/api/chat"
    t0 = time.perf_counter()

    try:
        with httpx.Client(timeout=float(timeout_s)) as client:
            resp = client.post(url, headers=_build_auth_headers(auth_secret), json=payload)
    except Exception as exc:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        err_msg = f"No se pudo conectar a Ollama ({base_url}): {str(exc)[:220]}"
        db.execute(
            text(
                "INSERT INTO ollama_usage_logs ("
                "  source, model, title, prompt_preview, latency_ms, status, error_message"
                ") VALUES (:src, :model, :title, :prev, :lat, 'error', :err)"
            ),
            {
                "src": source[:40],
                "model": chosen_model,
                "title": title[:120],
                "prev": preview,
                "lat": latency_ms,
                "err": err_msg[:400],
            },
        )
        db.commit()
        raise RuntimeError(err_msg) from exc

    latency_ms = int((time.perf_counter() - t0) * 1000)
    if resp.status_code != 200:
        err_body = (resp.text or "")[:240]
        err_msg = f"Ollama respondió HTTP {resp.status_code}: {err_body}"
        db.execute(
            text(
                "INSERT INTO ollama_usage_logs ("
                "  source, model, title, prompt_preview, latency_ms, status, error_message"
                ") VALUES (:src, :model, :title, :prev, :lat, 'error', :err)"
            ),
            {
                "src": source[:40],
                "model": chosen_model,
                "title": title[:120],
                "prev": preview,
                "lat": latency_ms,
                "err": err_msg[:400],
            },
        )
        db.commit()
        raise RuntimeError(err_msg)

    data = resp.json()
    reply_text = str(((data.get("message") or {}).get("content")) or data.get("response") or "").strip()
    if not reply_text:
        raise RuntimeError(f"Ollama ({chosen_model}) devolvió una respuesta vacía.")

    prompt_tokens = int(data.get("prompt_eval_count") or 0)
    output_tokens = int(data.get("eval_count") or 0)
    total_tokens = prompt_tokens + output_tokens

    db.execute(
        text(
            "INSERT INTO ollama_usage_logs ("
            "  source, model, title, prompt_preview, response_text, "
            "  prompt_tokens, output_tokens, latency_ms, status"
            ") VALUES (:src, :model, :title, :prev, :resp, :ptok, :otok, :lat, 'ok')"
        ),
        {
            "src": source[:40],
            "model": chosen_model,
            "title": title[:120],
            "prev": preview,
            "resp": reply_text[:8000],
            "ptok": prompt_tokens,
            "otok": output_tokens,
            "lat": latency_ms,
        },
    )
    rescue_inc = 1 if source == "gemini_fallback" else 0
    db.execute(
        text(
            "UPDATE ollama_integration_config SET "
            "  is_connected = true, "
            "  total_requests = total_requests + 1, "
            "  total_fallback_rescues = total_fallback_rescues + :rinc, "
            "  updated_at = now() "
            "WHERE id = 1"
        ),
        {"rinc": rescue_inc},
    )
    db.commit()

    return {
        "text": reply_text,
        "model": chosen_model,
        "prompt_tokens": prompt_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
        "latency_ms": latency_ms,
        "source": source,
    }


def try_ollama_fallback(
    db: Session,
    *,
    parts: list[dict],
    system_instruction: str,
    title: str,
    prompt_preview: str,
    response_mime_type: str | None,
    temperature: float,
    max_output_tokens: int,
    last_status: int,
    trace: list[dict],
    emit_fn: Optional[Callable[..., None]],
    remaining_summary: dict,
) -> dict | None:
    """Rescata llamadas de solo texto cuando Gemini falla con 429/500/502/503/504."""
    try:
        row = _fetch_config_row(db)
        if row is None:
            return None
        base_url = (row[1] or "").strip()
        fallback_enabled = bool(row[4])
        ok, reason = should_trigger_ollama_fallback(
            last_status=last_status,
            parts=parts,
            fallback_enabled=fallback_enabled,
            has_base_url=bool(base_url),
        )
        if not ok:
            if emit_fn is not None and reason == "vision_parts_not_supported":
                emit_fn(
                    "ollama_skip",
                    "info",
                    "Ollama local omitido: la consulta contiene imágenes binarias (solo respaldo de texto).",
                )
            return None

        text_parts = [
            str(p.get("text") or "").strip()
            for p in (parts or [])
            if isinstance(p, dict) and p.get("text")
        ]
        joined_prompt = "\n\n".join([t for t in text_parts if t]).strip()
        if not joined_prompt:
            return None

        chosen_model = str(row[3] or DEFAULT_OLLAMA_MODEL).strip()
        if emit_fn is not None:
            emit_fn(
                "ollama_fallback",
                "running",
                f"Gemini devolvió HTTP {last_status} → activando respaldo local Ollama ({chosen_model})…",
                model=f"ollama:{chosen_model}",
            )

        res = call_ollama_chat(
            db,
            prompt=joined_prompt,
            system_instruction=system_instruction,
            model=chosen_model,
            response_mime_type=response_mime_type,
            temperature=temperature,
            max_output_tokens=min(int(max_output_tokens or 2048), 2048),
            title=f"[Respaldo Gemini] {title}",
            source="gemini_fallback",
        )

        if emit_fn is not None:
            emit_fn(
                "ollama_ok",
                "ok",
                f"Rescatado con Ollama local ({res['model']}) en {res['latency_ms']} ms ({res['total_tokens']} tokens · $0.00)",
                model=f"ollama:{res['model']}",
                latency_ms=res["latency_ms"],
                total_tokens=res["total_tokens"],
            )

        return {
            "text": res["text"],
            "grounding_urls": [],
            "model": f"ollama:{res['model']}",
            "fallback_used": True,
            "ollama_fallback": True,
            "used_google_search": False,
            "trace": trace,
            "usage": {
                "prompt_tokens": res["prompt_tokens"],
                "output_tokens": res["output_tokens"],
                "thought_tokens": 0,
                "total_tokens": res["total_tokens"],
                "estimated_cost_usd": 0.0,
                "paid_equivalent_usd": 0.0,
                "latency_ms": res["latency_ms"],
            },
            "remaining": remaining_summary,
        }
    except Exception as exc:
        if emit_fn is not None:
            emit_fn(
                "ollama_error",
                "warn",
                f"Respaldo local Ollama no disponible ({str(exc)[:180]}).",
            )
        return None


# ── Schemas ──────────────────────────────────────────────────────────────────

class OllamaConfigBody(BaseModel):
    base_url: Optional[str] = Field(default=None, max_length=300)
    auth_secret: Optional[str] = Field(default=None, max_length=300)
    default_model: Optional[str] = Field(default=None, min_length=1, max_length=120)
    fallback_on_gemini_error: Optional[bool] = None
    timeout_seconds: Optional[int] = Field(default=None, ge=5, le=115)
    system_instruction: Optional[str] = Field(default=None, max_length=4000)


class OllamaPromptBody(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=16000)
    model: Optional[str] = Field(default=None, max_length=120)
    system_instruction: Optional[str] = Field(default=None, max_length=4000)
    temperature: float = Field(default=0.3, ge=0.0, le=2.0)
    max_output_tokens: int = Field(default=1024, ge=32, le=4096)
    response_json: bool = False
    title: Optional[str] = Field(default="Playground Ollama", max_length=120)


# ── Endpoints Admin ──────────────────────────────────────────────────────────

@router.get("/status")
def ollama_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _fetch_config_row(db)
    cfg = _serialize_config(row)
    today_requests = int(
        db.execute(
            text(
                "SELECT count(*) FROM ollama_usage_logs "
                "WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
            )
        ).scalar()
        or 0
    )
    today_rescues = int(
        db.execute(
            text(
                "SELECT count(*) FROM ollama_usage_logs "
                "WHERE source = 'gemini_fallback' AND status = 'ok' "
                "AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'"
            )
        ).scalar()
        or 0
    )
    return {
        "config": cfg,
        "stats": {
            "today_requests": today_requests,
            "today_rescues": today_rescues,
            "total_requests": cfg["total_requests"],
            "total_fallback_rescues": cfg["total_fallback_rescues"],
            "models_count": len(cfg["installed_models"]),
            "cost_usd": 0.0,
        },
        "recent_logs": _fetch_recent_logs(db, limit=25),
    }


@router.put("/config")
def ollama_update_config(
    body: OllamaConfigBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    new_url = row[1] or DEFAULT_OLLAMA_URL
    if body.base_url is not None:
        try:
            new_url = _validate_ollama_url(body.base_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    new_secret = row[2]
    if body.auth_secret is not None and body.auth_secret.strip():
        new_secret = body.auth_secret.strip()

    new_model = (body.default_model or row[3] or DEFAULT_OLLAMA_MODEL).strip()
    new_fallback = row[4] if body.fallback_on_gemini_error is None else bool(body.fallback_on_gemini_error)
    new_timeout = int(row[5] or 45) if body.timeout_seconds is None else int(body.timeout_seconds)
    new_sys = row[6] if body.system_instruction is None else body.system_instruction.strip()

    db.execute(
        text(
            "UPDATE ollama_integration_config SET "
            "  base_url = :url, "
            "  auth_secret = :sec, "
            "  default_model = :model, "
            "  fallback_on_gemini_error = :fb, "
            "  timeout_seconds = :tmo, "
            "  system_instruction = :sys, "
            "  updated_at = now() "
            "WHERE id = 1"
        ),
        {
            "url": new_url,
            "sec": new_secret,
            "model": new_model,
            "fb": new_fallback,
            "tmo": new_timeout,
            "sys": new_sys,
        },
    )
    db.commit()
    return {"ok": True, "config": _serialize_config(_fetch_config_row(db))}


@router.post("/test")
def ollama_test_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _fetch_config_row(db)
    try:
        base_url = _validate_ollama_url(row[1] or DEFAULT_OLLAMA_URL)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    auth_secret = (row[2] or "").strip()
    tags_url = base_url.rstrip("/") + "/api/tags"
    t0 = time.perf_counter()

    try:
        with httpx.Client(timeout=12.0) as client:
            resp = client.get(tags_url, headers=_build_auth_headers(auth_secret))
        latency_ms = int((time.perf_counter() - t0) * 1000)
    except Exception as exc:
        detail = f"Sin conexión con el puente Ollama ({base_url}): {str(exc)[:180]}"
        db.execute(
            text(
                "UPDATE ollama_integration_config SET "
                "  is_connected = false, last_test_ok = false, last_test_detail = :det, "
                "  last_test_at = now(), updated_at = now() "
                "WHERE id = 1"
            ),
            {"det": detail},
        )
        db.commit()
        return {"ok": False, "detail": detail, "models": [], "latency_ms": None}

    if resp.status_code != 200:
        detail = f"Puente Ollama respondió HTTP {resp.status_code}. Verifica X-Alpacachino-Ollama-Secret."
        db.execute(
            text(
                "UPDATE ollama_integration_config SET "
                "  is_connected = false, last_test_ok = false, last_test_detail = :det, "
                "  last_test_at = now(), updated_at = now() "
                "WHERE id = 1"
            ),
            {"det": detail},
        )
        db.commit()
        return {"ok": False, "detail": detail, "models": [], "latency_ms": latency_ms}

    raw_models = (resp.json() or {}).get("models") or []
    models = _parse_models_payload(raw_models)
    names = [m["name"] for m in models]
    detail = (
        f"Conectado en {latency_ms} ms · {len(models)} modelo(s): {', '.join(names)}"
        if names
        else f"Conectado en {latency_ms} ms, pero sin modelos descargados."
    )
    db.execute(
        text(
            "UPDATE ollama_integration_config SET "
            "  is_connected = true, installed_models_json = :mjson, "
            "  last_test_ok = true, last_test_detail = :det, "
            "  last_test_at = now(), updated_at = now() "
            "WHERE id = 1"
        ),
        {"mjson": json.dumps(models, ensure_ascii=False), "det": detail[:400]},
    )
    db.commit()
    return {
        "ok": True,
        "detail": detail,
        "models": models,
        "latency_ms": latency_ms,
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/models")
def ollama_list_models(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _fetch_config_row(db)
    cfg = _serialize_config(row)
    return {
        "default_model": cfg["default_model"],
        "models": cfg["installed_models"],
        "is_connected": cfg["is_connected"],
    }


@router.post("/prompt")
def ollama_send_prompt(
    body: OllamaPromptBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    try:
        res = call_ollama_chat(
            db,
            prompt=body.prompt,
            system_instruction=body.system_instruction or "",
            model=body.model,
            response_mime_type="application/json" if body.response_json else None,
            temperature=body.temperature,
            max_output_tokens=body.max_output_tokens,
            title=body.title or "Playground Ollama",
            source="manual",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    return res


@router.post("/logs/clear")
def ollama_clear_logs(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_ollama_tables(db)
    db.execute(text("DELETE FROM ollama_usage_logs"))
    db.commit()
    return {"ok": True}
