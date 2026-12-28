"""Integración visual de Supabase (salud PostgreSQL, auditoría RLS, tablas y Storage).

Seguridad:
  - Nunca expone `DATABASE_URL` ni `SUPABASE_SECRET_KEY`.
  - Valida `table_name` contra `information_schema.tables` (`public`) antes de previsualizar.
  - Enmascara automáticamente columnas sensibles (`password`, `secret`, `token`, `hash`, `key`, `credential`, `pat`).
"""

from __future__ import annotations

import io
import json
import re
import time
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.config import settings
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/supabase", tags=["supabase"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS supabase_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        project_ref text,
        project_name text NOT NULL DEFAULT 'Alpacachino Store DB',
        dashboard_url text,
        storage_bucket text,
        notes text,
        last_health_ok boolean,
        last_health_latency_ms integer,
        last_health_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO supabase_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    "ALTER TABLE supabase_integration_config ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False

_SENSITIVE_PAT = re.compile(r"(password|secret|token|hash|api_?key|credential|pat$|refresh)", re.IGNORECASE)


def ensure_supabase_config_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    _ddl_done = True


def _detect_project_ref() -> str | None:
    url = (settings.SUPABASE_URL or "").strip()
    m = re.match(r"^https?://([a-z0-9-]+)\.supabase\.co", url, flags=re.IGNORECASE)
    return m.group(1) if m else None


def _sb_headers() -> dict[str, str]:
    key = (settings.SUPABASE_SECRET_KEY or "").strip()
    if not key:
        return {}
    return {"apikey": key} if key.startswith("sb_") else {"apikey": key, "Authorization": f"Bearer {key}"}


def _classify_table(name: str) -> str:
    n = name.lower()
    if any(k in n for k in ("product", "categor", "inventor", "order", "payment", "user", "review", "forum")):
        return "Tienda"
    if any(k in n for k in ("whatsapp", "telegram", "email", "inbox", "omnichannel", "chat", "message")):
        return "Mensajería"
    if any(k in n for k in ("shipping", "bluex", "starken", "express_delivery")):
        return "Envíos"
    if any(k in n for k in ("channel", "marketplace", "bot_bridge", "tiktok", "yapo", "pulga", "amazon", "buscalibre", "permuta", "whakoom")):
        return "Omnicanal"
    return "Integraciones"


def _is_sensitive_col(col: str) -> bool:
    return bool(_SENSITIVE_PAT.search(col or ""))


def _fetch_tables_info(db: Session) -> list[dict]:
    rows = db.execute(
        text(
            "SELECT c.relname AS table_name, "
            "       c.relrowsecurity AS rls_enabled, "
            "       COALESCE(s.n_live_tup, 0) AS row_estimate, "
            "       pg_total_relation_size(c.oid) AS total_bytes, "
            "       pg_indexes_size(c.oid) AS index_bytes "
            "FROM pg_class c "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            "LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid "
            "WHERE n.nspname = 'public' AND c.relkind = 'r' "
            "ORDER BY pg_total_relation_size(c.oid) DESC, c.relname ASC"
        )
    ).all()
    return [
        {
            "table_name": r[0],
            "group": _classify_table(r[0]),
            "rls_enabled": bool(r[1]),
            "row_estimate": int(r[2] or 0),
            "total_size_kb": round(float(r[3] or 0) / 1024.0, 1),
            "index_size_kb": round(float(r[4] or 0) / 1024.0, 1),
        }
        for r in rows
    ]


class SupabaseConfigUpdateBody(BaseModel):
    project_name: Optional[str] = Field(default=None, max_length=120)
    dashboard_url: Optional[str] = Field(default=None, max_length=300)
    notes: Optional[str] = Field(default=None, max_length=600)


