"""Integración de WhatsApp (Multi-Dispositivo vía puente local Node.js / Baileys).

Permite:
  - Vincular cuenta por número de teléfono (código de 8 dígitos) o QR opcional.
  - Ver y responder chats individuales y grupales en tiempo real.
  - Administrar grupos: nombre, descripción, permisos solo-admins, participantes,
    enlace de invitación, crear grupo y salir.
  - Difundir mensajes o fichas de productos a múltiples grupos con pausa segura.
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

router = APIRouter(prefix="/admin/integrations/whatsapp", tags=["whatsapp"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS whatsapp_bridge_state (
        id integer PRIMARY KEY CHECK (id = 1),
        status text NOT NULL DEFAULT 'disconnected',
        phone_number text,
        connected_name text,
        pairing_code text,
        pairing_expires_at timestamptz,
        qr_data_url text,
        last_error text,
        bridge_heartbeat_at timestamptz,
        connected_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO whatsapp_bridge_state (id, status)
    VALUES (1, 'disconnected')
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS whatsapp_chats (
        jid text PRIMARY KEY,
        is_group boolean NOT NULL DEFAULT false,
        name text NOT NULL DEFAULT '',
        phone text,
        last_message text,
        last_message_at timestamptz,
        unread_count integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
        id serial PRIMARY KEY,
        chat_jid text NOT NULL,
        external_id text,
        direction text NOT NULL,
        sender_jid text,
        sender_name text NOT NULL DEFAULT '',
        body text NOT NULL DEFAULT '',
        media_url text,
        delivery_status text NOT NULL DEFAULT 'sent',
        error_note text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_wa_msg_chat ON whatsapp_messages(chat_jid, created_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_wa_msg_ext ON whatsapp_messages(external_id) WHERE external_id IS NOT NULL",
    """
    CREATE TABLE IF NOT EXISTS whatsapp_groups (
        jid text PRIMARY KEY,
        subject text NOT NULL DEFAULT '',
        description text,
        owner_jid text,
        participants_count integer NOT NULL DEFAULT 0,
        is_admin boolean NOT NULL DEFAULT false,
        announce_only boolean NOT NULL DEFAULT false,
        restrict_edit boolean NOT NULL DEFAULT false,
        invite_code text,
        participants_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS whatsapp_commands (
        id serial PRIMARY KEY,
        command_type text NOT NULL,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'pending',
        result_text text,
        created_at timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_wa_cmd_status ON whatsapp_commands(status, created_at)",
    "ALTER TABLE whatsapp_bridge_state ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE whatsapp_chats ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE whatsapp_groups ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE whatsapp_commands ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_whatsapp_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _normalize_phone(raw: str) -> str:
    digits = re.sub(r"\D+", "", raw or "")
    # Celular chileno escrito sin código de país (ej: 912345678)
    if len(digits) == 9 and digits.startswith("9"):
        digits = "56" + digits
    elif len(digits) == 10 and digits.startswith("09"):
        digits = "56" + digits[1:]
    if len(digits) < 10 or len(digits) > 15:
        raise HTTPException(
            status_code=422,
            detail="Número inválido. Incluye código de país (ej: +56 9 1234 5678).",
        )
    return digits


def _normalize_target_jid(raw: str) -> tuple[str, bool]:
    val = (raw or "").strip()
    if not val:
        raise HTTPException(status_code=422, detail="Debes indicar un número o chat destino.")
    if "@" in val:
        return val, val.endswith("@g.us")
    phone = _normalize_phone(val)
    return f"{phone}@s.whatsapp.net", False


def _is_bridge_online(hb: datetime | None) -> bool:
    if not hb:
        return False
    dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - dt).total_seconds() < 20.0


def _enqueue_wa_command(db: Session, command_type: str, payload: dict) -> int:
    row = db.execute(
        text(
            "INSERT INTO whatsapp_commands (command_type, payload, status) "
            "VALUES (:ctype, CAST(:payload AS jsonb), 'pending') RETURNING id"
        ),
        {"ctype": command_type, "payload": json.dumps(payload, ensure_ascii=False)},
    ).first()
    return int(row[0])


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class PairPhoneBody(BaseModel):
    phone: str = Field(..., min_length=8, max_length=30)


class SendMessageBody(BaseModel):
    jid_or_phone: str = Field(..., min_length=5, max_length=120)
    text: str = Field(..., min_length=1, max_length=4000)
    image_url: str | None = Field(default=None, max_length=1000)
    product_sku: str | None = Field(default=None, max_length=80)


class GroupCreateBody(BaseModel):
    subject: str = Field(..., min_length=1, max_length=100)
    phones: list[str] = Field(default_factory=list)
    description: str | None = Field(default=None, max_length=2000)


class GroupUpdateBody(BaseModel):
    subject: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=2000)
    announce_only: bool | None = None
    restrict_edit: bool | None = None


