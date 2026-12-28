"""Integraciones de infraestructura y DevOps: FastAPI, Render, Vercel y Cloudflare.

Permite verificar en tiempo real el estado del stack completo de producción,
inspeccionar rutas y entorno de FastAPI, gestionar deploys/reinicios en Render
y Vercel, y auditar/administrar DNS, SSL y caché en Cloudflare.

Seguridad:
  - Todos los endpoints requieren `Depends(require_admin)`.
  - Nunca se devuelven tokens, Deploy Hooks ni valores de variables de entorno.
  - Las URLs públicas se validan contra SSRF antes de hacer peticiones HTTP.
  - La tabla `infra_integration_configs` tiene RLS habilitado en Supabase.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import sys
import time
from typing import Optional
from urllib.parse import urlparse

import fastapi
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db
from app.services import keepalive

router = APIRouter(prefix="/admin/integrations/infra", tags=["infra"])

_PROCESS_STARTED_AT = time.monotonic()

VALID_PROVIDERS = ("fastapi", "render", "vercel", "cloudflare")

_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,250}\.[a-z]{2,}$")

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS infra_integration_configs (
        provider text PRIMARY KEY CHECK (provider IN ('fastapi', 'render', 'vercel', 'cloudflare')),
        display_name text NOT NULL,
        public_url text,
        dashboard_url text,
        api_token text,
        secondary_secret text,
        account_or_team_id text,
        resource_id text,
        resource_name text,
        domain_name text,
        notes text,
        last_check_ok boolean,
        last_check_latency_ms integer,
        last_check_detail text,
        last_check_at timestamptz,
        extra_json text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO infra_integration_configs (provider, display_name, public_url, dashboard_url, resource_name)
    VALUES
        ('fastapi', 'FastAPI Backend', 'https://alpacachino-store-api.onrender.com', 'https://alpacachino-store-api.onrender.com/docs', 'AlpacachinoStore API'),
        ('render', 'Render', 'https://alpacachino-store-api.onrender.com', 'https://dashboard.render.com', 'alpacachino-store-api'),
        ('vercel', 'Vercel', 'https://alpacachino-store.vercel.app', 'https://vercel.com/dashboard', 'alpacachino-store'),
        ('cloudflare', 'Cloudflare', '', 'https://dash.cloudflare.com', '')
    ON CONFLICT (provider) DO NOTHING
    """,
    "ALTER TABLE infra_integration_configs ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_infra_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


# ── Helpers de seguridad y red ───────────────────────────────────────────────

def _mask_secret(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if not s:
        return None
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _validate_public_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="La URL debe comenzar con https:// o http://.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="URL sin hostname válido.")
    if host in ("localhost", "0.0.0.0", "::1") or host.endswith((".local", ".internal")):
        raise HTTPException(status_code=400, detail="No se permiten direcciones internas o localhost.")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise HTTPException(status_code=400, detail="No se permiten direcciones IP privadas o locales.")
    except ValueError:
        pass
    return url.rstrip("/")


def _validate_domain(raw_domain: str) -> str:
    d = (raw_domain or "").strip().lower()
    if not d:
        return ""
    if "://" in d:
        d = (urlparse(d).hostname or "").strip().lower()
    d = d.split("/")[0].split(":")[0].strip().rstrip(".")
    if not _DOMAIN_RE.match(d):
        raise HTTPException(
            status_code=400,
            detail="Dominio inválido. Usa un formato como alpacachinostore.cl",
        )
    return d


def _probe_http_url(url: str, timeout: float = 12.0) -> dict:
    clean_url = _validate_public_url(url)
    if not clean_url:
        return {"ok": False, "status_code": None, "latency_ms": 0, "detail": "URL no configurada."}
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            resp = client.get(clean_url, headers={"User-Agent": "AlpacachinoStore-HealthCheck/1.0"})
        latency_ms = int((time.perf_counter() - t0) * 1000)
        ok = 200 <= resp.status_code < 400
        return {
            "ok": ok,
            "status_code": resp.status_code,
            "latency_ms": latency_ms,
            "server_header": resp.headers.get("server"),
            "cf_ray": resp.headers.get("cf-ray"),
            "x_vercel_id": resp.headers.get("x-vercel-id"),
            "x_vercel_cache": resp.headers.get("x-vercel-cache"),
            "x_render_origin_server": resp.headers.get("x-render-origin-server"),
            "detail": f"HTTP {resp.status_code} ({latency_ms} ms)",
        }
    except Exception as exc:
        latency_ms = int((time.perf_counter() - t0) * 1000)
        return {
            "ok": False,
            "status_code": None,
            "latency_ms": latency_ms,
            "server_header": None,
            "cf_ray": None,
            "x_vercel_id": None,
            "x_vercel_cache": None,
            "x_render_origin_server": None,
            "detail": f"Error de conexión: {str(exc)[:180]}",
        }


def _check_db_latency(db: Session) -> tuple[bool, int]:
    t0 = time.perf_counter()
    try:
        db.execute(text("SELECT 1"))
        return True, int((time.perf_counter() - t0) * 1000)
    except Exception:
        return False, int((time.perf_counter() - t0) * 1000)


def _extract_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict):
            if isinstance(data.get("error"), dict) and data["error"].get("message"):
                return str(data["error"]["message"])[:300]
            if data.get("message"):
                return str(data["message"])[:300]
            if isinstance(data.get("errors"), list) and data["errors"]:
                first = data["errors"][0]
                if isinstance(first, dict) and first.get("message"):
                    return str(first["message"])[:300]
    except Exception:
        pass
    return (resp.text or f"HTTP {resp.status_code}")[:300]


