"""Integración con Whakoom y gestión de Lista de Permuta (libros + artículos no-libro).

Permite:
  - Vincular el perfil y lista de deseados de Whakoom (verificación respetuosa; Whakoom no
    expone API REST pública oficial).
  - Administrar la lista real de permuta (precargada desde el Google Doc `Permuta` del
    usuario), incluyendo mangas, cómics europeos, Jodorowsky, Naoki Urasawa y artículos
    no-libro (juegos de mesa, consolas/controles, PC, música, outdoor, perros, joyas, airsoft).
  - Editar directamente el enlace de Whakoom en cada libro/manga/cómic.
  - Importar líneas de texto masivamente (desde Whakoom o Google Docs) sin duplicar.
  - Recibir propuestas de permuta de clientes (`PERM-XXXXXX`) desde la página pública `/permuta`
    para pagar total o parcialmente productos del catálogo de Alpacachino Store.
"""

from __future__ import annotations

import re
import urllib.parse
import uuid
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(tags=["whakoom-permuta"])

PERMUTA_DOC_URL = "https://docs.google.com/document/d/17ZQZh1RYpFP8quO-3CG_R3krA5nUmtX2btYYxa21vpw/edit"

CATEGORIES: list[dict] = [
    {"id": "manga", "label": "Mangas", "emoji": "📚", "is_book": True},
    {"id": "comic", "label": "Cómics / Europeo", "emoji": "🦸", "is_book": True},
    {"id": "juegos_mesa", "label": "Juegos de mesa", "emoji": "🎲", "is_book": False},
    {"id": "tecnologia", "label": "Videojuegos y Tech", "emoji": "🎮", "is_book": False},
    {"id": "outdoor", "label": "Outdoor", "emoji": "🏕️", "is_book": False},
    {"id": "mascotas", "label": "Cosas para perros", "emoji": "🐶", "is_book": False},
    {"id": "joyas", "label": "Oro y Joyas", "emoji": "💎", "is_book": False},
    {"id": "airsoft", "label": "Airsoft", "emoji": "🎯", "is_book": False},
    {"id": "otros", "label": "Otros", "emoji": "📦", "is_book": False},
]
CATEGORY_MAP = {c["id"]: c for c in CATEGORIES}


def _whakoom_search_url(title: str) -> str:
    return f"https://www.whakoom.com/search?q={urllib.parse.quote_plus(title.strip())}"


