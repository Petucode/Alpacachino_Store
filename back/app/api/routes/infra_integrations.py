"""Integraciones de infraestructura, dominio y DevOps:
FastAPI, Render, Vercel, Cloudflare y Namecheap.

Incluye automatización de 1 clic para:
  - Crear zona en Cloudflare, cambiar nameservers en Namecheap automáticamente,
    aplicar DNS de Vercel + SSL Strict y disparar activación.
  - Conectar dominio en Vercel y actualizar CORS + PUBLIC_SITE_URL en Render.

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
import xml.etree.ElementTree as ET
from typing import Optional
from urllib.parse import urlparse

import fastapi
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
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

VALID_PROVIDERS = ("fastapi", "render", "vercel", "cloudflare", "namecheap")

_DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,250}\.[a-z]{2,}$")
_NS_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,250}\.[a-z]{2,}$")
_CF_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{8,64}$")

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS infra_integration_configs (
        provider text PRIMARY KEY,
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
    "ALTER TABLE infra_integration_configs DROP CONSTRAINT IF EXISTS infra_integration_configs_provider_check",
    """
    ALTER TABLE infra_integration_configs
    ADD CONSTRAINT infra_integration_configs_provider_check
    CHECK (provider IN ('fastapi', 'render', 'vercel', 'cloudflare', 'namecheap'))
    """,
    """
    INSERT INTO infra_integration_configs (provider, display_name, public_url, dashboard_url, resource_name, domain_name)
    VALUES
        ('fastapi', 'FastAPI Backend', 'https://alpacachino-store-api.onrender.com', 'https://alpacachino-store-api.onrender.com/docs', 'AlpacachinoStore API', ''),
        ('render', 'Render', 'https://alpacachino-store-api.onrender.com', 'https://dashboard.render.com', 'alpacachino-store-api', ''),
        ('vercel', 'Vercel', 'https://alpacachino-store.vercel.app', 'https://vercel.com/dashboard', 'alpacachino-store', ''),
        ('cloudflare', 'Cloudflare', '', 'https://dash.cloudflare.com', '', 'alpacachino.com'),
        ('namecheap', 'Namecheap (Registrador)', '', 'https://ap.www.namecheap.com/domains/list/', 'alpacachino.com', 'alpacachino.com')
    ON CONFLICT (provider) DO NOTHING
    """,
    """
    UPDATE infra_integration_configs
    SET domain_name = 'alpacachino.com'
    WHERE provider = 'cloudflare' AND COALESCE(domain_name, '') = ''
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
        raise HTTPException(status_code=400, detail="Dominio inválido. Usa un formato como alpacachino.com")
    return d


def _split_domain(domain: str) -> tuple[str, str]:
    clean = _validate_domain(domain)
    parts = clean.split(".")
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail=f"Dominio inválido: {domain}")
    return parts[0], ".".join(parts[1:])


def _validate_cf_id(val: str) -> str:
    s = (val or "").strip()
    if not _CF_ID_RE.match(s):
        raise HTTPException(status_code=400, detail="ID de Cloudflare inválido.")
    return s


def _cf_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _detect_outbound_ip() -> str:
    try:
        with httpx.Client(timeout=8.0) as client:
            resp = client.get("https://api.ipify.org?format=json")
            if resp.status_code == 200:
                ip = str((resp.json() or {}).get("ip") or "").strip()
                if ip:
                    return ip
    except Exception:
        pass
    return ""


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[1] if "}" in tag else tag