def _get_row(db: Session, provider: str):
    if provider not in VALID_PROVIDERS:
        raise HTTPException(status_code=400, detail="Proveedor inválido.")
    return db.execute(
        text(
            "SELECT provider, display_name, public_url, dashboard_url, api_token, secondary_secret, "
            "account_or_team_id, resource_id, resource_name, domain_name, notes, "
            "last_check_ok, last_check_latency_ms, last_check_detail, last_check_at, extra_json, updated_at "
            "FROM infra_integration_configs WHERE provider = :p"
        ),
        {"p": provider},
    ).fetchone()


def _serialize_row(row) -> dict:
    extra = {}
    if row[15]:
        try:
            extra = json.loads(row[15])
        except Exception:
            extra = {}
    return {
        "provider": row[0],
        "display_name": row[1],
        "public_url": row[2] or "",
        "dashboard_url": row[3] or "",
        "has_api_token": bool(row[4] and str(row[4]).strip()),
        "api_token_masked": _mask_secret(row[4]),
        "has_secondary_secret": bool(row[5] and str(row[5]).strip()),
        "secondary_secret_masked": _mask_secret(row[5]),
        "account_or_team_id": row[6] or "",
        "resource_id": row[7] or "",
        "resource_name": row[8] or "",
        "domain_name": row[9] or "",
        "notes": row[10] or "",
        "last_check_ok": row[11],
        "last_check_latency_ms": row[12],
        "last_check_detail": row[13],
        "last_check_at": row[14].isoformat() if row[14] else None,
        "extra": extra,
        "updated_at": row[16].isoformat() if row[16] else None,
    }


def _save_check(
    db: Session,
    provider: str,
    ok: bool,
    latency_ms: int,
    detail: str,
    extra: dict | None = None,
) -> None:
    if extra is not None:
        db.execute(
            text(
                "UPDATE infra_integration_configs SET "
                "  last_check_ok = :ok, last_check_latency_ms = :lat, "
                "  last_check_detail = :det, last_check_at = now(), "
                "  extra_json = :extra, updated_at = now() "
                "WHERE provider = :p"
            ),
            {"ok": ok, "lat": latency_ms, "det": detail[:300], "extra": json.dumps(extra), "p": provider},
        )
    else:
        db.execute(
            text(
                "UPDATE infra_integration_configs SET "
                "  last_check_ok = :ok, last_check_latency_ms = :lat, "
                "  last_check_detail = :det, last_check_at = now(), updated_at = now() "
                "WHERE provider = :p"
            ),
            {"ok": ok, "lat": latency_ms, "det": detail[:300], "p": provider},
        )
    db.commit()


def _doh_query(domain: str, rtype: str) -> list[dict]:
    try:
        with httpx.Client(timeout=8.0) as client:
            resp = client.get(
                "https://cloudflare-dns.com/dns-query",
                params={"name": domain, "type": rtype},
                headers={"Accept": "application/dns-json"},
            )
        if resp.status_code != 200:
            return []
        data = resp.json()
        return data.get("Answer") or []
    except Exception:
        return []


# ── Schemas ──────────────────────────────────────────────────────────────────

class InfraConfigUpdateBody(BaseModel):
    public_url: Optional[str] = Field(default=None, max_length=400)
    dashboard_url: Optional[str] = Field(default=None, max_length=400)
    api_token: Optional[str] = Field(default=None, max_length=500)
    secondary_secret: Optional[str] = Field(default=None, max_length=500)
    account_or_team_id: Optional[str] = Field(default=None, max_length=200)
    resource_id: Optional[str] = Field(default=None, max_length=200)
    resource_name: Optional[str] = Field(default=None, max_length=200)
    domain_name: Optional[str] = Field(default=None, max_length=255)
    notes: Optional[str] = Field(default=None, max_length=2000)


class RenderDeployBody(BaseModel):
    clear_cache: bool = False


class VercelRedeployBody(BaseModel):
    use_deploy_hook: bool = False


class CloudflareDnsCreateBody(BaseModel):
    type: str = Field(..., pattern="^(A|AAAA|CNAME|TXT|MX)$")
    name: str = Field(..., min_length=1, max_length=255)
    content: str = Field(..., min_length=1, max_length=2048)
    proxied: bool = True
    ttl: int = Field(default=1, ge=1, le=86400)
    priority: Optional[int] = Field(default=None, ge=0, le=65535)


class CloudflareSettingBody(BaseModel):
    setting: str = Field(..., pattern="^(always_use_https|development_mode)$")
    value: str = Field(..., pattern="^(on|off)$")


# ── Endpoints generales ──────────────────────────────────────────────────────