# Lista precargada desde el Google Doc Permuta del usuario
INITIAL_PERMUTA_ITEMS: list[dict] = [
    # Mangas generales
    {"title": "Tomos únicos o series cortas", "category": "manga", "is_book": True, "priority": "normal", "notes": "Se buscan tomos únicos o colecciones cortas de interés."},
    {"title": "Gantz", "category": "manga", "is_book": True, "volumes_wanted": "Del 2 para arriba", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "I am a Hero: Nagasaki y 8 relatos de los ZQN", "category": "manga", "is_book": True, "author_or_brand": "Kengo Hanazawa", "priority": "normal"},
    {"title": "Neun", "category": "manga", "is_book": True, "volumes_wanted": "Tomo 6", "publisher_preference": "Norma", "priority": "alta"},
    {"title": "Gannibal", "category": "manga", "is_book": True, "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Obras de Taiyo Matsumoto", "category": "manga", "is_book": True, "author_or_brand": "Taiyo Matsumoto", "volumes_wanted": "Todos los tomos", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Obras de Q-Hayashida", "category": "manga", "is_book": True, "author_or_brand": "Q-Hayashida", "volumes_wanted": "Todos los tomos", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Dorohedoro", "category": "manga", "is_book": True, "author_or_brand": "Q-Hayashida", "volumes_wanted": "17-18 ECC = 9 Ivrea · 20 ECC = 10 Ivrea · 21-22 ECC = 11 Ivrea", "publisher_preference": "ECC / Ivrea / Panini", "priority": "alta"},
    {"title": "Obras de Suehiro Maruo", "category": "manga", "is_book": True, "author_or_brand": "Suehiro Maruo", "volumes_wanted": "Todos los tomos", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Obras de Satoshi Kon", "category": "manga", "is_book": True, "author_or_brand": "Satoshi Kon", "volumes_wanted": "Todos los tomos", "priority": "normal"},
    {"title": "Relatos Terroríficos", "category": "manga", "is_book": True, "author_or_brand": "Kanako Inuki", "priority": "normal"},
    {"title": "Obras de Osamu Tezuka", "category": "manga", "is_book": True, "author_or_brand": "Osamu Tezuka", "volumes_wanted": "Todos los tomos", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Obras de Hideshi Hino", "category": "manga", "is_book": True, "author_or_brand": "Hideshi Hino", "volumes_wanted": "Todos los tomos", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Obras de Kazuo Umezu", "category": "manga", "is_book": True, "author_or_brand": "Kazuo Umezu", "volumes_wanted": "Todos los tomos", "priority": "normal"},
    {"title": "Innocent y #DRCL", "category": "manga", "is_book": True, "author_or_brand": "Shinichi Sakamoto", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Obras de Shintaro Kago", "category": "manga", "is_book": True, "author_or_brand": "Shintaro Kago", "volumes_wanted": "Tomos sueltos o completos", "priority": "normal"},
    {"title": "Obras de Gou Tanabe", "category": "manga", "is_book": True, "author_or_brand": "Gou Tanabe", "volumes_wanted": "Adaptaciones Lovecraft / tomos", "priority": "normal"},
    # Naoki Urasawa
    {"title": "Obluda (El monstruo sin nombre)", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "publisher_preference": "Planeta", "priority": "alta"},
    {"title": "Pluto", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Billy Bat", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Yawara!", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Mujirushi", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Master Keaton", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Happy!", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Cinturó Negre", "category": "manga", "is_book": True, "author_or_brand": "Naoki Urasawa", "volumes_wanted": "Completa", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    # Jodorowsky / Cómics / Europeo
    {"title": "El dios celoso", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Garras de ángel", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "publisher_preference": "Cualquier editorial", "priority": "alta"},
    {"title": "Pietrolino", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Sangre real", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "El papa terrible", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "publisher_preference": "Cualquier editorial", "priority": "normal"},
    {"title": "Aníbal 5 Integral", "category": "comic", "is_book": True, "author_or_brand": "Alejandro Jodorowsky", "priority": "normal"},
    {"title": "Saga", "category": "comic", "is_book": True, "volumes_wanted": "Tomo 9", "author_or_brand": "Brian K. Vaughan", "priority": "alta"},
    {"title": "Planetary", "category": "comic", "is_book": True, "author_or_brand": "Warren Ellis", "priority": "normal"},
    {"title": "Obras de Robert Kirkman (excepto The Walking Dead)", "category": "comic", "is_book": True, "author_or_brand": "Robert Kirkman", "notes": "Y obras de ese estilo.", "priority": "normal"},
    {"title": "DC Black Label", "category": "comic", "is_book": True, "publisher_preference": "DC Black Label", "priority": "normal"},
    {"title": "Vertigo", "category": "comic", "is_book": True, "publisher_preference": "Vertigo", "priority": "normal"},
    {"title": "Y: The Last Man", "category": "comic", "is_book": True, "volumes_wanted": "Tomos 2, 3 y 4", "priority": "alta"},
    {"title": "Fables", "category": "comic", "is_book": True, "publisher_preference": "Vertigo / ECC", "priority": "normal"},
    {"title": "Aftershock Comics", "category": "comic", "is_book": True, "publisher_preference": "Aftershock", "priority": "normal"},
    {"title": "Valiant Comics", "category": "comic", "is_book": True, "publisher_preference": "Valiant", "priority": "normal"},
    {"title": "Blueberry", "category": "comic", "is_book": True, "author_or_brand": "Moebius / Charlier", "priority": "normal"},
    {"title": "Watchmen", "category": "comic", "is_book": True, "author_or_brand": "Alan Moore", "priority": "normal"},
    {"title": "The Authority", "category": "comic", "is_book": True, "author_or_brand": "Warren Ellis / Bryan Hitch", "priority": "normal"},
    {"title": "Cómic Europeo", "category": "comic", "is_book": True, "notes": "BD francesa, belga, ciencia ficción, fantasía adulta.", "priority": "normal"},
    # No-Libros
    {"title": "Juegos de mesa y ampliaciones de Catan", "category": "juegos_mesa", "is_book": False, "notes": "Ampliaciones/extensiones de Catan y otros juegos de ese estilo.", "priority": "alta"},
    {"title": "Set de cachos con dados", "category": "juegos_mesa", "is_book": False, "priority": "normal"},
    {"title": "Controles PS4, PS5, Xbox, PC o Switch", "category": "tecnologia", "is_book": False, "priority": "alta"},
    {"title": "Consolas de videojuegos", "category": "tecnologia", "is_book": False, "priority": "alta"},
    {"title": "Equipo de música", "category": "tecnologia", "is_book": False, "priority": "normal"},
    {"title": "Componentes para PC", "category": "tecnologia", "is_book": False, "priority": "normal"},
    {"title": "Cosas para outdoor", "category": "outdoor", "is_book": False, "priority": "normal"},
    {"title": "Cosas para perros", "category": "mascotas", "is_book": False, "priority": "normal"},
    {"title": "Oro y joyas", "category": "joyas", "is_book": False, "priority": "normal"},
    {"title": "Cosas de airsoft", "category": "airsoft", "is_book": False, "priority": "normal"},
]

_DDL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS whakoom_integration_config (
        id integer PRIMARY KEY CHECK (id = 1),
        username text,
        profile_url text,
        wishlist_url text,
        google_doc_url text DEFAULT 'https://docs.google.com/document/d/17ZQZh1RYpFP8quO-3CG_R3krA5nUmtX2btYYxa21vpw/edit',
        accept_trade_offers boolean NOT NULL DEFAULT true,
        trade_rules_text text NOT NULL DEFAULT 'Aceptamos artículos de esta lista como parte de pago o permuta directa por mangas y cómics de Alpacachino Store. Indícanos qué tienes, su estado y qué producto de la tienda te interesa.',
        last_sync_at timestamptz,
        last_sync_note text,
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    INSERT INTO whakoom_integration_config (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
    """,
    """
    CREATE TABLE IF NOT EXISTS permuta_wishlist_items (
        id serial PRIMARY KEY,
        title text NOT NULL,
        category text NOT NULL DEFAULT 'manga',
        author_or_brand text,
        publisher_preference text,
        volumes_wanted text,
        whakoom_url text,
        is_book boolean NOT NULL DEFAULT true,
        estimated_trade_value_clp integer,
        priority text NOT NULL DEFAULT 'normal',
        status text NOT NULL DEFAULT 'buscando',
        notes text,
        sort_order integer NOT NULL DEFAULT 100,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS permuta_trade_offers (
        id serial PRIMARY KEY,
        code text UNIQUE NOT NULL,
        customer_name text NOT NULL,
        customer_contact text NOT NULL,
        offered_wishlist_ids text,
        offered_summary text NOT NULL,
        offered_estimated_clp integer NOT NULL DEFAULT 0,
        cash_difference_clp integer NOT NULL DEFAULT 0,
        target_product_sku text,
        target_product_title text,
        target_product_price integer NOT NULL DEFAULT 0,
        notes text,
        status text NOT NULL DEFAULT 'pendiente',
        admin_reply text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE whakoom_integration_config ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE permuta_wishlist_items ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE permuta_trade_offers ENABLE ROW LEVEL SECURITY",
]

_ddl_done = False


def seed_initial_permuta_items(db: Session, *, only_if_empty: bool = True) -> int:
    if only_if_empty:
        cnt = db.execute(text("SELECT count(*) FROM permuta_wishlist_items")).scalar() or 0
        if cnt > 0:
            return 0
    existing = {
        (r[0] or "").strip().lower()
        for r in db.execute(text("SELECT title FROM permuta_wishlist_items")).all()
    }
    inserted = 0
    for idx, it in enumerate(INITIAL_PERMUTA_ITEMS):
        t = it["title"].strip()
        if t.lower() in existing:
            continue
        is_b = bool(it.get("is_book", True))
        wk_url = _whakoom_search_url(t) if is_b else None
        db.execute(
            text(
                "INSERT INTO permuta_wishlist_items "
                "  (title, category, author_or_brand, publisher_preference, volumes_wanted, "
                "   whakoom_url, is_book, priority, status, notes, sort_order) "
                "VALUES (:t, :c, :ab, :pp, :vw, :wu, :ib, :pr, 'buscando', :no, :so)"
            ),
            {
                "t": t,
                "c": it["category"],
                "ab": it.get("author_or_brand"),
                "pp": it.get("publisher_preference"),
                "vw": it.get("volumes_wanted"),
                "wu": wk_url,
                "ib": is_b,
                "pr": it.get("priority", "normal"),
                "no": it.get("notes"),
                "so": idx * 10,
            },
        )
        existing.add(t.lower())
        inserted += 1
    db.commit()
    return inserted


def ensure_whakoom_tables(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    for stmt in _DDL_STATEMENTS:
        db.execute(text(stmt))
    db.commit()
    seed_initial_permuta_items(db, only_if_empty=True)
    _ddl_done = True


def _load_config(db: Session) -> dict:
    ensure_whakoom_tables(db)
    r = db.execute(
        text(
            "SELECT username, profile_url, wishlist_url, google_doc_url, accept_trade_offers, "
            "       trade_rules_text, last_sync_at, last_sync_note, updated_at "
            "FROM whakoom_integration_config WHERE id = 1"
        )
    ).first()
    if not r:
        return {
            "username": None,
            "profile_url": None,
            "wishlist_url": None,
            "google_doc_url": PERMUTA_DOC_URL,
            "accept_trade_offers": True,
            "trade_rules_text": "",
            "last_sync_at": None,
            "last_sync_note": None,
            "updated_at": None,
        }
    return {
        "username": r[0],
        "profile_url": r[1],
        "wishlist_url": r[2],
        "google_doc_url": r[3] or PERMUTA_DOC_URL,
        "accept_trade_offers": bool(r[4]),
        "trade_rules_text": r[5] or "",
        "last_sync_at": r[6].isoformat() if r[6] else None,
        "last_sync_note": r[7],
        "updated_at": r[8].isoformat() if r[8] else None,
    }


def _row_to_item(r) -> dict:
    return {
        "id": r[0],
        "title": r[1],
        "category": r[2],
        "author_or_brand": r[3],
        "publisher_preference": r[4],
        "volumes_wanted": r[5],
        "whakoom_url": r[6],
        "is_book": bool(r[7]),
        "estimated_trade_value_clp": int(r[8]) if r[8] is not None else None,
        "priority": r[9],
        "status": r[10],
        "notes": r[11],
        "sort_order": int(r[12] or 100),
        "created_at": r[13].isoformat() if r[13] else None,
        "updated_at": r[14].isoformat() if r[14] else None,
    }


# ── Modelos Pydantic ──────────────────────────────────────────────────────────


class WhakoomConfigBody(BaseModel):
    username: Optional[str] = Field(default=None, max_length=100)
    profile_url: Optional[str] = Field(default=None, max_length=300)
    wishlist_url: Optional[str] = Field(default=None, max_length=300)
    google_doc_url: Optional[str] = Field(default=None, max_length=400)
    accept_trade_offers: Optional[bool] = None
    trade_rules_text: Optional[str] = Field(default=None, max_length=1200)


class PermutaItemCreateBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    category: str = Field(default="manga", max_length=40)
    author_or_brand: Optional[str] = Field(default=None, max_length=150)
    publisher_preference: Optional[str] = Field(default=None, max_length=150)
    volumes_wanted: Optional[str] = Field(default=None, max_length=200)
    whakoom_url: Optional[str] = Field(default=None, max_length=500)
    is_book: Optional[bool] = None
    estimated_trade_value_clp: Optional[int] = Field(default=None, ge=0)
    priority: str = Field(default="normal", pattern="^(alta|normal|baja)$")
    status: str = Field(default="buscando", pattern="^(buscando|en_negociacion|conseguido|pausado)$")
    notes: Optional[str] = Field(default=None, max_length=500)


class PermutaItemUpdateBody(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    category: Optional[str] = Field(default=None, max_length=40)
    author_or_brand: Optional[str] = Field(default=None, max_length=150)
    publisher_preference: Optional[str] = Field(default=None, max_length=150)
    volumes_wanted: Optional[str] = Field(default=None, max_length=200)
    whakoom_url: Optional[str] = Field(default=None, max_length=500)
    is_book: Optional[bool] = None
    estimated_trade_value_clp: Optional[int] = Field(default=None, ge=0)
    priority: Optional[str] = Field(default=None, pattern="^(alta|normal|baja)$")
    status: Optional[str] = Field(default=None, pattern="^(buscando|en_negociacion|conseguido|pausado)$")
    notes: Optional[str] = Field(default=None, max_length=500)


class ImportTextBody(BaseModel):
    raw_text: str = Field(..., min_length=2, max_length=20000)
    default_category: str = Field(default="manga", max_length=40)
    is_book: bool = True


class PublicTradeOfferBody(BaseModel):
    customer_name: str = Field(..., min_length=2, max_length=120)
    customer_contact: str = Field(..., min_length=4, max_length=140)
    offered_wishlist_ids: list[int] = Field(default_factory=list)
    offered_summary: str = Field(..., min_length=3, max_length=1000)
    offered_estimated_clp: int = Field(default=0, ge=0)
    cash_difference_clp: int = Field(default=0, ge=0)
    target_product_sku: Optional[str] = Field(default=None, max_length=60)
    notes: Optional[str] = Field(default=None, max_length=800)


class AdminOfferUpdateBody(BaseModel):
    status: Optional[str] = Field(default=None, pattern="^(pendiente|en_revision|aceptada|rechazada|completada)$")
    admin_reply: Optional[str] = Field(default=None, max_length=800)
    mark_items_obtained: bool = False


# ── Endpoints Públicos (/api/permuta/...) ─────────────────────────────────────


@router.get("/permuta/public")
def permuta_public_list(db: Session = Depends(get_db)):
    cfg = _load_config(db)
    rows = db.execute(
        text(
            "SELECT id, title, category, author_or_brand, publisher_preference, volumes_wanted, "
            "       whakoom_url, is_book, estimated_trade_value_clp, priority, status, notes, "
            "       sort_order, created_at, updated_at "
            "FROM permuta_wishlist_items "
            "WHERE status IN ('buscando', 'en_negociacion') "
            "ORDER BY (CASE priority WHEN 'alta' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END), sort_order ASC, id ASC"
        )
    ).all()
    prods = db.execute(
        text(
            "SELECT sku, title, price, cover_url FROM products "
            "WHERE is_active = true ORDER BY title ASC LIMIT 200"
        )
    ).all()
    return {
        "config": {
            "username": cfg.get("username"),
            "profile_url": cfg.get("profile_url"),
            "wishlist_url": cfg.get("wishlist_url"),
            "accept_trade_offers": cfg.get("accept_trade_offers", True),
            "trade_rules_text": cfg.get("trade_rules_text", ""),
        },
        "categories": CATEGORIES,
        "items": [_row_to_item(r) for r in rows],
        "store_products": [
            {"sku": p[0], "title": p[1], "price": int(round(float(p[2] or 0))), "cover_url": p[3]}
            for p in prods
        ],
    }


@router.post("/permuta/offers", status_code=201)
def permuta_create_offer(body: PublicTradeOfferBody = Body(...), db: Session = Depends(get_db)):
    cfg = _load_config(db)
    if not cfg.get("accept_trade_offers", True):
        raise HTTPException(403, "Por ahora no estamos recibiendo nuevas propuestas de permuta.")

    target_title = None
    target_price = 0
    if body.target_product_sku and body.target_product_sku.strip():
        pr = db.execute(
            text("SELECT title, price FROM products WHERE sku = :s AND is_active = true"),
            {"s": body.target_product_sku.strip()},
        ).first()
        if pr:
            target_title = pr[0]
            target_price = int(round(float(pr[1] or 0)))

    code = f"PERM-{uuid.uuid4().hex[:6].upper()}"
    ids_csv = ",".join(str(int(i)) for i in body.offered_wishlist_ids if i > 0)
    oid = db.execute(
        text(
            "INSERT INTO permuta_trade_offers "
            "  (code, customer_name, customer_contact, offered_wishlist_ids, offered_summary, "
            "   offered_estimated_clp, cash_difference_clp, target_product_sku, target_product_title, "
            "   target_product_price, notes, status) "
            "VALUES (:code, :cn, :cc, :ids, :sum, :oe, :cd, :sku, :tt, :tp, :no, 'pendiente') "
            "RETURNING id"
        ),
        {
            "code": code,
            "cn": body.customer_name.strip(),
            "cc": body.customer_contact.strip(),
            "ids": ids_csv or None,
            "sum": body.offered_summary.strip(),
            "oe": int(body.offered_estimated_clp),
            "cd": int(body.cash_difference_clp),
            "sku": (body.target_product_sku or "").strip() or None,
            "tt": target_title,
            "tp": target_price,
            "no": (body.notes or "").strip() or None,
        },
    ).scalar()
    db.commit()

    try:
        from app.api.routes.n8n_integration import emit_n8n_event

        emit_n8n_event(
            "permuta.offer_created",
            {
                "id": oid,
                "code": code,
                "customer_name": body.customer_name.strip(),
                "customer_contact": body.customer_contact.strip(),
                "offered_summary": body.offered_summary.strip(),
                "offered_estimated_clp": int(body.offered_estimated_clp),
                "cash_difference_clp": int(body.cash_difference_clp),
                "target_product_sku": (body.target_product_sku or "").strip() or None,
                "target_title": target_title,
                "target_price": target_price,
            },
        )
    except Exception:
        pass

    return {"ok": True, "id": oid, "code": code, "target_title": target_title, "target_price": target_price}


# ── Endpoints Admin (/api/admin/integrations/whakoom/...) ────────────────────


@router.get("/admin/integrations/whakoom/status")
def whakoom_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _load_config(db)
    s_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM permuta_wishlist_items), "
            "  (SELECT count(*) FROM permuta_wishlist_items WHERE is_book = true), "
            "  (SELECT count(*) FROM permuta_wishlist_items WHERE is_book = false), "
            "  (SELECT count(*) FROM permuta_wishlist_items WHERE status = 'buscando'), "
            "  (SELECT count(*) FROM permuta_wishlist_items WHERE status = 'conseguido'), "
            "  (SELECT count(*) FROM permuta_trade_offers WHERE status = 'pendiente')"
        )
    ).first()
    return {
        "config": cfg,
        "categories": CATEGORIES,
        "summary": {
            "total_items": int(s_row[0] or 0) if s_row else 0,
            "books_count": int(s_row[1] or 0) if s_row else 0,
            "non_books_count": int(s_row[2] or 0) if s_row else 0,
            "searching_count": int(s_row[3] or 0) if s_row else 0,
            "obtained_count": int(s_row[4] or 0) if s_row else 0,
            "pending_offers": int(s_row[5] or 0) if s_row else 0,
        },
    }


@router.put("/admin/integrations/whakoom/config")
def whakoom_update_config(
    body: WhakoomConfigBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    sets = ["updated_at = now()"]
    params: dict = {}

    if body.username is not None:
        un = body.username.strip().lstrip("@") or None
        sets.append("username = :un")
        params["un"] = un
        if un and (body.profile_url is None or not body.profile_url.strip()):
            sets.append("profile_url = :purl")
            params["purl"] = f"https://www.whakoom.com/{un}"
    if body.profile_url is not None and body.profile_url.strip():
        sets.append("profile_url = :purl")
        params["purl"] = body.profile_url.strip()
    if body.wishlist_url is not None:
        sets.append("wishlist_url = :wurl")
        params["wurl"] = body.wishlist_url.strip() or None
    if body.google_doc_url is not None:
        sets.append("google_doc_url = :gurl")
        params["gurl"] = body.google_doc_url.strip() or PERMUTA_DOC_URL
    if body.accept_trade_offers is not None:
        sets.append("accept_trade_offers = :acc")
        params["acc"] = bool(body.accept_trade_offers)
    if body.trade_rules_text is not None:
        sets.append("trade_rules_text = :tr")
        params["tr"] = body.trade_rules_text.strip()

    db.execute(text(f"UPDATE whakoom_integration_config SET {', '.join(sets)} WHERE id = 1"), params)
    db.commit()
    return {"ok": True}


@router.post("/admin/integrations/whakoom/sync-profile")
def whakoom_sync_profile(db: Session = Depends(get_db), _=Depends(require_admin)):
    cfg = _load_config(db)
    url = cfg.get("profile_url") or (
        f"https://www.whakoom.com/{cfg['username']}" if cfg.get("username") else None
    )
    if not url:
        raise HTTPException(422, "Guarda primero tu usuario o URL de perfil Whakoom.")
    note = ""
    ok = False
    try:
        with httpx.Client(
            timeout=12,
            follow_redirects=True,
            headers={"User-Agent": "AlpacachinoStore/1.0 (+https://alpacachino-store.vercel.app)"},
        ) as client:
            res = client.get(url)
        if res.status_code == 200:
            m = re.search(r"<title[^>]*>(.*?)</title>", res.text, flags=re.IGNORECASE | re.DOTALL)
            page_title = re.sub(r"\s+", " ", m.group(1)).strip() if m else url
            note = f"Perfil accesible ({res.status_code}): {page_title[:120]}"
            ok = True
        else:
            note = (
                f"Whakoom respondió {res.status_code}. Como no expone API pública, "
                "usa el importador de texto o edita los enlaces Whakoom en la tabla."
            )
    except Exception as exc:
        note = f"No se pudo conectar con Whakoom ({str(exc)[:100]})."

    db.execute(
        text(
            "UPDATE whakoom_integration_config SET last_sync_at = now(), last_sync_note = :n WHERE id = 1"
        ),
        {"n": note},
    )
    db.commit()
    return {"ok": ok, "note": note, "checked_at": datetime.now(timezone.utc).isoformat()}


@router.get("/admin/integrations/whakoom/items")
def whakoom_list_items(
    category: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    only_books: Optional[bool] = Query(None),
    q: str = Query(""),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    conds = ["1=1"]
    params: dict = {}
    if category and category != "all":
        conds.append("category = :cat")
        params["cat"] = category
    if status and status != "all":
        conds.append("status = :st")
        params["st"] = status
    if only_books is not None:
        conds.append("is_book = :ib")
        params["ib"] = bool(only_books)
    if q.strip():
        conds.append(
            "(title ILIKE :q OR COALESCE(author_or_brand, '') ILIKE :q OR COALESCE(publisher_preference, '') ILIKE :q)"
        )
        params["q"] = f"%{q.strip()}%"
    rows = db.execute(
        text(
            "SELECT id, title, category, author_or_brand, publisher_preference, volumes_wanted, "
            "       whakoom_url, is_book, estimated_trade_value_clp, priority, status, notes, "
            "       sort_order, created_at, updated_at "
            f"FROM permuta_wishlist_items WHERE {' AND '.join(conds)} "
            "ORDER BY (CASE priority WHEN 'alta' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END), sort_order ASC, id DESC"
        ),
        params,
    ).all()
    return {"items": [_row_to_item(r) for r in rows]}


@router.post("/admin/integrations/whakoom/items", status_code=201)
def whakoom_create_item(
    body: PermutaItemCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    cat = body.category if body.category in CATEGORY_MAP else "otros"
    is_book = bool(body.is_book) if body.is_book is not None else bool(CATEGORY_MAP[cat]["is_book"])
    wk_url = (body.whakoom_url or "").strip() or (_whakoom_search_url(body.title) if is_book else None)
    new_id = db.execute(
        text(
            "INSERT INTO permuta_wishlist_items "
            "  (title, category, author_or_brand, publisher_preference, volumes_wanted, "
            "   whakoom_url, is_book, estimated_trade_value_clp, priority, status, notes) "
            "VALUES (:t, :c, :ab, :pp, :vw, :wu, :ib, :val, :pr, :st, :no) "
            "RETURNING id"
        ),
        {
            "t": body.title.strip(),
            "c": cat,
            "ab": (body.author_or_brand or "").strip() or None,
            "pp": (body.publisher_preference or "").strip() or None,
            "vw": (body.volumes_wanted or "").strip() or None,
            "wu": wk_url,
            "ib": is_book,
            "val": body.estimated_trade_value_clp,
            "pr": body.priority,
            "st": body.status,
            "no": (body.notes or "").strip() or None,
        },
    ).scalar()
    db.commit()
    return {"ok": True, "id": new_id}


@router.patch("/admin/integrations/whakoom/items/{item_id}")
def whakoom_update_item(
    item_id: int,
    body: PermutaItemUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    data = body.model_dump(exclude_unset=True)
    if not data:
        return {"ok": True}
    sets = ["updated_at = now()"]
    params: dict = {"id": item_id}
    for k, v in data.items():
        if isinstance(v, str):
            v = v.strip() or None
        sets.append(f"{k} = :{k}")
        params[k] = v
    db.execute(text(f"UPDATE permuta_wishlist_items SET {', '.join(sets)} WHERE id = :id"), params)
    db.commit()
    return {"ok": True}


@router.delete("/admin/integrations/whakoom/items/{item_id}")
def whakoom_delete_item(item_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whakoom_tables(db)
    db.execute(text("DELETE FROM permuta_wishlist_items WHERE id = :id"), {"id": item_id})
    db.commit()
    return {"ok": True}


@router.post("/admin/integrations/whakoom/items/seed-doc")
def whakoom_seed_doc(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whakoom_tables(db)
    added = seed_initial_permuta_items(db, only_if_empty=False)
    return {"ok": True, "added": added}


@router.post("/admin/integrations/whakoom/items/import-text")
def whakoom_import_text(
    body: ImportTextBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    cat = body.default_category if body.default_category in CATEGORY_MAP else "manga"
    existing = {
        (r[0] or "").strip().lower()
        for r in db.execute(text("SELECT title FROM permuta_wishlist_items")).all()
    }
    added = skipped = 0
    for raw_line in body.raw_text.splitlines():
        line = re.sub(r"^[\-\*\•\s]+", "", raw_line).strip()
        if len(line) < 2 or set(line) <= {"-", "‐", "—", "=", "_", " "}:
            continue
        if line.lower() in existing:
            skipped += 1
            continue
        wk_url = _whakoom_search_url(line) if body.is_book else None
        db.execute(
            text(
                "INSERT INTO permuta_wishlist_items "
                "  (title, category, whakoom_url, is_book, priority, status) "
                "VALUES (:t, :c, :wu, :ib, 'normal', 'buscando')"
            ),
            {"t": line[:200], "c": cat, "wu": wk_url, "ib": body.is_book},
        )
        existing.add(line.lower())
        added += 1
    db.commit()
    return {"ok": True, "added": added, "skipped": skipped}


@router.get("/admin/integrations/whakoom/offers")
def whakoom_list_offers(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whakoom_tables(db)
    rows = db.execute(
        text(
            "SELECT id, code, customer_name, customer_contact, offered_wishlist_ids, "
            "       offered_summary, offered_estimated_clp, cash_difference_clp, "
            "       target_product_sku, target_product_title, target_product_price, "
            "       notes, status, admin_reply, created_at "
            "FROM permuta_trade_offers ORDER BY id DESC LIMIT 100"
        )
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "code": r[1],
                "customer_name": r[2],
                "customer_contact": r[3],
                "offered_wishlist_ids": [int(x) for x in (r[4] or "").split(",") if x.strip().isdigit()],
                "offered_summary": r[5],
                "offered_estimated_clp": int(r[6] or 0),
                "cash_difference_clp": int(r[7] or 0),
                "target_product_sku": r[8],
                "target_product_title": r[9],
                "target_product_price": int(r[10] or 0),
                "notes": r[11],
                "status": r[12],
                "admin_reply": r[13],
                "created_at": r[14].isoformat() if r[14] else None,
            }
            for r in rows
        ]
    }


@router.patch("/admin/integrations/whakoom/offers/{offer_id}")
def whakoom_update_offer(
    offer_id: int,
    body: AdminOfferUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_whakoom_tables(db)
    sets = ["updated_at = now()"]
    params: dict = {"id": offer_id}
    if body.status is not None:
        sets.append("status = :st")
        params["st"] = body.status
    if body.admin_reply is not None:
        sets.append("admin_reply = :ar")
        params["ar"] = body.admin_reply.strip() or None
    db.execute(text(f"UPDATE permuta_trade_offers SET {', '.join(sets)} WHERE id = :id"), params)

    if body.mark_items_obtained:
        ids_str = db.execute(
            text("SELECT offered_wishlist_ids FROM permuta_trade_offers WHERE id = :id"),
            {"id": offer_id},
        ).scalar()
        ids = [int(x) for x in (ids_str or "").split(",") if x.strip().isdigit()]
        if ids:
            db.execute(
                text("UPDATE permuta_wishlist_items SET status = 'conseguido', updated_at = now() WHERE id = ANY(:ids)"),
                {"ids": ids},
            )
    db.commit()
    return {"ok": True}


@router.delete("/admin/integrations/whakoom/offers/{offer_id}")
def whakoom_delete_offer(offer_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_whakoom_tables(db)
    db.execute(text("DELETE FROM permuta_trade_offers WHERE id = :id"), {"id": offer_id})
    db.commit()
    return {"ok": True}