def _namecheap_call(
    api_user: str,
    api_key: str,
    client_ip: str,
    command: str,
    extra_params: dict | None = None,
) -> ET.Element:
    params = {
        "ApiUser": api_user,
        "ApiKey": api_key,
        "UserName": api_user,
        "ClientIp": client_ip,
        "Command": command,
    }
    if extra_params:
        params.update(extra_params)

    try:
        with httpx.Client(timeout=18.0) as client:
            resp = client.get("https://api.namecheap.com/xml.response", params=params)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Error de red con Namecheap API: {exc}")

    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Namecheap HTTP {resp.status_code}: {resp.text[:250]}")

    try:
        root = ET.fromstring(resp.text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Respuesta XML inválida de Namecheap: {exc}")

    status = (root.attrib.get("Status") or "").upper()
    if status != "OK":
        errors: list[str] = []
        for elem in root.iter():
            if _strip_ns(elem.tag) == "Error" and elem.text:
                num = elem.attrib.get("Number", "")
                errors.append(f"[{num}] {elem.text.strip()}" if num else elem.text.strip())
        msg = " · ".join(errors) if errors else "Error desconocido en Namecheap API"
        if "ip" in msg.lower() and "whitelist" in msg.lower():
            msg += f" (Agrega la IP saliente {client_ip} en Namecheap → Profile → Tools → API Access)"
        raise HTTPException(status_code=502, detail=f"Namecheap rechazó {command}: {msg}")

    return root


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


def _ensure_cf_zone(db: Session, cf_row, domain: str) -> dict:
    """Encuentra o crea la zona en Cloudflare y guarda zone_id + account_id."""
    token = (cf_row[4] or "").strip()
    if not token:
        raise HTTPException(status_code=400, detail="Primero conecta tu Cloudflare API Token.")
    clean_domain = _validate_domain(domain)
    account_id = (cf_row[6] or "").strip()
    headers = _cf_headers(token)

    with httpx.Client(timeout=18.0) as client:
        # 1. Buscar si ya existe
        z_get = client.get(
            "https://api.cloudflare.com/client/v4/zones",
            params={"name": clean_domain, "per_page": "5"},
            headers=headers,
        )
        if z_get.status_code == 200 and z_get.json().get("success"):
            existing = z_get.json().get("result") or []
            if existing:
                z = existing[0]
                zid = z["id"]
                acc = (z.get("account") or {}).get("id") or account_id
                db.execute(
                    text(
                        "UPDATE infra_integration_configs SET resource_id = :zid, account_or_team_id = :acc, domain_name = :dom, updated_at = now() WHERE provider = 'cloudflare'"
                    ),
                    {"zid": zid, "acc": acc, "dom": clean_domain},
                )
                db.commit()
                return {
                    "id": zid,
                    "name": z.get("name"),
                    "status": z.get("status"),
                    "name_servers": z.get("name_servers") or [],
                    "created": False,
                }

        # 2. Obtener account_id si no está configurado
        if not account_id:
            a_resp = client.get("https://api.cloudflare.com/client/v4/accounts?per_page=10", headers=headers)
            if a_resp.status_code == 200 and a_resp.json().get("success"):
                accs = a_resp.json().get("result") or []
                if accs:
                    account_id = accs[0]["id"]
        if not account_id:
            raise HTTPException(
                status_code=400,
                detail="No se pudo detectar tu Cloudflare Account ID. Asegúrate de que el token tenga permiso Account:Read o ingrésalo manualmente.",
            )

        # 3. Crear zona
        z_post = client.post(
            "https://api.cloudflare.com/client/v4/zones",
            headers=headers,
            json={"name": clean_domain, "account": {"id": account_id}, "type": "full"},
        )
        if z_post.status_code not in (200, 201) or not z_post.json().get("success"):
            raise HTTPException(status_code=502, detail=f"Cloudflare no pudo crear la zona {clean_domain}: {_extract_error(z_post)}")
        z = z_post.json().get("result") or {}
        zid = z["id"]
        db.execute(
            text(
                "UPDATE infra_integration_configs SET resource_id = :zid, account_or_team_id = :acc, domain_name = :dom, updated_at = now() WHERE provider = 'cloudflare'"
            ),
            {"zid": zid, "acc": account_id, "dom": clean_domain},
        )
        db.commit()
        return {
            "id": zid,
            "name": z.get("name"),
            "status": z.get("status"),
            "name_servers": z.get("name_servers") or [],
            "created": True,
        }


def _apply_vercel_dns_preset_internal(
    token: str,
    zone_id: str,
    domain: str,
    include_api_subdomain: bool = False,
    proxied: bool = False,
) -> list[str]:
    clean_domain = _validate_domain(domain)
    headers = _cf_headers(token)
    actions: list[str] = []

    desired = [
        {"type": "A", "name": clean_domain, "content": "76.76.21.21", "proxied": proxied, "ttl": 1},
        {"type": "CNAME", "name": f"www.{clean_domain}", "content": "cname.vercel-dns.com", "proxied": proxied, "ttl": 1},
    ]
    if include_api_subdomain:
        desired.append(
            {
                "type": "CNAME",
                "name": f"api.{clean_domain}",
                "content": "alpacachino-store-api.onrender.com",
                "proxied": False,
                "ttl": 1,
            }
        )

    with httpx.Client(timeout=20.0) as client:
        r_resp = client.get(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records?per_page=100",
            headers=headers,
        )
        existing_records = (r_resp.json().get("result") or []) if r_resp.status_code == 200 else []

        for want in desired:
            match = next(
                (
                    rec for rec in existing_records
                    if (rec.get("name") or "").lower() == want["name"].lower()
                    and rec.get("type") == want["type"]
                ),
                None,
            )
            if match:
                u = client.patch(
                    f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records/{match['id']}",
                    headers=headers,
                    json=want,
                )
                ok = u.status_code == 200 and u.json().get("success")
                actions.append(f"{'Actualizado' if ok else 'Error actualizando'} {want['type']} {want['name']} -> {want['content']}")
            else:
                c = client.post(
                    f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records",
                    headers=headers,
                    json=want,
                )
                ok = c.status_code in (200, 201) and c.json().get("success")
                actions.append(f"{'Creado' if ok else 'Error creando'} {want['type']} {want['name']} -> {want['content']}")

        # Asegurar SSL Strict + Always Use HTTPS
        client.patch(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/settings/ssl", headers=headers, json={"value": "strict"})
        client.patch(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/settings/always_use_https", headers=headers, json={"value": "on"})
        actions.append("Configurado SSL=strict y Always Use HTTPS=on")

    return actions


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


class CloudflareZoneCreateBody(BaseModel):
    domain: str = Field(..., min_length=3, max_length=255)
    account_id: Optional[str] = Field(default=None, max_length=100)


class CloudflareDnsCreateBody(BaseModel):
    type: str = Field(..., pattern="^(A|AAAA|CNAME|TXT|MX)$")
    name: str = Field(..., min_length=1, max_length=255)
    content: str = Field(..., min_length=1, max_length=2048)
    proxied: bool = True
    ttl: int = Field(default=1, ge=1, le=86400)
    priority: Optional[int] = Field(default=None, ge=0, le=65535)


class CloudflareDnsUpdateBody(BaseModel):
    type: Optional[str] = Field(default=None, pattern="^(A|AAAA|CNAME|TXT|MX)$")
    name: Optional[str] = Field(default=None, min_length=1, max_length=255)
    content: Optional[str] = Field(default=None, min_length=1, max_length=2048)
    proxied: Optional[bool] = None
    ttl: Optional[int] = Field(default=None, ge=1, le=86400)
    priority: Optional[int] = Field(default=None, ge=0, le=65535)


class CloudflareSettingBody(BaseModel):
    setting: str = Field(
        ...,
        pattern="^(ssl|always_use_https|automatic_https_rewrites|development_mode|min_tls_version|security_level|brotli|browser_cache_ttl)$",
    )
    value: str | int


class CloudflareVercelPresetBody(BaseModel):
    include_api_subdomain: bool = False
    proxied: bool = False


class NamecheapNameserversBody(BaseModel):
    domain: Optional[str] = None
    mode: str = Field(..., pattern="^(custom|default)$")
    nameservers: list[str] = Field(default_factory=list)


class MigrateNsBody(BaseModel):
    domain: Optional[str] = None
    apply_vercel_dns: bool = True
    include_api_subdomain: bool = False


class ConnectDomainBody(BaseModel):
    domain: Optional[str] = None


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

    db_ok, db_lat = _check_db_latency(db)
    fa_detail = f"API activa · DB {'OK' if db_ok else 'ERROR'} ({db_lat} ms)"
    _save_check(db, "fastapi", db_ok, db_lat, fa_detail)
    results["fastapi"] = {"ok": db_ok, "latency_ms": db_lat, "detail": fa_detail}

    render_row = _get_row(db, "render")
    render_url = (render_row[2] or "").strip() if render_row else ""
    if render_url:
        r_probe = _probe_http_url(f"{render_url.rstrip('/')}/api/health", timeout=15.0)
        _save_check(db, "render", r_probe["ok"], r_probe["latency_ms"], r_probe["detail"])
        results["render"] = r_probe
    else:
        results["render"] = {"ok": False, "latency_ms": 0, "detail": "URL de Render no configurada"}

    vercel_row = _get_row(db, "vercel")
    vercel_url = (vercel_row[2] or "").strip() if vercel_row else ""
    if vercel_url:
        v_probe = _probe_http_url(vercel_url, timeout=12.0)
        _save_check(db, "vercel", v_probe["ok"], v_probe["latency_ms"], v_probe["detail"])
        results["vercel"] = v_probe
    else:
        results["vercel"] = {"ok": False, "latency_ms": 0, "detail": "URL de Vercel no configurada"}

    cf_row = _get_row(db, "cloudflare")
    cf_domain = (cf_row[9] or "").strip() if cf_row else ""
    if cf_domain:
        ns_list = [str(a.get("data", "")).rstrip(".") for a in _doh_query(cf_domain, "NS")]
        on_cf = any("cloudflare.com" in ns.lower() for ns in ns_list)
        http_p = _probe_http_url(f"https://{cf_domain}", timeout=10.0)
        detail = f"{'Cloudflare DNS activo' if on_cf else 'DNS externo'} · {http_p['detail']}"
        _save_check(db, "cloudflare", bool(http_p["ok"]), http_p["latency_ms"], detail, {"nameservers": ns_list, "on_cloudflare_ns": on_cf, "cf_ray": http_p.get("cf_ray")})
        results["cloudflare"] = {"ok": http_p["ok"], "latency_ms": http_p["latency_ms"], "detail": detail, "on_cloudflare_ns": on_cf}
    else:
        msg = "Dominio no configurado aún"
        _save_check(db, "cloudflare", False, 0, msg)
        results["cloudflare"] = {"ok": None, "latency_ms": 0, "detail": msg}

    nc_row = _get_row(db, "namecheap")
    nc_domain = (nc_row[9] or "alpacachino.com").strip() if nc_row else "alpacachino.com"
    if nc_domain:
        ns_list = [str(a.get("data", "")).rstrip(".") for a in _doh_query(nc_domain, "NS")]
        on_cf = any("cloudflare.com" in ns.lower() for ns in ns_list)
        nc_det = f"{nc_domain} · {'NS Cloudflare' if on_cf else ', '.join(ns_list[:2]) or 'Sin NS'}"
        _save_check(db, "namecheap", bool(ns_list), 0, nc_det, {"nameservers": ns_list, "on_cloudflare_ns": on_cf})
        results["namecheap"] = {"ok": bool(ns_list), "latency_ms": 0, "detail": nc_det}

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
    return {"ok": overall_ok, "db_ok": db_ok, "db_latency_ms": db_lat, "public_probe": pub_probe, "keepalive": keepalive.snapshot(), "detail": detail}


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
    return {"ok": overall_ok, "http_probe": http_probe, "api_ok": api_ok, "api_detail": api_detail, "services": services, "detail": detail}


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
                return {"connected": False, "error": f"Render API HTTP {s_resp.status_code}: {_extract_error(s_resp)}", "config": cfg, "services": [], "deploys": [], "env_var_names": []}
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
                d_resp = client.get(f"https://api.render.com/v1/services/{target_id}/deploys?limit=10", headers=headers)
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
                                "commit_message": (commit.get("message") or "").splitlines()[0][:120] if commit.get("message") else "",
                                "created_at": dep.get("createdAt"),
                                "finished_at": dep.get("finishedAt"),
                            }
                        )
                e_resp = client.get(f"https://api.render.com/v1/services/{target_id}/env-vars?limit=100", headers=headers)
                if e_resp.status_code == 200:
                    for e_item in e_resp.json() if isinstance(e_resp.json(), list) else []:
                        ev = e_item.get("envVar", e_item) if isinstance(e_item, dict) else {}
                        if ev.get("key"):
                            env_var_names.append(str(ev["key"]))
                    env_var_names.sort()
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {"connected": True, "error": error_msg, "config": cfg, "services": services, "selected_service": selected_service, "deploys": deploys, "env_var_names": env_var_names}


@router.post("/render/deploy")
def render_deploy(body: RenderDeployBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "render")
    token = (row[4] or "").strip()
    service_id = (row[7] or "").strip()
    if not token or not service_id:
        raise HTTPException(status_code=400, detail="Configura tu Render API Key y selecciona un Service ID.")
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
        raise HTTPException(status_code=400, detail="Configura tu Render API Key y selecciona un Service ID.")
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

    http_probe = _probe_http_url(pub_url, timeout=12.0) if pub_url else {"ok": False, "latency_ms": 0, "detail": "Sin URL pública"}

    projects: list[dict] = []
    api_ok = None
    api_detail = None

    if token:
        params = {"teamId": team_id} if team_id else {}
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get("https://api.vercel.com/v9/projects", params=params, headers={"Authorization": f"Bearer {token}"})
            if resp.status_code == 200:
                api_ok = True
                for p in (resp.json().get("projects") or []):
                    projects.append({"id": p.get("id"), "name": p.get("name"), "framework": p.get("framework"), "updatedAt": p.get("updatedAt")})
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
    return {"ok": overall_ok, "http_probe": http_probe, "api_ok": api_ok, "api_detail": api_detail, "projects": projects, "detail": detail}


@router.get("/vercel/overview")
def vercel_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "vercel")
    cfg = _serialize_row(row)
    token = (row[4] or "").strip()
    team_id = (row[6] or "").strip()
    configured_pid = (row[7] or "").strip()

    if not token:
        return {"connected": False, "config": cfg, "projects": [], "deployments": [], "domains": [], "env_var_names": []}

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
                return {"connected": False, "error": f"Vercel API HTTP {p_resp.status_code}: {_extract_error(p_resp)}", "config": cfg, "projects": [], "deployments": [], "domains": [], "env_var_names": []}
            for p in (p_resp.json().get("projects") or []):
                projects.append({"id": p.get("id"), "name": p.get("name"), "framework": p.get("framework"), "updatedAt": p.get("updatedAt")})

            target_pid = configured_pid
            if not target_pid and projects:
                match = next((p for p in projects if "alpacachino" in (p.get("name") or "").lower()), projects[0])
                target_pid = match["id"]

            if target_pid:
                selected_project = next((p for p in projects if p["id"] == target_pid), None)
                d_resp = client.get("https://api.vercel.com/v6/deployments", params={**base_params, "projectId": target_pid, "limit": "10"}, headers=headers)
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
                                "commit_message": (meta.get("githubCommitMessage") or "").splitlines()[0][:120] if meta.get("githubCommitMessage") else "",
                                "inspector_url": dep.get("inspectorUrl"),
                            }
                        )
                dom_resp = client.get(f"https://api.vercel.com/v9/projects/{target_pid}/domains", params=base_params, headers=headers)
                if dom_resp.status_code == 200:
                    for dom in (dom_resp.json().get("domains") or []):
                        domains.append({"name": dom.get("name"), "verified": bool(dom.get("verified")), "redirect": dom.get("redirect"), "gitBranch": dom.get("gitBranch")})
                e_resp = client.get(f"https://api.vercel.com/v9/projects/{target_pid}/env", params=base_params, headers=headers)
                if e_resp.status_code == 200:
                    for ev in (e_resp.json().get("envs") or []):
                        env_var_names.append({"key": ev.get("key"), "target": ev.get("target") or [], "type": ev.get("type")})
                    env_var_names.sort(key=lambda x: x["key"] or "")
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {"connected": True, "error": error_msg, "config": cfg, "projects": projects, "selected_project": selected_project, "deployments": deployments, "domains": domains, "env_var_names": env_var_names}