@router.get("/summary")
def infra_summary(request: Request, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    rows = db.execute(
        text(
            "SELECT provider, display_name, public_url, dashboard_url, api_token, secondary_secret, "
            "account_or_team_id, resource_id, resource_name, domain_name, notes, "
            "last_check_ok, last_check_latency_ms, last_check_detail, last_check_at, extra_json, updated_at "
            "FROM infra_integration_configs ORDER BY provider ASC"
        )
    ).fetchall()
    configs = {r[0]: _serialize_row(r) for r in rows}

    db_ok, db_latency_ms = _check_db_latency(db)
    routes_count = sum(1 for rt in request.app.routes if isinstance(rt, APIRoute))

    return {
        "configs": configs,
        "runtime": {
            "app_name": settings.APP_NAME,
            "env": settings.ENV,
            "debug": settings.DEBUG,
            "python_version": sys.version.split()[0],
            "fastapi_version": fastapi.__version__,
            "uptime_seconds": int(time.monotonic() - _PROCESS_STARTED_AT),
            "db_ok": db_ok,
            "db_latency_ms": db_latency_ms,
            "routes_count": routes_count,
        },
    }


@router.put("/config/{provider}")
def update_infra_config(
    provider: str,
    body: InfraConfigUpdateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, provider)
    if row is None:
        raise HTTPException(status_code=404, detail="Configuración no encontrada.")

    public_url = row[2] or ""
    if body.public_url is not None:
        public_url = _validate_public_url(body.public_url) if body.public_url.strip() else ""

    dashboard_url = row[3] or ""
    if body.dashboard_url is not None:
        dashboard_url = _validate_public_url(body.dashboard_url) if body.dashboard_url.strip() else ""

    api_token = row[4]
    if body.api_token is not None and body.api_token.strip():
        api_token = body.api_token.strip()

    secondary_secret = row[5]
    if body.secondary_secret is not None and body.secondary_secret.strip():
        val = body.secondary_secret.strip()
        if provider == "vercel":
            _validate_public_url(val)
        secondary_secret = val

    account_or_team_id = body.account_or_team_id.strip() if body.account_or_team_id is not None else (row[6] or "")
    resource_id = body.resource_id.strip() if body.resource_id is not None else (row[7] or "")
    resource_name = body.resource_name.strip() if body.resource_name is not None else (row[8] or "")

    domain_name = row[9] or ""
    if body.domain_name is not None:
        domain_name = _validate_domain(body.domain_name) if body.domain_name.strip() else ""

    notes = body.notes.strip() if body.notes is not None else (row[10] or "")

    db.execute(
        text(
            "UPDATE infra_integration_configs SET "
            "  public_url = :pub, dashboard_url = :dash, api_token = :tok, secondary_secret = :sec, "
            "  account_or_team_id = :acc, resource_id = :rid, resource_name = :rname, "
            "  domain_name = :dom, notes = :notes, updated_at = now() "
            "WHERE provider = :p"
        ),
        {
            "pub": public_url,
            "dash": dashboard_url,
            "tok": api_token,
            "sec": secondary_secret,
            "acc": account_or_team_id,
            "rid": resource_id,
            "rname": resource_name,
            "dom": domain_name,
            "notes": notes,
            "p": provider,
        },
    )
    db.commit()
    return {"ok": True, "config": _serialize_row(_get_row(db, provider))}


@router.delete("/config/{provider}/credentials")
def disconnect_infra_credentials(
    provider: str,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    _get_row(db, provider)
    db.execute(
        text(
            "UPDATE infra_integration_configs SET "
            "  api_token = NULL, secondary_secret = NULL, "
            "  last_check_ok = NULL, last_check_detail = 'Credenciales desconectadas', "
            "  updated_at = now() "
            "WHERE provider = :p"
        ),
        {"p": provider},
    )
    db.commit()
    return {"ok": True}


@router.post("/verify-all")
def verify_all_infra(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    results: dict[str, dict] = {}

    # 1. FastAPI + DB
    db_ok, db_lat = _check_db_latency(db)
    fa_detail = f"API activa · DB {'OK' if db_ok else 'ERROR'} ({db_lat} ms)"
    _save_check(db, "fastapi", db_ok, db_lat, fa_detail)
    results["fastapi"] = {"ok": db_ok, "latency_ms": db_lat, "detail": fa_detail}

    # 2. Render
    render_row = _get_row(db, "render")
    render_url = (render_row[2] or "").strip() if render_row else ""
    if render_url:
        r_probe = _probe_http_url(f"{render_url.rstrip('/')}/api/health", timeout=15.0)
        _save_check(db, "render", r_probe["ok"], r_probe["latency_ms"], r_probe["detail"])
        results["render"] = r_probe
    else:
        results["render"] = {"ok": False, "latency_ms": 0, "detail": "URL de Render no configurada"}

    # 3. Vercel
    vercel_row = _get_row(db, "vercel")
    vercel_url = (vercel_row[2] or "").strip() if vercel_row else ""
    if vercel_url:
        v_probe = _probe_http_url(vercel_url, timeout=12.0)
        _save_check(db, "vercel", v_probe["ok"], v_probe["latency_ms"], v_probe["detail"])
        results["vercel"] = v_probe
    else:
        results["vercel"] = {"ok": False, "latency_ms": 0, "detail": "URL de Vercel no configurada"}

    # 4. Cloudflare
    cf_row = _get_row(db, "cloudflare")
    cf_domain = (cf_row[9] or "").strip() if cf_row else ""
    if cf_domain:
        ns_ans = _doh_query(cf_domain, "NS")
        ns_list = [str(a.get("data", "")).rstrip(".") for a in ns_ans]
        on_cf = any("cloudflare.com" in ns.lower() for ns in ns_list)
        http_p = _probe_http_url(f"https://{cf_domain}", timeout=10.0)
        detail = f"{'Cloudflare DNS activo' if on_cf else 'DNS externo'} · {http_p['detail']}"
        _save_check(db, "cloudflare", bool(http_p["ok"]), http_p["latency_ms"], detail, {"nameservers": ns_list, "on_cloudflare_ns": on_cf, "cf_ray": http_p.get("cf_ray")})
        results["cloudflare"] = {"ok": http_p["ok"], "latency_ms": http_p["latency_ms"], "detail": detail, "on_cloudflare_ns": on_cf}
    else:
        msg = "Dominio no configurado aún"
        _save_check(db, "cloudflare", False, 0, msg)
        results["cloudflare"] = {"ok": None, "latency_ms": 0, "detail": msg}

    return {"ok": True, "results": results}


# ── FastAPI ──────────────────────────────────────────────────────────────────

@router.get("/fastapi/overview")
def fastapi_overview(request: Request, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    cfg = _serialize_row(_get_row(db, "fastapi"))
    db_ok, db_latency_ms = _check_db_latency(db)

    routes: list[dict] = []
    for rt in request.app.routes:
        if not isinstance(rt, APIRoute):
            continue
        methods = sorted(m for m in (rt.methods or set()) if m not in ("HEAD", "OPTIONS"))
        tags = list(rt.tags or [])
        routes.append(
            {
                "path": rt.path,
                "methods": methods,
                "name": rt.name,
                "tags": tags,
                "group": tags[0] if tags else "general",
            }
        )
    routes.sort(key=lambda r: r["path"])

    env_flags = {
        "database_url_set": bool((settings.DATABASE_URL or "").strip()),
        "supabase_url_set": bool((settings.SUPABASE_URL or "").strip()),
        "supabase_secret_set": bool((settings.SUPABASE_SECRET_KEY or "").strip()),
        "secret_key_set": bool((settings.SECRET_KEY or "").strip()),
        "smtp_configured": bool((settings.SMTP_USER or "").strip() and (settings.SMTP_PASSWORD or "").strip()),
        "mp_configured": bool((settings.MP_ACCESS_TOKEN or "").strip()),
        "webpay_configured": bool((settings.WEBPAY_COMMERCE_CODE or "").strip() and (settings.WEBPAY_API_KEY or "").strip()),
    }

    return {
        "config": cfg,
        "runtime": {
            "app_name": settings.APP_NAME,
            "env": settings.ENV,
            "debug": settings.DEBUG,
            "python_version": sys.version.split()[0],
            "fastapi_version": fastapi.__version__,
            "pid": os.getpid(),
            "uptime_seconds": int(time.monotonic() - _PROCESS_STARTED_AT),
            "cors_origins": list(settings.cors_origins),
            "public_site_url": settings.PUBLIC_SITE_URL,
            "public_api_url": settings.PUBLIC_API_URL,
            "db_ok": db_ok,
            "db_latency_ms": db_latency_ms,
            "keepalive": keepalive.snapshot(),
            "env_flags": env_flags,
        },
        "routes_count": len(routes),
        "routes": routes,
    }


@router.post("/fastapi/probe")
def fastapi_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "fastapi")
    db_ok, db_lat = _check_db_latency(db)
    pub_url = (row[2] or "").strip() if row else ""
    pub_probe = _probe_http_url(f"{pub_url.rstrip('/')}/api/health", timeout=12.0) if pub_url else None
    overall_ok = db_ok and (pub_probe["ok"] if pub_probe else True)
    detail = f"DB {'OK' if db_ok else 'ERROR'} ({db_lat} ms)"
    if pub_probe:
        detail += f" · Público {pub_probe['detail']}"
    _save_check(db, "fastapi", overall_ok, db_lat, detail)
    return {
        "ok": overall_ok,
        "db_ok": db_ok,
        "db_latency_ms": db_lat,
        "public_probe": pub_probe,
        "keepalive": keepalive.snapshot(),
        "detail": detail,
    }


# ── Render ───────────────────────────────────────────────────────────────────

@router.post("/render/probe")
def render_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "render")
    pub_url = (row[2] or "").strip()
    token = (row[4] or "").strip()

    http_probe = (
        _probe_http_url(f"{pub_url.rstrip('/')}/api/health", timeout=20.0)
        if pub_url
        else {"ok": False, "latency_ms": 0, "detail": "Sin URL pública"}
    )

    services: list[dict] = []
    api_ok = None
    api_detail = None

    if token:
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(
                    "https://api.render.com/v1/services?limit=20",
                    headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                )
            if resp.status_code == 200:
                api_ok = True
                for item in resp.json() if isinstance(resp.json(), list) else []:
                    svc = item.get("service", item) if isinstance(item, dict) else {}
                    if not svc.get("id"):
                        continue
                    details = svc.get("serviceDetails") or {}
                    services.append(
                        {
                            "id": svc.get("id"),
                            "name": svc.get("name"),
                            "type": svc.get("type"),
                            "repo": svc.get("repo"),
                            "branch": svc.get("branch"),
                            "suspended": svc.get("suspended"),
                            "dashboard_url": svc.get("dashboardUrl"),
                            "service_url": details.get("url"),
                        }
                    )
                api_detail = f"API OK · {len(services)} servicio(s)"
            else:
                api_ok = False
                api_detail = f"Render API HTTP {resp.status_code}: {_extract_error(resp)}"
        except Exception as exc:
            api_ok = False
            api_detail = f"Error Render API: {str(exc)[:180]}"

    overall_ok = bool(http_probe["ok"]) if api_ok is None else (bool(http_probe["ok"]) and bool(api_ok))
    detail = http_probe["detail"] + (f" · {api_detail}" if api_detail else "")
    _save_check(db, "render", overall_ok, http_probe["latency_ms"], detail)

    return {
        "ok": overall_ok,
        "http_probe": http_probe,
        "api_ok": api_ok,
        "api_detail": api_detail,
        "services": services,
        "detail": detail,
    }


@router.get("/render/overview")
def render_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "render")
    cfg = _serialize_row(row)
    token = (row[4] or "").strip()
    configured_sid = (row[7] or "").strip()

    if not token:
        return {"connected": False, "config": cfg, "services": [], "deploys": [], "env_var_names": []}

    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    services: list[dict] = []
    selected_service: dict | None = None
    deploys: list[dict] = []
    env_var_names: list[str] = []
    error_msg: str | None = None

    try:
        with httpx.Client(timeout=15.0) as client:
            s_resp = client.get("https://api.render.com/v1/services?limit=20", headers=headers)
            if s_resp.status_code != 200:
                return {
                    "connected": False,
                    "error": f"Render API HTTP {s_resp.status_code}: {_extract_error(s_resp)}",
                    "config": cfg,
                    "services": [],
                    "deploys": [],
                    "env_var_names": [],
                }
            for item in s_resp.json() if isinstance(s_resp.json(), list) else []:
                svc = item.get("service", item) if isinstance(item, dict) else {}
                if not svc.get("id"):
                    continue
                details = svc.get("serviceDetails") or {}
                services.append(
                    {
                        "id": svc.get("id"),
                        "name": svc.get("name"),
                        "type": svc.get("type"),
                        "repo": svc.get("repo"),
                        "branch": svc.get("branch"),
                        "suspended": svc.get("suspended"),
                        "dashboard_url": svc.get("dashboardUrl"),
                        "service_url": details.get("url"),
                        "plan": details.get("plan"),
                        "region": details.get("region"),
                    }
                )

            target_id = configured_sid
            if not target_id and services:
                match = next((s for s in services if "alpacachino" in (s.get("name") or "").lower()), services[0])
                target_id = match["id"]

            if target_id:
                selected_service = next((s for s in services if s["id"] == target_id), None)
                d_resp = client.get(
                    f"https://api.render.com/v1/services/{target_id}/deploys?limit=10",
                    headers=headers,
                )
                if d_resp.status_code == 200:
                    for d_item in d_resp.json() if isinstance(d_resp.json(), list) else []:
                        dep = d_item.get("deploy", d_item) if isinstance(d_item, dict) else {}
                        commit = dep.get("commit") or {}
                        deploys.append(
                            {
                                "id": dep.get("id"),
                                "status": dep.get("status"),
                                "trigger": dep.get("trigger"),
                                "commit_id": (commit.get("id") or "")[:8],
                                "commit_message": (commit.get("message") or "").splitlines()[0][:120]
                                if commit.get("message")
                                else "",
                                "created_at": dep.get("createdAt"),
                                "finished_at": dep.get("finishedAt"),
                            }
                        )
                # SOLO nombres de variables de entorno (nunca sus valores)
                e_resp = client.get(
                    f"https://api.render.com/v1/services/{target_id}/env-vars?limit=100",
                    headers=headers,
                )
                if e_resp.status_code == 200:
                    for e_item in e_resp.json() if isinstance(e_resp.json(), list) else []:
                        ev = e_item.get("envVar", e_item) if isinstance(e_item, dict) else {}
                        key = ev.get("key")
                        if key:
                            env_var_names.append(str(key))
                    env_var_names.sort()
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {
        "connected": True,
        "error": error_msg,
        "config": cfg,
        "services": services,
        "selected_service": selected_service,
        "deploys": deploys,
        "env_var_names": env_var_names,
    }


@router.post("/render/deploy")
def render_deploy(
    body: RenderDeployBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, "render")
    token = (row[4] or "").strip()
    service_id = (row[7] or "").strip()
    if not token or not service_id:
        raise HTTPException(
            status_code=400,
            detail="Configura tu Render API Key y selecciona un Service ID antes de desplegar.",
        )
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            f"https://api.render.com/v1/services/{service_id}/deploys",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json", "Content-Type": "application/json"},
            json={"clearCache": "clear" if body.clear_cache else "do_not_clear"},
        )
    if resp.status_code not in (200, 201, 202):
        raise HTTPException(status_code=502, detail=f"Render rechazó el deploy ({resp.status_code}): {_extract_error(resp)}")
    data = resp.json() if resp.text else {}
    return {"ok": True, "deploy_id": data.get("id"), "status": data.get("status", "created")}


