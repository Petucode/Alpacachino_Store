"""Información editorial de series y tomos (Manga Arg/Mex/Esp/Latam + Cómics).

Fuentes gratuitas (0 créditos de IA):
  - **Whakoom** (`whakoom.com/search?s=...`): mejor base de datos en español para
    mangas de **Argentina (Ivrea Arg, Panini Arg, Ovni), México (Panini Mex, Kamite),
    España y Chile**, además de **cómics y novelas gráficas**.
  - **Listado Manga** (`listadomanga.es/buscar?q=...`): fichas técnicas de ediciones españolas.
  - **League of Comic Geeks** (`leagueofcomicgeeks.com/search?keyword=...`): base global
    para cómics americanos (Marvel, DC, Image, Dark Horse, Vertigo, IDW, BOOM!) y novelas gráficas.
  - **Wikipedia ES API** + **AniList GraphQL API** + **Open Library**: sinopsis, géneros,
    total de tomos y estado de publicación.

Incluye banderas por producto (`include_ref_price_in_desc`, `include_series_info_in_desc`)
para que el admin decida exactamente qué se muestra en la web y qué se sincroniza en
Facebook Marketplace, Instagram y Página de Facebook.
"""

from __future__ import annotations

import html
import logging
import re
import threading
import time
import urllib.parse
import uuid
from typing import Optional

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_admin
from app.db.session import SessionLocal, get_db
from app.models.product import Product

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/series-info", tags=["series-info"])

_SERIES_DDL = """
CREATE TABLE IF NOT EXISTS product_series_info (
    product_id uuid PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    synopsis text,
    genres text,
    total_volumes integer,
    series_status text,
    edition_region text,
    whakoom_url text,
    listadomanga_url text,
    comics_db_url text,
    anilist_url text,
    custom_info_url text,
    source text NOT NULL DEFAULT 'auto',
    include_ref_price_in_desc boolean NOT NULL DEFAULT true,
    include_series_info_in_desc boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);
"""
_ddl_done = False

_enrich_lock = threading.Lock()
_ENRICH_STATE: dict = {
    "running": False,
    "total": 0,
    "done": 0,
    "enriched": 0,
    "errors": 0,
    "current_sku": None,
}

_GENRE_ES = {
    "Action": "Acción",
    "Adventure": "Aventura",
    "Comedy": "Comedia",
    "Drama": "Drama",
    "Ecchi": "Ecchi",
    "Fantasy": "Fantasía",
    "Horror": "Terror",
    "Mahou Shoujo": "Chica mágica",
    "Mecha": "Mecha",
    "Music": "Música",
    "Mystery": "Misterio",
    "Psychological": "Psicológico",
    "Romance": "Romance",
    "Sci-Fi": "Ciencia ficción",
    "Slice of Life": "Recuentos de la vida",
    "Sports": "Deportes",
    "Supernatural": "Sobrenatural",
    "Thriller": "Suspenso",
}

_STATUS_ES = {
    "FINISHED": "Finalizada",
    "RELEASING": "En publicación",
    "HIATUS": "En pausa",
    "CANCELLED": "Cancelada",
    "NOT_YET_RELEASED": "Próximamente",
}

_COMIC_PUBS = ("marvel", "dc", "image", "vertigo", "dark horse", "idw", "boom", "valiant", "unlimited", "salvat", "astiberri", "yermo", "la cupula", "la cúpula")
_ARG_PUBS = ("ivrea arg", "panini arg", "ovni", "utopia", "utopía", "deux", "ivrea")
_MEX_PUBS = ("panini mex", "kamite")
_ESP_PUBS = ("norma", "planeta", "ivrea esp", "panini esp", "milky way", "tomodomo", "arechi", "ecc", "distrito manga", "glenat", "kemuri", "astiberri", "yermo", "la cupula", "la cúpula")
_ENG_PUBS = ("viz", "seven seas", "kodansha", "yen press", "image", "dc comics", "marvel", "dark horse", "idw", "boom")


def ensure_series_info_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_SERIES_DDL))
    db.execute(text("ALTER TABLE product_series_info ENABLE ROW LEVEL SECURITY"))
    db.commit()
    _ddl_done = True