@router.get("/status")
def supabase_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_supabase_config_table(db)

    t0 = time.perf_counter()
    db.execute(text("SELECT 1"))
    latency_ms = int(round((time.perf_counter() - t0) * 1000))

    db_size_bytes = 0
    pg_version = ""
    active_conns = None
    try:
        db_size_bytes = int(db.execute(text("SELECT pg_database_size(current_database())")).scalar() or 0)
    except Exception:
        pass
    try:
        pg_version = str(db.execute(text("SELECT split_part(version(), ' ', 2)")).scalar() or "")
    except Exception:
        pass
    try:
        active_conns = int(db.execute(text("SELECT count(*) FROM pg_stat_activity")).scalar() or 0)
    except Exception:
        pass

    tables = _fetch_tables_info(db)
    total_tables = len(tables)
    rls_on = sum(1 for t in tables if t["rls_enabled"])
    rls_off = total_tables - rls_on
    total_rows = sum(t["row_estimate"] for t in tables)

    cfg = db.execute(
        text(
            "SELECT project_ref, project_name, dashboard_url, storage_bucket, notes, "
            "       last_health_ok, last_health_latency_ms, last_health_at, updated_at "
            "FROM supabase_integration_config WHERE id = 1"
        )
    ).first()

    proj_ref = _detect_project_ref() or (cfg[0] if cfg else None)
    dash_base = (cfg[2] if (cfg and cfg[2]) else None) or (
        f"https://supabase.com/dashboard/project/{proj_ref}" if proj_ref else "https://supabase.com/dashboard"
    )
    bucket = (settings.SUPABASE_STORAGE_BUCKET or (cfg[3] if cfg else None) or "covers").strip()

    return {
        "project_ref": proj_ref,
        "project_name": (cfg[1] if cfg else None) or "Alpacachino Store DB",
        "dashboard_url": dash_base,
        "table_editor_url": f"{dash_base}/editor" if proj_ref else dash_base,
        "sql_editor_url": f"{dash_base}/sql/new" if proj_ref else dash_base,
        "storage_url": f"{dash_base}/storage/buckets/{bucket}" if proj_ref else dash_base,
        "storage_bucket": bucket,
        "notes": cfg[4] if cfg else None,
        "env_status": {
            "database_url_configured": bool(settings.DATABASE_URL),
            "supabase_url_configured": bool(settings.SUPABASE_URL),
            "supabase_secret_configured": bool(settings.SUPABASE_SECRET_KEY),
            "keepalive_seconds": int(getattr(settings, "DB_KEEPALIVE_SECONDS", 300) or 0),
        },
        "health": {
            "db_ok": True,
            "latency_ms": latency_ms,
            "pg_version": pg_version,
            "db_size_mb": round(db_size_bytes / (1024.0 * 1024.0), 2),
            "active_connections": active_conns,
            "total_tables": total_tables,
            "rls_enabled_count": rls_on,
            "rls_missing_count": rls_off,
            "total_rows_estimate": total_rows,
            "last_health_ok": cfg[5] if cfg else None,
            "last_health_latency_ms": cfg[6] if cfg else None,
            "last_health_at": cfg[7].isoformat() if (cfg and cfg[7]) else None,
        },
    }


