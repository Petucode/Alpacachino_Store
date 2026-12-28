"""Integración OAuth 2.0 y lectura de cuenta para Mercado Libre Chile (MLC).

Modo actual: **solo conexión, auto-renovación de tokens y lectura de estadísticas**.
No publica, edita ni elimina productos en Mercado Libre hasta que el usuario lo habilite.

Mapeo de credenciales en `platform_integrations` (`platform='mercado_libre'`):
  - `credential_1`: App ID (Client ID)
  - `credential_2`: Client Secret (Secret Key)
  - `credential_3`: Access Token (`APP_USR-...`, dura ~6h)
  - `credential_4`: Refresh Token (`TG-...`, se rota automáticamente en cada refresh)
"""

from __future__ import annotations

import base64
import hashlib
import html
import logging
import secrets
import urllib.parse
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db
from app.models.integration import PlatformIntegration, PlatformType

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/integrations/mercado_libre", tags=["mercado-libre"])

ML_API_BASE = "https://api.mercadolibre.com"
ML_AUTH_BASE = "https://auth.mercadolibre.cl/authorization"
ML_DEVCENTER_URL = "https://developers.mercadolibre.cl/devcenter"
DEFAULT_PROD_API = "https://alpacachino-store-api.onrender.com"
DEFAULT_PROD_SITE = "https://alpacachino-store.vercel.app"

_STATE_DDL = """
CREATE TABLE IF NOT EXISTS mercado_libre_oauth_state (
    id integer PRIMARY KEY DEFAULT 1,
    oauth_state text,
    code_verifier text,
    redirect_uri text,
    seller_user_id text,
    nickname text,
    site_id text,
    token_expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
"""
_ddl_done = False


def ensure_ml_state_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_STATE_DDL))
    db.execute(text("ALTER TABLE mercado_libre_oauth_state ENABLE ROW LEVEL SECURITY"))
    db.execute(
        text("INSERT INTO mercado_libre_oauth_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING")
    )
    db.commit()
    _ddl_done = True


def _ml_redirect_uri(custom: str | None = None) -> str:
    if custom and custom.strip().startswith("http"):
        return custom.strip()
    api_base = (settings.PUBLIC_API_URL or DEFAULT_PROD_API).rstrip("/")
    if settings.ENV == "production" and ("localhost" in api_base or "127.0.0.1" in api_base):
        api_base = DEFAULT_PROD_API
    return f"{api_base}/api/admin/integrations/mercado_libre/callback"


def _public_site_url() -> str:
    site = (settings.PUBLIC_SITE_URL or DEFAULT_PROD_SITE).rstrip("/")
    if settings.ENV == "production" and ("localhost" in site or "127.0.0.1" in site):
        return DEFAULT_PROD_SITE
    return site


def _get_ml_row(db: Session) -> PlatformIntegration | None:
    return (
        db.query(PlatformIntegration)
        .filter(PlatformIntegration.platform == PlatformType.MERCADO_LIBRE)
        .first()
    )


def _get_ml_state(db: Session) -> dict:
    ensure_ml_state_table(db)
    r = db.execute(
        text(
            "SELECT oauth_state, code_verifier, redirect_uri, seller_user_id, "
            "       nickname, site_id, token_expires_at, updated_at "
            "FROM mercado_libre_oauth_state WHERE id = 1"
        )
    ).first()
    if not r:
        return {}
    return {
        "oauth_state": r[0],
        "code_verifier": r[1],
        "redirect_uri": r[2],
        "seller_user_id": r[3],
        "nickname": r[4],
        "site_id": r[5],
        "token_expires_at": r[6],
        "updated_at": r[7],
    }


def _save_tokens(db: Session, row: PlatformIntegration, tok: dict) -> None:
    ensure_ml_state_table(db)
    access_tok = tok.get("access_token")
    refresh_tok = tok.get("refresh_token")
    expires_in = int(tok.get("expires_in") or 21600)
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=expires_in)
    seller_uid = str(tok.get("user_id")) if tok.get("user_id") is not None else None

    if access_tok:
        row.credential_3 = access_tok
    if refresh_tok:
        row.credential_4 = refresh_tok
    row.is_active = True
    row.connected_at = datetime.now(timezone.utc)

    db.execute(
        text(
            "UPDATE mercado_libre_oauth_state SET "
            "  token_expires_at = :exp, "
            "  seller_user_id = COALESCE(:uid, seller_user_id), "
            "  oauth_state = NULL, "
            "  code_verifier = NULL, "
            "  updated_at = now() "
            "WHERE id = 1"
        ),
        {"exp": expires_at, "uid": seller_uid},
    )
    db.commit()
    db.refresh(row)


