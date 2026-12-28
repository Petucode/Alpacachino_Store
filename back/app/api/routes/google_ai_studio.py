"""Integración con Google AI Studio / Google Cloud API Keys API v2.

Permite ver, crear, restringir (solo Gemini API), revelar, revocar y conectar en
1 clic tus API Keys de Google AI Studio directamente desde el panel Admin,
usando una Service Account JSON (recomendado, permanente) o un OAuth Access Token
temporal (`gcloud auth print-access-token`).

Preconfigurado con los proyectos detectados de Alpacachino Store:
  - Default Gemini Project (`gen-lang-client-0378258854`)
  - My First Project (`radiant-mercury-412619`)

Seguridad:
  - Todos los endpoints requieren `Depends(require_admin)`.
  - Nunca devuelve `service_account_json` ni `oauth_access_token` en claro.
  - La tabla `google_aistudio_config` tiene RLS habilitado en Supabase.
"""

from __future__ import annotations

import json
import re
import time
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from jose import jwt
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/aistudio", tags=["google-ai-studio"])

APIKEYS_BASE = "https://apikeys.googleapis.com/v2"
CRM_BASE = "https://cloudresourcemanager.googleapis.com/v3"
SERVICE_USAGE_BASE = "https://serviceusage.googleapis.com/v1"
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
CLOUD_SCOPE = "https://www.googleapis.com/auth/cloud-platform"

DEFAULT_PROJECT_ID = "gen-lang-client-0378258854"
DEFAULT_PROJECTS = [
    {"project_id": "gen-lang-client-0378258854", "name": "Default Gemini Project"},
    {"project_id": "radiant-mercury-412619", "name": "My First Project"},
]

_TOKEN_CACHE: dict[str, tuple[str, float]] = {}

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS google_aistudio_config (
        id integer PRIMARY KEY DEFAULT 1,
        auth_mode text NOT NULL DEFAULT 'service_account',
        service_account_json text,
        oauth_access_token text,
        default_project_id text NOT NULL DEFAULT 'gen-lang-client-0378258854',
        projects_json text NOT NULL,
        is_connected boolean NOT NULL DEFAULT false,
        last_test_ok boolean,
        last_test_detail text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE google_aistudio_config ENABLE ROW LEVEL SECURITY",
]
_ddl_done = False


def ensure_aistudio_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    row = db.execute(text("SELECT id FROM google_aistudio_config WHERE id = 1")).fetchone()
    if not row:
        db.execute(
            text(
                "INSERT INTO google_aistudio_config (id, default_project_id, projects_json) "
                "VALUES (1, :pid, :pjson) ON CONFLICT (id) DO NOTHING"
            ),
            {"pid": DEFAULT_PROJECT_ID, "pjson": json.dumps(DEFAULT_PROJECTS, ensure_ascii=False)},
        )
    db.commit()
    _ddl_done = True


def _mask_secret(val: str | None) -> str | None:
    s = (val or "").strip()
    if not s:
        return None
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _safe_projects(raw: str | None) -> list[dict]:
    if not raw:
        return list(DEFAULT_PROJECTS)
    try:
        arr = json.loads(raw)
        if not isinstance(arr, list):
            return list(DEFAULT_PROJECTS)
        seen: set[str] = set()
        out: list[dict] = []
        for item in arr:
            if not isinstance(item, dict):
                continue
            pid = str(item.get("project_id") or "").strip()
            if not pid or pid in seen:
                continue
            seen.add(pid)
            out.append({"project_id": pid, "name": str(item.get("name") or pid).strip()[:120]})
        return out or list(DEFAULT_PROJECTS)
    except Exception:
        return list(DEFAULT_PROJECTS)


def _fetch_config_row(db: Session):
    ensure_aistudio_table(db)
    return db.execute(
        text(
            "SELECT id, auth_mode, service_account_json, oauth_access_token, "
            "default_project_id, projects_json, is_connected, last_test_ok, last_test_detail, updated_at "
            "FROM google_aistudio_config WHERE id = 1"
        )
    ).fetchone()