class GroupParticipantsBody(BaseModel):
    action: Literal["add", "remove", "promote", "demote"]
    phones: list[str] = Field(..., min_length=1)


class GroupInviteBody(BaseModel):
    revoke: bool = False


class GroupBroadcastBody(BaseModel):
    group_jids: list[str] = Field(..., min_length=1)
    text: str = Field(..., min_length=1, max_length=4000)
    image_url: str | None = Field(default=None, max_length=1000)
    delay_sec: int = Field(default=5, ge=3, le=30)


# ── Endpoints de estado y vinculación ─────────────────────────────────────────


@router.get("/status")
def wa_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    row = db.execute(
        text(
            "SELECT status, phone_number, connected_name, pairing_code, pairing_expires_at, "
            "       qr_data_url, last_error, bridge_heartbeat_at, connected_at, updated_at "
            "FROM whatsapp_bridge_state WHERE id = 1"
        )
    ).first()
    counts_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM whatsapp_chats), "
            "  (SELECT count(*) FROM whatsapp_groups), "
            "  (SELECT COALESCE(sum(unread_count), 0) FROM whatsapp_chats)"
        )
    ).first()

    if not row:
        return {
            "status": "disconnected",
            "bridge_online": False,
            "phone_number": None,
            "connected_name": None,
            "pairing_code": None,
            "pairing_expires_at": None,
            "qr_data_url": None,
            "last_error": None,
            "bridge_heartbeat_at": None,
            "connected_at": None,
            "counts": {"total_chats": 0, "total_groups": 0, "unread_total": 0},
        }

    return {
        "status": row[0],
        "bridge_online": _is_bridge_online(row[7]),
        "phone_number": row[1],
        "connected_name": row[2],
        "pairing_code": row[3],
        "pairing_expires_at": row[4].isoformat() if row[4] else None,
        "qr_data_url": row[5],
        "last_error": row[6],
        "bridge_heartbeat_at": row[7].isoformat() if row[7] else None,
        "connected_at": row[8].isoformat() if row[8] else None,
        "updated_at": row[9].isoformat() if row[9] else None,
        "counts": {
            "total_chats": int(counts_row[0] or 0) if counts_row else 0,
            "total_groups": int(counts_row[1] or 0) if counts_row else 0,
            "unread_total": int(counts_row[2] or 0) if counts_row else 0,
        },
    }


@router.post("/pair-phone")
def wa_pair_phone(
    payload: PairPhoneBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    phone = _normalize_phone(payload.phone)
    db.execute(
        text(
            "UPDATE whatsapp_bridge_state "
            "SET status = 'pairing', phone_number = :phone, pairing_code = NULL, "
            "    pairing_expires_at = NULL, qr_data_url = NULL, last_error = NULL, updated_at = now() "
            "WHERE id = 1"
        ),
        {"phone": phone},
    )
    cmd_id = _enqueue_wa_command(db, "REQUEST_PAIRING_CODE", {"phone": phone})
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "phone_number": phone,
        "command_id": cmd_id,
        "bridge_online": _is_bridge_online(hb),
    }