@router.put("/config")
def supabase_update_config(
    body: SupabaseConfigUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_supabase_config_table(db)
    sets = ["updated_at = now()"]
    params: dict = {}
    if body.project_name is not None:
        sets.append("project_name = :pn")
        params["pn"] = body.project_name.strip() or "Alpacachino Store DB"
    if body.dashboard_url is not None:
        sets.append("dashboard_url = :du")
        params["du"] = body.dashboard_url.strip() or None
    if body.notes is not None:
        sets.append("notes = :no")
        params["no"] = body.notes.strip() or None
    db.execute(text(f"UPDATE supabase_integration_config SET {', '.join(sets)} WHERE id = 1"), params)
    db.commit()
    return {"ok": True}


@router.post("/test")
def supabase_test(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_supabase_config_table(db)
    db_ok = False
    latency_ms = 0
    err_parts: list[str] = []

    try:
        t0 = time.perf_counter()
        db.execute(text("SELECT 1"))
        latency_ms = int(round((time.perf_counter() - t0) * 1000))
        db_ok = True
    except Exception as exc:
        err_parts.append(f"DB: {str(exc)[:140]}")

    storage_ok = False
    buckets_count = 0
    if settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY:
        try:
            with httpx.Client(timeout=12) as client:
                res = client.get(
                    f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/bucket",
                    headers=_sb_headers(),
                )
            if res.status_code == 200:
                storage_ok = True
                data = res.json()
                buckets_count = len(data) if isinstance(data, list) else 0
            else:
                err_parts.append(f"Storage HTTP {res.status_code}")
        except Exception as exc:
            err_parts.append(f"Storage: {str(exc)[:120]}")
    else:
        err_parts.append("Faltan SUPABASE_URL o SUPABASE_SECRET_KEY en entorno")

    overall = db_ok and (storage_ok or not (settings.SUPABASE_URL and settings.SUPABASE_SECRET_KEY))
    db.execute(
        text(
            "UPDATE supabase_integration_config SET "
            "  last_health_ok = :ok, last_health_latency_ms = :lat, last_health_at = now(), "
            "  project_ref = COALESCE(:ref, project_ref) "
            "WHERE id = 1"
        ),
        {"ok": overall, "lat": latency_ms, "ref": _detect_project_ref()},
    )
    db.commit()
    return {
        "ok": overall,
        "db_ok": db_ok,
        "db_latency_ms": latency_ms,
        "storage_ok": storage_ok,
        "buckets_count": buckets_count,
        "error": "; ".join(err_parts) if err_parts else None,
    }


@router.get("/tables")
def supabase_tables(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_supabase_config_table(db)
    return {"items": _fetch_tables_info(db)}


@router.get("/tables/{table_name}/preview")
def supabase_table_preview(
    table_name: str,
    limit: int = Query(15, ge=1, le=30),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    allowed = db.execute(
        text(
            "SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = 'public' AND table_name = :tn"
        ),
        {"tn": table_name},
    ).first()
    if not allowed:
        raise HTTPException(404, "Tabla no encontrada en el esquema public.")

    cols = [
        r[0]
        for r in db.execute(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :tn "
                "ORDER BY ordinal_position ASC"
            ),
            {"tn": table_name},
        ).all()
    ]
    order_clause = ""
    for cand in ("updated_at", "created_at", "id"):
        if cand in cols:
            order_clause = f' ORDER BY "{cand}" DESC'
            break

    res = db.execute(
        text(f'SELECT * FROM public."{table_name}"{order_clause} LIMIT :lim'),
        {"lim": limit},
    )
    keys = list(res.keys())
    rows_out: list[dict[str, str | None]] = []
    for row in res.fetchall():
        entry: dict[str, str | None] = {}
        for k, v in zip(keys, row):
            if _is_sensitive_col(k):
                entry[k] = "••••" if v else None
            elif v is None:
                entry[k] = None
            elif isinstance(v, (dict, list)):
                entry[k] = json.dumps(v, ensure_ascii=False)[:180]
            else:
                s = str(v)
                entry[k] = (s[:180] + "…") if len(s) > 180 else s
        rows_out.append(entry)

    return {
        "table_name": table_name,
        "columns": keys,
        "masked_columns": [k for k in keys if _is_sensitive_col(k)],
        "rows": rows_out,
    }


@router.post("/enable-rls-all")
def supabase_enable_rls_all(db: Session = Depends(get_db), _=Depends(require_admin)):
    missing = [
        r[0]
        for r in db.execute(
            text(
                "SELECT c.relname FROM pg_class c "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity = false "
                "ORDER BY c.relname ASC"
            )
        ).all()
    ]
    for tbl in missing:
        db.execute(text(f'ALTER TABLE public."{tbl}" ENABLE ROW LEVEL SECURITY'))
    db.commit()
    return {"ok": True, "enabled_count": len(missing), "tables": missing}


@router.get("/storage")
def supabase_storage(db: Session = Depends(get_db), _=Depends(require_admin)):
    if not settings.SUPABASE_URL or not settings.SUPABASE_SECRET_KEY:
        return {
            "configured": False,
            "buckets": [],
            "files": [],
            "error": "SUPABASE_URL o SUPABASE_SECRET_KEY no configurados en el servidor.",
        }
    base = settings.SUPABASE_URL.rstrip("/")
    bucket = (settings.SUPABASE_STORAGE_BUCKET or "covers").strip()
    headers = _sb_headers()
    buckets_out = []
    files_out = []
    err = None
    try:
        with httpx.Client(timeout=15) as client:
            rb = client.get(f"{base}/storage/v1/bucket", headers=headers)
            if rb.status_code == 200 and isinstance(rb.json(), list):
                buckets_out = [
                    {
                        "id": b.get("id"),
                        "name": b.get("name"),
                        "public": bool(b.get("public")),
                    }
                    for b in rb.json()
                ]
            rl = client.post(
                f"{base}/storage/v1/object/list/{bucket}",
                headers={**headers, "Content-Type": "application/json"},
                json={"prefix": "", "limit": 40, "sortBy": {"column": "updated_at", "order": "desc"}},
            )
            if rl.status_code == 200 and isinstance(rl.json(), list):
                for obj in rl.json():
                    name = obj.get("name")
                    if not name:
                        continue
                    meta = obj.get("metadata") or {}
                    is_folder = obj.get("id") is None
                    files_out.append(
                        {
                            "name": name,
                            "is_folder": is_folder,
                            "size_kb": round(float(meta.get("size") or 0) / 1024.0, 1) if not is_folder else None,
                            "mimetype": meta.get("mimetype"),
                            "updated_at": obj.get("updated_at"),
                            "public_url": f"{base}/storage/v1/object/public/{bucket}/{name}" if not is_folder else None,
                        }
                    )
    except Exception as exc:
        err = str(exc)[:200]

    return {
        "configured": True,
        "active_bucket": bucket,
        "buckets": buckets_out,
        "files": files_out,
        "error": err,
    }


@router.get("/export-summary")
def supabase_export_summary(db: Session = Depends(get_db), _=Depends(require_admin)):
    tables = _fetch_tables_info(db)
    snapshot = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "project_ref": _detect_project_ref(),
        "storage_bucket": settings.SUPABASE_STORAGE_BUCKET,
        "total_tables": len(tables),
        "rls_enabled_count": sum(1 for t in tables if t["rls_enabled"]),
        "tables": tables,
    }
    raw = json.dumps(snapshot, ensure_ascii=False, indent=2).encode("utf-8")
    return StreamingResponse(
        io.BytesIO(raw),
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="alpacachino_supabase_snapshot.json"'},
    )