@router.post("/vercel/redeploy")
def vercel_redeploy(body: VercelRedeployBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "vercel")
    token = (row[4] or "").strip()
    deploy_hook = (row[5] or "").strip()
    team_id = (row[6] or "").strip()
    project_id = (row[7] or "").strip()
    project_name = (row[8] or "alpacachino-store").strip()

    if (body.use_deploy_hook or not token) and deploy_hook:
        if not deploy_hook.startswith("https://api.vercel.com/v1/integrations/deploy/"):
            raise HTTPException(status_code=400, detail="El Deploy Hook debe comenzar con https://api.vercel.com/v1/integrations/deploy/.")
        with httpx.Client(timeout=20.0) as client:
            resp = client.post(deploy_hook)
        if resp.status_code not in (200, 201):
            raise HTTPException(status_code=502, detail=f"Deploy Hook falló ({resp.status_code}): {_extract_error(resp)}")
        return {"ok": True, "via": "deploy_hook"}

    if not token or not project_id:
        raise HTTPException(status_code=400, detail="Configura tu Vercel API Token + Project ID, o un Deploy Hook URL.")

    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    params = {"teamId": team_id} if team_id else {}
    with httpx.Client(timeout=25.0) as client:
        d_resp = client.get("https://api.vercel.com/v6/deployments", params={**params, "projectId": project_id, "target": "production", "limit": "1"}, headers=headers)
        if d_resp.status_code != 200:
            raise HTTPException(status_code=502, detail=f"No se pudo leer último deploy ({d_resp.status_code}): {_extract_error(d_resp)}")
        deps = d_resp.json().get("deployments") or []
        if not deps:
            raise HTTPException(status_code=404, detail="No hay deployments de producción previos para redesplegar.")
        latest_uid = deps[0].get("uid")
        re_resp = client.post("https://api.vercel.com/v13/deployments", params=params, headers=headers, json={"name": project_name, "deploymentId": latest_uid, "target": "production"})
    if re_resp.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"Vercel rechazó el redeploy ({re_resp.status_code}): {_extract_error(re_resp)}")
    data = re_resp.json()
    return {"ok": True, "via": "api", "deployment_id": data.get("id"), "url": data.get("url")}


