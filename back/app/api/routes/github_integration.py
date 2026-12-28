"""Integración de GitHub para Alpacachino Store.

Permite:
  - Preconfigurar y cambiar la cuenta/repositorio/rama destino (`Petucode/Alpacachino_Store · main`
    por defecto) para no volver a preguntar dónde subir los cambios.
  - Ver estadísticas en vivo del repositorio (estrellas, forks, issues, tamaño, tráfico 14d
    si hay PAT, ramas, últimos 15 commits y ejecuciones de GitHub Actions).
  - Listar los repositorios de la cuenta configurada para elegir destino en 1 clic.
  - Controlar Git de forma remota en el PC de casa vía el puente (`GIT_STATUS`, `GIT_PULL`,
    `GIT_PUSH`, `GIT_SET_REMOTE`) sin necesidad de abrir GitHub Desktop.

Seguridad:
  - El PAT nunca se devuelve al frontend (solo `****xxxx`).
  - El puente local nunca guarda el PAT en `.git/config`.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/integrations/github", tags=["github"])

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS github_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        account_username text NOT NULL DEFAULT 'Petucode',
        repo_name text NOT NULL DEFAULT 'Alpacachino_Store',
        default_branch text NOT NULL DEFAULT 'main',
        personal_access_token text,
        auto_deploy_vercel boolean NOT NULL DEFAULT true,
        auto_deploy_render boolean NOT NULL DEFAULT true,
        vercel_url text NOT NULL DEFAULT 'https://alpacachino-store.vercel.app',
        render_url text NOT NULL DEFAULT 'https://alpacachino-store-api.onrender.com',
        git_author_name text DEFAULT 'Petucode',
        git_author_email text DEFAULT 'alpacachino.store@gmail.com',
        is_connected boolean NOT NULL DEFAULT true,
        last_test_ok boolean,
        last_test_detail text,
        last_local_status_json text,
        last_local_sync_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO github_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    "ALTER TABLE github_integration_config ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def ensure_github_tables(db: Session) -> None:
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
    if len(s) <= 4:
        return "****"
    return f"****{s[-4:]}"


def _clean_slug(raw: str | None, fallback: str) -> str:
    s = (raw or "").strip().strip("/")
    s = re.sub(r"[^A-Za-z0-9._-]", "", s)
    return s or fallback


def _gh_headers(token: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "AlpacachinoStore/1.0",
    }
    if token and token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"
    return headers


def _bridge_pc_online(db: Session) -> bool:
    row = db.execute(
        text("SELECT heartbeat_at FROM marketplace_bot_bridge WHERE id = 1")
    ).first()
    if not row or not row[0]:
        return False
    hb = row[0]
    dt = hb if hb.tzinfo else hb.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - dt).total_seconds() < 25.0


def load_github_config(db: Session) -> dict:
    ensure_github_tables(db)
    r = db.execute(
        text(
            "SELECT account_username, repo_name, default_branch, personal_access_token, "
            "       auto_deploy_vercel, auto_deploy_render, vercel_url, render_url, "
            "       git_author_name, git_author_email, is_connected, last_test_ok, "
            "       last_test_detail, last_local_status_json, last_local_sync_at, updated_at "
            "FROM github_integration_config WHERE id = 1"
        )
    ).first()
    if not r:
        return {
            "account_username": "Petucode",
            "repo_name": "Alpacachino_Store",
            "default_branch": "main",
            "personal_access_token": None,
            "auto_deploy_vercel": True,
            "auto_deploy_render": True,
            "vercel_url": "https://alpacachino-store.vercel.app",
            "render_url": "https://alpacachino-store-api.onrender.com",
            "git_author_name": "Petucode",
            "git_author_email": "alpacachino.store@gmail.com",
            "is_connected": True,
            "last_test_ok": None,
            "last_test_detail": None,
            "last_local_status_json": None,
            "last_local_sync_at": None,
            "updated_at": None,
        }
    return {
        "account_username": r[0] or "Petucode",
        "repo_name": r[1] or "Alpacachino_Store",
        "default_branch": r[2] or "main",
        "personal_access_token": r[3],
        "auto_deploy_vercel": bool(r[4]),
        "auto_deploy_render": bool(r[5]),
        "vercel_url": r[6] or "https://alpacachino-store.vercel.app",
        "render_url": r[7] or "https://alpacachino-store-api.onrender.com",
        "git_author_name": r[8] or "Petucode",
        "git_author_email": r[9] or "alpacachino.store@gmail.com",
        "is_connected": bool(r[10]),
        "last_test_ok": r[11],
        "last_test_detail": r[12],
        "last_local_status_json": r[13],
        "last_local_sync_at": r[14].isoformat() if r[14] else None,
        "updated_at": r[15].isoformat() if r[15] else None,
    }


def _safe_json_load(raw: str | None) -> dict | None:
    if not raw:
        return None
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else {"raw": raw}
    except Exception:
        return {"raw": raw}


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class GitHubConfigUpdateBody(BaseModel):
    account_username: Optional[str] = Field(default=None, max_length=100)
    repo_name: Optional[str] = Field(default=None, max_length=120)
    default_branch: Optional[str] = Field(default=None, max_length=80)
    personal_access_token: Optional[str] = Field(default=None, max_length=400)
    auto_deploy_vercel: Optional[bool] = None
    auto_deploy_render: Optional[bool] = None
    vercel_url: Optional[str] = Field(default=None, max_length=300)
    render_url: Optional[str] = Field(default=None, max_length=300)
    git_author_name: Optional[str] = Field(default=None, max_length=120)
    git_author_email: Optional[str] = Field(default=None, max_length=160)


class GitHubRemoteActionBody(BaseModel):
    action: str = Field(..., pattern="^(GIT_STATUS|GIT_PULL|GIT_PUSH|GIT_SET_REMOTE)$")
    commit_message: Optional[str] = Field(default=None, max_length=240)
    branch: Optional[str] = Field(default=None, max_length=80)


# ── Endpoints Admin ───────────────────────────────────────────────────────────


@router.get("/status")
def github_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_github_config(db)
    owner = cfg["account_username"]
    repo = cfg["repo_name"]
    return {
        "account_username": owner,
        "repo_name": repo,
        "default_branch": cfg["default_branch"],
        "repo_url": f"https://github.com/{owner}/{repo}",
        "has_token": bool(cfg.get("personal_access_token")),
        "token_masked": _mask(cfg.get("personal_access_token")),
        "auto_deploy_vercel": cfg["auto_deploy_vercel"],
        "auto_deploy_render": cfg["auto_deploy_render"],
        "vercel_url": cfg["vercel_url"],
        "render_url": cfg["render_url"],
        "git_author_name": cfg["git_author_name"],
        "git_author_email": cfg["git_author_email"],
        "is_connected": bool(owner and repo),
        "pc_online": _bridge_pc_online(db),
        "last_test_ok": cfg["last_test_ok"],
        "last_test_detail": _safe_json_load(cfg["last_test_detail"]),
        "last_local_status": _safe_json_load(cfg["last_local_status_json"]),
        "last_local_sync_at": cfg["last_local_sync_at"],
        "updated_at": cfg["updated_at"],
    }


@router.put("/config")
def github_update_config(
    body: GitHubConfigUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cur = load_github_config(db)
    sets = ["updated_at = now()"]
    params: dict = {}

    owner = cur["account_username"]
    if body.account_username is not None:
        owner = _clean_slug(body.account_username, "Petucode")
        sets.append("account_username = :ow")
        params["ow"] = owner

    repo = cur["repo_name"]
    if body.repo_name is not None:
        repo = _clean_slug(body.repo_name, "Alpacachino_Store")
        sets.append("repo_name = :rn")
        params["rn"] = repo

    if body.default_branch is not None:
        br = _clean_slug(body.default_branch, "main")
        sets.append("default_branch = :br")
        params["br"] = br

    if body.personal_access_token is not None and body.personal_access_token.strip():
        sets.append("personal_access_token = :pat")
        params["pat"] = body.personal_access_token.strip()

    if body.auto_deploy_vercel is not None:
        sets.append("auto_deploy_vercel = :adv")
        params["adv"] = bool(body.auto_deploy_vercel)
    if body.auto_deploy_render is not None:
        sets.append("auto_deploy_render = :adr")
        params["adr"] = bool(body.auto_deploy_render)
    if body.vercel_url is not None:
        sets.append("vercel_url = :vu")
        params["vu"] = body.vercel_url.strip() or "https://alpacachino-store.vercel.app"
    if body.render_url is not None:
        sets.append("render_url = :ru")
        params["ru"] = body.render_url.strip() or "https://alpacachino-store-api.onrender.com"
    if body.git_author_name is not None:
        sets.append("git_author_name = :gan")
        params["gan"] = body.git_author_name.strip() or "Petucode"
    if body.git_author_email is not None:
        sets.append("git_author_email = :gae")
        params["gae"] = body.git_author_email.strip() or "alpacachino.store@gmail.com"

    is_conn = bool(owner and repo)
    sets.append("is_connected = :conn")
    params["conn"] = is_conn

    db.execute(text(f"UPDATE github_integration_config SET {', '.join(sets)} WHERE id = 1"), params)
    db.commit()
    return {"ok": True, "account_username": owner, "repo_name": repo, "is_connected": is_conn}


@router.delete("/token")
def github_clear_token(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_github_tables(db)
    db.execute(
        text(
            "UPDATE github_integration_config SET "
            "  personal_access_token = NULL, last_test_ok = NULL, last_test_detail = NULL, "
            "  updated_at = now() "
            "WHERE id = 1"
        )
    )
    db.commit()
    return {"ok": True, "has_token": False}


@router.post("/test")
def github_test_connection(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_github_config(db)
    owner = cfg["account_username"]
    repo = cfg["repo_name"]
    tok = cfg.get("personal_access_token")
    headers = _gh_headers(tok)

    def _save(ok: bool, detail: dict):
        db.execute(
            text(
                "UPDATE github_integration_config SET last_test_ok = :ok, last_test_detail = :d, "
                "  is_connected = true, updated_at = now() WHERE id = 1"
            ),
            {"ok": ok, "d": json.dumps(detail)},
        )
        db.commit()

    try:
        with httpx.Client(timeout=15) as client:
            r_repo = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
            if r_repo.status_code != 200:
                msg = f"GitHub respondió {r_repo.status_code} para {owner}/{repo}."
                try:
                    msg = f"{msg} {r_repo.json().get('message', '')}".strip()
                except Exception:
                    pass
                _save(False, {"error": msg})
                return {"ok": False, "error": msg}

            repo_data = r_repo.json()
            auth_user = None
            if tok:
                r_user = client.get("https://api.github.com/user", headers=headers)
                if r_user.status_code == 200:
                    auth_user = r_user.json().get("login")

        detail = {
            "full_name": repo_data.get("full_name"),
            "private": repo_data.get("private"),
            "default_branch": repo_data.get("default_branch"),
            "permissions": repo_data.get("permissions"),
            "authenticated_user": auth_user,
            "checked_at": datetime.now(timezone.utc).isoformat(),
        }
        _save(True, detail)
        return {"ok": True, "detail": detail}
    except httpx.HTTPError as exc:
        err = f"Error de red contactando GitHub: {exc}"
        _save(False, {"error": err})
        return {"ok": False, "error": err}


@router.get("/stats")
def github_stats(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = load_github_config(db)
    owner = cfg["account_username"]
    repo = cfg["repo_name"]
    branch = cfg["default_branch"]
    tok = cfg.get("personal_access_token")
    headers = _gh_headers(tok)

    out: dict = {
        "repo": None,
        "commits": [],
        "branches": [],
        "actions_runs": [],
        "traffic": None,
        "account_repos": [],
        "error": None,
    }

    try:
        with httpx.Client(timeout=18) as client:
            r_repo = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
            if r_repo.status_code != 200:
                out["error"] = f"No se pudo leer {owner}/{repo} (HTTP {r_repo.status_code}). Si es privado, agrega tu PAT."
                return out
            rd = r_repo.json()
            out["repo"] = {
                "full_name": rd.get("full_name"),
                "private": bool(rd.get("private")),
                "description": rd.get("description"),
                "stargazers_count": rd.get("stargazers_count", 0),
                "forks_count": rd.get("forks_count", 0),
                "open_issues_count": rd.get("open_issues_count", 0),
                "size_kb": rd.get("size", 0),
                "language": rd.get("language"),
                "default_branch": rd.get("default_branch", branch),
                "pushed_at": rd.get("pushed_at"),
                "html_url": rd.get("html_url"),
            }

            r_commits = client.get(
                f"https://api.github.com/repos/{owner}/{repo}/commits",
                params={"sha": branch, "per_page": 15},
                headers=headers,
            )
            if r_commits.status_code == 200:
                for c in r_commits.json():
                    ci = c.get("commit") or {}
                    au = ci.get("author") or {}
                    out["commits"].append(
                        {
                            "sha": (c.get("sha") or "")[:7],
                            "message": (ci.get("message") or "").splitlines()[0][:140],
                            "author": au.get("name") or (c.get("author") or {}).get("login") or "",
                            "date": au.get("date"),
                            "url": c.get("html_url"),
                        }
                    )

            r_br = client.get(
                f"https://api.github.com/repos/{owner}/{repo}/branches",
                params={"per_page": 30},
                headers=headers,
            )
            if r_br.status_code == 200:
                out["branches"] = [b.get("name") for b in r_br.json() if b.get("name")]

            r_act = client.get(
                f"https://api.github.com/repos/{owner}/{repo}/actions/runs",
                params={"per_page": 8},
                headers=headers,
            )
            if r_act.status_code == 200:
                for run in (r_act.json().get("workflow_runs") or []):
                    out["actions_runs"].append(
                        {
                            "id": run.get("id"),
                            "name": run.get("name"),
                            "status": run.get("status"),
                            "conclusion": run.get("conclusion"),
                            "branch": run.get("head_branch"),
                            "created_at": run.get("created_at"),
                            "url": run.get("html_url"),
                        }
                    )

            if tok:
                r_views = client.get(f"https://api.github.com/repos/{owner}/{repo}/traffic/views", headers=headers)
                r_clones = client.get(f"https://api.github.com/repos/{owner}/{repo}/traffic/clones", headers=headers)
                if r_views.status_code == 200 or r_clones.status_code == 200:
                    vd = r_views.json() if r_views.status_code == 200 else {}
                    cd = r_clones.json() if r_clones.status_code == 200 else {}
                    out["traffic"] = {
                        "views_14d": vd.get("count", 0),
                        "views_uniques": vd.get("uniques", 0),
                        "clones_14d": cd.get("count", 0),
                        "clones_uniques": cd.get("uniques", 0),
                    }

                r_my_repos = client.get(
                    "https://api.github.com/user/repos",
                    params={"sort": "pushed", "per_page": 30},
                    headers=headers,
                )
                if r_my_repos.status_code == 200:
                    out["account_repos"] = [
                        {
                            "full_name": rp.get("full_name"),
                            "name": rp.get("name"),
                            "owner": (rp.get("owner") or {}).get("login"),
                            "private": bool(rp.get("private")),
                            "default_branch": rp.get("default_branch", "main"),
                            "pushed_at": rp.get("pushed_at"),
                        }
                        for rp in r_my_repos.json()
                    ]

            if not out["account_repos"]:
                r_pub = client.get(
                    f"https://api.github.com/users/{owner}/repos",
                    params={"sort": "pushed", "per_page": 30},
                    headers=headers,
                )
                if r_pub.status_code == 200:
                    out["account_repos"] = [
                        {
                            "full_name": rp.get("full_name"),
                            "name": rp.get("name"),
                            "owner": (rp.get("owner") or {}).get("login") or owner,
                            "private": bool(rp.get("private")),
                            "default_branch": rp.get("default_branch", "main"),
                            "pushed_at": rp.get("pushed_at"),
                        }
                        for rp in r_pub.json()
                    ]
    except httpx.HTTPError as exc:
        out["error"] = f"Error de red con GitHub: {exc}"

    return out


@router.post("/remote/action")
def github_remote_action(
    body: GitHubRemoteActionBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    from app.api.routes.admin import _enqueue_bridge_command

    cfg = load_github_config(db)
    payload = {
        "commit_message": (body.commit_message or "").strip(),
        "branch": (body.branch or cfg["default_branch"] or "main").strip(),
        "owner": cfg["account_username"],
        "repo": cfg["repo_name"],
    }
    pc_online = _enqueue_bridge_command(db, body.action, payload)
    db.commit()
    return {"ok": True, "action": body.action, "pc_online": pc_online}