@router.post("/render/restart")
def render_restart(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "render")
    token = (row[4] or "").strip()
    service_id = (row[7] or "").strip()
    if not token or not service_id:
        raise HTTPException(
            status_code=400,
            detail="Configura tu Render API Key y selecciona un Service ID antes de reiniciar.",
        )
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            f"https://api.render.com/v1/services/{service_id}/restart",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
        )
    if resp.status_code not in (200, 202, 204):
        raise HTTPException(status_code=502, detail=f"Render rechazó el reinicio ({resp.status_code}): {_extract_error(resp)}")
    return {"ok": True}


# ── Vercel ───────────────────────────────────────────────────────────────────

@router.post("/vercel/probe")
def vercel_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "vercel")
    pub_url = (row[2] or "").strip()
    token = (row[4] or "").strip()
    team_id = (row[6] or "").strip()

    http_probe = (
        _probe_http_url(pub_url, timeout=12.0)
        if pub_url
        else {"ok": False, "latency_ms": 0, "detail": "Sin URL pública"}
    )

    projects: list[dict] = []
    api_ok = None
    api_detail = None

    if token:
        params = {"teamId": team_id} if team_id else {}
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(
                    "https://api.vercel.com/v9/projects",
                    params=params,
                    headers={"Authorization": f"Bearer {token}"},
                )
            if resp.status_code == 200:
                api_ok = True
                for p in (resp.json().get("projects") or []):
                    projects.append(
                        {
                            "id": p.get("id"),
                            "name": p.get("name"),
                            "framework": p.get("framework"),
                            "updatedAt": p.get("updatedAt"),
                        }
                    )
                api_detail = f"API OK · {len(projects)} proyecto(s)"
            else:
                api_ok = False
                api_detail = f"Vercel API HTTP {resp.status_code}: {_extract_error(resp)}"
        except Exception as exc:
            api_ok = False
            api_detail = f"Error Vercel API: {str(exc)[:180]}"

    overall_ok = bool(http_probe["ok"]) if api_ok is None else (bool(http_probe["ok"]) and bool(api_ok))
    detail = http_probe["detail"] + (f" · {api_detail}" if api_detail else "")
    _save_check(db, "vercel", overall_ok, http_probe["latency_ms"], detail)

    return {
        "ok": overall_ok,
        "http_probe": http_probe,
        "api_ok": api_ok,
        "api_detail": api_detail,
        "projects": projects,
        "detail": detail,
    }