def _clean_series_title(title: str) -> str:
    t = (title or "").split("—")[0].split(" - ")[0].strip()
    t = re.sub(r"\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*\d+.*$", "", t, flags=re.IGNORECASE).strip()
    t = re.sub(r"\b(?:colecci[oó]n\s+completa|completa|integral|edici[oó]n\s+deluxe|deluxe|kanzenban|kazenban|lote|pack)\b", "", t, flags=re.IGNORECASE).strip()
    t = re.sub(r"\s+", " ", t).strip(" -_.,:;")
    return t or (title or "").strip()


def infer_edition_region(publisher: str | None) -> str:
    pl = (publisher or "").lower()
    if any(k in pl for k in _MEX_PUBS):
        return "México"
    if any(k in pl for k in _ARG_PUBS):
        return "Argentina"
    if any(k in pl for k in _ESP_PUBS):
        return "España"
    if any(k in pl for k in _ENG_PUBS):
        return "Inglés / USA"
    return "Chile / Latam"


def is_comic_product(publisher: str | None, category_name: str | None) -> bool:
    cl = (category_name or "").lower()
    pl = (publisher or "").lower()
    if "cómic" in cl or "comic" in cl or "novela gr" in cl:
        return True
    if "manga" in cl or "manhwa" in cl:
        return False
    return any(k in pl for k in _COMIC_PUBS)


def build_series_links(title: str, publisher: str | None = None, category_name: str | None = None) -> dict:
    """Genera URLs directas de referencia para Mangas (Arg/Mex/Esp) y Cómics."""
    base = _clean_series_title(title)
    pub_first = (publisher or "").split(" y ")[0].split(",")[0].strip()
    pub_clean = re.sub(r"\b(?:arg|esp|mex|comics|press)\b", "", pub_first, flags=re.IGNORECASE).strip()
    whakoom_q = base if (not pub_clean or pub_clean.lower() in ("editorial", "sin especificar")) else f"{base} {pub_clean}"
    comic = is_comic_product(publisher, category_name)

    return {
        "edition_region": infer_edition_region(publisher),
        "whakoom_url": f"https://www.whakoom.com/search?{urllib.parse.urlencode({'s': whakoom_q[:80]})}",
        "listadomanga_url": None if comic else f"https://www.listadomanga.es/buscar?{urllib.parse.urlencode({'q': base[:80]})}",
        "comics_db_url": f"https://leagueofcomicgeeks.com/search?{urllib.parse.urlencode({'keyword': base[:80]})}" if comic else None,
    }


def _trim_sentence(raw: str | None, max_len: int = 360) -> str | None:
    if not raw:
        return None
    cleaned = re.sub(r"<[^>]+>", " ", html.unescape(raw))
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return None
    if len(cleaned) <= max_len:
        return cleaned
    cut = cleaned[:max_len]
    for sep in (". ", "! ", "? "):
        idx = cut.rfind(sep)
        if idx >= 120:
            return cut[: idx + 1].strip()
    return cut.rstrip(" ,;:") + "…"


def _fetch_wikipedia_es(series_name: str, is_comic: bool) -> str | None:
    hint = "comic" if is_comic else "manga"
    headers = {"User-Agent": "AlpacachinoStore/1.0 (https://alpacachino-store.vercel.app)"}
    try:
        r = httpx.get(
            "https://es.wikipedia.org/w/api.php",
            params={"action": "query", "list": "search", "srsearch": f"{series_name} {hint}", "format": "json", "srlimit": 3},
            headers=headers,
            timeout=10,
        )
        if r.status_code != 200:
            return None
        hits = ((r.json().get("query") or {}).get("search") or [])
        if not hits:
            return None
        # Verificar coincidencia básica en el título del artículo
        sn_low = re.sub(r"[^a-z0-9]", "", series_name.lower())
        chosen = None
        for h in hits:
            ht = (h.get("title") or "").strip()
            ht_norm = re.sub(r"[^a-z0-9]", "", ht.lower())
            if sn_low[:5] and sn_low[:5] in ht_norm:
                chosen = ht
                break
        if not chosen:
            return None
        sr = httpx.get(
            f"https://es.wikipedia.org/api/rest_v1/page/summary/{urllib.parse.quote(chosen.replace(' ', '_'))}",
            headers=headers,
            timeout=10,
        )
        if sr.status_code != 200:
            return None
        extract = (sr.json() or {}).get("extract")
        return _trim_sentence(extract, 380)
    except Exception:
        return None


