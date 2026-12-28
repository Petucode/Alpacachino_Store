"""Integración de Telegram (MTProto vía puente local Node.js / GramJS).

Permite:
  - Iniciar sesión con número de teléfono + código de 5 dígitos (y 2FA opcional).
  - Ver y responder chats personales, grupos y canales en tiempo real.
  - Cargar historial de mensajes bajo demanda.
  - Administrar grupos y canales: crear, editar título/descripción, bloquear/permitir
    mensajes de miembros, participantes (agregar/promover/quitar admin/expulsar),
    enlace de invitación t.me y salir.
  - Difundir anuncios o fichas de productos a múltiples grupos/canales.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/telegram", tags=["telegram"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS telegram_bridge_state (
        id integer PRIMARY KEY CHECK (id = 1),
        status text NOT NULL DEFAULT 'disconnected',
        api_id text,
        api_hash_masked text,
        phone_number text,
        connected_name text,
        connected_username text,
        code_via_app boolean DEFAULT true,
        last_error text,
        bridge_heartbeat_at timestamptz,
        connected_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO telegram_bridge_state (id, status)
    VALUES (1, 'disconnected')
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS telegram_chats (
        chat_id text PRIMARY KEY,
        chat_type text NOT NULL DEFAULT 'user',
        is_group boolean NOT NULL DEFAULT false,
        name text NOT NULL DEFAULT '',
        username text,
        phone text,
        last_message text,
        last_message_at timestamptz,
        unread_count integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS telegram_messages (
        id serial PRIMARY KEY,
        chat_id text NOT NULL,
        external_id text,
        direction text NOT NULL,
        sender_id text,
        sender_name text NOT NULL DEFAULT '',
        body text NOT NULL DEFAULT '',
        media_url text,
        delivery_status text NOT NULL DEFAULT 'sent',
        error_note text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_tg_msg_chat ON telegram_messages(chat_id, created_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_tg_msg_ext ON telegram_messages(chat_id, external_id) WHERE external_id IS NOT NULL",
    """
    CREATE TABLE IF NOT EXISTS telegram_groups (
        chat_id text PRIMARY KEY,
        chat_type text NOT NULL DEFAULT 'group',
        title text NOT NULL DEFAULT '',
        about text,
        username text,
        participants_count integer NOT NULL DEFAULT 0,
        is_admin boolean NOT NULL DEFAULT false,
        send_blocked boolean NOT NULL DEFAULT false,
        invite_link text,
        participants_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS telegram_commands (
        id serial PRIMARY KEY,
        command_type text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'pending',
        result_text text,
        created_at timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_tg_cmd_status ON telegram_commands(status, created_at)",
    "ALTER TABLE telegram_bridge_state ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE telegram_chats ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE telegram_messages ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE telegram_groups ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE telegram_commands ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_telegram_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D+", "", raw or "")
    if len(digits) == 9 and digits.startswith("9"):
        digits = "56" + digits
    elif len(digits) == 10 and digits.startswith("09"):
        digits = "56" + digits[1:]
    if len(digits) < 10 or len(digits) > 15:
        raise HTTPException(
            status_code=422,
            detail="Número inválido. Incluye código de país (ej: +56 9 1234 5678).",
        )
    return "+" + digits


def _mask_secret(raw: str) -> str:
    s = (raw or "").strip()
    if len(s) <= 8:
        return "••••••••"
    return f"{s[:4]}••••{s[-4:]}"


def _is_bridge_online(hb: datetime | None) -> bool:
    if not hb:
        return False
    dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - dt).total_seconds() < 20.0


def _enqueue_tg_command(db: Session, command_type: str, payload: dict) -> int:
    row = db.execute(
        text(
            "INSERT INTO telegram_commands (command_type, payload, status) "
            "VALUES (:ctype, CAST(:payload AS jsonb), 'pending') RETURNING id"
        ),
        {"ctype": command_type, "payload": json.dumps(payload, ensure_ascii=False)},
    ).first()
    return int(row[0])


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class RequestCodeBody(BaseModel):
    api_id: str | int
    api_hash: str = Field(..., min_length=16, max_length=64)
    phone: str = Field(..., min_length=8, max_length=30)