def _parse_sa_meta(raw_json: str | None) -> tuple[bool, str | None, str | None]:
    if not raw_json or not raw_json.strip():
        return False, None, None
    try:
        obj = json.loads(raw_json)
        email = str(obj.get("client_email") or "").strip() or None
        proj = str(obj.get("project_id") or "").strip() or None
        has_key = bool(obj.get("private_key") and email)
        return has_key, email, proj
    except Exception:
        return False, None, None


def _build_links(project_id: str) -> dict:
    pid = (project_id or DEFAULT_PROJECT_ID).strip()
    return {
        "aistudio_keys": "https://aistudio.google.com/api-keys",
        "aistudio_usage": "https://aistudio.google.com/usage",
        "gcloud_enable_apikeys": f"https://console.cloud.google.com/apis/library/apikeys.googleapis.com?project={pid}",
        "gcloud_enable_gemini": f"https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com?project={pid}",
        "gcloud_service_accounts": f"https://console.cloud.google.com/iam-admin/serviceaccounts?project={pid}",
        "gcloud_iam": f"https://console.cloud.google.com/iam-admin/iam?project={pid}",
        "gcloud_apikeys_console": f"https://console.cloud.google.com/apis/credentials?project={pid}",
    }


def _extract_google_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        err = data.get("error") if isinstance(data, dict) else None
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])[:420]
    except Exception:
        pass
    return (resp.text or f"HTTP {resp.status_code}")[:420]