@router.get("/vercel/overview")
def vercel_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "vercel")
    cfg = _serialize_row(row)
    token = (row[4] or "").strip()
    team_id = (row[6] or "").strip()
    configured_pid = (row[7] or "").strip()

    if not token:
        return {
            "connected": False,
            "config": cfg,
            "projects": [],
            "deployments": [],
            "domains": [],
            "env_var_names": [],
        }

    headers = {"Authorization": f"Bearer {token}"}
    base_params = {"teamId": team_id} if team_id else {}
    projects: list[dict] = []
    selected_project: dict | None = None
    deployments: list[dict] = []
    domains: list[dict] = []
    env_var_names: list[dict] = []
    error_msg: str | None = None

    try:
        with httpx.Client(timeout=15.0) as client:
            p_resp = client.get("https://api.vercel.com/v9/projects", params=base_params, headers=headers)
            if p_resp.status_code != 200:
                return {
                    "connected": False,
                    "error": f"Vercel API HTTP {p_resp.status_code}: {_extract_error(p_resp)}",
                    "config": cfg,
                    "projects": [],
                    "deployments": [],
                    "domains": [],
                    "env_var_names": [],
                }
            for p in (p_resp.json().get("projects") or []):
                projects.append(
                    {
                        "id": p.get("id"),
                        "name": p.get("name"),
                        "framework": p.get("framework"),
                        "updatedAt": p.get("updatedAt"),
                    }
                )

            target_pid = configured_pid
            if not target_pid and projects:
                match = next((p for p in projects if "alpacachino" in (p.get("name") or "").lower()), projects[0])
                target_pid = match["id"]

            if target_pid:
                selected_project = next((p for p in projects if p["id"] == target_pid), None)

                d_params = {**base_params, "projectId": target_pid, "limit": "10"}
                d_resp = client.get("https://api.vercel.com/v6/deployments", params=d_params, headers=headers)
                if d_resp.status_code == 200:
                    for dep in (d_resp.json().get("deployments") or []):
                        meta = dep.get("meta") or {}
                        deployments.append(
                            {
                                "uid": dep.get("uid"),
                                "url": f"https://{dep['url']}" if dep.get("url") else "",
                                "state": dep.get("state") or dep.get("readyState"),
                                "target": dep.get("target") or "preview",
                                "created": dep.get("created"),
                                "commit_sha": (meta.get("githubCommitSha") or "")[:8],
                                "commit_message": (meta.get("githubCommitMessage") or "").splitlines()[0][:120]
                                if meta.get("githubCommitMessage")
                                else "",
                                "inspector_url": dep.get("inspectorUrl"),
                            }
                        )

                dom_resp = client.get(
                    f"https://api.vercel.com/v9/projects/{target_pid}/domains",
                    params=base_params,
                    headers=headers,
                )
                if dom_resp.status_code == 200:
                    for dom in (dom_resp.json().get("domains") or []):
                        domains.append(
                            {
                                "name": dom.get("name"),
                                "verified": bool(dom.get("verified")),
                                "redirect": dom.get("redirect"),
                                "gitBranch": dom.get("gitBranch"),
                            }
                        )

                # SOLO nombres de variables, nunca valores
                e_resp = client.get(
                    f"https://api.vercel.com/v9/projects/{target_pid}/env",
                    params=base_params,
                    headers=headers,
                )
                if e_resp.status_code == 200:
                    for ev in (e_resp.json().get("envs") or []):
                        env_var_names.append(
                            {
                                "key": ev.get("key"),
                                "target": ev.get("target") or [],
                                "type": ev.get("type"),
                            }
                        )
                    env_var_names.sort(key=lambda x: x["key"] or "")
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {
        "connected": True,
        "error": error_msg,
        "config": cfg,
        "projects": projects,
        "selected_project": selected_project,
        "deployments": deployments,
        "domains": domains,
        "env_var_names": env_var_names,
    }