class SubmitCodeBody(BaseModel):
    code: str = Field(..., min_length=4, max_length=12)


class Submit2FABody(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class SendMessageBody(BaseModel):
    target: str = Field(..., min_length=2, max_length=120)
    text: str = Field(..., min_length=1, max_length=4000)
    image_url: str | None = Field(default=None, max_length=1000)
    product_sku: str | None = Field(default=None, max_length=80)


class GroupCreateBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    about: str | None = Field(default=None, max_length=255)
    is_channel: bool = False
    members: list[str] = Field(default_factory=list)


class GroupUpdateBody(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    about: str | None = Field(default=None, max_length=255)
    send_blocked: bool | None = None


class GroupParticipantsBody(BaseModel):
    action: Literal["add", "remove", "promote", "demote"]
    members: list[str] = Field(..., min_length=1)


class GroupInviteBody(BaseModel):
    revoke: bool = False


class GroupBroadcastBody(BaseModel):
    chat_ids: list[str] = Field(..., min_length=1)
    text: str = Field(..., min_length=1, max_length=4000)
    image_url: str | None = Field(default=None, max_length=1000)
    delay_sec: int = Field(default=5, ge=3, le=30)


# ── Endpoints de estado y autenticación ───────────────────────────────────────


@router.get("/status")
def tg_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    row = db.execute(
        text(
            "SELECT status, api_id, api_hash_masked, phone_number, connected_name, "
            "       connected_username, code_via_app, last_error, bridge_heartbeat_at, "
            "       connected_at, updated_at "
            "FROM telegram_bridge_state WHERE id = 1"
        )
    ).first()
    counts_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM telegram_chats), "
            "  (SELECT count(*) FROM telegram_groups), "
            "  (SELECT COALESCE(sum(unread_count), 0) FROM telegram_chats)"
        )
    ).first()

    if not row:
        return {
            "status": "disconnected",
            "bridge_online": False,
            "api_id": None,
            "api_hash_masked": None,
            "phone_number": None,
            "connected_name": None,
            "connected_username": None,
            "code_via_app": True,
            "last_error": None,
            "bridge_heartbeat_at": None,
            "connected_at": None,
            "counts": {"total_chats": 0, "total_groups": 0, "unread_total": 0},
        }

    return {
        "status": row[0],
        "bridge_online": _is_bridge_online(row[8]),
        "api_id": row[1],
        "api_hash_masked": row[2],
        "phone_number": row[3],
        "connected_name": row[4],
        "connected_username": row[5],
        "code_via_app": bool(row[6]) if row[6] is not None else True,
        "last_error": row[7],
        "bridge_heartbeat_at": row[8].isoformat() if row[8] else None,
        "connected_at": row[9].isoformat() if row[9] else None,
        "updated_at": row[10].isoformat() if row[10] else None,
        "counts": {
            "total_chats": int(counts_row[0] or 0) if counts_row else 0,
            "total_groups": int(counts_row[1] or 0) if counts_row else 0,
            "unread_total": int(counts_row[2] or 0) if counts_row else 0,
        },
    }


@router.post("/auth/request-code")
def tg_request_code(
    payload: RequestCodeBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    api_id_str = str(payload.api_id).strip()
    if not api_id_str.isdigit():
        raise HTTPException(status_code=422, detail="El API ID debe ser numérico.")
    api_hash = payload.api_hash.strip()
    phone = _normalize_phone(payload.phone)
    masked = _mask_secret(api_hash)

    db.execute(
        text(
            "UPDATE telegram_bridge_state "
            "SET status = 'requesting_code', api_id = :api_id, api_hash_masked = :masked, "
            "    phone_number = :phone, last_error = NULL, updated_at = now() "
            "WHERE id = 1"
        ),
        {"api_id": api_id_str, "masked": masked, "phone": phone},
    )
    cmd_id = _enqueue_tg_command(
        db,
        "REQUEST_CODE",
        {"api_id": int(api_id_str), "api_hash": api_hash, "phone": phone},
    )
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM telegram_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "phone_number": phone,
        "command_id": cmd_id,
        "bridge_online": _is_bridge_online(hb),
    }