def _get_google_bearer_token(row) -> str:
    auth_mode = str(row[1] or "service_account")
    sa_raw = row[2]
    oauth_tok = str(row[3] or "").strip()

    if auth_mode == "oauth_token":
        if not oauth_tok:
            raise HTTPException(
                status_code=400,
                detail="Falta el OAuth Access Token de Google Cloud. Pégalo en la configuración o usa Service Account JSON.",
            )
        return oauth_tok

    if not sa_raw or not str(sa_raw).strip():
        raise HTTPException(
            status_code=400,
            detail="Falta la Service Account JSON de Google Cloud. Cárgala en Google AI Studio (API Keys) para controlar tus claves remotamente.",
        )

    try:
        sa = json.loads(sa_raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"La Service Account JSON no es válida: {exc}")

    client_email = str(sa.get("client_email") or "").strip()
    private_key = str(sa.get("private_key") or "").strip()
    key_id = str(sa.get("private_key_id") or "").strip()
    token_uri = str(sa.get("token_uri") or DEFAULT_TOKEN_URI).strip() or DEFAULT_TOKEN_URI
    if not client_email or not private_key:
        raise HTTPException(
            status_code=400,
            detail="La Service Account JSON debe contener 'client_email' y 'private_key'.",
        )

    cache_key = f"{client_email}:{key_id}"
    cached = _TOKEN_CACHE.get(cache_key)
    now = time.time()
    if cached and cached[1] > now + 120:
        return cached[0]

    claims = {
        "iss": client_email,
        "scope": CLOUD_SCOPE,
        "aud": token_uri,
        "iat": int(now),
        "exp": int(now) + 3500,
    }
    headers = {"kid": key_id} if key_id else None
    try:
        assertion = jwt.encode(claims, private_key, algorithm="RS256", headers=headers)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"No se pudo firmar el JWT RS256 de la Service Account: {exc}")

    try:
        with httpx.Client(timeout=15.0) as client:
            resp = client.post(
                token_uri,
                data={
                    "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                    "assertion": assertion,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Error de red solicitando token OAuth a Google: {exc}")

    if resp.status_code != 200:
        raise HTTPException(
            status_code=401,
            detail=f"Google rechazó la Service Account ({resp.status_code}): {_extract_google_error(resp)}",
        )

    tok_data = resp.json()
    access_token = str(tok_data.get("access_token") or "").strip()
    expires_in = int(tok_data.get("expires_in") or 3600)
    if not access_token:
        raise HTTPException(status_code=502, detail="Google no devolvió access_token.")

    _TOKEN_CACHE[cache_key] = (access_token, now + expires_in)
    return access_token


def _serialize_config(db: Session, row) -> dict:
    has_sa, sa_email, sa_project = _parse_sa_meta(row[2])
    oauth_tok = str(row[3] or "").strip()
    projects = _safe_projects(row[5])
    default_pid = str(row[4] or DEFAULT_PROJECT_ID).strip() or DEFAULT_PROJECT_ID
    gemini_keys_connected = 0
    try:
        from app.api.routes.gemini_integration import ensure_gemini_tables

        ensure_gemini_tables(db)
        gemini_keys_connected = int(
            db.execute(
                text("SELECT count(*) FROM gemini_api_profiles WHERE api_key IS NOT NULL AND length(trim(api_key)) > 8")
            ).scalar()
            or 0
        )
    except Exception:
        pass

    return {
        "auth_mode": str(row[1] or "service_account"),
        "has_service_account": has_sa,
        "service_account_email": sa_email,
        "service_account_project_id": sa_project,
        "has_oauth_token": bool(oauth_tok),
        "oauth_token_masked": _mask_secret(oauth_tok),
        "has_credentials": bool((row[1] == "oauth_token" and oauth_tok) or (row[1] != "oauth_token" and has_sa)),
        "default_project_id": default_pid,
        "projects": projects,
        "is_connected": bool(row[6]),
        "last_test_ok": row[7],
        "last_test_detail": row[8],
        "gemini_profiles_with_key": gemini_keys_connected,
        "updated_at": row[9].isoformat() if row[9] else None,
        "links": _build_links(default_pid),
    }


def _poll_lro(client: httpx.Client, bearer: str, op_name: str, max_seconds: int = 18) -> dict:
    op_url = op_name if op_name.startswith("http") else f"{APIKEYS_BASE}/{op_name.lstrip('/')}"
    deadline = time.time() + max_seconds
    headers = {"Authorization": f"Bearer {bearer}"}
    while time.time() < deadline:
        r = client.get(op_url, headers=headers)
        if r.status_code != 200:
            raise HTTPException(status_code=502, detail=f"Error consultando operación de Google ({r.status_code}): {_extract_google_error(r)}")
        data = r.json()
        if data.get("done"):
            if data.get("error"):
                raise HTTPException(status_code=502, detail=f"Google devolvió error en la operación: {data['error'].get('message', data['error'])}")
            return data.get("response") or {}
        time.sleep(1.0)
    raise HTTPException(status_code=504, detail="La operación en Google API Keys API tardó demasiado. Actualiza la lista en unos segundos.")


def _parse_key_item(k: dict) -> dict:
    name = str(k.get("name") or "")
    uid = str(k.get("uid") or name.rsplit("/", 1)[-1]).strip()
    restrictions = k.get("restrictions") or {}
    targets = restrictions.get("apiTargets") or []
    services = [str(t.get("service") or "").strip() for t in targets if isinstance(t, dict) and t.get("service")]
    restricted_to_gemini = ("generativelanguage.googleapis.com" in services and len(services) == 1)
    return {
        "uid": uid,
        "name": name,
        "display_name": str(k.get("displayName") or "(Sin nombre)"),
        "create_time": k.get("createTime"),
        "update_time": k.get("updateTime"),
        "delete_time": k.get("deleteTime"),
        "api_targets": services,
        "restricted_to_gemini": restricted_to_gemini,
        "has_any_restriction": bool(services or restrictions.get("browserKeyRestrictions") or restrictions.get("serverKeyRestrictions") or restrictions.get("androidKeyRestrictions") or restrictions.get("iosKeyRestrictions")),
    }


def _check_gemini_service_enabled(client: httpx.Client, bearer: str, project_id: str) -> Optional[bool]:
    try:
        r = client.get(
            f"{SERVICE_USAGE_BASE}/projects/{project_id}/services/generativelanguage.googleapis.com",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if r.status_code == 200:
            return str(r.json().get("state") or "").upper() == "ENABLED"
    except Exception:
        pass
    return None


def _save_key_to_gemini_profile(
    db: Session,
    key_string: str,
    profile_id: int | None = None,
    profile_label: str | None = None,
) -> dict:
    from app.api.routes.gemini_integration import ensure_gemini_tables, _mask_key

    ensure_gemini_tables(db)
    # Verificar la clave contra Gemini API (sin gastar tokens)
    models_count = 0
    usable_models: list[str] = []
    test_ok = False
    test_detail = "Guardada desde Google AI Studio"
    try:
        with httpx.Client(timeout=15.0) as client:
            r = client.get(f"{GEMINI_API_BASE}/models?pageSize=100", headers={"x-goog-api-key": key_string})
        if r.status_code == 200:
            raw = r.json().get("models", []) if isinstance(r.json(), dict) else []
            for m in raw:
                if isinstance(m, dict) and "generateContent" in (m.get("supportedGenerationMethods") or []):
                    mid = str(m.get("name") or "").replace("models/", "").strip()
                    if mid.startswith("gemini-") and not mid.startswith(("gemini-1.0", "gemini-1.5", "gemini-2.0", "gemini-2.5")):
                        usable_models.append(mid)
            usable_models = sorted(set(usable_models))
            models_count = len(usable_models)
            test_ok = True
            test_detail = f"Conectada vía Google AI Studio · {models_count} modelos disponibles"
        else:
            test_detail = f"Guardada, pero Gemini respondió {r.status_code}: {_extract_google_error(r)[:180]}"
    except Exception as exc:
        test_detail = f"Guardada, sin verificación de red: {str(exc)[:180]}"

    target_id = profile_id
    if target_id is None and profile_label:
        db.execute(text("UPDATE gemini_api_profiles SET is_active = false"))
        target_id = db.execute(
            text(
                "INSERT INTO gemini_api_profiles ("
                "  label, api_key, tier, default_model, daily_request_limit, daily_token_limit, "
                "  monthly_budget_usd, is_active, is_connected, last_test_ok, last_test_detail, available_models_json"
                ") VALUES ("
                "  :lbl, :key, 'free', 'gemini-4-hydrogen', 250, 1000000, 5.0, true, :conn, :tok, :det, :mjson"
                ") RETURNING id"
            ),
            {
                "lbl": profile_label.strip()[:100],
                "key": key_string,
                "conn": test_ok,
                "tok": test_ok,
                "det": test_detail,
                "mjson": json.dumps(usable_models[:60]) if usable_models else None,
            },
        ).scalar()
    else:
        if target_id is None:
            r_act = db.execute(
                text("SELECT id FROM gemini_api_profiles WHERE is_active = true ORDER BY id ASC LIMIT 1")
            ).fetchone()
            if not r_act:
                r_act = db.execute(text("SELECT id FROM gemini_api_profiles ORDER BY id ASC LIMIT 1")).fetchone()
            target_id = int(r_act[0]) if r_act else None
        if target_id is None:
            target_id = db.execute(
                text(
                    "INSERT INTO gemini_api_profiles ("
                    "  label, api_key, tier, default_model, is_active, is_connected, last_test_ok, last_test_detail, available_models_json"
                    ") VALUES ('Cuenta Principal Gemini', :key, 'free', 'gemini-4-hydrogen', true, :conn, :tok, :det, :mjson) RETURNING id"
                ),
                {
                    "key": key_string,
                    "conn": test_ok,
                    "tok": test_ok,
                    "det": test_detail,
                    "mjson": json.dumps(usable_models[:60]) if usable_models else None,
                },
            ).scalar()
        else:
            db.execute(
                text(
                    "UPDATE gemini_api_profiles SET "
                    "  api_key = :key, is_connected = :conn, last_test_ok = :tok, last_test_detail = :det, "
                    "  available_models_json = COALESCE(:mjson, available_models_json), updated_at = now() "
                    "WHERE id = :pid"
                ),
                {
                    "key": key_string,
                    "conn": test_ok,
                    "tok": test_ok,
                    "det": test_detail,
                    "mjson": json.dumps(usable_models[:60]) if usable_models else None,
                    "pid": int(target_id),
                },
            )
    db.commit()
    return {
        "profile_id": int(target_id),
        "api_key_masked": _mask_key(key_string),
        "gemini_verified": test_ok,
        "models_count": models_count,
        "detail": test_detail,
    }


def _resolve_project_id(row, override_pid: str | None) -> str:
    pid = (override_pid or row[4] or DEFAULT_PROJECT_ID).strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9\-]{2,62}", pid, flags=re.IGNORECASE):
        raise HTTPException(status_code=400, detail=f"Project ID inválido: '{pid}'")
    return pid


def _handle_google_api_error(resp: httpx.Response, project_id: str) -> None:
    msg = _extract_google_error(resp)
    if resp.status_code == 403 and ("SERVICE_DISABLED" in msg or "apikeys.googleapis.com" in msg.lower()):
        raise HTTPException(
            status_code=403,
            detail=(
                f"La API 'API Keys API' no está habilitada en el proyecto '{project_id}'. "
                f"Actívala en 1 clic aquí: https://console.cloud.google.com/apis/library/apikeys.googleapis.com?project={project_id}"
            ),
        )
    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=resp.status_code,
            detail=(
                f"Permiso denegado por Google ({resp.status_code}): {msg}. "
                "Asegúrate de dar a tu Service Account el rol 'Administrador de claves de API' (roles/serviceusage.apiKeysAdmin)."
            ),
        )
    raise HTTPException(status_code=502, detail=f"Google API Keys respondió HTTP {resp.status_code}: {msg}")