def _fetch_anilist_manga(series_name: str) -> dict:
    q = """
    query ($s: String) {
      Media(search: $s, type: MANGA) {
        siteUrl
        volumes
        status
        genres
        description(asHtml: false)
        title { romaji english }
      }
    }
    """
    try:
        r = httpx.post("https://graphql.anilist.co", json={"query": q, "variables": {"s": series_name}}, timeout=10)
        if r.status_code != 200:
            return {}
        media = ((r.json().get("data") or {}).get("Media"))
        if not media:
            return {}
        # Comprobar similitud razonable para evitar falsos positivos
        t_obj = media.get("title") or {}
        cands = [str(t_obj.get("romaji") or ""), str(t_obj.get("english") or "")]
        sn_key = re.sub(r"[^a-z0-9]", "", series_name.lower())[:5]
        if sn_key and not any(sn_key in re.sub(r"[^a-z0-9]", "", c.lower()) for c in cands):
            return {}
        genres_es = [_GENRE_ES.get(g, g) for g in (media.get("genres") or [])[:5]]
        return {
            "anilist_url": media.get("siteUrl"),
            "total_volumes": int(media["volumes"]) if media.get("volumes") else None,
            "series_status": _STATUS_ES.get(media.get("status") or "", None),
            "genres": ", ".join(genres_es) if genres_es else None,
            "synopsis_en": _trim_sentence(media.get("description"), 360),
        }
    except Exception:
        return {}


def fetch_series_metadata(title: str, publisher: str | None = None, category_name: str | None = None) -> dict:
    """Combina enlaces regionales (Whakoom, ListadoManga, League of Comic Geeks) + Wikipedia ES + AniList."""
    base = _clean_series_title(title)
    comic = is_comic_product(publisher, category_name)
    links = build_series_links(title, publisher, category_name)

    synopsis = _fetch_wikipedia_es(base, comic)
    al = {} if comic else _fetch_anilist_manga(base)
    if not synopsis and al.get("synopsis_en"):
        synopsis = al["synopsis_en"]

    return {
        "synopsis": synopsis,
        "genres": al.get("genres"),
        "total_volumes": al.get("total_volumes"),
        "series_status": al.get("series_status") or ("Tomo único" if "único" in (title or "").lower() or "unico" in (title or "").lower() else None),
        "edition_region": links["edition_region"],
        "whakoom_url": links["whakoom_url"],
        "listadomanga_url": links["listadomanga_url"],
        "comics_db_url": links["comics_db_url"],
        "anilist_url": al.get("anilist_url"),
        "custom_info_url": None,
        "source": "auto",
        "include_ref_price_in_desc": True,
        "include_series_info_in_desc": True,
    }


def _series_info_map_for(db: Session, product_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict]:
    if not product_ids:
        return {}
    ensure_series_info_table(db)
    rows = db.execute(
        text(
            "SELECT product_id, synopsis, genres, total_volumes, series_status, edition_region, "
            "       whakoom_url, listadomanga_url, comics_db_url, anilist_url, custom_info_url, "
            "       source, include_ref_price_in_desc, include_series_info_in_desc "
            "FROM product_series_info WHERE product_id = ANY(:pids)"
        ),
        {"pids": product_ids},
    ).all()
    out: dict[uuid.UUID, dict] = {}
    for r in rows:
        pid = r[0] if isinstance(r[0], uuid.UUID) else uuid.UUID(str(r[0]))
        out[pid] = {
            "synopsis": r[1],
            "genres": r[2],
            "total_volumes": int(r[3]) if r[3] is not None else None,
            "series_status": r[4],
            "edition_region": r[5],
            "whakoom_url": r[6],
            "listadomanga_url": r[7],
            "comics_db_url": r[8],
            "anilist_url": r[9],
            "custom_info_url": r[10],
            "source": r[11] or "auto",
            "include_ref_price_in_desc": bool(r[12]) if r[12] is not None else True,
            "include_series_info_in_desc": bool(r[13]) if r[13] is not None else True,
        }
    return out