def _ml_token_request(data: dict) -> dict:
    resp = httpx.post(
        f"{ML_API_BASE}/oauth/token",
        data=data,
        headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
        timeout=20,
    )
    try:
        payload = resp.json()
    except Exception:
        payload = {"message": resp.text[:240]}
    if resp.status_code not in (200, 201) or not payload.get("access_token"):
        msg = payload.get("message") or payload.get("error_description") or payload.get("error") or resp.text[:240]
        raise ValueError(f"Mercado Libre OAuth HTTP {resp.status_code}: {msg}")
    return payload


def ml_exchange_code(
    db: Session,
    row: PlatformIntegration,
    code: str,
    redirect_uri: str,
    code_verifier: str | None = None,
) -> dict:
    if not row.credential_1 or not row.credential_2:
        raise ValueError("Faltan App ID (Client ID) o Client Secret de Mercado Libre.")
    form = {
        "grant_type": "authorization_code",
        "client_id": row.credential_1.strip(),
        "client_secret": row.credential_2.strip(),
        "code": code.strip(),
        "redirect_uri": redirect_uri.strip(),
    }
    if code_verifier:
        form["code_verifier"] = code_verifier
    tok = _ml_token_request(form)
    _save_tokens(db, row, tok)
    return tok


def ml_refresh_token(db: Session, row: PlatformIntegration) -> dict:
    if not row.credential_1 or not row.credential_2 or not row.credential_4:
        raise ValueError("Falta Refresh Token (TG-...) o credenciales de app. Autoriza la cuenta vía OAuth primero.")
    tok = _ml_token_request({
        "grant_type": "refresh_token",
        "client_id": row.credential_1.strip(),
        "client_secret": row.credential_2.strip(),
        "refresh_token": row.credential_4.strip(),
    })
    _save_tokens(db, row, tok)
    return tok


def ml_ensure_valid_token(db: Session, row: PlatformIntegration) -> str:
    if not row.credential_3:
        if row.credential_4 and row.credential_1 and row.credential_2:
            ml_refresh_token(db, row)
        else:
            raise ValueError("Aún no hay Access Token. Pulsa «Guardar y Autorizar en Mercado Libre» para completar OAuth.")
    st = _get_ml_state(db)
    exp = st.get("token_expires_at")
    if exp and row.credential_4 and row.credential_1 and row.credential_2:
        exp_utc = exp if exp.tzinfo else exp.replace(tzinfo=timezone.utc)
        if exp_utc <= datetime.now(timezone.utc) + timedelta(minutes=5):
            try:
                ml_refresh_token(db, row)
            except Exception as exc:
                logger.warning("No se pudo refrescar token ML preventivamente: %s", exc)
    return row.credential_3


def _ml_get(db: Session, row: PlatformIntegration, path: str, params: dict | None = None) -> dict:
    token = ml_ensure_valid_token(db, row)
    url = f"{ML_API_BASE}{path}"
    resp = httpx.get(url, params=params, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=20)
    if resp.status_code == 401 and row.credential_4 and row.credential_1 and row.credential_2:
        ml_refresh_token(db, row)
        token = row.credential_3
        resp = httpx.get(url, params=params, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}, timeout=20)
    try:
        data = resp.json()
    except Exception:
        data = {"message": resp.text[:240]}
    if resp.status_code not in (200, 201):
        msg = data.get("message") or data.get("error") or resp.text[:240]
        raise ValueError(f"Mercado Libre API HTTP {resp.status_code}: {msg}")
    return data


def ml_get_me(db: Session, row: PlatformIntegration) -> dict:
    me = _ml_get(db, row, "/users/me")
    ensure_ml_state_table(db)
    db.execute(
        text(
            "UPDATE mercado_libre_oauth_state SET "
            "  seller_user_id = :uid, nickname = :nick, site_id = :site, updated_at = now() "
            "WHERE id = 1"
        ),
        {
            "uid": str(me.get("id")) if me.get("id") is not None else None,
            "nick": me.get("nickname"),
            "site": me.get("site_id"),
        },
    )
    db.commit()
    return me