# ── Schemas ──────────────────────────────────────────────────────────────────

class ProjectEntry(BaseModel):
    project_id: str = Field(..., min_length=3, max_length=64)
    name: str = Field(default="", max_length=120)


class AiStudioConfigUpdate(BaseModel):
    auth_mode: Optional[str] = Field(default=None, pattern="^(service_account|oauth_token)$")
    service_account_json: Optional[str] = None
    oauth_access_token: Optional[str] = None
    default_project_id: Optional[str] = Field(default=None, max_length=64)
    projects: Optional[list[ProjectEntry]] = None
    clear_credentials: bool = False


class CreateKeyBody(BaseModel):
    project_id: Optional[str] = Field(default=None, max_length=64)
    display_name: str = Field(default="Alpacachino Store Gemini", min_length=1, max_length=63)
    restrict_to_gemini: bool = True
    connect_to_gemini_profile: bool = True
    profile_id: Optional[int] = None
    profile_label: Optional[str] = Field(default=None, max_length=100)


class KeyProjectBody(BaseModel):
    project_id: Optional[str] = Field(default=None, max_length=64)
    profile_id: Optional[int] = None


class UpdateKeyBody(BaseModel):
    project_id: Optional[str] = Field(default=None, max_length=64)
    display_name: Optional[str] = Field(default=None, max_length=63)
    restrict_to_gemini: Optional[bool] = None


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/status")
def get_aistudio_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _fetch_config_row(db)
    return _serialize_config(db, row)