@router.post("/vercel/redeploy")
def vercel_redeploy(
    body: VercelRedeployBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, "vercel")
    token = (row[4] or "").strip()
    deploy_hook = (row[5] or "").strip()
    team_id = (row[6] or "").strip()
    project_id = (row[7] or "").strip()
    project_name = (row[8] or "alpacachino-store").strip()

    if (body.use_deploy_hook or not token) and deploy_hook:
        if not deploy_hook.startswith("https://api.vercel.com/v1/integrations/deploy/"):
            raise HTTPException(
                status_code=400,
                detail="El Deploy Hook debe comenzar con https://api.vercel.com/v1/integrations/deploy/.",
            )
        with httpx.Client(timeout=20.0) as client:
            resp = client.post(deploy_hook)
        if resp.status_code not in (200, 201):
            raise HTTPException(status_code=502, detail=f"Deploy Hook falló ({resp.status_code}): {_extract_error(resp)}")
        return {"ok": True, "via": "deploy_hook"}

    if not token or not project_id:
        raise HTTPException(
            status_code=400,
            detail="Configura tu Vercel API Token + Project ID, o un Deploy Hook URL.",
        )

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    params = {"teamId": team_id} if team_id else {}
    with httpx.Client(timeout=25.0) as client:
        d_resp = client.get(
            "https://api.vercel.com/v6/deployments",
            params={**params, "projectId": project_id, "target": "production", "limit": "1"},
            headers=headers,
        )
        if d_resp.status_code != 200:
            raise HTTPException(status_code=502, detail=f"No se pudo leer último deploy ({d_resp.status_code}): {_extract_error(d_resp)}")
        deps = d_resp.json().get("deployments") or []
        if not deps:
            raise HTTPException(status_code=404, detail="No hay deployments de producción previos para redesplegar.")
        latest_uid = deps[0].get("uid")
        re_resp = client.post(
            "https://api.vercel.com/v13/deployments",
            params=params,
            headers=headers,
            json={"name": project_name, "deploymentId": latest_uid, "target": "production"},
        )
    if re_resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"Vercel rechazó el redeploy ({re_resp.status_code}): {_extract_error(re_resp)}")
    data = re_resp.json()
    return {"ok": True, "via": "api", "deployment_id": data.get("id"), "url": data.get("url")}