# ── Cloudflare (Control Total) ───────────────────────────────────────────────

@router.post("/cloudflare/probe")
def cloudflare_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    domain = (row[9] or "").strip()

    doh_summary: dict = {"nameservers": [], "a_records": [], "cname_records": [], "on_cloudflare_ns": False}
    http_probe = None

    if domain:
        ns_list = [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "NS")]
        doh_summary = {
            "nameservers": ns_list,
            "a_records": [str(a.get("data", "")) for a in _doh_query(domain, "A")],
            "cname_records": [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "CNAME")],
            "on_cloudflare_ns": any("cloudflare.com" in ns.lower() for ns in ns_list),
        }
        http_probe = _probe_http_url(f"https://{domain}", timeout=12.0)

    zones: list[dict] = []
    api_ok = None
    api_detail = None

    if token:
        headers = _cf_headers(token)
        try:
            with httpx.Client(timeout=15.0) as client:
                v_resp = client.get("https://api.cloudflare.com/client/v4/user/tokens/verify", headers=headers)
                if v_resp.status_code == 200 and v_resp.json().get("success"):
                    z_resp = client.get("https://api.cloudflare.com/client/v4/zones?per_page=20", headers=headers)
                    if z_resp.status_code == 200 and z_resp.json().get("success"):
                        api_ok = True
                        for z in (z_resp.json().get("result") or []):
                            plan = z.get("plan") or {}
                            zones.append({"id": z.get("id"), "name": z.get("name"), "status": z.get("status"), "plan": plan.get("name"), "name_servers": z.get("name_servers") or []})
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
    return {"ok": overall_ok, "doh": doh_summary, "http_probe": http_probe, "api_ok": api_ok, "api_detail": api_detail, "zones": zones, "detail": detail}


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
            "accounts": [],
            "zones": [],
            "selected_zone": None,
            "dns_records": [],
            "zone_settings": {},
            "email_routing": None,
        }

    headers = _cf_headers(token)
    accounts: list[dict] = []
    zones: list[dict] = []
    selected_zone: dict | None = None
    dns_records: list[dict] = []
    zone_settings: dict = {}
    email_routing: dict | None = None
    error_msg: str | None = None

    try:
        with httpx.Client(timeout=18.0) as client:
            # Cuentas
            try:
                a_resp = client.get("https://api.cloudflare.com/client/v4/accounts?per_page=10", headers=headers)
                if a_resp.status_code == 200 and a_resp.json().get("success"):
                    for a in (a_resp.json().get("result") or []):
                        accounts.append({"id": a.get("id"), "name": a.get("name")})
            except Exception:
                pass

            z_resp = client.get("https://api.cloudflare.com/client/v4/zones?per_page=20", headers=headers)
            if z_resp.status_code != 200 or not z_resp.json().get("success"):
                return {
                    "connected": False,
                    "error": f"Cloudflare API HTTP {z_resp.status_code}: {_extract_error(z_resp)}",
                    "config": cfg,
                    "doh": doh_summary,
                    "accounts": accounts,
                    "zones": [],
                    "dns_records": [],
                    "zone_settings": {},
                    "email_routing": None,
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

                r_resp = client.get(f"https://api.cloudflare.com/client/v4/zones/{target_zid}/dns_records?per_page=100", headers=headers)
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
                                "priority": rec.get("priority"),
                            }
                        )

                # Obtener todos los ajustes de zona
                for skey in (
                    "ssl",
                    "always_use_https",
                    "automatic_https_rewrites",
                    "development_mode",
                    "min_tls_version",
                    "security_level",
                    "brotli",
                    "browser_cache_ttl",
                ):
                    try:
                        s_resp = client.get(f"https://api.cloudflare.com/client/v4/zones/{target_zid}/settings/{skey}", headers=headers)
                        if s_resp.status_code == 200 and s_resp.json().get("success"):
                            zone_settings[skey] = (s_resp.json().get("result") or {}).get("value")
                    except Exception:
                        pass

                # Email routing opcional (si el token tiene permiso)
                try:
                    er_resp = client.get(f"https://api.cloudflare.com/client/v4/zones/{target_zid}/email/routing", headers=headers)
                    if er_resp.status_code == 200 and er_resp.json().get("success"):
                        er_data = er_resp.json().get("result") or {}
                        email_routing = {"enabled": bool(er_data.get("enabled")), "status": er_data.get("status")}
                except Exception:
                    pass
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {
        "connected": True,
        "error": error_msg,
        "config": cfg,
        "doh": doh_summary,
        "accounts": accounts,
        "zones": zones,
        "selected_zone": selected_zone,
        "dns_records": dns_records,
        "zone_settings": zone_settings,
        "email_routing": email_routing,
        "ssl_mode": zone_settings.get("ssl"),
        "always_use_https": zone_settings.get("always_use_https"),
        "development_mode": zone_settings.get("development_mode"),
    }


