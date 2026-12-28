"""Integración remota de Antigravity (envío de prompts y monitoreo en vivo).

Conecta el Panel Admin web con el puente local `Imagenes/antigravity_bridge.py`,
el cual utiliza la API oficial `ConversationService` (`ANTIGRAVITY_LS_ADDRESS` +
`ANTIGRAVITY_CSRF_TOKEN` solo en memoria).

Seguridad:
  - Todos los endpoints requieren `Depends(require_admin)`.
  - El token CSRF y `DATABASE_URL` nunca se exponen ni se almacenan en Supabase.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/antigravity", tags=["antigravity"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS antigravity_bridge_state (
        id integer PRIMARY KEY CHECK (id = 1),
        heartbeat_at timestamptz,
        ls_connected boolean NOT NULL DEFAULT false,
        project_id text,
        default_model text NOT NULL DEFAULT 'flash',
        conversations_json text,
        active_transcript_conv_id text,
        active_transcript_json text,
        last_error text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO antigravity_bridge_state (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS antigravity_remote_jobs (
        id serial PRIMARY KEY,
        job_type text NOT NULL DEFAULT 'create_prompt',
        title text,
        prompt_text text,
        model text NOT NULL DEFAULT 'flash',
        tags text,
        conversation_id text,
        payload_json text,
        status text NOT NULL DEFAULT 'queued',
        run_state text,
        result_summary text,
        error_message text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE antigravity_bridge_state ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE antigravity_remote_jobs ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_antigravity_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _safe_list(raw: str | None) -> list:
    if not raw:
        return []
    try:
        v = json.loads(raw)
        return v if isinstance(v, list) else []
    except Exception:
        return []


class AntigravityPromptBody(BaseModel):
    title: Optional[str] = Field(default=None, max_length=120)
    prompt: str = Field(..., min_length=2, max_length=8000)
    model: Optional[str] = Field(default=None, pattern="^(flash_lite|flash|pro)$")
    tags: list[str] = Field(default_factory=list)


class AntigravityConfigBody(BaseModel):
    default_model: str = Field(..., pattern="^(flash_lite|flash|pro)$")


class AntigravityConvUpdateBody(BaseModel):
    title: Optional[str] = Field(default=None, max_length=140)
    archived: Optional[bool] = None
    pinned: Optional[bool] = None
    starred: Optional[bool] = None


@router.get("/status")
def antigravity_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_antigravity_tables(db)
    row = db.execute(
        text(
            "SELECT heartbeat_at, ls_connected, project_id, default_model, "
            "       conversations_json, active_transcript_conv_id, active_transcript_json, "
            "       last_error "
            "FROM antigravity_bridge_state WHERE id = 1"
        )
    ).first()

    hb = row[0] if row else None
    bridge_online = False
    if hb:
        dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
        bridge_online = (datetime.now(timezone.utc) - dt).total_seconds() < 25.0

    convs = _safe_list(row[4] if row else None)
    running_count = sum(1 for c in convs if isinstance(c, dict) and c.get("runState") == "RUN_STATE_RUNNING")

    job_rows = db.execute(
        text(
            "SELECT id, job_type, title, prompt_text, model, tags, conversation_id, "
            "       status, run_state, result_summary, error_message, created_at, updated_at "
            "FROM antigravity_remote_jobs ORDER BY id DESC LIMIT 25"
        )
    ).all()
    jobs = [
        {
            "id": r[0],
            "job_type": r[1],
            "title": r[2],
            "prompt_text": r[3],
            "model": r[4],
            "tags": [x for x in (r[5] or "").split(",") if x],
            "conversation_id": r[6],
            "status": r[7],
            "run_state": r[8],
            "result_summary": r[9],
            "error_message": r[10],
            "created_at": r[11].isoformat() if r[11] else None,
            "updated_at": r[12].isoformat() if r[12] else None,
        }
        for r in job_rows
    ]

    return {
        "bridge_online": bridge_online,
        "ls_connected": bool(row[1]) if row else False,
        "project_id": row[2] if row else None,
        "default_model": (row[3] if row else None) or "flash",
        "conversations": convs,
        "running_count": running_count,
        "active_transcript_conv_id": row[5] if row else None,
        "active_transcript": _safe_list(row[6] if row else None),
        "last_error": row[7] if row else None,
        "heartbeat_at": hb.isoformat() if hb else None,
        "jobs": jobs,
    }


@router.put("/config")
def antigravity_update_config(
    body: AntigravityConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_antigravity_tables(db)
    db.execute(
        text("UPDATE antigravity_bridge_state SET default_model = :m, updated_at = now() WHERE id = 1"),
        {"m": body.default_model},
    )
    db.commit()
    return {"ok": True, "default_model": body.default_model}


@router.post("/prompt", status_code=201)
def antigravity_send_prompt(
    body: AntigravityPromptBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_antigravity_tables(db)
    st = db.execute(
        text("SELECT heartbeat_at, ls_connected, default_model FROM antigravity_bridge_state WHERE id = 1")
    ).first()
    bridge_online = False
    if st and st[0]:
        dt = st[0] if st[0].tzinfo else st[0].replace(tzinfo=timezone.utc)
        bridge_online = (datetime.now(timezone.utc) - dt).total_seconds() < 25.0
    model = body.model or (st[2] if st and st[2] else "flash")
    tags = ",".join(t.strip() for t in body.tags if t.strip())[:200] or "remote"

    jid = db.execute(
        text(
            "INSERT INTO antigravity_remote_jobs "
            "  (job_type, title, prompt_text, model, tags, status) "
            "VALUES ('create_prompt', :ti, :pr, :mo, :tg, 'queued') RETURNING id"
        ),
        {
            "ti": (body.title or "").strip()[:120] or None,
            "pr": body.prompt.strip(),
            "mo": model,
            "tg": tags,
        },
    ).scalar()
    db.commit()
    return {
        "ok": True,
        "id": jid,
        "bridge_online": bridge_online,
        "ls_connected": bool(st[1]) if st else False,
    }


@router.post("/watch/{conversation_id}")
def antigravity_watch(
    conversation_id: str,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_antigravity_tables(db)
    db.execute(
        text("UPDATE antigravity_bridge_state SET active_transcript_conv_id = :cid, updated_at = now() WHERE id = 1"),
        {"cid": conversation_id.strip()},
    )
    db.execute(
        text(
            "INSERT INTO antigravity_remote_jobs (job_type, conversation_id, status) "
            "VALUES ('watch_conversation', :cid, 'queued')"
        ),
        {"cid": conversation_id.strip()},
    )
    db.commit()
    return {"ok": True, "conversation_id": conversation_id}


@router.post("/refresh")
def antigravity_refresh(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_antigravity_tables(db)
    db.execute(
        text("INSERT INTO antigravity_remote_jobs (job_type, status) VALUES ('refresh_list', 'queued')")
    )
    db.commit()
    return {"ok": True}


@router.patch("/conversations/{conversation_id}")
def antigravity_update_conversation(
    conversation_id: str,
    body: AntigravityConvUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_antigravity_tables(db)
    annotations = body.model_dump(exclude_unset=True)
    if not annotations:
        return {"ok": True}
    db.execute(
        text(
            "INSERT INTO antigravity_remote_jobs (job_type, conversation_id, payload_json, status) "
            "VALUES ('update_conversation', :cid, :pj, 'queued')"
        ),
        {"cid": conversation_id.strip(), "pj": json.dumps(annotations, ensure_ascii=False)},
    )
    db.commit()
    return {"ok": True}


@router.delete("/jobs/{job_id}")
def antigravity_delete_job(job_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_antigravity_tables(db)
    db.execute(text("DELETE FROM antigravity_remote_jobs WHERE id = :id"), {"id": job_id})
    db.commit()
    return {"ok": True}