# ── Cloudflare ───────────────────────────────────────────────────────────────

@router.post("/cloudflare/probe")
def cloudflare_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    domain = (row[9] or "").strip()

    doh_summary: dict = {"nameservers": [], "a_records": [], "cname_records": [], "on_cloudflare_ns": False}
    http_probe = None

    if domain:
        ns_ans = _doh_query(domain, "NS")
        a_ans = _doh_query(domain, "A")
        cname_ans = _doh_query(domain, "CNAME")
        ns_list = [str(a.get("data", "")).rstrip(".") for a in ns_ans]
        on_cf = any("cloudflare.com" in ns.lower() for ns in ns_list)
        doh_summary = {
            "nameservers": ns_list,
            "a_records": [str(a.get("data", "")) for a in a_ans],
            "cname_records": [str(a.get("data", "")).rstrip(".") for a in cname_ans],
            "on_cloudflare_ns": on_cf,
        }
        http_probe = _probe_http_url(f"https://{domain}", timeout=12.0)

    zones: list[dict] = []
    api_ok = None
    api_detail = None

    if token:
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        try:
            with httpx.Client(timeout=15.0) as client:
                v_resp = client.get("https://api.cloudflare.com/client/v4/user/tokens/verify", headers=headers)
                if v_resp.status_code == 200 and v_resp.json().get("success"):
                    z_resp = client.get("https://api.cloudflare.com/client/v4/zones?per_page=20", headers=headers)
                    if z_resp.status_code == 200 and z_resp.json().get("success"):
                        api_ok = True
                        for z in (z_resp.json().get("result") or []):
                            plan = z.get("plan") or {}
                            zones.append(
                                {
                                    "id": z.get("id"),
                                    "name": z.get("name"),
                                    "status": z.get("status"),
                                    "plan": plan.get("name"),
                                    "name_servers": z.get("name_servers") or [],
                                }
                            )
                        api_detail = f"API OK · {len(zones)} zona(s)"
                    else:
                        api_ok = False
                        api_detail = f"No se pudieron listar zonas: {_extract_error(z_resp)}"
                else:
                    api_ok = False
                    api_detail = f"Token Cloudflare inválido: {_extract_error(v_resp)}"
        except Exception as exc:
            api_ok = False
            api_detail = f"Error Cloudflare API: {str(exc)[:180]}"

    parts: list[str] = []
    if domain:
        parts.append("Cloudflare NS" if doh_summary["on_cloudflare_ns"] else "NS externos")
        if http_probe:
            parts.append(http_probe["detail"])
    else:
        parts.append("Dominio no configurado")
    if api_detail:
        parts.append(api_detail)

    overall_ok = bool(api_ok) if api_ok is not None else bool(http_probe["ok"] if http_probe else False)
    lat = http_probe["latency_ms"] if http_probe else 0
    detail = " · ".join(parts)
    _save_check(db, "cloudflare", overall_ok, lat, detail, {**doh_summary, "cf_ray": http_probe.get("cf_ray") if http_probe else None})

    return {
        "ok": overall_ok,
        "doh": doh_summary,
        "http_probe": http_probe,
        "api_ok": api_ok,
        "api_detail": api_detail,
        "zones": zones,
        "detail": detail,
    }