@router.post("/pair-qr")
def wa_pair_qr(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    db.execute(
        text(
            "UPDATE whatsapp_bridge_state "
            "SET status = 'qr', pairing_code = NULL, pairing_expires_at = NULL, "
            "    qr_data_url = NULL, last_error = NULL, updated_at = now() "
            "WHERE id = 1"
        )
    )
    cmd_id = _enqueue_wa_command(db, "START_QR", {})
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {"ok": True, "command_id": cmd_id, "bridge_online": _is_bridge_online(hb)}


@router.post("/logout")
def wa_logout(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    cmd_id = _enqueue_wa_command(db, "LOGOUT", {})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/sync-groups")
def wa_sync_groups(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    cmd_id = _enqueue_wa_command(db, "SYNC_GROUPS", {})
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {"ok": True, "command_id": cmd_id, "bridge_online": _is_bridge_online(hb)}


# ── Chats y mensajes ──────────────────────────────────────────────────────────


@router.get("/chats")
def wa_list_chats(
    kind: str = Query("all", pattern="^(all|individual|group)$"),
    q: str = Query(""),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    conds = ["1=1"]
    params: dict = {}
    if kind == "individual":
        conds.append("is_group = false")
    elif kind == "group":
        conds.append("is_group = true")
    q_clean = q.strip()
    if q_clean:
        conds.append("(name ILIKE :q OR COALESCE(phone, '') ILIKE :q OR jid ILIKE :q OR COALESCE(last_message, '') ILIKE :q)")
        params["q"] = f"%{q_clean}%"

    rows = db.execute(
        text(
            "SELECT jid, is_group, name, phone, last_message, last_message_at, unread_count, updated_at "
            f"FROM whatsapp_chats WHERE {' AND '.join(conds)} "
            "ORDER BY last_message_at DESC NULLS LAST, updated_at DESC LIMIT 150"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "jid": r[0],
                "is_group": bool(r[1]),
                "name": r[2] or (r[3] or r[0].split("@")[0]),
                "phone": r[3],
                "last_message": r[4],
                "last_message_at": r[5].isoformat() if r[5] else None,
                "unread_count": int(r[6] or 0),
                "updated_at": r[7].isoformat() if r[7] else None,
            }
            for r in rows
        ]
    }


@router.get("/chats/{jid:path}/messages")
def wa_chat_messages(jid: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    clean_jid = jid.strip()
    rows = db.execute(
        text(
            "SELECT id, chat_jid, external_id, direction, sender_jid, sender_name, "
            "       body, media_url, delivery_status, error_note, created_at "
            "FROM ("
            "  SELECT * FROM whatsapp_messages WHERE chat_jid = :jid "
            "  ORDER BY created_at DESC, id DESC LIMIT 100"
            ") sub ORDER BY created_at ASC, id ASC"
        ),
        {"jid": clean_jid},
    ).all()
    db.execute(
        text("UPDATE whatsapp_chats SET unread_count = 0 WHERE jid = :jid AND unread_count > 0"),
        {"jid": clean_jid},
    )
    db.commit()
    return {
        "jid": clean_jid,
        "items": [
            {
                "id": int(r[0]),
                "chat_jid": r[1],
                "external_id": r[2],
                "direction": r[3],
                "sender_jid": r[4],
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


@router.post("/chats/send")
def wa_send_message(
    payload: SendMessageBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    jid, is_group = _normalize_target_jid(payload.jid_or_phone)
    msg_text = payload.text.strip()
    if not msg_text:
        raise HTTPException(status_code=422, detail="El mensaje no puede estar vacío.")
    img_url = (payload.image_url or "").strip() or None
    phone = None if is_group else jid.split("@")[0]

    msg_row = db.execute(
        text(
            "INSERT INTO whatsapp_messages "
            "(chat_jid, direction, sender_name, body, media_url, delivery_status) "
            "VALUES (:jid, 'outbound', 'AlpacachinoStore', :body, :media, 'queued') "
            "RETURNING id"
        ),
        {"jid": jid, "body": msg_text, "media": img_url},
    ).first()
    msg_id = int(msg_row[0])

    db.execute(
        text(
            "INSERT INTO whatsapp_chats (jid, is_group, name, phone, last_message, last_message_at, unread_count, updated_at) "
            "VALUES (:jid, :is_g, :name, :phone, :last_msg, now(), 0, now()) "
            "ON CONFLICT (jid) DO UPDATE SET "
            "  last_message = EXCLUDED.last_message, "
            "  last_message_at = now(), "
            "  unread_count = 0, "
            "  updated_at = now()"
        ),
        {
            "jid": jid,
            "is_g": is_group,
            "name": phone or jid.split("@")[0],
            "phone": phone,
            "last_msg": msg_text[:200],
        },
    )
    cmd_id = _enqueue_wa_command(
        db,
        "SEND_MESSAGE",
        {
            "message_id": msg_id,
            "jid": jid,
            "text": msg_text,
            "image_url": img_url,
            "product_sku": payload.product_sku,
        },
    )
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "message_id": msg_id,
        "command_id": cmd_id,
        "jid": jid,
        "bridge_online": _is_bridge_online(hb),
    }


# ── Grupos y difusión ─────────────────────────────────────────────────────────


@router.get("/groups")
def wa_list_groups(q: str = Query(""), db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    q_clean = q.strip()
    if q_clean:
        rows = db.execute(
            text(
                "SELECT jid, subject, description, owner_jid, participants_count, is_admin, "
                "       announce_only, restrict_edit, invite_code, participants_json, updated_at "
                "FROM whatsapp_groups "
                "WHERE subject ILIKE :q OR COALESCE(description, '') ILIKE :q "
                "ORDER BY subject ASC"
            ),
            {"q": f"%{q_clean}%"},
        ).all()
    else:
        rows = db.execute(
            text(
                "SELECT jid, subject, description, owner_jid, participants_count, is_admin, "
                "       announce_only, restrict_edit, invite_code, participants_json, updated_at "
                "FROM whatsapp_groups ORDER BY subject ASC"
            )
        ).all()

    return {
        "items": [
            {
                "jid": r[0],
                "subject": r[1],
                "description": r[2],
                "owner_jid": r[3],
                "participants_count": int(r[4] or 0),
                "is_admin": bool(r[5]),
                "announce_only": bool(r[6]),
                "restrict_edit": bool(r[7]),
                "invite_code": r[8],
                "participants": r[9] if isinstance(r[9], list) else [],
                "updated_at": r[10].isoformat() if r[10] else None,
            }
            for r in rows
        ]
    }


@router.post("/groups/create")
def wa_create_group(
    payload: GroupCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    norm_phones = [_normalize_phone(p) for p in payload.phones if p.strip()]
    cmd_id = _enqueue_wa_command(
        db,
        "GROUP_CREATE",
        {
            "subject": payload.subject.strip(),
            "phones": norm_phones,
            "description": (payload.description or "").strip() or None,
        },
    )
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/groups/broadcast")
def wa_broadcast_groups(
    payload: GroupBroadcastBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    jids = [j.strip() for j in payload.group_jids if j.strip().endswith("@g.us")]
    if not jids:
        raise HTTPException(status_code=422, detail="Selecciona al menos un grupo válido.")
    cmd_id = _enqueue_wa_command(
        db,
        "BROADCAST_GROUPS",
        {
            "group_jids": jids,
            "text": payload.text.strip(),
            "image_url": (payload.image_url or "").strip() or None,
            "delay_sec": payload.delay_sec,
        },
    )
    hb = db.execute(text("SELECT bridge_heartbeat_at FROM whatsapp_bridge_state WHERE id = 1")).scalar()
    db.commit()
    return {
        "ok": True,
        "command_id": cmd_id,
        "groups_count": len(jids),
        "bridge_online": _is_bridge_online(hb),
    }


@router.patch("/groups/{jid:path}")
def wa_update_group(
    jid: str,
    payload: GroupUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    clean_jid = jid.strip()
    if not clean_jid.endswith("@g.us"):
        raise HTTPException(status_code=422, detail="JID de grupo inválido.")

    cmds: list[int] = []
    updates: list[str] = []
    params: dict = {"jid": clean_jid}

    if payload.subject is not None:
        subj = payload.subject.strip()
        cmds.append(_enqueue_wa_command(db, "GROUP_UPDATE_SUBJECT", {"jid": clean_jid, "subject": subj}))
        updates.append("subject = :subj")
        params["subj"] = subj

    if payload.description is not None:
        desc = payload.description.strip()
        cmds.append(_enqueue_wa_command(db, "GROUP_UPDATE_DESC", {"jid": clean_jid, "description": desc}))
        updates.append("description = :desc")
        params["desc"] = desc

    if payload.announce_only is not None:
        setting = "announcement" if payload.announce_only else "not_announcement"
        cmds.append(_enqueue_wa_command(db, "GROUP_UPDATE_SETTING", {"jid": clean_jid, "setting": setting}))
        updates.append("announce_only = :ann")
        params["ann"] = bool(payload.announce_only)

    if payload.restrict_edit is not None:
        setting = "locked" if payload.restrict_edit else "unlocked"
        cmds.append(_enqueue_wa_command(db, "GROUP_UPDATE_SETTING", {"jid": clean_jid, "setting": setting}))
        updates.append("restrict_edit = :res")
        params["res"] = bool(payload.restrict_edit)

    if updates:
        db.execute(
            text(f"UPDATE whatsapp_groups SET {', '.join(updates)}, updated_at = now() WHERE jid = :jid"),
            params,
        )
    db.commit()
    return {"ok": True, "command_ids": cmds}


@router.post("/groups/{jid:path}/participants")
def wa_group_participants(
    jid: str,
    payload: GroupParticipantsBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    clean_jid = jid.strip()
    if not clean_jid.endswith("@g.us"):
        raise HTTPException(status_code=422, detail="JID de grupo inválido.")

    target_jids: list[str] = []
    for raw in payload.phones:
        item = raw.strip()
        if not item:
            continue
        if "@" in item:
            target_jids.append(item)
        else:
            target_jids.append(f"{_normalize_phone(item)}@s.whatsapp.net")

    if not target_jids:
        raise HTTPException(status_code=422, detail="Debes indicar al menos un número o participante.")

    cmd_id = _enqueue_wa_command(
        db,
        "GROUP_PARTICIPANTS",
        {"jid": clean_jid, "action": payload.action, "participants": target_jids},
    )
    db.commit()
    return {"ok": True, "command_id": cmd_id, "count": len(target_jids)}


@router.post("/groups/{jid:path}/invite")
def wa_group_invite(
    jid: str,
    payload: GroupInviteBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whatsapp_tables(db)
    clean_jid = jid.strip()
    cmd_id = _enqueue_wa_command(db, "GROUP_GET_INVITE", {"jid": clean_jid, "revoke": payload.revoke})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


@router.post("/groups/{jid:path}/leave")
def wa_group_leave(jid: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    clean_jid = jid.strip()
    cmd_id = _enqueue_wa_command(db, "GROUP_LEAVE", {"jid": clean_jid})
    db.commit()
    return {"ok": True, "command_id": cmd_id}


# ── Historial de comandos ─────────────────────────────────────────────────────


@router.get("/commands/recent")
def wa_recent_commands(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whatsapp_tables(db)
    rows = db.execute(
        text(
            "SELECT id, command_type, status, result_text, created_at, processed_at "
            "FROM whatsapp_commands ORDER BY id DESC LIMIT 15"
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