@router.post("/auth/submit-code")
def tg_submit_code(
    payload: SubmitCodeBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    code = re.sub(r"[\s\-]+", "", payload.code or "")
    if not code.isdigit():
        raise HTTPException(status_code=422, detail="Ingresa el código numérico recibido en Telegram.")
    db.execute(
        text("UPDATE telegram_bridge_state SET last_error = NULL, updated_at = now() WHERE id = 1")
    )
    cmd_id = _enqueue_tg_command(db, "SUBMIT_CODE", {"code": code})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/auth/submit-2fa")
def tg_submit_2fa(
    payload: Submit2FABody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    db.execute(
        text("UPDATE telegram_bridge_state SET last_error = NULL, updated_at = now() WHERE id = 1")
    )
    cmd_id = _enqueue_tg_command(db, "SUBMIT_2FA", {"password": payload.password})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/logout")
def tg_logout(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    cmd_id = _enqueue_tg_command(db, "LOGOUT", {})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/sync")
def tg_sync(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    cmd_id = _enqueue_tg_command(db, "SYNC_DIALOGS", {})
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM telegram_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {"ok": True, "command_id": cmd_id, "bridge_online": _is_bridge_online(hb)}


# ── Chats y mensajes ──────────────────────────────────────────────────────────


@router.get("/chats")
def tg_list_chats(
    kind: str = Query("all", pattern="^(all|individual|group)$"),
    q: str = Query(""),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    conds = ["1=1"]
    params: dict = {}
    if kind == "individual":
        conds.append("is_group = false")
    elif kind == "group":
        conds.append("is_group = true")
    q_clean = q.strip()
    if q_clean:
        conds.append(
            "(name ILIKE :q OR COALESCE(username, '') ILIKE :q OR COALESCE(phone, '') ILIKE :q OR COALESCE(last_message, '') ILIKE :q)"
        )
        params["q"] = f"%{q_clean}%"

    rows = db.execute(
        text(
            "SELECT chat_id, chat_type, is_group, name, username, phone, "
            "       last_message, last_message_at, unread_count, updated_at "
            f"FROM telegram_chats WHERE {' AND '.join(conds)} "
            "ORDER BY last_message_at DESC NULLS LAST, updated_at DESC LIMIT 150"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "chat_id": r[0],
                "chat_type": r[1],
                "is_group": bool(r[2]),
                "name": r[3] or r[4] or r[5] or r[0],
                "username": r[4],
                "phone": r[5],
                "last_message": r[6],
                "last_message_at": r[7].isoformat() if r[7] else None,
                "unread_count": int(r[8] or 0),
                "updated_at": r[9].isoformat() if r[9] else None,
            }
            for r in rows
        ]
    }


@router.get("/chats/{chat_id}/messages")
def tg_chat_messages(chat_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    cid = chat_id.strip()
    rows = db.execute(
        text(
            "SELECT id, chat_id, external_id, direction, sender_id, sender_name, "
            "       body, media_url, delivery_status, error_note, created_at "
            "FROM ("
            "  SELECT * FROM telegram_messages WHERE chat_id = :cid "
            "  ORDER BY created_at DESC, id DESC LIMIT 100"
            ") sub ORDER BY created_at ASC, id ASC"
        ),
        {"cid": cid},
    ).all()
    db.execute(
        text("UPDATE telegram_chats SET unread_count = 0 WHERE chat_id = :cid AND unread_count > 0"),
        {"cid": cid},
    )
    db.commit()
    return {
        "chat_id": cid,
        "items": [
            {
                "id": int(r[0]),
                "chat_id": r[1],
                "external_id": r[2],
                "direction": r[3],
                "sender_id": r[4],
                "sender_name": r[5],
                "body": r[6],
                "media_url": r[7],
                "delivery_status": r[8],
                "error_note": r[9],
                "created_at": r[10].isoformat() if r[10] else None,
            }
            for r in rows
        ],
    }


@router.post("/chats/{chat_id}/fetch-history")
def tg_fetch_history(chat_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    cmd_id = _enqueue_tg_command(db, "FETCH_HISTORY", {"chat_id": chat_id.strip(), "limit": 40})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/chats/send")
def tg_send_message(
    payload: SendMessageBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    target = payload.target.strip()
    msg_text = payload.text.strip()
    if not msg_text:
        raise HTTPException(status_code=422, detail="El mensaje no puede estar vacío.")
    img_url = (payload.image_url or "").strip() or None

    is_known_id = bool(re.fullmatch(r"-?\d+", target))
    msg_id = None
    if is_known_id:
        msg_row = db.execute(
            text(
                "INSERT INTO telegram_messages "
                "(chat_id, direction, sender_name, body, media_url, delivery_status) "
                "VALUES (:cid, 'outbound', 'AlpacachinoStore', :body, :media, 'queued') "
                "RETURNING id"
            ),
            {"cid": target, "body": msg_text, "media": img_url},
        ).first()
        msg_id = int(msg_row[0])
        db.execute(
            text(
                "INSERT INTO telegram_chats (chat_id, name, last_message, last_message_at, unread_count, updated_at) "
                "VALUES (:cid, :cid, :last_msg, now(), 0, now()) "
                "ON CONFLICT (chat_id) DO UPDATE SET "
                "  last_message = EXCLUDED.last_message, "
                "  last_message_at = now(), "
                "  unread_count = 0, "
                "  updated_at = now()"
            ),
            {"cid": target, "last_msg": msg_text[:220]},
        )

    cmd_id = _enqueue_tg_command(
        db,
        "SEND_MESSAGE",
        {
            "message_id": msg_id,
            "target": target,
            "text": msg_text,
            "image_url": img_url,
            "product_sku": payload.product_sku,
        },
    )
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM telegram_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "message_id": msg_id,
        "command_id": cmd_id,
        "target": target,
        "bridge_online": _is_bridge_online(hb),
    }


# ── Grupos, canales y difusión ────────────────────────────────────────────────


@router.get("/groups")
def tg_list_groups(q: str = Query(""), db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    q_clean = q.strip()
    if q_clean:
        rows = db.execute(
            text(
                "SELECT chat_id, chat_type, title, about, username, participants_count, "
                "       is_admin, send_blocked, invite_link, participants_json, updated_at "
                "FROM telegram_groups "
                "WHERE title ILIKE :q OR COALESCE(about, '') ILIKE :q OR COALESCE(username, '') ILIKE :q "
                "ORDER BY title ASC"
            ),
            {"q": f"%{q_clean}%"},
        ).all()
    else:
        rows = db.execute(
            text(
                "SELECT chat_id, chat_type, title, about, username, participants_count, "
                "       is_admin, send_blocked, invite_link, participants_json, updated_at "
                "FROM telegram_groups ORDER BY title ASC"
            )
        ).all()

    return {
        "items": [
            {
                "chat_id": r[0],
                "chat_type": r[1],
                "title": r[2],
                "about": r[3],
                "username": r[4],
                "participants_count": int(r[5] or 0),
                "is_admin": bool(r[6]),
                "send_blocked": bool(r[7]),
                "invite_link": r[8],
                "participants": r[9] if isinstance(r[9], list) else [],
                "updated_at": r[10].isoformat() if r[10] else None,
            }
            for r in rows
        ]
    }


@router.post("/groups/create")
def tg_create_group(
    payload: GroupCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    members = [m.strip() for m in payload.members if m.strip()]
    cmd_id = _enqueue_tg_command(
        db,
        "GROUP_CREATE",
        {
            "title": payload.title.strip(),
            "about": (payload.about or "").strip(),
            "is_channel": bool(payload.is_channel),
            "members": members,
        },
    )
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/groups/broadcast")
def tg_broadcast_groups(
    payload: GroupBroadcastBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    ids = [c.strip() for c in payload.chat_ids if c.strip()]
    if not ids:
        raise HTTPException(status_code=422, detail="Selecciona al menos un grupo o canal.")
    cmd_id = _enqueue_tg_command(
        db,
        "BROADCAST_GROUPS",
        {
            "chat_ids": ids,
            "text": payload.text.strip(),
            "image_url": (payload.image_url or "").strip() or None,
            "delay_sec": payload.delay_sec,
        },
    )
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM telegram_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "command_id": cmd_id,
        "groups_count": len(ids),
        "bridge_online": _is_bridge_online(hb),
    }


@router.patch("/groups/{chat_id}")
def tg_update_group(
    chat_id: str,
    payload: GroupUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    cid = chat_id.strip()
    cmds: list[int] = []
    updates: list[str] = []
    params: dict = {"cid": cid}

    if payload.title is not None:
        title = payload.title.strip()
        cmds.append(_enqueue_tg_command(db, "GROUP_UPDATE_TITLE", {"chat_id": cid, "title": title}))
        updates.append("title = :title")
        params["title"] = title

    if payload.about is not None:
        about = payload.about.strip()
        cmds.append(_enqueue_tg_command(db, "GROUP_UPDATE_ABOUT", {"chat_id": cid, "about": about}))
        updates.append("about = :about")
        params["about"] = about

    if payload.send_blocked is not None:
        cmds.append(
            _enqueue_tg_command(
                db, "GROUP_TOGGLE_SEND", {"chat_id": cid, "send_blocked": bool(payload.send_blocked)}
            )
        )
        updates.append("send_blocked = :sb")
        params["sb"] = bool(payload.send_blocked)

    if updates:
        db.execute(
            text(f"UPDATE telegram_groups SET {', '.join(updates)}, updated_at = now() WHERE chat_id = :cid"),
            params,
        )
    db.commit()
    return {"ok": True, "command_ids": cmds}


@router.post("/groups/{chat_id}/participants")
def tg_group_participants(
    chat_id: str,
    payload: GroupParticipantsBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    members = [m.strip() for m in payload.members if m.strip()]
    if not members:
        raise HTTPException(status_code=422, detail="Debes indicar al menos un usuario o teléfono.")
    cmd_id = _enqueue_tg_command(
        db,
        "GROUP_PARTICIPANTS",
        {"chat_id": chat_id.strip(), "action": payload.action, "members": members},
    )
    db.commit()
    return {"ok": True, "command_id": cmd_id, "count": len(members)}


@router.post("/groups/{chat_id}/invite")
def tg_group_invite(
    chat_id: str,
    payload: GroupInviteBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_telegram_tables(db)
    cmd_id = _enqueue_tg_command(
        db, "GROUP_GET_INVITE", {"chat_id": chat_id.strip(), "revoke": payload.revoke}
    )
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/groups/{chat_id}/leave")
def tg_group_leave(chat_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    cmd_id = _enqueue_tg_command(db, "GROUP_LEAVE", {"chat_id": chat_id.strip()})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


# ── Historial de comandos ─────────────────────────────────────────────────────


@router.get("/commands/recent")
def tg_recent_commands(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_telegram_tables(db)
    rows = db.execute(
        text(
            "SELECT id, command_type, status, result_text, created_at, processed_at "
            "FROM telegram_commands ORDER BY id DESC LIMIT 15"
        )
    ).all()
    return {
        "items": [
            {
                "id": int(r[0]),
                "command_type": r[1],
                "status": r[2],
                "result_text": r[3],
                "created_at": r[4].isoformat() if r[4] else None,
                "processed_at": r[5].isoformat() if r[5] else None,
            }
            for r in rows
        ]
    }
