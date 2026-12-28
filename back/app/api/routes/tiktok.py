"""Integración de TikTok (API OAuth 2.0 opcional + Bot Local TikTok Studio 9:16).

Permite:
  - Configurar cuenta (@alpacachino_store), hashtags, privacidad y modo (carrusel 9:16 o video).
  - Conectar opcionalmente TikTok Developer OAuth 2.0 para leer estadísticas reales del perfil.
  - Ver estado del catálogo en TikTok (publicados, en cola, faltantes) reutilizando
    `product_channel_posts` con `channel = 'tiktok'`.
  - Encolar productos seleccionados o lotes de faltantes para carga masiva vía bot Selenium
    del PC de casa (0 créditos de IA).
  - Controlar remotamente el bot (START / STOP / PAUSE / RESUME / SKIP_WAIT / CONFIG).
"""

from __future__ import annotations

import secrets
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/tiktok", tags=["tiktok"])

TIKTOK_REDIRECT_URI = "https://alpacachino-store-api.onrender.com/api/admin/integrations/tiktok/callback"
FRONTEND_ADMIN_URL = "https://alpacachino-store.vercel.app/admin"
TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
TIKTOK_USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/"

DEFAULT_HASHTAGS = "#manga #mangachile #comics #otaku #coleccionismo #alpacachinostore #chile"

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS tiktok_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        account_handle text NOT NULL DEFAULT '@alpacachino_store',
        client_key text,
        client_secret text,
        access_token text,
        refresh_token text,
        token_expires_at timestamptz,
        open_id text,
        display_name text,
        follower_count integer NOT NULL DEFAULT 0,
        likes_count integer NOT NULL DEFAULT 0,
        video_count integer NOT NULL DEFAULT 0,
        default_hashtags text NOT NULL DEFAULT '#manga #mangachile #comics #otaku #coleccionismo #alpacachinostore #chile',
        default_privacy text NOT NULL DEFAULT 'PUBLIC_TO_EVERYONE',
        post_mode text NOT NULL DEFAULT 'photo',
        auto_sync_sold boolean NOT NULL DEFAULT true,
        oauth_state text,
        is_connected boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO tiktok_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS product_channel_posts (
        sku text NOT NULL,
        channel text NOT NULL,
        external_id text,
        url text,
        status text NOT NULL DEFAULT 'published',
        note text,
        published_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (sku, channel)
    )
    """,
    "ALTER TABLE tiktok_integration_config ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE product_channel_posts ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_tiktok_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _mask(val: str | None) -> str | None:
    if not val:
        return None
    s = val.strip()
    if len(s) <= 8:
        return "••••••••"
    return f"{s[:4]}••••{s[-4:]}"


def _bridge_info(db: Session) -> tuple[bool, dict]:
    row = db.execute(
        text("SELECT heartbeat_at, telemetry FROM marketplace_bot_bridge WHERE id = 1")
    ).first()
    if not row:
        return False, {}
    hb, tel = row[0], row[1] if isinstance(row[1], dict) else {}
    online = False
    if hb:
        dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
        online = (datetime.now(timezone.utc) - dt).total_seconds() < 25.0
    tt_tel = tel.get("tiktok") if isinstance(tel.get("tiktok"), dict) else {}
    return online, tt_tel


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class TikTokConfigBody(BaseModel):
    account_handle: Optional[str] = Field(default=None, max_length=80)
    client_key: Optional[str] = Field(default=None, max_length=120)
    client_secret: Optional[str] = Field(default=None, max_length=160)
    default_hashtags: Optional[str] = Field(default=None, max_length=500)
    default_privacy: Optional[str] = Field(default=None)
    post_mode: Optional[str] = Field(default=None)
    auto_sync_sold: Optional[bool] = None


class TikTokEnqueueBody(BaseModel):
    skus: list[str] = Field(..., min_length=1)
    auto_start: bool = False


class TikTokEnqueueMissingBody(BaseModel):
    limit: int = Field(default=25, ge=1, le=500)
    auto_start: bool = False


class TikTokCommandBody(BaseModel):
    type: str = Field(..., min_length=2, max_length=40)
    payload: dict = Field(default_factory=dict)


# ── Endpoints ─────────────────────────────────────────────────────────────────


@router.get("/status")
def tiktok_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_tiktok_tables(db)
    cfg = db.execute(
        text(
            "SELECT account_handle, client_key, client_secret, access_token, open_id, "
            "       display_name, follower_count, likes_count, video_count, "
            "       default_hashtags, default_privacy, post_mode, auto_sync_sold, is_connected, updated_at "
            "FROM tiktok_integration_config WHERE id = 1"
        )
    ).first()

    summary_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM products WHERE is_active = true AND cover_url IS NOT NULL), "
            "  (SELECT count(*) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'tiktok' AND c.status = 'published' AND p.is_active = true), "
            "  (SELECT count(*) FROM product_channel_posts c "
            "   WHERE c.channel = 'tiktok' AND c.status = 'queued'), "
            "  (SELECT COALESCE(sum(p.price), 0) FROM product_channel_posts c JOIN products p ON p.sku = c.sku "
            "   WHERE c.channel = 'tiktok' AND c.status = 'published' AND p.is_active = true)"
        )
    ).first()

    total_active = int(summary_row[0] or 0) if summary_row else 0
    published = int(summary_row[1] or 0) if summary_row else 0
    queued = int(summary_row[2] or 0) if summary_row else 0
    pub_amount = int(summary_row[3] or 0) if summary_row else 0
    pc_online, tt_tel = _bridge_info(db)

    return {
        "account_handle": cfg[0] if cfg else "@alpacachino_store",
        "client_key_masked": _mask(cfg[1]) if cfg else None,
        "client_secret_masked": _mask(cfg[2]) if cfg else None,
        "has_client_creds": bool(cfg and cfg[1] and cfg[2]),
        "oauth_connected": bool(cfg and cfg[13] and cfg[3]),
        "open_id": cfg[4] if cfg else None,
        "display_name": cfg[5] if cfg else None,
        "stats": {
            "follower_count": int(cfg[6] or 0) if cfg else 0,
            "likes_count": int(cfg[7] or 0) if cfg else 0,
            "video_count": int(cfg[8] or 0) if cfg else 0,
        },
        "default_hashtags": cfg[9] if cfg else DEFAULT_HASHTAGS,
        "default_privacy": cfg[10] if cfg else "PUBLIC_TO_EVERYONE",
        "post_mode": cfg[11] if cfg else "photo",
        "auto_sync_sold": bool(cfg[12]) if cfg else True,
        "updated_at": cfg[14].isoformat() if (cfg and cfg[14]) else None,
        "redirect_uri": TIKTOK_REDIRECT_URI,
        "pc_online": pc_online,
        "catalog_summary": {
            "total_active": total_active,
            "published": published,
            "queued": queued,
            "missing": max(0, total_active - published),
            "published_amount": pub_amount,
        },
        "bot_telemetry": tt_tel,
    }


@router.put("/config")
def tiktok_update_config(
    body: TikTokConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_tiktok_tables(db)
    sets = ["updated_at = now()"]
    params: dict = {}

    if body.account_handle is not None:
        h = body.account_handle.strip()
        if h and not h.startswith("@"):
            h = "@" + h
        sets.append("account_handle = :h")
        params["h"] = h or "@alpacachino_store"
    if body.client_key is not None and body.client_key.strip():
        sets.append("client_key = :ck")
        params["ck"] = body.client_key.strip()
    if body.client_secret is not None and body.client_secret.strip():
        sets.append("client_secret = :cs")
        params["cs"] = body.client_secret.strip()
    if body.default_hashtags is not None:
        sets.append("default_hashtags = :ht")
        params["ht"] = body.default_hashtags.strip() or DEFAULT_HASHTAGS
    if body.default_privacy is not None:
        if body.default_privacy not in ("PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"):
            raise HTTPException(422, "Privacidad inválida.")
        sets.append("default_privacy = :dp")
        params["dp"] = body.default_privacy
    if body.post_mode is not None:
        if body.post_mode not in ("photo", "video"):
            raise HTTPException(422, "Modo inválido (photo o video).")
        sets.append("post_mode = :pm")
        params["pm"] = body.post_mode
    if body.auto_sync_sold is not None:
        sets.append("auto_sync_sold = :ass")
        params["ass"] = bool(body.auto_sync_sold)

    db.execute(
        text(f"UPDATE tiktok_integration_config SET {', '.join(sets)} WHERE id = 1"),
        params,
    )
    db.commit()
    return {"ok": True}


@router.get("/oauth-start")
def tiktok_oauth_start(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_tiktok_tables(db)
    row = db.execute(
        text("SELECT client_key FROM tiktok_integration_config WHERE id = 1")
    ).first()
    client_key = (row[0] or "").strip() if row else ""
    if not client_key:
        raise HTTPException(
            422,
            "Primero guarda tu Client Key y Client Secret de TikTok for Developers.",
        )
    state = secrets.token_urlsafe(24)
    db.execute(
        text("UPDATE tiktok_integration_config SET oauth_state = :st, updated_at = now() WHERE id = 1"),
        {"st": state},
    )
    db.commit()
    params = {
        "client_key": client_key,
        "response_type": "code",
        "scope": "user.info.basic,user.info.stats,video.upload,video.publish",
        "redirect_uri": TIKTOK_REDIRECT_URI,
        "state": state,
    }
    return {"ok": True, "auth_url": f"{TIKTOK_AUTH_URL}?{urlencode(params)}", "state": state}


@router.get("/callback")
def tiktok_oauth_callback(
    code: str | None = Query(None),
    state: str | None = Query(None),
    error: str | None = Query(None),
    db: Session = Depends(get_db),
):
    ensure_tiktok_tables(db)
    if error or not code:
        return RedirectResponse(f"{FRONTEND_ADMIN_URL}?tiktok_oauth=error")
    row = db.execute(
        text("SELECT client_key, client_secret, oauth_state FROM tiktok_integration_config WHERE id = 1")
    ).first()
    if not row or not row[0] or not row[1] or not state or row[2] != state:
        return RedirectResponse(f"{FRONTEND_ADMIN_URL}?tiktok_oauth=invalid_state")

    client_key, client_secret = row[0], row[1]
    try:
        with httpx.Client(timeout=20) as c:
            tr = c.post(
                TIKTOK_TOKEN_URL,
                data={
                    "client_key": client_key,
                    "client_secret": client_secret,
                    "code": code,
                    "grant_type": "authorization_code",
                    "redirect_uri": TIKTOK_REDIRECT_URI,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
        tdata = tr.json()
        access_token = tdata.get("access_token")
        if not access_token:
            return RedirectResponse(f"{FRONTEND_ADMIN_URL}?tiktok_oauth=token_error")

        refresh_token = tdata.get("refresh_token")
        open_id = tdata.get("open_id")
        expires_in = int(tdata.get("expires_in") or 86400)
        expires_at = datetime.fromtimestamp(datetime.now(timezone.utc).timestamp() + expires_in, tz=timezone.utc)

        display_name = None
        followers = likes = videos = 0
        try:
            with httpx.Client(timeout=15) as c:
                ur = c.get(
                    TIKTOK_USER_INFO_URL,
                    params={"fields": "open_id,display_name,follower_count,likes_count,video_count"},
                    headers={"Authorization": f"Bearer {access_token}"},
                )
            uinfo = (ur.json().get("data") or {}).get("user") or {}
            display_name = uinfo.get("display_name")
            followers = int(uinfo.get("follower_count") or 0)
            likes = int(uinfo.get("likes_count") or 0)
            videos = int(uinfo.get("video_count") or 0)
        except Exception:
            pass

        db.execute(
            text(
                "UPDATE tiktok_integration_config SET "
                "  access_token = :at, refresh_token = :rt, token_expires_at = :exp, "
                "  open_id = :oid, display_name = COALESCE(:dn, display_name), "
                "  follower_count = :fc, likes_count = :lc, video_count = :vc, "
                "  oauth_state = NULL, is_connected = true, updated_at = now() "
                "WHERE id = 1"
            ),
            {
                "at": access_token,
                "rt": refresh_token,
                "exp": expires_at,
                "oid": open_id,
                "dn": display_name,
                "fc": followers,
                "lc": likes,
                "vc": videos,
            },
        )
        db.commit()
        return RedirectResponse(f"{FRONTEND_ADMIN_URL}?tiktok_oauth=ok")
    except Exception:
        return RedirectResponse(f"{FRONTEND_ADMIN_URL}?tiktok_oauth=error")


@router.post("/test")
def tiktok_test(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_tiktok_tables(db)
    row = db.execute(
        text("SELECT access_token, account_handle, is_connected FROM tiktok_integration_config WHERE id = 1")
    ).first()
    pc_online, _ = _bridge_info(db)

    if row and row[2] and row[0]:
        try:
            with httpx.Client(timeout=15) as c:
                ur = c.get(
                    TIKTOK_USER_INFO_URL,
                    params={"fields": "open_id,display_name,follower_count,likes_count,video_count"},
                    headers={"Authorization": f"Bearer {row[0]}"},
                )
            data = ur.json()
            uinfo = (data.get("data") or {}).get("user") or {}
            if uinfo:
                db.execute(
                    text(
                        "UPDATE tiktok_integration_config SET "
                        "  display_name = :dn, follower_count = :fc, likes_count = :lc, video_count = :vc, updated_at = now() "
                        "WHERE id = 1"
                    ),
                    {
                        "dn": uinfo.get("display_name"),
                        "fc": int(uinfo.get("follower_count") or 0),
                        "lc": int(uinfo.get("likes_count") or 0),
                        "vc": int(uinfo.get("video_count") or 0),
                    },
                )
                db.commit()
                return {
                    "ok": True,
                    "mode": "oauth",
                    "pc_online": pc_online,
                    "detail": uinfo,
                }
        except Exception as exc:
            return {"ok": False, "mode": "oauth", "pc_online": pc_online, "error": str(exc)}

    return {
        "ok": pc_online,
        "mode": "local_bot",
        "pc_online": pc_online,
        "message": (
            f"Puente PC listo para cargar masivamente en TikTok ({row[1] if row else '@alpacachino_store'}). "
            "Inicia el bot desde Monitoreo -> TikTok o Automatizacion\\Iniciar_Bot_TikTok.bat."
            if pc_online
            else "OAuth no conectado y el puente del PC está apagado. Enciende Panel_Control_Marketplace.bat."
        ),
    }


@router.delete("/disconnect")
def tiktok_disconnect(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_tiktok_tables(db)
    db.execute(
        text(
            "UPDATE tiktok_integration_config SET "
            "  access_token = NULL, refresh_token = NULL, token_expires_at = NULL, "
            "  open_id = NULL, oauth_state = NULL, is_connected = false, updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True}


@router.get("/catalog")
def tiktok_catalog(
    status: str = Query("all", pattern="^(all|published|queued|missing)$"),
    q: str = Query(""),
    limit: int = Query(60, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_tiktok_tables(db)
    conds = ["p.is_active = true", "p.cover_url IS NOT NULL"]
    params: dict = {"lim": limit}
    if status == "published":
        conds.append("c.status = 'published'")
    elif status == "queued":
        conds.append("c.status = 'queued'")
    elif status == "missing":
        conds.append("(c.status IS NULL OR c.status NOT IN ('published', 'queued'))")
    if q.strip():
        conds.append("(p.title ILIKE :q OR p.sku ILIKE :q OR COALESCE(p.publisher, '') ILIKE :q)")
        params["q"] = f"%{q.strip()}%"

    rows = db.execute(
        text(
            "SELECT p.sku, p.title, p.price, p.publisher, p.cover_url, "
            "       COALESCE(c.status, 'missing') AS tt_status, c.url AS tt_url, c.note AS tt_note "
            "FROM products p "
            "LEFT JOIN product_channel_posts c ON c.sku = p.sku AND c.channel = 'tiktok' "
            f"WHERE {' AND '.join(conds)} "
            "ORDER BY p.sku ASC LIMIT :lim"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "sku": r[0],
                "title": r[1],
                "price": int(r[2] or 0),
                "publisher": r[3],
                "cover_url": r[4],
                "tt_status": r[5],
                "tt_url": r[6],
                "tt_note": r[7],
            }
            for r in rows
        ]
    }


@router.post("/enqueue")
def tiktok_enqueue(
    body: TikTokEnqueueBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_tiktok_tables(db)
    skus = [s.strip() for s in body.skus if s.strip()]
    if not skus:
        raise HTTPException(422, "Debes seleccionar al menos un SKU.")

    for sku in skus:
        db.execute(
            text(
                "INSERT INTO product_channel_posts (sku, channel, status, note, published_at, updated_at) "
                "VALUES (:sku, 'tiktok', 'queued', 'En cola para carga masiva TikTok', now(), now()) "
                "ON CONFLICT (sku, channel) DO UPDATE SET status = 'queued', note = EXCLUDED.note, updated_at = now()"
            ),
            {"sku": sku},
        )
    pc_online = _enqueue_bridge_command(
        db, "TT_ENQUEUE", {"skus": skus, "auto_start": bool(body.auto_start)}
    )
    db.commit()
    return {"ok": True, "queued": len(skus), "pc_online": pc_online}


@router.post("/enqueue-missing")
def tiktok_enqueue_missing(
    body: TikTokEnqueueMissingBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_tiktok_tables(db)
    rows = db.execute(
        text(
            "SELECT p.sku FROM products p "
            "WHERE p.is_active = true AND p.cover_url IS NOT NULL "
            "  AND NOT EXISTS ("
            "      SELECT 1 FROM product_channel_posts c "
            "      WHERE c.sku = p.sku AND c.channel = 'tiktok' AND c.status IN ('published', 'queued')"
            "  ) "
            "ORDER BY p.sku ASC LIMIT :lim"
        ),
        {"lim": body.limit},
    ).all()
    skus = [r[0] for r in rows]
    if not skus:
        return {"ok": True, "queued": 0, "pc_online": _bridge_info(db)[0], "message": "No hay productos faltantes."}

    for sku in skus:
        db.execute(
            text(
                "INSERT INTO product_channel_posts (sku, channel, status, note, published_at, updated_at) "
                "VALUES (:sku, 'tiktok', 'queued', 'En cola masiva TikTok', now(), now()) "
                "ON CONFLICT (sku, channel) DO UPDATE SET status = 'queued', note = EXCLUDED.note, updated_at = now()"
            ),
            {"sku": sku},
        )
    pc_online = _enqueue_bridge_command(
        db, "TT_ENQUEUE", {"skus": skus, "auto_start": bool(body.auto_start)}
    )
    db.commit()
    return {"ok": True, "queued": len(skus), "pc_online": pc_online}


@router.post("/command")
def tiktok_command(
    body: TikTokCommandBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    allowed = {
        "TT_START",
        "TT_STOP",
        "TT_PAUSE",
        "TT_RESUME",
        "TT_SKIP_WAIT",
        "TT_CAPTURE_FRAME",
        "TT_UPDATE_CONFIG",
    }
    ctype = body.type.strip().upper()
    if ctype not in allowed:
        raise HTTPException(422, f"Comando TikTok inválido: {ctype}")
    pc_online = _enqueue_bridge_command(db, ctype, body.payload)
    db.commit()
    return {"ok": True, "command": ctype, "pc_online": pc_online}