def upsert_series_info(db: Session, product_id: uuid.UUID, info: dict) -> dict:
    ensure_series_info_table(db)
    db.execute(
        text(
            "INSERT INTO product_series_info ("
            "  product_id, synopsis, genres, total_volumes, series_status, edition_region, "
            "  whakoom_url, listadomanga_url, comics_db_url, anilist_url, custom_info_url, "
            "  source, include_ref_price_in_desc, include_series_info_in_desc, updated_at"
            ") VALUES ("
            "  :pid, :syn, :gen, :tv, :st, :reg, :wh, :lm, :cb, :al, :cu, :src, :irp, :isi, now()"
            ") ON CONFLICT (product_id) DO UPDATE SET "
            "  synopsis = EXCLUDED.synopsis, "
            "  genres = EXCLUDED.genres, "
            "  total_volumes = EXCLUDED.total_volumes, "
            "  series_status = EXCLUDED.series_status, "
            "  edition_region = EXCLUDED.edition_region, "
            "  whakoom_url = EXCLUDED.whakoom_url, "
            "  listadomanga_url = EXCLUDED.listadomanga_url, "
            "  comics_db_url = EXCLUDED.comics_db_url, "
            "  anilist_url = EXCLUDED.anilist_url, "
            "  custom_info_url = EXCLUDED.custom_info_url, "
            "  source = EXCLUDED.source, "
            "  include_ref_price_in_desc = EXCLUDED.include_ref_price_in_desc, "
            "  include_series_info_in_desc = EXCLUDED.include_series_info_in_desc, "
            "  updated_at = now()"
        ),
        {
            "pid": product_id,
            "syn": (info.get("synopsis") or "").strip() or None,
            "gen": (info.get("genres") or "").strip() or None,
            "tv": int(info["total_volumes"]) if info.get("total_volumes") else None,
            "st": (info.get("series_status") or "").strip() or None,
            "reg": (info.get("edition_region") or "").strip() or None,
            "wh": (info.get("whakoom_url") or "").strip() or None,
            "lm": (info.get("listadomanga_url") or "").strip() or None,
            "cb": (info.get("comics_db_url") or "").strip() or None,
            "al": (info.get("anilist_url") or "").strip() or None,
            "cu": (info.get("custom_info_url") or "").strip() or None,
            "src": (info.get("source") or "manual")[:20],
            "irp": bool(info.get("include_ref_price_in_desc", True)),
            "isi": bool(info.get("include_series_info_in_desc", True)),
        },
    )
    return _series_info_map_for(db, [product_id]).get(product_id, info)


def format_ref_price_caption_block(ref_total: int | None, price: int, savings_amt: int | None, savings_pct: int | None, ref_url: str | None) -> str:
    if not ref_total or ref_total <= price or not savings_amt:
        return ""
    ref_s = f"${ref_total:,}".replace(",", ".")
    sav_s = f"${savings_amt:,}".replace(",", ".")
    lines = [f"💰 Referencia Buscalibre: {ref_s} — ¡Ahorras {sav_s} ({savings_pct or 0}% menos)!"]
    if ref_url:
        lines.append(f"Comparar: {ref_url}")
    return "\n".join(lines)


def format_series_info_caption_block(info: dict | None) -> str:
    if not info:
        return ""
    parts: list[str] = []
    syn = (info.get("synopsis") or "").strip()
    if syn:
        short_syn = _trim_sentence(syn, 240)
        parts.append(f"📖 Sobre la serie:\n{short_syn}")
    meta = []
    if info.get("genres"):
        meta.append(f"Géneros: {info['genres']}")
    if info.get("total_volumes"):
        st = f" ({info['series_status']})" if info.get("series_status") else ""
        meta.append(f"Tomos totales: {info['total_volumes']}{st}")
    elif info.get("series_status"):
        meta.append(f"Estado: {info['series_status']}")
    if info.get("edition_region"):
        meta.append(f"Edición: {info['edition_region']}")
    if meta:
        parts.append(" · ".join(meta))
    best_link = info.get("custom_info_url") or info.get("whakoom_url") or info.get("listadomanga_url") or info.get("comics_db_url")
    if best_link:
        parts.append(f"Más info del tomo y serie: {best_link}")
    return "\n".join(parts)


# ── Admin Endpoints ──────────────────────────────────────────────────────────

class LookupBody(BaseModel):
    title: str
    publisher: Optional[str] = None
    category_name: Optional[str] = None


class EnrichAllBody(BaseModel):
    only_missing: bool = True