@router.get("/cloudflare/overview")
def cloudflare_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    cfg = _serialize_row(row)
    token = (row[4] or "").strip()
    configured_zid = (row[7] or "").strip()
    domain = (row[9] or "").strip()

    doh_summary = None
    if domain:
        ns_list = [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "NS")]
        doh_summary = {
            "nameservers": ns_list,
            "a_records": [str(a.get("data", "")) for a in _doh_query(domain, "A")],
            "cname_records": [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "CNAME")],
            "on_cloudflare_ns": any("cloudflare.com" in ns.lower() for ns in ns_list),
        }

    if not token:
        return {
            "connected": False,
            "config": cfg,
            "doh": doh_summary,
            "zones": [],
            "dns_records": [],
            "ssl_mode": None,
            "always_use_https": None,
            "development_mode": None,
        }

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    zones: list[dict] = []
    selected_zone: dict | None = None
    dns_records: list[dict] = []
    ssl_mode = None
    always_use_https = None
    development_mode = None
    error_msg: str | None = None

    try:
        with httpx.Client(timeout=15.0) as client:
            z_resp = client.get("https://api.cloudflare.com/client/v4/zones?per_page=20", headers=headers)
            if z_resp.status_code != 200 or not z_resp.json().get("success"):
                return {
                    "connected": False,
                    "error": f"Cloudflare API HTTP {z_resp.status_code}: {_extract_error(z_resp)}",
                    "config": cfg,
                    "doh": doh_summary,
                    "zones": [],
                    "dns_records": [],
                }
            for z in (z_resp.json().get("result") or []):
                plan = z.get("plan") or {}
                zones.append(
                    {
                        "id": z.get("id"),
                        "name": z.get("name"),
                        "status": z.get("status"),
                        "plan": plan.get("name"),
                        "name_servers": z.get("name_servers") or [],
                        "paused": bool(z.get("paused")),
                        "development_mode": int(z.get("development_mode") or 0),
                    }
                )

            target_zid = configured_zid
            if not target_zid and zones:
                match = (
                    next((z for z in zones if domain and z["name"].lower() == domain.lower()), None)
                    or zones[0]
                )
                target_zid = match["id"]

            if target_zid:
                selected_zone = next((z for z in zones if z["id"] == target_zid), None)

                r_resp = client.get(
                    f"https://api.cloudflare.com/client/v4/zones/{target_zid}/dns_records?per_page=100",
                    headers=headers,
                )
                if r_resp.status_code == 200 and r_resp.json().get("success"):
                    for rec in (r_resp.json().get("result") or []):
                        dns_records.append(
                            {
                                "id": rec.get("id"),
                                "type": rec.get("type"),
                                "name": rec.get("name"),
                                "content": rec.get("content"),
                                "proxied": bool(rec.get("proxied")),
                                "ttl": rec.get("ttl"),
                            }
                        )

                ssl_resp = client.get(
                    f"https://api.cloudflare.com/client/v4/zones/{target_zid}/settings/ssl",
                    headers=headers,
                )
                if ssl_resp.status_code == 200 and ssl_resp.json().get("success"):
                    ssl_mode = (ssl_resp.json().get("result") or {}).get("value")

                https_resp = client.get(
                    f"https://api.cloudflare.com/client/v4/zones/{target_zid}/settings/always_use_https",
                    headers=headers,
                )
                if https_resp.status_code == 200 and https_resp.json().get("success"):
                    always_use_https = (https_resp.json().get("result") or {}).get("value")

                dev_resp = client.get(
                    f"https://api.cloudflare.com/client/v4/zones/{target_zid}/settings/development_mode",
                    headers=headers,
                )
                if dev_resp.status_code == 200 and dev_resp.json().get("success"):
                    development_mode = (dev_resp.json().get("result") or {}).get("value")
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {
        "connected": True,
        "error": error_msg,
        "config": cfg,
        "doh": doh_summary,
        "zones": zones,
        "selected_zone": selected_zone,
        "dns_records": dns_records,
        "ssl_mode": ssl_mode,
        "always_use_https": always_use_https,
        "development_mode": development_mode,
    }


@router.post("/cloudflare/dns")
def cloudflare_create_dns(
    body: CloudflareDnsCreateBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(
            status_code=400,
            detail="Configura tu Cloudflare API Token y selecciona tu Zone ID primero.",
        )
    payload: dict = {
        "type": body.type,
        "name": body.name.strip(),
        "content": body.content.strip(),
        "ttl": body.ttl,
    }
    if body.type in ("A", "AAAA", "CNAME"):
        payload["proxied"] = body.proxied
    if body.type == "MX" and body.priority is not None:
        payload["priority"] = body.priority

    with httpx.Client(timeout=15.0) as client:
        resp = client.post(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json=payload,
        )
    if resp.status_code not in (200, 201) or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"Cloudflare rechazó el registro DNS: {_extract_error(resp)}")
    return {"ok": True, "record": resp.json().get("result")}


@router.delete("/cloudflare/dns/{record_id}")
def cloudflare_delete_dns(
    record_id: str,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    with httpx.Client(timeout=15.0) as client:
        resp = client.delete(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records/{record_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo eliminar registro DNS: {_extract_error(resp)}")
    return {"ok": True}


@router.post("/cloudflare/purge-cache")
def cloudflare_purge_cache(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    with httpx.Client(timeout=15.0) as client:
        resp = client.post(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/purge_cache",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"purge_everything": True},
        )
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo purgar la caché: {_extract_error(resp)}")
    return {"ok": True}


@router.post("/cloudflare/settings")
def cloudflare_update_setting(
    body: CloudflareSettingBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    with httpx.Client(timeout=15.0) as client:
        resp = client.patch(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/settings/{body.setting}",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"value": body.value},
        )
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo actualizar {body.setting}: {_extract_error(resp)}")
    return {"ok": True, "setting": body.setting, "value": body.value}
