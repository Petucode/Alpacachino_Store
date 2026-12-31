"""
Bandeja Omnicanal unificada:
  - Chat Web en vivo (público para visitantes + respuesta admin)
  - Facebook Messenger & Marketplace Inbox (vía bot Selenium local del PC)
  - Instagram Direct (@alpacachino_store) (vía bot Selenium local del PC)
  - Comentarios en publicaciones (Instagram y Página FB) con respuesta y edición
  - Notificaciones unificadas por publicación y canal
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/inbox", tags=["omnichannel-inbox"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS omnichannel_conversations (
        id serial PRIMARY KEY,
        channel text NOT NULL,
        external_id text NOT NULL,
        customer_name text NOT NULL DEFAULT 'Cliente',
        customer_handle text,
        customer_email text,
        product_sku text,
        product_title text,
        thread_url text,
        last_message text,
        last_message_at timestamptz NOT NULL DEFAULT now(),
        unread_count integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'open',
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (channel, external_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS omnichannel_messages (
        id serial PRIMARY KEY,
        conversation_id integer NOT NULL REFERENCES omnichannel_conversations(id) ON DELETE CASCADE,
        direction text NOT NULL,
        sender_name text NOT NULL DEFAULT 'Cliente',
        body text NOT NULL,
        external_msg_id text,
        delivery_status text NOT NULL DEFAULT 'sent',
        error_note text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX IF NOT EXISTS ix_omni_msg_conv ON omnichannel_messages(conversation_id, created_at)",
    """
    CREATE TABLE IF NOT EXISTS omnichannel_comments (
        id serial PRIMARY KEY,
        channel text NOT NULL,
        external_id text NOT NULL,
        post_url text,
        product_sku text,
        product_title text,
        author_name text NOT NULL DEFAULT 'Usuario',
        author_handle text,
        body text NOT NULL,
        reply_text text,
        reply_status text NOT NULL DEFAULT 'none',
        is_own_comment boolean NOT NULL DEFAULT false,
        edit_status text NOT NULL DEFAULT 'none',
        is_read boolean NOT NULL DEFAULT false,
        commented_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (channel, external_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS omnichannel_notifications (
        id serial PRIMARY KEY,
        channel text NOT NULL,
        kind text NOT NULL,
        title text NOT NULL,
        body text,
        product_sku text,
        link_url text,
        ref_id integer,
        is_read boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE omnichannel_conversations ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE omnichannel_messages ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE omnichannel_comments ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE omnichannel_notifications ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_inbox_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _is_pc_online(db: Session) -> bool:
    row = db.execute(text("SELECT heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")).first()
    if not row or not row[0]:
        return False
    hb = row[0] if row[0].tzinfo else row[0].replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - hb).total_seconds() < 25.0


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class WebChatStartBody(BaseModel):
    session_id: str | None = Field(default=None, max_length=120)
    customer_name: str | None = Field(default=None, max_length=100)
    customer_email: str | None = Field(default=None, max_length=150)
    product_sku: str | None = Field(default=None, max_length=80)
    product_title: str | None = Field(default=None, max_length=200)


class WebChatMessageBody(BaseModel):
    body: str = Field(..., min_length=1, max_length=2000)
    sender_name: str | None = Field(default=None, max_length=100)
    product_sku: str | None = Field(default=None, max_length=80)
    product_title: str | None = Field(default=None, max_length=200)


class AdminReplyBody(BaseModel):
    body: str = Field(..., min_length=1, max_length=2000)


class AdminCommentEditBody(BaseModel):
    body: str | None = Field(default=None, max_length=2000)
    reply_text: str | None = Field(default=None, max_length=2000)


class AdminSyncBody(BaseModel):
    scope: str = Field(default="all", pattern="^(all|messenger|instagram_dm|comments)$")


# ── Endpoints Públicos: Chat Web ──────────────────────────────────────────────


@router.post("/web-chat/start")
def web_chat_start(payload: WebChatStartBody = Body(...), db: Session = Depends(get_db)):
    ensure_inbox_tables(db)
    sid = (payload.session_id or "").strip() or f"web-{uuid.uuid4().hex[:16]}"
    name = (payload.customer_name or "").strip() or "Visitante Web"
    email = (payload.customer_email or "").strip() or None
    sku = (payload.product_sku or "").strip() or None
    ptitle = (payload.product_title or "").strip() or None

    row = db.execute(
        text(
            """
            INSERT INTO omnichannel_conversations (
                channel, external_id, customer_name, customer_email,
                product_sku, product_title, last_message_at, updated_at
            )
            VALUES ('web_chat', :sid, :name, :email, :sku, :ptitle, now(), now())
            ON CONFLICT (channel, external_id) DO UPDATE SET
                customer_name = COALESCE(NULLIF(:name, 'Visitante Web'), omnichannel_conversations.customer_name),
                customer_email = COALESCE(:email, omnichannel_conversations.customer_email),
                product_sku = COALESCE(:sku, omnichannel_conversations.product_sku),
                product_title = COALESCE(:ptitle, omnichannel_conversations.product_title),
                updated_at = now()
            RETURNING id, external_id, customer_name, customer_email, product_sku, product_title
            """
        ),
        {"sid": sid, "name": name, "email": email, "sku": sku, "ptitle": ptitle},
    ).first()
    db.commit()
    return {
        "ok": True,
        "conversation_id": row[0],
        "session_id": row[1],
        "customer_name": row[2],
        "customer_email": row[3],
        "product_sku": row[4],
        "product_title": row[5],
    }


@router.get("/web-chat/{session_id}/messages")
def web_chat_messages(session_id: str, db: Session = Depends(get_db)):
    ensure_inbox_tables(db)
    conv = db.execute(
        text("SELECT id, customer_name FROM omnichannel_conversations WHERE channel = 'web_chat' AND external_id = :sid"),
        {"sid": session_id.strip()},
    ).first()
    if not conv:
        return {"ok": True, "messages": []}
    rows = db.execute(
        text(
            "SELECT id, direction, sender_name, body, delivery_status, created_at "
            "FROM omnichannel_messages WHERE conversation_id = :cid ORDER BY created_at ASC, id ASC"
        ),
        {"cid": conv[0]},
    ).all()
    return {
        "ok": True,
        "messages": [
            {
                "id": r[0],
                "direction": r[1],
                "sender_name": r[2],
                "body": r[3],
                "delivery_status": r[4],
                "created_at": r[5].isoformat() if r[5] else None,
            }
            for r in rows
        ],
    }


@router.post("/web-chat/{session_id}/messages")
def web_chat_send_message(
    session_id: str,
    payload: WebChatMessageBody = Body(...),
    db: Session = Depends(get_db),
):
    ensure_inbox_tables(db)
    sid = session_id.strip()
    body_txt = payload.body.strip()
    if not body_txt:
        raise HTTPException(422, "El mensaje no puede estar vacío.")
    sender = (payload.sender_name or "").strip() or "Visitante Web"

    conv = db.execute(
        text(
            """
            INSERT INTO omnichannel_conversations (
                channel, external_id, customer_name, product_sku, product_title,
                last_message, last_message_at, unread_count, updated_at
            )
            VALUES ('web_chat', :sid, :name, :sku, :ptitle, :msg, now(), 1, now())
            ON CONFLICT (channel, external_id) DO UPDATE SET
                customer_name = COALESCE(NULLIF(:name, 'Visitante Web'), omnichannel_conversations.customer_name),
                product_sku = COALESCE(:sku, omnichannel_conversations.product_sku),
                product_title = COALESCE(:ptitle, omnichannel_conversations.product_title),
                last_message = :msg,
                last_message_at = now(),
                unread_count = omnichannel_conversations.unread_count + 1,
                updated_at = now()
            RETURNING id, customer_name, product_sku, product_title
            """
        ),
        {
            "sid": sid,
            "name": sender,
            "sku": (payload.product_sku or "").strip() or None,
            "ptitle": (payload.product_title or "").strip() or None,
            "msg": body_txt[:400],
        },
    ).first()

    msg_row = db.execute(
        text(
            """
            INSERT INTO omnichannel_messages (conversation_id, direction, sender_name, body, delivery_status)
            VALUES (:cid, 'inbound', :sender, :body, 'sent')
            RETURNING id, created_at
            """
        ),
        {"cid": conv[0], "sender": conv[1], "body": body_txt},
    ).first()

    notif_title = f"Nuevo mensaje web de {conv[1]}"
    if conv[3]:
        notif_title += f" ({conv[3][:40]})"
    db.execute(
        text(
            """
            INSERT INTO omnichannel_notifications (channel, kind, title, body, product_sku, ref_id)
            VALUES ('web_chat', 'message', :title, :body, :sku, :ref)
            """
        ),
        {"title": notif_title, "body": body_txt[:220], "sku": conv[2], "ref": conv[0]},
    )
    db.commit()

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event(
            "inbox.message_received",
            {
                "channel": "web_chat",
                "conversation_id": conv[0],
                "customer_name": conv[1],
                "product_sku": conv[2],
                "product_title": conv[3],
                "message": body_txt,
            },
        )
    except Exception:
        pass

    return {
        "ok": True,
        "id": msg_row[0],
        "direction": "inbound",
        "sender_name": conv[1],
        "body": body_txt,
        "delivery_status": "sent",
        "created_at": msg_row[1].isoformat() if msg_row[1] else None,
    }


# ── Endpoints Admin ───────────────────────────────────────────────────────────


@router.get("/admin/summary")
def admin_inbox_summary(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_inbox_tables(db)
    conv_unread = db.execute(
        text(
            "SELECT channel, COALESCE(SUM(unread_count), 0) "
            "FROM omnichannel_conversations GROUP BY channel"
        )
    ).all()
    by_channel = {"web_chat": 0, "messenger": 0, "instagram_dm": 0}
    for ch, cnt in conv_unread:
        if ch in by_channel:
            by_channel[ch] = int(cnt or 0)
        else:
            by_channel[ch] = int(cnt or 0)

    unread_comments = db.execute(
        text("SELECT count(*) FROM omnichannel_comments WHERE is_read = false")
    ).scalar() or 0
    unread_notifs = db.execute(
        text("SELECT count(*) FROM omnichannel_notifications WHERE is_read = false")
    ).scalar() or 0
    total_convs = db.execute(
        text("SELECT count(*) FROM omnichannel_conversations")
    ).scalar() or 0
    total_comments = db.execute(
        text("SELECT count(*) FROM omnichannel_comments")
    ).scalar() or 0

    total_unread_messages = sum(by_channel.values())
    return {
        "unread_by_channel": by_channel,
        "unread_messages": total_unread_messages,
        "unread_comments": int(unread_comments),
        "unread_notifications": int(unread_notifs),
        "total_badge": total_unread_messages + int(unread_comments),
        "total_conversations": int(total_convs),
        "total_comments": int(total_comments),
        "pc_online": _is_pc_online(db),
    }


@router.get("/admin/conversations")
def admin_list_conversations(
    channel: str | None = Query(None),
    q: str | None = Query(None, max_length=100),
    only_unread: bool = Query(False),
    limit: int = Query(60, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_inbox_tables(db)
    wheres = ["1=1"]
    params: dict = {"lim": limit}
    if channel and channel != "all":
        wheres.append("channel = :ch")
        params["ch"] = channel
    if only_unread:
        wheres.append("unread_count > 0")
    if q and q.strip():
        wheres.append(
            "(customer_name ILIKE :q OR COALESCE(customer_handle,'') ILIKE :q "
            "OR COALESCE(last_message,'') ILIKE :q OR COALESCE(product_title,'') ILIKE :q)"
        )
        params["q"] = f"%{q.strip()}%"

    sql = (
        "SELECT id, channel, external_id, customer_name, customer_handle, customer_email, "
        "product_sku, product_title, thread_url, last_message, last_message_at, unread_count, status "
        f"FROM omnichannel_conversations WHERE {' AND '.join(wheres)} "
        "ORDER BY last_message_at DESC, id DESC LIMIT :lim"
    )
    rows = db.execute(text(sql), params).all()
    return {
        "items": [
            {
                "id": r[0],
                "channel": r[1],
                "external_id": r[2],
                "customer_name": r[3],
                "customer_handle": r[4],
                "customer_email": r[5],
                "product_sku": r[6],
                "product_title": r[7],
                "thread_url": r[8],
                "last_message": r[9],
                "last_message_at": r[10].isoformat() if r[10] else None,
                "unread_count": int(r[11] or 0),
                "status": r[12],
            }
            for r in rows
        ]
    }


@router.get("/admin/conversations/{conv_id}/messages")
def admin_conversation_messages(
    conv_id: int,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_inbox_tables(db)
    conv = db.execute(
        text(
            "SELECT id, channel, external_id, customer_name, customer_handle, customer_email, "
            "product_sku, product_title, thread_url FROM omnichannel_conversations WHERE id = :cid"
        ),
        {"cid": conv_id},
    ).first()
    if not conv:
        raise HTTPException(404, "Conversación no encontrada")

    db.execute(text("UPDATE omnichannel_conversations SET unread_count = 0 WHERE id = :cid"), {"cid": conv_id})
    db.execute(
        text("UPDATE omnichannel_notifications SET is_read = true WHERE kind = 'message' AND ref_id = :cid"),
        {"cid": conv_id},
    )
    db.commit()

    rows = db.execute(
        text(
            "SELECT id, direction, sender_name, body, delivery_status, error_note, created_at "
            "FROM omnichannel_messages WHERE conversation_id = :cid ORDER BY created_at ASC, id ASC"
        ),
        {"cid": conv_id},
    ).all()
    return {
        "conversation": {
            "id": conv[0],
            "channel": conv[1],
            "external_id": conv[2],
            "customer_name": conv[3],
            "customer_handle": conv[4],
            "customer_email": conv[5],
            "product_sku": conv[6],
            "product_title": conv[7],
            "thread_url": conv[8],
        },
        "messages": [
            {
                "id": r[0],
                "direction": r[1],
                "sender_name": r[2],
                "body": r[3],
                "delivery_status": r[4],
                "error_note": r[5],
                "created_at": r[6].isoformat() if r[6] else None,
            }
            for r in rows
        ],
    }


@router.post("/admin/conversations/{conv_id}/reply")
def admin_reply_conversation(
    conv_id: int,
    payload: AdminReplyBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_inbox_tables(db)
    body_txt = payload.body.strip()
    if not body_txt:
        raise HTTPException(422, "La respuesta no puede estar vacía.")

    conv = db.execute(
        text(
            "SELECT id, channel, external_id, customer_name, thread_url "
            "FROM omnichannel_conversations WHERE id = :cid"
        ),
        {"cid": conv_id},
    ).first()
    if not conv:
        raise HTTPException(404, "Conversación no encontrada")

    ch = conv[1]
    delivery = "sent" if ch == "web_chat" else "queued"
    msg_row = db.execute(
        text(
            """
            INSERT INTO omnichannel_messages (conversation_id, direction, sender_name, body, delivery_status)
            VALUES (:cid, 'outbound', 'AlpacachinoStore', :body, :dst)
            RETURNING id, created_at
            """
        ),
        {"cid": conv_id, "body": body_txt, "dst": delivery},
    ).first()
    db.execute(
        text(
            "UPDATE omnichannel_conversations SET last_message = :msg, last_message_at = now(), "
            "unread_count = 0, updated_at = now() WHERE id = :cid"
        ),
        {"msg": body_txt[:400], "cid": conv_id},
    )

    pc_online = True
    if ch == "messenger":
        pc_online = _enqueue_bridge_command(
            db,
            "INBOX_REPLY_MESSENGER",
            {
                "message_id": msg_row[0],
                "conversation_id": conv_id,
                "external_id": conv[2],
                "customer_name": conv[3],
                "thread_url": conv[4],
                "body": body_txt,
            },
        )
    elif ch == "instagram_dm":
        pc_online = _enqueue_bridge_command(
            db,
            "INBOX_REPLY_IG_DM",
            {
                "message_id": msg_row[0],
                "conversation_id": conv_id,
                "external_id": conv[2],
                "customer_name": conv[3],
                "thread_url": conv[4],
                "body": body_txt,
            },
        )

    db.commit()

    return {
        "ok": True,
        "id": msg_row[0],
        "delivery_status": delivery,
        "pc_online": pc_online,
        "created_at": msg_row[1].isoformat() if msg_row[1] else None,
    }


@router.get("/admin/comments")
def admin_list_comments(
    channel: str | None = Query(None),
    only_unread: bool = Query(False),
    q: str | None = Query(None, max_length=100),
    limit: int = Query(80, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_inbox_tables(db)
    wheres = ["1=1"]
    params: dict = {"lim": limit}
    if channel and channel != "all":
        wheres.append("channel = :ch")
        params["ch"] = channel
    if only_unread:
        wheres.append("is_read = false")
    if q and q.strip():
        wheres.append(
            "(author_name ILIKE :q OR body ILIKE :q OR COALESCE(product_title,'') ILIKE :q OR COALESCE(reply_text,'') ILIKE :q)"
        )
        params["q"] = f"%{q.strip()}%"

    rows = db.execute(
        text(
            "SELECT id, channel, external_id, post_url, product_sku, product_title, "
            "author_name, author_handle, body, reply_text, reply_status, is_own_comment, "
            "edit_status, is_read, commented_at "
            f"FROM omnichannel_comments WHERE {' AND '.join(wheres)} "
            "ORDER BY commented_at DESC, id DESC LIMIT :lim"
        ),
        params,
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "channel": r[1],
                "external_id": r[2],
                "post_url": r[3],
                "product_sku": r[4],
                "product_title": r[5],
                "author_name": r[6],
                "author_handle": r[7],
                "body": r[8],
                "reply_text": r[9],
                "reply_status": r[10],
                "is_own_comment": bool(r[11]),
                "edit_status": r[12],
                "is_read": bool(r[13]),
                "commented_at": r[14].isoformat() if r[14] else None,
            }
            for r in rows
        ]
    }


@router.post("/admin/comments/{comment_id}/reply")
def admin_reply_comment(
    comment_id: int,
    payload: AdminReplyBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_inbox_tables(db)
    reply_txt = payload.body.strip()
    row = db.execute(
        text(
            "SELECT id, channel, post_url, author_name, author_handle, body "
            "FROM omnichannel_comments WHERE id = :id"
        ),
        {"id": comment_id},
    ).first()
    if not row:
        raise HTTPException(404, "Comentario no encontrado")

    db.execute(
        text(
            "UPDATE omnichannel_comments SET reply_text = :r, reply_status = 'queued', "
            "is_read = true, updated_at = now() WHERE id = :id"
        ),
        {"r": reply_txt, "id": comment_id},
    )
    db.execute(
        text("UPDATE omnichannel_notifications SET is_read = true WHERE kind = 'comment' AND ref_id = :id"),
        {"id": comment_id},
    )
    pc_online = _enqueue_bridge_command(
        db,
        "INBOX_REPLY_COMMENT",
        {
            "comment_id": comment_id,
            "channel": row[1],
            "post_url": row[2],
            "author_name": row[3],
            "author_handle": row[4],
            "original_text": row[5],
            "reply_text": reply_txt,
        },
    )
    db.commit()
    return {"ok": True, "reply_status": "queued", "pc_online": pc_online}


@router.patch("/admin/comments/{comment_id}")
def admin_edit_comment(
    comment_id: int,
    payload: AdminCommentEditBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_inbox_tables(db)
    row = db.execute(
        text("SELECT id, channel, post_url, body, reply_text FROM omnichannel_comments WHERE id = :id"),
        {"id": comment_id},
    ).first()
    if not row:
        raise HTTPException(404, "Comentario no encontrado")

    new_text = (payload.reply_text if payload.reply_text is not None else payload.body) or ""
    new_text = new_text.strip()
    if not new_text:
        raise HTTPException(422, "El texto editado no puede estar vacío.")

    if payload.reply_text is not None:
        old_text = row[4] or ""
        db.execute(
            text(
                "UPDATE omnichannel_comments SET reply_text = :nt, edit_status = 'queued', "
                "updated_at = now() WHERE id = :id"
            ),
            {"nt": new_text, "id": comment_id},
        )
    else:
        old_text = row[3] or ""
        db.execute(
            text(
                "UPDATE omnichannel_comments SET body = :nt, edit_status = 'queued', "
                "updated_at = now() WHERE id = :id"
            ),
            {"nt": new_text, "id": comment_id},
        )

    pc_online = _enqueue_bridge_command(
        db,
        "INBOX_EDIT_COMMENT",
        {
            "comment_id": comment_id,
            "channel": row[1],
            "post_url": row[2],
            "old_text": old_text,
            "new_text": new_text,
        },
    )
    db.commit()
    return {"ok": True, "edit_status": "queued", "pc_online": pc_online}


@router.post("/admin/comments/{comment_id}/read")
def admin_mark_comment_read(comment_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_inbox_tables(db)
    db.execute(text("UPDATE omnichannel_comments SET is_read = true WHERE id = :id"), {"id": comment_id})
    db.execute(
        text("UPDATE omnichannel_notifications SET is_read = true WHERE kind = 'comment' AND ref_id = :id"),
        {"id": comment_id},
    )
    db.commit()
    return {"ok": True}


@router.get("/admin/notifications")
def admin_list_notifications(
    only_unread: bool = Query(False),
    limit: int = Query(60, ge=1, le=200),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_inbox_tables(db)
    where = "WHERE is_read = false" if only_unread else ""
    rows = db.execute(
        text(
            "SELECT id, channel, kind, title, body, product_sku, link_url, ref_id, is_read, created_at "
            f"FROM omnichannel_notifications {where} ORDER BY created_at DESC, id DESC LIMIT :lim"
        ),
        {"lim": limit},
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "channel": r[1],
                "kind": r[2],
                "title": r[3],
                "body": r[4],
                "product_sku": r[5],
                "link_url": r[6],
                "ref_id": r[7],
                "is_read": bool(r[8]),
                "created_at": r[9].isoformat() if r[9] else None,
            }
            for r in rows
        ]
    }


@router.post("/admin/notifications/read-all")
def admin_read_all_notifications(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_inbox_tables(db)
    db.execute(text("UPDATE omnichannel_notifications SET is_read = true WHERE is_read = false"))
    db.execute(text("UPDATE omnichannel_comments SET is_read = true WHERE is_read = false"))
    db.commit()
    return {"ok": True}


@router.post("/admin/sync")
def admin_trigger_inbox_sync(
    payload: AdminSyncBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    ensure_inbox_tables(db)
    scope_map = {
        "all": "INBOX_SYNC_ALL",
        "messenger": "INBOX_SYNC_MESSENGER",
        "instagram_dm": "INBOX_SYNC_IG_DM",
        "comments": "INBOX_SYNC_COMMENTS",
    }
    cmd_type = scope_map[payload.scope]
    pc_online = _enqueue_bridge_command(db, cmd_type, {"scope": payload.scope})
    db.commit()
    return {"ok": True, "queued_command": cmd_type, "pc_online": pc_online}