@router.get("/status")
def get_series_info_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_series_info_table(db)
    row = db.execute(
        text(
            "SELECT "
            "  COUNT(p.id) FILTER (WHERE p.is_active = true), "
            "  COUNT(s.product_id) FILTER (WHERE p.is_active = true), "
            "  COUNT(s.product_id) FILTER (WHERE p.is_active = true AND s.synopsis IS NOT NULL AND s.synopsis <> '') "
            "FROM products p LEFT JOIN product_series_info s ON s.product_id = p.id"
        )
    ).first()
    with _enrich_lock:
        job = dict(_ENRICH_STATE)
    return {
        "total_active": int(row[0] or 0) if row else 0,
        "with_series_info": int(row[1] or 0) if row else 0,
        "with_synopsis": int(row[2] or 0) if row else 0,
        "job": job,
    }


@router.post("/lookup")
def lookup_series_info(body: LookupBody = Body(...), _=Depends(require_admin)):
    if not body.title.strip():
        raise HTTPException(400, "El título es obligatorio.")
    data = fetch_series_metadata(body.title.strip(), body.publisher, body.category_name)
    return {"ok": True, "series_info": data}


@router.post("/enrich-product/{product_id}")
def enrich_single_product(product_id: str, db: Session = Depends(get_db), _=Depends(require_admin)):
    try:
        pid = uuid.UUID(product_id)
    except ValueError:
        raise HTTPException(400, "ID inválido")
    product = db.query(Product).options(joinedload(Product.category)).filter(Product.id == pid).first()
    if not product:
        raise HTTPException(404, "Producto no encontrado")
    meta = fetch_series_metadata(product.title, product.publisher, product.category.name if product.category else None)
    saved = upsert_series_info(db, product.id, meta)
    db.commit()
    return {"ok": True, "sku": product.sku, "series_info": saved}


def _bg_enrich_all_worker(only_missing: bool) -> None:
    with _enrich_lock:
        _ENRICH_STATE.update({"running": True, "total": 0, "done": 0, "enriched": 0, "errors": 0, "current_sku": None})
    db = SessionLocal()
    try:
        ensure_series_info_table(db)
        if only_missing:
            rows = db.execute(
                text(
                    "SELECT p.id, p.sku, p.title, p.publisher, c.name "
                    "FROM products p "
                    "LEFT JOIN categories c ON c.id = p.category_id "
                    "LEFT JOIN product_series_info s ON s.product_id = p.id "
                    "WHERE p.is_active = true AND (s.product_id IS NULL OR s.synopsis IS NULL OR s.synopsis = '') "
                    "ORDER BY p.sku"
                )
            ).all()
        else:
            rows = db.execute(
                text(
                    "SELECT p.id, p.sku, p.title, p.publisher, c.name "
                    "FROM products p LEFT JOIN categories c ON c.id = p.category_id "
                    "WHERE p.is_active = true ORDER BY p.sku"
                )
            ).all()
        with _enrich_lock:
            _ENRICH_STATE["total"] = len(rows)

        for pid_raw, sku, title, pub, cat_name in rows:
            with _enrich_lock:
                _ENRICH_STATE["current_sku"] = sku
            try:
                pid = pid_raw if isinstance(pid_raw, uuid.UUID) else uuid.UUID(str(pid_raw))
                meta = fetch_series_metadata(title, pub, cat_name)
                upsert_series_info(db, pid, meta)
                db.commit()
                with _enrich_lock:
                    _ENRICH_STATE["enriched"] += 1
            except Exception as exc:
                db.rollback()
                logger.warning("Enrich error %s: %s", sku, exc)
                with _enrich_lock:
                    _ENRICH_STATE["errors"] += 1
            with _enrich_lock:
                _ENRICH_STATE["done"] += 1
            time.sleep(0.55)
    finally:
        with _enrich_lock:
            _ENRICH_STATE["running"] = False
            _ENRICH_STATE["current_sku"] = None
        db.close()


@router.post("/enrich-all")
def enrich_all_products(body: EnrichAllBody = Body(default=EnrichAllBody()), _=Depends(require_admin)):
    with _enrich_lock:
        if _ENRICH_STATE.get("running"):
            return {"ok": True, "started": False, "message": "Ya hay un enriquecimiento en curso."}
    threading.Thread(target=_bg_enrich_all_worker, args=(body.only_missing,), daemon=True).start()
    return {"ok": True, "started": True}