def _render_callback_html(ok: bool, title: str, message: str) -> str:
    admin_url = f"{_public_site_url()}/admin"
    color = "#15803d" if ok else "#b91c1c"
    bg = "#f0fdf4" if ok else "#fef2f2"
    border = "#bbf7d0" if ok else "#fecaca"
    t_esc = html.escape(title)
    m_esc = html.escape(message)
    a_esc = html.escape(admin_url)
    auto_redirect = f'<meta http-equiv="refresh" content="3;url={a_esc}">' if ok else ""
    return f"""<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{auto_redirect}
<title>{t_esc} — Alpacachino Store</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;font-family:system-ui,sans-serif;padding:20px;">
  <div style="max-width:480px;width:100%;background:{bg};border:1px solid {border};border-radius:18px;padding:28px;text-align:center;">
    <h1 style="margin:0 0 10px;color:{color};font-size:22px;">{t_esc}</h1>
    <p style="margin:0 0 22px;color:#334155;font-size:14px;line-height:1.5;">{m_esc}</p>
    <a href="{a_esc}" style="display:inline-block;background:#6d28d9;color:#fff;text-decoration:none;padding:10px 22px;border-radius:10px;font-weight:700;font-size:14px;">
      Volver al Panel Admin
    </a>
  </div>
</body></html>"""


# ── Endpoints ────────────────────────────────────────────────────────────────

class OAuthStartBody(BaseModel):
    use_pkce: bool = False
    redirect_uri: str | None = None


class ExchangeCodeBody(BaseModel):
    code: str
    redirect_uri: str | None = None