@router.put("/config")
def update_aistudio_config(
    body: AiStudioConfigUpdate,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    auth_mode = body.auth_mode or str(row[1] or "service_account")
    sa_json = row[2]
    oauth_tok = row[3]
    default_pid = (body.default_project_id or row[4] or DEFAULT_PROJECT_ID).strip()
    projects = _safe_projects(row[5])

    if body.clear_credentials:
        sa_json = None
        oauth_tok = None
        _TOKEN_CACHE.clear()
        db.execute(
            text(
                "UPDATE google_aistudio_config SET "
                "  service_account_json = NULL, oauth_access_token = NULL, "
                "  is_connected = false, last_test_ok = NULL, last_test_detail = 'Desconectado', updated_at = now() "
                "WHERE id = 1"
            )
        )
        db.commit()
        return {"ok": True, "config": _serialize_config(db, _fetch_config_row(db))}

    if body.service_account_json is not None and body.service_account_json.strip():
        raw = body.service_account_json.strip()
        try:
            parsed = json.loads(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"La Service Account JSON no es un JSON válido: {exc}")
        if not parsed.get("client_email") or not parsed.get("private_key"):
            raise HTTPException(status_code=400, detail="Falta 'client_email' o 'private_key' en la Service Account JSON.")
        sa_json = json.dumps(parsed)
        _TOKEN_CACHE.clear()
        sa_pid = str(parsed.get("project_id") or "").strip()
        if sa_pid and not any(p["project_id"] == sa_pid for p in projects):
            projects.insert(0, {"project_id": sa_pid, "name": sa_pid})
            if not body.default_project_id:
                default_pid = sa_pid

    if body.oauth_access_token is not None and body.oauth_access_token.strip():
        oauth_tok = body.oauth_access_token.strip()

    if body.projects is not None:
        seen: set[str] = set()
        merged: list[dict] = []
        for p in body.projects:
            pid = p.project_id.strip()
            if pid and pid not in seen:
                seen.add(pid)
                merged.append({"project_id": pid, "name": (p.name or pid).strip()[:120]})
        if merged:
            projects = merged

    if default_pid and not any(p["project_id"] == default_pid for p in projects):
        projects.insert(0, {"project_id": default_pid, "name": default_pid})

    db.execute(
        text(
            "UPDATE google_aistudio_config SET "
            "  auth_mode = :mode, service_account_json = :sa, oauth_access_token = :ot, "
            "  default_project_id = :dpid, projects_json = :pjson, updated_at = now() "
            "WHERE id = 1"
        ),
        {
            "mode": auth_mode,
            "sa": sa_json,
            "ot": oauth_tok,
            "dpid": default_pid,
            "pjson": json.dumps(projects, ensure_ascii=False),
        },
    )
    db.commit()
    return {"ok": True, "config": _serialize_config(db, _fetch_config_row(db))}


@router.post("/test")
def test_aistudio_connection(
    body: Optional[KeyProjectBody] = None,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id if body else None)
    bearer = _get_google_bearer_token(row)
    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(
                f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys?pageSize=20",
                headers={"Authorization": f"Bearer {bearer}"},
            )
            if resp.status_code != 200:
                msg = _extract_google_error(resp)
                detail = f"Error ({resp.status_code}): {msg}"
                if resp.status_code == 403 and ("SERVICE_DISABLED" in msg or "apikeys.googleapis.com" in msg.lower()):
                    detail = f"Activa 'API Keys API' en el proyecto {pid} para continuar."
                db.execute(
                    text("UPDATE google_aistudio_config SET is_connected = false, last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"),
                    {"d": detail[:300]},
                )
                db.commit()
                return {"ok": False, "detail": detail, "keys_count": 0, "enable_url": _build_links(pid)["gcloud_enable_apikeys"]}

            keys = resp.json().get("keys") or []
            gemini_enabled = _check_gemini_service_enabled(client, bearer, pid)
    except HTTPException:
        raise
    except Exception as exc:
        detail = f"Error de red conectando a Google Cloud: {exc}"[:300]
        db.execute(
            text("UPDATE google_aistudio_config SET is_connected = false, last_test_ok = false, last_test_detail = :d, updated_at = now() WHERE id = 1"),
            {"d": detail},
        )
        db.commit()
        return {"ok": False, "detail": detail, "keys_count": 0}

    gem_txt = " · Gemini API habilitada" if gemini_enabled is True else (" · Gemini API pendiente de activar" if gemini_enabled is False else "")
    detail = f"Conexión OK en {pid} · {len(keys)} clave(s) detectada(s){gem_txt}"
    db.execute(
        text("UPDATE google_aistudio_config SET is_connected = true, last_test_ok = true, last_test_detail = :d, updated_at = now() WHERE id = 1"),
        {"d": detail[:300]},
    )
    db.commit()
    return {"ok": True, "detail": detail, "project_id": pid, "keys_count": len(keys), "gemini_api_enabled": gemini_enabled}


@router.get("/projects")
def list_aistudio_projects(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _fetch_config_row(db)
    saved = _safe_projects(row[5])
    try:
        bearer = _get_google_bearer_token(row)
    except HTTPException:
        return {"ok": True, "projects": saved, "source": "saved"}

    discovered: list[dict] = []
    try:
        with httpx.Client(timeout=20.0) as client:
            r = client.get(
                f"{CRM_BASE}/projects:search?pageSize=50",
                headers={"Authorization": f"Bearer {bearer}"},
            )
            if r.status_code == 200:
                for p in r.json().get("projects") or []:
                    if p.get("state") == "ACTIVE" and p.get("projectId"):
                        discovered.append({"project_id": str(p["projectId"]), "name": str(p.get("displayName") or p["projectId"])})
    except Exception:
        pass

    if not discovered:
        return {"ok": True, "projects": saved, "source": "saved"}

    seen = {p["project_id"] for p in discovered}
    merged = list(discovered) + [p for p in saved if p["project_id"] not in seen]
    db.execute(
        text("UPDATE google_aistudio_config SET projects_json = :pj, updated_at = now() WHERE id = 1"),
        {"pj": json.dumps(merged, ensure_ascii=False)},
    )
    db.commit()
    return {"ok": True, "projects": merged, "source": "google_cloud"}


@router.get("/keys")
def list_aistudio_keys(
    project_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, project_id)
    bearer = _get_google_bearer_token(row)
    with httpx.Client(timeout=25.0) as client:
        resp = client.get(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys?pageSize=100",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if resp.status_code != 200:
            _handle_google_api_error(resp, pid)
        raw_keys = resp.json().get("keys") or []
        gemini_enabled = _check_gemini_service_enabled(client, bearer, pid)

    items = [_parse_key_item(k) for k in raw_keys if isinstance(k, dict) and not k.get("deleteTime")]
    return {
        "ok": True,
        "project_id": pid,
        "gemini_api_enabled": gemini_enabled,
        "keys": items,
        "links": _build_links(pid),
    }


@router.post("/keys")
def create_aistudio_key(
    body: CreateKeyBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id)
    bearer = _get_google_bearer_token(row)
    payload: dict = {"displayName": body.display_name.strip()[:63]}
    if body.restrict_to_gemini:
        payload["restrictions"] = {"apiTargets": [{"service": "generativelanguage.googleapis.com"}]}

    with httpx.Client(timeout=30.0) as client:
        resp = client.post(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys",
            headers={"Authorization": f"Bearer {bearer}", "Content-Type": "application/json"},
            json=payload,
        )
        if resp.status_code not in (200, 201):
            _handle_google_api_error(resp, pid)
        op_data = resp.json()
        key_obj = op_data if op_data.get("name", "").startswith("projects/") and "/keys/" in op_data.get("name", "") else _poll_lro(client, bearer, str(op_data.get("name") or ""))
        key_name = str(key_obj.get("name") or "")
        if not key_name:
            raise HTTPException(status_code=502, detail="Google creó la operación pero no devolvió el nombre de la clave.")
        ks_resp = client.get(f"{APIKEYS_BASE}/{key_name}/keyString", headers={"Authorization": f"Bearer {bearer}"})
        if ks_resp.status_code != 200:
            _handle_google_api_error(ks_resp, pid)
        key_string = str(ks_resp.json().get("keyString") or "").strip()

    parsed_key = _parse_key_item(key_obj)
    connected_info = None
    if body.connect_to_gemini_profile and key_string:
        connected_info = _save_key_to_gemini_profile(
            db,
            key_string,
            profile_id=body.profile_id,
            profile_label=body.profile_label,
        )
    return {
        "ok": True,
        "project_id": pid,
        "key": parsed_key,
        "key_string": key_string,
        "connected_gemini": connected_info,
    }


@router.post("/keys/{key_uid}/connect")
def connect_existing_key_to_gemini(
    key_uid: str,
    body: KeyProjectBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id)
    bearer = _get_google_bearer_token(row)
    with httpx.Client(timeout=20.0) as client:
        ks_resp = client.get(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys/{key_uid}/keyString",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if ks_resp.status_code != 200:
            _handle_google_api_error(ks_resp, pid)
        key_string = str(ks_resp.json().get("keyString") or "").strip()
    if not key_string:
        raise HTTPException(status_code=502, detail="Google no devolvió el valor keyString.")

    info = _save_key_to_gemini_profile(db, key_string, profile_id=body.profile_id)
    return {"ok": True, "project_id": pid, "uid": key_uid, **info}


@router.post("/keys/{key_uid}/reveal")
def reveal_aistudio_key(
    key_uid: str,
    body: KeyProjectBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id)
    bearer = _get_google_bearer_token(row)
    with httpx.Client(timeout=20.0) as client:
        ks_resp = client.get(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys/{key_uid}/keyString",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if ks_resp.status_code != 200:
            _handle_google_api_error(ks_resp, pid)
        key_string = str(ks_resp.json().get("keyString") or "").strip()
    return {"ok": True, "uid": key_uid, "key_string": key_string}


@router.patch("/keys/{key_uid}")
def update_aistudio_key(
    key_uid: str,
    body: UpdateKeyBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id)
    bearer = _get_google_bearer_token(row)
    payload: dict = {}
    masks: list[str] = []
    if body.display_name is not None and body.display_name.strip():
        payload["displayName"] = body.display_name.strip()[:63]
        masks.append("displayName")
    if body.restrict_to_gemini is not None:
        if body.restrict_to_gemini:
            payload["restrictions"] = {"apiTargets": [{"service": "generativelanguage.googleapis.com"}]}
        else:
            payload["restrictions"] = {}
        masks.append("restrictions")
    if not masks:
        raise HTTPException(status_code=400, detail="No hay cambios para aplicar.")

    with httpx.Client(timeout=30.0) as client:
        resp = client.patch(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys/{key_uid}",
            params={"updateMask": ",".join(masks)},
            headers={"Authorization": f"Bearer {bearer}", "Content-Type": "application/json"},
            json=payload,
        )
        if resp.status_code != 200:
            _handle_google_api_error(resp, pid)
        op_data = resp.json()
        key_obj = _poll_lro(client, bearer, str(op_data.get("name") or "")) if op_data.get("name") and "operations/" in str(op_data.get("name")) else op_data

    return {"ok": True, "key": _parse_key_item(key_obj)}


@router.delete("/keys/{key_uid}")
def delete_aistudio_key(
    key_uid: str,
    project_id: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, project_id)
    bearer = _get_google_bearer_token(row)
    with httpx.Client(timeout=25.0) as client:
        resp = client.delete(
            f"{APIKEYS_BASE}/projects/{pid}/locations/global/keys/{key_uid}",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if resp.status_code != 200:
            _handle_google_api_error(resp, pid)
    return {"ok": True, "uid": key_uid, "project_id": pid}


@router.post("/enable-gemini-api")
def enable_gemini_service(
    body: Optional[KeyProjectBody] = None,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = _fetch_config_row(db)
    pid = _resolve_project_id(row, body.project_id if body else None)
    bearer = _get_google_bearer_token(row)
    with httpx.Client(timeout=25.0) as client:
        resp = client.post(
            f"{SERVICE_USAGE_BASE}/projects/{pid}/services/generativelanguage.googleapis.com:enable",
            headers={"Authorization": f"Bearer {bearer}"},
        )
        if resp.status_code != 200:
            _handle_google_api_error(resp, pid)
    return {"ok": True, "project_id": pid, "detail": f"Gemini API (generativelanguage.googleapis.com) activada en {pid}."}