@router.post("/cloudflare/zones")
def cloudflare_create_zone(body: CloudflareZoneCreateBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    cf_row = _get_row(db, "cloudflare")
    if body.account_id and body.account_id.strip():
        db.execute(
            text("UPDATE infra_integration_configs SET account_or_team_id = :acc WHERE provider = 'cloudflare'"),
            {"acc": body.account_id.strip()},
        )
        db.commit()
        cf_row = _get_row(db, "cloudflare")
    zone = _ensure_cf_zone(db, cf_row, body.domain)
    return {"ok": True, "zone": zone}


@router.post("/cloudflare/dns")
def cloudflare_create_dns(body: CloudflareDnsCreateBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura tu Cloudflare API Token y selecciona tu Zone ID primero.")
    _validate_cf_id(zone_id)
    payload: dict = {"type": body.type, "name": body.name.strip(), "content": body.content.strip(), "ttl": body.ttl}
    if body.type in ("A", "AAAA", "CNAME"):
        payload["proxied"] = body.proxied
    if body.type == "MX" and body.priority is not None:
        payload["priority"] = body.priority

    with httpx.Client(timeout=15.0) as client:
        resp = client.post(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records", headers=_cf_headers(token), json=payload)
    if resp.status_code not in (200, 201) or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"Cloudflare rechazó el registro DNS: {_extract_error(resp)}")
    return {"ok": True, "record": resp.json().get("result")}


@router.put("/cloudflare/dns/{record_id}")
def cloudflare_update_dns(record_id: str, body: CloudflareDnsUpdateBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura tu Cloudflare API Token y selecciona tu Zone ID primero.")
    _validate_cf_id(zone_id)
    _validate_cf_id(record_id)
    payload: dict = {}
    if body.type is not None:
        payload["type"] = body.type
    if body.name is not None:
        payload["name"] = body.name.strip()
    if body.content is not None:
        payload["content"] = body.content.strip()
    if body.proxied is not None:
        payload["proxied"] = body.proxied
    if body.ttl is not None:
        payload["ttl"] = body.ttl
    if body.priority is not None:
        payload["priority"] = body.priority
    if not payload:
        raise HTTPException(status_code=400, detail="No hay cambios para guardar.")

    with httpx.Client(timeout=15.0) as client:
        resp = client.patch(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records/{record_id}", headers=_cf_headers(token), json=payload)
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"Cloudflare no pudo actualizar el registro DNS: {_extract_error(resp)}")
    return {"ok": True, "record": resp.json().get("result")}


@router.delete("/cloudflare/dns/{record_id}")
def cloudflare_delete_dns(record_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    _validate_cf_id(zone_id)
    _validate_cf_id(record_id)
    with httpx.Client(timeout=15.0) as client:
        resp = client.delete(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/dns_records/{record_id}", headers=_cf_headers(token))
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
    _validate_cf_id(zone_id)
    with httpx.Client(timeout=15.0) as client:
        resp = client.post(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/purge_cache", headers=_cf_headers(token), json={"purge_everything": True})
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo purgar la caché: {_extract_error(resp)}")
    return {"ok": True}


@router.post("/cloudflare/settings")
def cloudflare_update_setting(body: CloudflareSettingBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    _validate_cf_id(zone_id)
    with httpx.Client(timeout=15.0) as client:
        resp = client.patch(
            f"https://api.cloudflare.com/client/v4/zones/{zone_id}/settings/{body.setting}",
            headers=_cf_headers(token),
            json={"value": body.value},
        )
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo actualizar {body.setting}: {_extract_error(resp)}")
    return {"ok": True, "setting": body.setting, "value": body.value}


@router.post("/cloudflare/activation-check")
def cloudflare_activation_check(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y Zone ID primero.")
    _validate_cf_id(zone_id)
    with httpx.Client(timeout=15.0) as client:
        resp = client.put(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/activation_check", headers=_cf_headers(token))
    if resp.status_code != 200 or not resp.json().get("success"):
        raise HTTPException(status_code=502, detail=f"No se pudo solicitar re-verificación: {_extract_error(resp)}")
    return {"ok": True}


@router.post("/cloudflare/apply-vercel-preset")
def cloudflare_apply_vercel_preset(body: CloudflareVercelPresetBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "cloudflare")
    token = (row[4] or "").strip()
    zone_id = (row[7] or "").strip()
    domain = (row[9] or "alpacachino.com").strip()
    if not token or not zone_id:
        raise HTTPException(status_code=400, detail="Configura Cloudflare API Token y crea/selecciona la zona primero.")
    _validate_cf_id(zone_id)
    actions = _apply_vercel_dns_preset_internal(token, zone_id, domain, include_api_subdomain=body.include_api_subdomain, proxied=body.proxied)
    return {"ok": True, "actions": actions}


# ── Namecheap (Registrador / Nameservers) ────────────────────────────────────

@router.get("/namecheap/outbound-ip")
def namecheap_outbound_ip(_=Depends(require_admin)):
    return {"ip": _detect_outbound_ip()}


@router.post("/namecheap/probe")
def namecheap_probe(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "namecheap")
    api_key = (row[4] or "").strip()
    api_user = (row[6] or "").strip()
    client_ip_override = (row[7] or "").strip()
    domain = (row[9] or "alpacachino.com").strip()

    doh_ns = [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "NS")]
    outbound_ip = client_ip_override or _detect_outbound_ip()

    api_ok = None
    api_detail = None
    using_nc_dns = None
    nc_ns: list[str] = []

    if api_key and api_user and outbound_ip:
        try:
            sld, tld = _split_domain(domain)
            root = _namecheap_call(api_user, api_key, outbound_ip, "namecheap.domains.dns.getList", {"SLD": sld, "TLD": tld})
            for elem in root.iter():
                tag = _strip_ns(elem.tag)
                if tag == "DomainDNSGetListResult":
                    using_nc_dns = (elem.attrib.get("IsUsingOurDNS") or "").lower() == "true"
                elif tag == "Nameserver" and elem.text:
                    nc_ns.append(elem.text.strip())
            api_ok = True
            api_detail = f"API OK · {len(nc_ns)} NS leídos"
        except HTTPException as exc:
            api_ok = False
            api_detail = str(exc.detail)[:250]

    detail_parts = [f"{domain}: {', '.join((nc_ns or doh_ns)[:2]) or 'Sin NS'}"]
    if api_detail:
        detail_parts.append(api_detail)
    detail = " · ".join(detail_parts)
    overall_ok = bool(api_ok) if api_ok is not None else bool(doh_ns)
    _save_check(db, "namecheap", overall_ok, 0, detail, {"nameservers": nc_ns or doh_ns, "using_namecheap_dns": using_nc_dns, "outbound_ip": outbound_ip})

    return {
        "ok": overall_ok,
        "doh_nameservers": doh_ns,
        "nameservers": nc_ns,
        "using_namecheap_dns": using_nc_dns,
        "api_ok": api_ok,
        "api_detail": api_detail,
        "outbound_ip": outbound_ip,
        "detail": detail,
    }


@router.get("/namecheap/overview")
def namecheap_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "namecheap")
    cfg = _serialize_row(row)
    api_key = (row[4] or "").strip()
    api_user = (row[6] or "").strip()
    client_ip_override = (row[7] or "").strip()
    domain = (row[9] or "alpacachino.com").strip()

    doh_ns = [str(a.get("data", "")).rstrip(".") for a in _doh_query(domain, "NS")]
    outbound_ip = client_ip_override or _detect_outbound_ip()

    if not api_key or not api_user:
        return {
            "connected": False,
            "config": cfg,
            "outbound_ip": outbound_ip,
            "doh_nameservers": doh_ns,
            "domains": [],
            "dns_info": None,
            "error": None,
        }

    domains: list[dict] = []
    dns_info: dict | None = None
    error_msg: str | None = None

    try:
        list_root = _namecheap_call(api_user, api_key, outbound_ip, "namecheap.domains.getList", {"PageSize": "50"})
        for elem in list_root.iter():
            if _strip_ns(elem.tag) == "Domain":
                domains.append(
                    {
                        "name": elem.attrib.get("Name"),
                        "expires": elem.attrib.get("Expires"),
                        "is_expired": (elem.attrib.get("IsExpired") or "").lower() == "true",
                        "is_locked": (elem.attrib.get("IsLocked") or "").lower() == "true",
                        "auto_renew": (elem.attrib.get("AutoRenew") or "").lower() == "true",
                        "whois_guard": elem.attrib.get("WhoisGuard"),
                        "is_our_dns": (elem.attrib.get("IsOurDNS") or "").lower() == "true",
                    }
                )

        if domain:
            sld, tld = _split_domain(domain)
            dns_root = _namecheap_call(api_user, api_key, outbound_ip, "namecheap.domains.dns.getList", {"SLD": sld, "TLD": tld})
            ns_list: list[str] = []
            is_our = False
            for elem in dns_root.iter():
                tag = _strip_ns(elem.tag)
                if tag == "DomainDNSGetListResult":
                    is_our = (elem.attrib.get("IsUsingOurDNS") or "").lower() == "true"
                elif tag == "Nameserver" and elem.text:
                    ns_list.append(elem.text.strip())
            dns_info = {"domain": domain, "is_using_our_dns": is_our, "nameservers": ns_list}
    except HTTPException as exc:
        error_msg = str(exc.detail)
    except Exception as exc:
        error_msg = str(exc)[:250]

    return {
        "connected": True,
        "config": cfg,
        "outbound_ip": outbound_ip,
        "doh_nameservers": doh_ns,
        "domains": domains,
        "dns_info": dns_info,
        "error": error_msg,
    }


@router.post("/namecheap/nameservers")
def namecheap_update_nameservers(body: NamecheapNameserversBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    row = _get_row(db, "namecheap")
    api_key = (row[4] or "").strip()
    api_user = (row[6] or "").strip()
    client_ip = (row[7] or "").strip() or _detect_outbound_ip()
    domain = _validate_domain(body.domain or row[9] or "alpacachino.com")

    if not api_key or not api_user:
        raise HTTPException(status_code=400, detail="Primero configura tu ApiUser y API Key de Namecheap.")
    if not client_ip:
        raise HTTPException(status_code=400, detail="No se pudo detectar la IP saliente. Ingrésala manualmente en Client IP.")

    sld, tld = _split_domain(domain)

    if body.mode == "custom":
        clean_ns = [n.strip().lower().rstrip(".") for n in body.nameservers if n.strip()]
        if len(clean_ns) < 2 or len(clean_ns) > 5:
            raise HTTPException(status_code=400, detail="Ingresa entre 2 y 5 nameservers válidos.")
        for ns in clean_ns:
            if not _NS_RE.match(ns):
                raise HTTPException(status_code=400, detail=f"Nameserver inválido: {ns}")
        _namecheap_call(
            api_user, api_key, client_ip,
            "namecheap.domains.dns.setCustom",
            {"SLD": sld, "TLD": tld, "Nameservers": ",".join(clean_ns)},
        )
        _save_check(db, "namecheap", True, 0, f"NS actualizados: {', '.join(clean_ns)}", {"nameservers": clean_ns, "using_namecheap_dns": False})
        return {"ok": True, "domain": domain, "mode": "custom", "nameservers": clean_ns}

    _namecheap_call(api_user, api_key, client_ip, "namecheap.domains.dns.setDefault", {"SLD": sld, "TLD": tld})
    _save_check(db, "namecheap", True, 0, f"Restaurado BasicDNS de Namecheap para {domain}", {"using_namecheap_dns": True})
    return {"ok": True, "domain": domain, "mode": "default", "nameservers": []}


# ── Automatización 1-Clic (End-to-End) ───────────────────────────────────────

@router.post("/automation/migrate-ns-to-cloudflare")
def automate_migrate_ns_to_cloudflare(body: MigrateNsBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    cf_row = _get_row(db, "cloudflare")
    nc_row = _get_row(db, "namecheap")
    domain = _validate_domain(body.domain or cf_row[9] or nc_row[9] or "alpacachino.com")
    steps: list[dict] = []

    # Paso 1: Crear o encontrar zona en Cloudflare
    zone = _ensure_cf_zone(db, cf_row, domain)
    ns_list = zone.get("name_servers") or []
    zone_id = zone["id"]
    steps.append({
        "step": "Zona Cloudflare",
        "ok": True,
        "detail": f"{'Creada' if zone.get('created') else 'Encontrada'} {domain} (status={zone.get('status')}) · NS: {', '.join(ns_list)}",
    })

    # Paso 2: Cambiar Nameservers en Namecheap
    nc_key = (nc_row[4] or "").strip()
    nc_user = (nc_row[6] or "").strip()
    nc_ip = (nc_row[7] or "").strip() or _detect_outbound_ip()
    if nc_key and nc_user and nc_ip and len(ns_list) >= 2:
        try:
            sld, tld = _split_domain(domain)
            _namecheap_call(
                nc_user, nc_key, nc_ip,
                "namecheap.domains.dns.setCustom",
                {"SLD": sld, "TLD": tld, "Nameservers": ",".join(ns_list)},
            )
            _save_check(db, "namecheap", True, 0, f"NS migrados a Cloudflare: {', '.join(ns_list)}")
            steps.append({"step": "Nameservers en Namecheap", "ok": True, "detail": f"Actualizados a {', '.join(ns_list)}"})
        except HTTPException as exc:
            steps.append({"step": "Nameservers en Namecheap", "ok": False, "detail": str(exc.detail)})
    else:
        steps.append({
            "step": "Nameservers en Namecheap",
            "ok": False,
            "detail": f"Configura API Key + ApiUser de Namecheap o pega manualmente: {', '.join(ns_list)}",
        })

    # Paso 3: Aplicar DNS de Vercel + SSL Strict
    if body.apply_vercel_dns:
        try:
            cf_token = (cf_row[4] or "").strip()
            actions = _apply_vercel_dns_preset_internal(cf_token, zone_id, domain, include_api_subdomain=body.include_api_subdomain, proxied=False)
            steps.append({"step": "DNS Vercel + SSL Strict", "ok": True, "detail": " · ".join(actions)})
        except Exception as exc:
            steps.append({"step": "DNS Vercel + SSL Strict", "ok": False, "detail": str(exc)[:220]})

    # Paso 4: Pedir re-verificación de activación a Cloudflare
    try:
        cf_token = (cf_row[4] or "").strip()
        with httpx.Client(timeout=15.0) as client:
            client.put(f"https://api.cloudflare.com/client/v4/zones/{zone_id}/activation_check", headers=_cf_headers(cf_token))
        steps.append({"step": "Activación Cloudflare", "ok": True, "detail": "Verificación de nameservers solicitada a Cloudflare."})
    except Exception as exc:
        steps.append({"step": "Activación Cloudflare", "ok": False, "detail": str(exc)[:180]})

    all_ok = all(s["ok"] for s in steps)
    return {"ok": all_ok, "domain": domain, "zone_id": zone_id, "nameservers": ns_list, "steps": steps}


@router.post("/automation/connect-vercel-and-render")
def automate_connect_vercel_and_render(body: ConnectDomainBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_infra_tables(db)
    cf_row = _get_row(db, "cloudflare")
    vc_row = _get_row(db, "vercel")
    rn_row = _get_row(db, "render")
    domain = _validate_domain(body.domain or cf_row[9] or "alpacachino.com")
    steps: list[dict] = []

    # 1. Agregar dominio y www en Vercel
    vc_tok = (vc_row[4] or "").strip()
    vc_team = (vc_row[6] or "").strip()
    vc_pid = (vc_row[7] or "").strip()
    if vc_tok and vc_pid:
        headers = {"Authorization": f"Bearer {vc_tok}", "Content-Type": "application/json"}
        params = {"teamId": vc_team} if vc_team else {}
        with httpx.Client(timeout=20.0) as client:
            for d_target in (domain, f"www.{domain}"):
                try:
                    resp = client.post(
                        f"https://api.vercel.com/v10/projects/{vc_pid}/domains",
                        params=params,
                        headers=headers,
                        json={"name": d_target},
                    )
                    if resp.status_code in (200, 201, 409):
                        steps.append({"step": f"Vercel ({d_target})", "ok": True, "detail": "Conectado" if resp.status_code != 409 else "Ya estaba agregado"})
                    else:
                        err = _extract_error(resp)
                        ok_already = "already" in err.lower()
                        steps.append({"step": f"Vercel ({d_target})", "ok": ok_already, "detail": "Ya estaba agregado" if ok_already else err})
                except Exception as exc:
                    steps.append({"step": f"Vercel ({d_target})", "ok": False, "detail": str(exc)[:180]})
    else:
        steps.append({"step": "Vercel", "ok": False, "detail": "Falta Vercel API Token o Project ID en la tarjeta Vercel."})

    # 2. Actualizar BACKEND_CORS_ORIGINS y PUBLIC_SITE_URL en Render
    rn_tok = (rn_row[4] or "").strip()
    rn_sid = (rn_row[7] or "").strip()
    if rn_tok and rn_sid:
        headers = {"Authorization": f"Bearer {rn_tok}", "Accept": "application/json", "Content-Type": "application/json"}
        with httpx.Client(timeout=20.0) as client:
            try:
                cur_resp = client.get(
                    f"https://api.render.com/v1/services/{rn_sid}/env-vars/BACKEND_CORS_ORIGINS",
                    headers=headers,
                )
                existing_raw = ""
                if cur_resp.status_code == 200:
                    existing_raw = str((cur_resp.json() or {}).get("value") or "")
                origins = [o.strip().rstrip("/") for o in existing_raw.split(",") if o.strip()]
                for needed in (f"https://{domain}", f"https://www.{domain}", "https://alpacachino-store.vercel.app"):
                    if needed not in origins:
                        origins.append(needed)
                merged = ",".join(origins)
                put_cors = client.put(
                    f"https://api.render.com/v1/services/{rn_sid}/env-vars/BACKEND_CORS_ORIGINS",
                    headers=headers,
                    json={"value": merged},
                )
                if put_cors.status_code in (200, 201):
                    steps.append({"step": "Render BACKEND_CORS_ORIGINS", "ok": True, "detail": f"Actualizado ({len(origins)} orígenes)"})
                else:
                    steps.append({"step": "Render BACKEND_CORS_ORIGINS", "ok": False, "detail": _extract_error(put_cors)})
            except Exception as exc:
                steps.append({"step": "Render BACKEND_CORS_ORIGINS", "ok": False, "detail": str(exc)[:180]})

            try:
                put_site = client.put(
                    f"https://api.render.com/v1/services/{rn_sid}/env-vars/PUBLIC_SITE_URL",
                    headers=headers,
                    json={"value": f"https://{domain}"},
                )
                if put_site.status_code in (200, 201):
                    steps.append({"step": "Render PUBLIC_SITE_URL", "ok": True, "detail": f"Actualizado a https://{domain}"})
                else:
                    steps.append({"step": "Render PUBLIC_SITE_URL", "ok": False, "detail": _extract_error(put_site)})
            except Exception as exc:
                steps.append({"step": "Render PUBLIC_SITE_URL", "ok": False, "detail": str(exc)[:180]})
    else:
        steps.append({"step": "Render", "ok": False, "detail": "Falta Render API Key o Service ID en la tarjeta Render."})

    return {"ok": all(s["ok"] for s in steps), "domain": domain, "steps": steps}