@router.get("/oauth-config")
def get_ml_oauth_config(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    st = _get_ml_state(db)
    exp = st.get("token_expires_at")
    return {
        "redirect_uri": _ml_redirect_uri(),
        "devcenter_url": ML_DEVCENTER_URL,
        "has_client_id": bool(row and row.credential_1),
        "has_client_secret": bool(row and row.credential_2),
        "has_tokens": bool(row and (row.credential_3 or row.credential_4)),
        "seller_user_id": st.get("seller_user_id"),
        "nickname": st.get("nickname"),
        "site_id": st.get("site_id") or "MLC",
        "token_expires_at": exp.isoformat() if exp else None,
        "mode": "read_only_setup",
    }


@router.post("/oauth-start")
def start_ml_oauth(body: OAuthStartBody = Body(default=OAuthStartBody()), db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    if not row or not row.credential_1 or not row.credential_2:
        raise HTTPException(422, "Guarda primero el App ID (Client ID) y Client Secret de Mercado Libre.")
    ensure_ml_state_table(db)

    state = secrets.token_urlsafe(24)
    redir = _ml_redirect_uri(body.redirect_uri)
    params = {
        "response_type": "code",
        "client_id": row.credential_1.strip(),
        "redirect_uri": redir,
        "state": state,
    }
    verifier = None
    if body.use_pkce:
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
        params["code_challenge"] = challenge
        params["code_challenge_method"] = "S256"

    db.execute(
        text(
            "UPDATE mercado_libre_oauth_state SET "
            "  oauth_state = :st, code_verifier = :cv, redirect_uri = :ru, updated_at = now() "
            "WHERE id = 1"
        ),
        {"st": state, "cv": verifier, "ru": redir},
    )
    db.commit()
    auth_url = f"{ML_AUTH_BASE}?{urllib.parse.urlencode(params)}"
    return {"ok": True, "auth_url": auth_url, "redirect_uri": redir}


@router.get("/callback", response_class=HTMLResponse)
def ml_oauth_callback(
    code: str | None = Query(None),
    state: str | None = Query(None),
    error: str | None = Query(None),
    error_description: str | None = Query(None),
    db: Session = Depends(get_db),
):
    if error:
        return HTMLResponse(
            _render_callback_html(False, "❌ Autorización cancelada", error_description or error),
            status_code=400,
        )
    if not code:
        return HTMLResponse(
            _render_callback_html(False, "❌ Falta el código de autorización", "Mercado Libre no devolvió el parámetro code."),
            status_code=400,
        )
    st = _get_ml_state(db)
    expected_state = st.get("oauth_state")
    if expected_state and state and not secrets.compare_digest(expected_state, state):
        return HTMLResponse(
            _render_callback_html(False, "❌ Estado OAuth inválido", "El enlace expiró o no coincide. Intenta autorizar nuevamente desde Admin."),
            status_code=400,
        )
    row = _get_ml_row(db)
    if not row or not row.credential_1 or not row.credential_2:
        return HTMLResponse(
            _render_callback_html(False, "❌ Faltan credenciales de la App", "Guarda App ID y Client Secret en Integraciones primero."),
            status_code=400,
        )

    try:
        redir = st.get("redirect_uri") or _ml_redirect_uri()
        ml_exchange_code(db, row, code, redir, code_verifier=st.get("code_verifier"))
        me = ml_get_me(db, row)
        nick = me.get("nickname") or me.get("email") or str(me.get("id"))
        return HTMLResponse(
            _render_callback_html(
                True,
                f"✅ Mercado Libre conectado (@{nick})",
                "Tokens guardados con renovación automática (modo solo lectura, no se publican productos aún). Redirigiendo al panel…",
            )
        )
    except Exception as exc:
        return HTMLResponse(
            _render_callback_html(False, "❌ No se pudo completar la conexión", str(exc)[:300]),
            status_code=400,
        )


@router.post("/exchange-code")
def manual_exchange_code(body: ExchangeCodeBody = Body(...), db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    if not row or not row.credential_1 or not row.credential_2:
        raise HTTPException(422, "Guarda primero el App ID (Client ID) y Client Secret.")
    code = (body.code or "").strip()
    if "code=" in code:
        qs = urllib.parse.parse_qs(urllib.parse.urlsplit(code).query)
        code = (qs.get("code") or [code])[0]
    if not code:
        raise HTTPException(400, "Pega el código TG-... devuelto por Mercado Libre.")
    st = _get_ml_state(db)
    redir = _ml_redirect_uri(body.redirect_uri or st.get("redirect_uri"))
    try:
        ml_exchange_code(db, row, code, redir, code_verifier=st.get("code_verifier"))
        me = ml_get_me(db, row)
        return {
            "ok": True,
            "nickname": me.get("nickname"),
            "user_id": me.get("id"),
            "site_id": me.get("site_id"),
        }
    except Exception as exc:
        raise HTTPException(400, str(exc)[:300])


@router.post("/refresh")
def manual_refresh_ml(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    if not row:
        raise HTTPException(404, "Mercado Libre no está configurado.")
    try:
        tok = ml_refresh_token(db, row)
        return {"ok": True, "expires_in": tok.get("expires_in", 21600), "user_id": tok.get("user_id")}
    except Exception as exc:
        raise HTTPException(400, str(exc)[:300])


@router.post("/test")
def test_ml_integration(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    if not row:
        return {"ok": False, "platform": "mercado_libre", "error": "Mercado Libre no está configurado todavía."}
    try:
        me = ml_get_me(db, row)
        uid = me.get("id")
        listings_total = None
        if uid:
            try:
                items_res = _ml_get(db, row, f"/users/{uid}/items/search", params={"limit": 1})
                listings_total = (items_res.get("paging") or {}).get("total")
            except Exception:
                pass
        rep = (me.get("seller_reputation") or {}).get("level_id")
        return {
            "ok": True,
            "platform": "mercado_libre",
            "detail": {
                "id": uid,
                "name": me.get("nickname"),
                "nickname": me.get("nickname"),
                "site_id": me.get("site_id"),
                "email": me.get("email"),
                "permalink": me.get("permalink"),
                "reputation_level": rep or "Sin nivel aún",
                "listings_total": listings_total,
            },
        }
    except Exception as exc:
        return {"ok": False, "platform": "mercado_libre", "error": str(exc)[:300]}


@router.get("/stats")
def get_ml_stats(db: Session = Depends(get_db), _=Depends(require_admin)):
    row = _get_ml_row(db)
    if not row:
        raise HTTPException(404, "Mercado Libre no está configurado.")
    try:
        me = ml_get_me(db, row)
        uid = me.get("id")
        items_total = 0
        active_total = 0
        unanswered_q = 0
        if uid:
            try:
                it_all = _ml_get(db, row, f"/users/{uid}/items/search", params={"limit": 1})
                items_total = int((it_all.get("paging") or {}).get("total") or 0)
            except Exception:
                pass
            try:
                it_act = _ml_get(db, row, f"/users/{uid}/items/search", params={"status": "active", "limit": 1})
                active_total = int((it_act.get("paging") or {}).get("total") or 0)
            except Exception:
                pass
        try:
            q_res = _ml_get(db, row, "/my/received_questions/search", params={"status": "UNANSWERED", "limit": 1})
            unanswered_q = int(q_res.get("total") or 0)
        except Exception:
            pass
        rep = me.get("seller_reputation") or {}
        tx = rep.get("transactions") or {}
        return {
            "profile": {
                "id": uid,
                "nickname": me.get("nickname"),
                "site_id": me.get("site_id"),
                "email": me.get("email"),
                "permalink": me.get("permalink"),
                "reputation_level": rep.get("level_id") or "Sin nivel aún",
                "completed_sales": int(tx.get("completed") or 0),
                "canceled_sales": int(tx.get("canceled") or 0),
            },
            "listings": {
                "total": items_total,
                "active": active_total,
            },
            "questions": {
                "unanswered": unanswered_q,
            },
            "mode": "solo_lectura",
        }
    except Exception as exc:
        raise HTTPException(502, str(exc)[:300])
