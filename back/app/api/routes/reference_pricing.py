"""Precios de referencia por tomo y enlaces de afiliado de Buscalibre Chile.

Permite:
  - Detectar automáticamente cada tomo de un lote (incluyendo lotes multi-editorial).
  - Estimar el precio retail de referencia en Buscalibre Chile por editorial/formato
    (sin scraping ni bypass anti-bot; editable desde el panel Admin o vía Excel).
  - Añadir automáticamente el código de afiliado ``?afiliado=eca8fc2a1ffd96a20372``
    a cada enlace saliente hacia Buscalibre.
  - Exportar/importar un Excel para afinar precios exactos cuando se desee
    (``ref_source='buscalibre_exact'``, que nunca es sobrescrito por el cálculo automático).
"""

from __future__ import annotations

import io
import json
import logging
import re
import urllib.parse
from decimal import Decimal
from typing import Optional

from fastapi import APIRouter, Body, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_admin
from app.db.session import get_db
from app.models.product import Product

logger = logging.getLogger(__name__)

router = APIRouter(tags=["buscalibre"])

DEFAULT_AFFILIATE_ID = "eca8fc2a1ffd96a20372"

DEFAULT_EDITORIAL_PRICES: dict[str, int] = {
    "ivrea arg": 11990,
    "ivrea esp": 13990,
    "ivrea": 11990,
    "panini mex": 11990,
    "panini arg": 11490,
    "panini esp": 13990,
    "panini": 11990,
    "norma": 14990,
    "planeta": 14990,
    "planeta comic": 14990,
    "ecc": 15990,
    "milky way": 13990,
    "ovni press": 12990,
    "viz media": 15990,
    "viz": 15990,
    "seven seas": 16990,
    "kodansha": 16990,
    "yen press": 17990,
    "glenat": 13990,
    "kamite": 12990,
    "distrito manga": 13990,
    "arechi": 13990,
    "kemuri": 12990,
    "tomodomo": 13990,
    "image comics": 18990,
    "dc comics": 19990,
    "marvel": 19990,
    "vertigo": 19990,
    "dark horse": 18990,
    "idw": 18990,
    "boom! studios": 17990,
    "valiant": 16990,
    "unlimited": 14990,
    "salvat": 16990,
    "debolsillo": 15990,
    "astiberri": 21990,
    "la cupula": 19990,
    "yermo": 22990,
    "kanzenban_deluxe": 22990,
    "integral_omnibus": 26990,
    "artbook_fanbook": 27990,
    "novela_grafica": 21990,
    "comic_default": 17990,
    "default_manga": 12990,
}

_CFG_DDL = """
CREATE TABLE IF NOT EXISTS reference_pricing_config (
    id integer PRIMARY KEY DEFAULT 1,
    affiliate_id text NOT NULL DEFAULT 'eca8fc2a1ffd96a20372',
    show_on_catalog boolean NOT NULL DEFAULT true,
    show_affiliate_links boolean NOT NULL DEFAULT true,
    editorial_defaults_json text NOT NULL,
    check_schedule text NOT NULL DEFAULT 'manual',
    commission_rate_pct numeric(5,2) NOT NULL DEFAULT 5.00,
    updated_at timestamptz NOT NULL DEFAULT now()
);
"""
_EXTRA_DDLS = [
    "ALTER TABLE reference_pricing_config ADD COLUMN IF NOT EXISTS check_schedule text NOT NULL DEFAULT 'manual'",
    "ALTER TABLE reference_pricing_config ADD COLUMN IF NOT EXISTS commission_rate_pct numeric(5,2) NOT NULL DEFAULT 5.00",
    """
    CREATE TABLE IF NOT EXISTS buscalibre_affiliate_clicks (
        id serial PRIMARY KEY,
        sku text,
        product_title text,
        volume_label text,
        source text NOT NULL DEFAULT 'product_banner',
        is_sold_item boolean NOT NULL DEFAULT false,
        target_url text,
        clicked_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS buscalibre_affiliate_payouts (
        id serial PRIMARY KEY,
        period_label text NOT NULL,
        reported_clicks integer NOT NULL DEFAULT 0,
        confirmed_sales integer NOT NULL DEFAULT 0,
        commission_clp integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'pendiente',
        notes text,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS buscalibre_watchlist (
        id serial PRIMARY KEY,
        title text NOT NULL,
        volume_label text,
        publisher text,
        isbn text,
        source text NOT NULL DEFAULT 'manual',
        target_price_clp integer NOT NULL DEFAULT 9000,
        last_seen_price_clp integer,
        discount_pct integer,
        buscalibre_url text,
        status text NOT NULL DEFAULT 'watching',
        notes text,
        last_checked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
    )
    """,
    "ALTER TABLE buscalibre_affiliate_clicks ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE buscalibre_affiliate_payouts ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE buscalibre_watchlist ENABLE ROW LEVEL SECURITY",
]
_ddl_done = False


def ensure_ref_pricing_table(db: Session) -> None:
    global _ddl_done
    if _ddl_done:
        return
    db.execute(text(_CFG_DDL))
    db.execute(text("ALTER TABLE reference_pricing_config ENABLE ROW LEVEL SECURITY"))
    for stmt in _EXTRA_DDLS:
        db.execute(text(stmt))
    row = db.execute(text("SELECT id FROM reference_pricing_config WHERE id = 1")).first()
    if not row:
        db.execute(
            text(
                "INSERT INTO reference_pricing_config (id, affiliate_id, editorial_defaults_json) "
                "VALUES (1, :aff, :defs) ON CONFLICT (id) DO NOTHING"
            ),
            {"aff": DEFAULT_AFFILIATE_ID, "defs": json.dumps(DEFAULT_EDITORIAL_PRICES, ensure_ascii=False)},
        )
    db.commit()
    _ddl_done = True


def get_ref_pricing_config(db: Session) -> dict:
    ensure_ref_pricing_table(db)
    row = db.execute(
        text(
            "SELECT affiliate_id, show_on_catalog, show_affiliate_links, editorial_defaults_json, "
            "       COALESCE(check_schedule, 'manual'), COALESCE(commission_rate_pct, 5.00), updated_at "
            "FROM reference_pricing_config WHERE id = 1"
        )
    ).first()
    if not row:
        return {
            "affiliate_id": DEFAULT_AFFILIATE_ID,
            "show_on_catalog": True,
            "show_affiliate_links": True,
            "editorial_defaults": dict(DEFAULT_EDITORIAL_PRICES),
            "check_schedule": "manual",
            "commission_rate_pct": 5.0,
            "updated_at": None,
        }
    try:
        defs = json.loads(row[3] or "{}")
        if not isinstance(defs, dict):
            defs = dict(DEFAULT_EDITORIAL_PRICES)
    except Exception:
        defs = dict(DEFAULT_EDITORIAL_PRICES)
    merged = dict(DEFAULT_EDITORIAL_PRICES)
    for k, v in defs.items():
        try:
            merged[str(k).strip().lower()] = max(0, int(v))
        except Exception:
            pass
    return {
        "affiliate_id": (row[0] or DEFAULT_AFFILIATE_ID).strip(),
        "show_on_catalog": bool(row[1]),
        "show_affiliate_links": bool(row[2]),
        "editorial_defaults": merged,
        "check_schedule": str(row[4] or "manual"),
        "commission_rate_pct": float(row[5] if row[5] is not None else 5.0),
        "updated_at": row[6].isoformat() if row[6] else None,
    }


def ensure_buscalibre_affiliate_url(url: str | None, affiliate_id: str | None = None) -> str | None:
    """Inyecta o actualiza ``afiliado=<id>`` en cualquier URL de buscalibre.cl."""
    if not url or not str(url).strip():
        return None
    raw = str(url).strip()
    aff = (affiliate_id or DEFAULT_AFFILIATE_ID).strip()
    if not aff or "buscalibre" not in raw.lower():
        return raw
    try:
        parts = urllib.parse.urlsplit(raw)
        qs = urllib.parse.parse_qs(parts.query, keep_blank_values=False)
        qs["afiliado"] = [aff]
        new_query = urllib.parse.urlencode(qs, doseq=True)
        return urllib.parse.urlunsplit((parts.scheme or "https", parts.netloc, parts.path, new_query, parts.fragment))
    except Exception:
        sep = "&" if "?" in raw else "?"
        return f"{raw}{sep}afiliado={urllib.parse.quote(aff)}"


def _clean_series_title(title: str) -> str:
    t = (title or "").split("—")[0].split(" - ")[0].strip()
    t = re.sub(r"\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*\d+.*$", "", t, flags=re.IGNORECASE).strip()
    t = re.sub(r"\b(?:colecci[oó]n\s+completa|completa|lote|pack)\b", "", t, flags=re.IGNORECASE).strip()
    t = re.sub(r"\s+", " ", t).strip(" -_.,:;")
    return t or (title or "").strip()


def build_buscalibre_search_url(
    title: str,
    volume_label: str | None = None,
    publisher: str | None = None,
    affiliate_id: str | None = None,
) -> str:
    """Construye una URL limpia de búsqueda en Buscalibre Chile con parámetro de afiliado."""
    aff = (affiliate_id or DEFAULT_AFFILIATE_ID).strip()
    base = _clean_series_title(title)
    parts = [base]
    if volume_label:
        vl = volume_label.strip()
        m_num = re.search(r"(\d{1,3})", vl)
        if m_num:
            parts.append(m_num.group(1))
        elif "unico" not in vl.lower() and "único" not in vl.lower():
            parts.append(vl)
    if publisher:
        pub_first = publisher.split(" y ")[0].split(",")[0].strip()
        pub_clean = re.sub(r"\b(?:arg|esp|mex|comics)\b", "", pub_first, flags=re.IGNORECASE).strip()
        if pub_clean and pub_clean.lower() not in ("editorial", "sin especificar"):
            parts.append(pub_clean)
    query = re.sub(r"\s+", " ", " ".join(p for p in parts if p)).strip()[:90]
    params = urllib.parse.urlencode({"q": query, "afiliado": aff})
    return f"https://www.buscalibre.cl/libros/search?{params}"


_PUB_NORMALIZE = {
    "ivrea": "Ivrea Arg",
    "viz": "VIZ Media",
    "image": "Image Comics",
    "dc": "DC Comics",
    "boom": "BOOM! Studios",
    "boom studios": "BOOM! Studios",
    "ovni": "Ovni Press",
    "planeta comic": "Planeta",
    "planeta cómic": "Planeta",
    "panini": "Panini",
}


def _norm_pub(raw: str | None) -> str | None:
    if not raw or not raw.strip():
        return None
    low = raw.strip().lower()
    return _PUB_NORMALIZE.get(low, raw.strip())


def _extract_nums(seg: str) -> tuple[str, list[str]] | None:
    pref = "Vol" if re.search(r"\bvols?\.?\b", seg, flags=re.IGNORECASE) else "Tomo"
    m_rng = re.search(r"(\d{1,3})\s+(?:al|a|hasta)\s+(\d{1,3})", seg, flags=re.IGNORECASE)
    if m_rng:
        a, b = int(m_rng.group(1)), int(m_rng.group(2))
        if 0 < a <= b and b - a <= 40:
            return pref, [str(i) for i in range(a, b + 1)]
    nums = list(dict.fromkeys([n for n in re.findall(r"\d{1,3}", seg) if 0 < int(n) < 300]))[:40]
    if nums:
        return pref, nums
    return None


def estimate_volume_ref_price(
    *,
    title: str,
    publisher: str | None,
    language: str = "Español",
    category_name: str | None = None,
    editorial_defaults: dict[str, int] | None = None,
    unit_price: int = 0,
) -> int:
    """Estima el precio retail en Buscalibre Chile para un solo tomo según editorial y formato."""
    defs = editorial_defaults or DEFAULT_EDITORIAL_PRICES
    t_low = (title or "").lower()
    p_low = (publisher or "").lower().strip()
    c_low = (category_name or "").lower().strip()

    # 1) Detectar formato especial prioritario
    if any(k in t_low for k in ("artbook", "fanbook", "illustration book", "guía oficial", "guia oficial")):
        base = defs.get("artbook_fanbook", 27990)
    elif any(k in t_low for k in ("integral", "omnibus", "ómnibus", "complete story", "compendium", "colección completa" if "tomos" not in t_low else "__never__")):
        base = defs.get("integral_omnibus", 26990)
    elif any(k in t_low for k in ("kanzenban", "kazenban", "deluxe", "maximum", "big", "2 en 1", "2en1", "edición de lujo", "edicion de lujo", "bunko")):
        base = defs.get("kanzenban_deluxe", 22990)
    elif "novela gr" in c_low or "novela gr" in t_low:
        base = defs.get("novela_grafica", 21990)
    else:
        base = 0
        # 2) Match exacto o parcial por editorial
        if p_low in defs:
            base = defs[p_low]
        else:
            for k in sorted(defs.keys(), key=len, reverse=True):
                if k in ("default_manga", "comic_default", "kanzenban_deluxe", "integral_omnibus", "artbook_fanbook", "novela_grafica"):
                    continue
                if k and k in p_low:
                    base = defs[k]
                    break
        if not base:
            if "cómic" in c_low or "comic" in c_low:
                base = defs.get("comic_default", 17990)
            else:
                base = defs.get("default_manga", 12990)

    # 3) Ajuste por idioma inglés si la editorial no es nativa inglesa
    if (language or "").lower().startswith("ingl") and not any(k in p_low for k in ("viz", "seven seas", "kodansha", "yen press", "image", "dc", "marvel", "dark horse", "idw", "boom")):
        base = int(round(base * 1.15))

    # Redondeo a $X.990 para consistencia retail Chile
    rounded = max(4990, int(round((base + 10) / 1000.0) * 1000) - 10)
    if unit_price > 0 and rounded < unit_price:
        # Si es una edición rara/cara cuyo unit_price ya supera el estándar editorial
        return int(round(unit_price * 1.18 / 500.0) * 500)
    return rounded


def detect_volumes_from_product(
    *,
    title: str,
    publisher: str | None,
    lot_price: int,
    category_name: str | None = None,
    cfg: dict | None = None,
) -> list[dict]:
    """Detecta cada tomo individual desde el título del producto (mismas reglas que EditorTomosLote.tsx)."""
    t = title or ""
    default_pub = _norm_pub(publisher)
    defs = (cfg or {}).get("editorial_defaults") or DEFAULT_EDITORIAL_PRICES
    aff = (cfg or {}).get("affiliate_id") or DEFAULT_AFFILIATE_ID

    detected: list[tuple[str, str | None]] = []

    # 1. Patrón "1 al 17 (Norma) y 18 al 20 (Panini Mex)"
    for m in re.finditer(r"((?:tomos?|vols?\.?\s*)?\d{1,3}(?:\s*(?:al|a|hasta|-|,|y)\s*\d{1,3})*)\s*\(([^)]{2,30})\)", t, flags=re.IGNORECASE):
        parsed = _extract_nums(m.group(1))
        pub = _norm_pub(m.group(2))
        if parsed and pub:
            pref, nums = parsed
            for n in nums:
                detected.append((f"{pref} {n}", pub))

    # 2. Patrón "Ivrea Tomos 15-16 y VIZ Vol 1"
    if not detected:
        rx_pb = (
            r"\b(Ivrea(?:\s+(?:Arg|Esp))?|Panini(?:\s+(?:Mex|Arg|Esp))?|Norma|Planeta(?:\s+C[oó]mic)?|"
            r"ECC|Milky\s+Way|Ovni\s+Press|VIZ(?:\s+Media)?|Seven\s+Seas|Kodansha|Yen\s+Press|"
            r"Image(?:\s+Comics)?|DC(?:\s+Comics)?|Marvel|Vertigo|Dark\s+Horse|IDW|BOOM!?\s+Studios?|"
            r"Valiant|Unlimited|Salvat|DeBolsillo|Glenat|Kamite|Astiberri|Yermo|Deux)\s+"
            r"(?:tomos?|vols?\.?|n[uú]meros?)\s*(\d{1,3}(?:\s*(?:al|a|hasta|-|,)\s*\d{1,3})*)"
        )
        for m in re.finditer(rx_pb, t, flags=re.IGNORECASE):
            pub = _norm_pub(m.group(1))
            parsed = _extract_nums(m.group(2))
            if parsed and pub:
                pref = "Vol" if re.search(r"\bvols?\.?\b", m.group(0), flags=re.IGNORECASE) else "Tomo"
                for n in parsed[1]:
                    detected.append((f"{pref} {n}", pub))

    # 3. Rangos simples: "Tomos 1 al 10"
    if not detected:
        m_r = re.search(r"\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*(\d{1,3})\s+(?:al|a|hasta)\s+(\d{1,3})\b", t, flags=re.IGNORECASE)
        if m_r:
            a, b = int(m_r.group(1)), int(m_r.group(2))
            if 0 < a <= b and b - a <= 40:
                for i in range(a, b + 1):
                    detected.append((f"Tomo {i}", default_pub))

    # 4. Lista simple: "Tomos 1-2-3-4" o "Tomos 1, 2, 5"
    if not detected:
        m_l = re.search(r"\b(?:tomos?|vols?\.?|n[uú]meros?)\s*([\d]+(?:\s*(?:[-,]|y)\s*\d+)+)\b", t, flags=re.IGNORECASE)
        if m_l:
            nums = list(dict.fromkeys(re.findall(r"\d+", m_l.group(1))))[:40]
            for n in nums:
                detected.append((f"Tomo {n}", default_pub))

    # 5. Tomo / Vol individual
    if not detected:
        m_u = re.search(r"\b(tomo|vol\.?)\s*(\d{1,3})\b", t, flags=re.IGNORECASE)
        if m_u:
            pref = "Vol" if m_u.group(1).lower().startswith("vol") else "Tomo"
            detected.append((f"{pref} {m_u.group(2)}", default_pub))

    if not detected:
        detected.append(("Tomo único", default_pub))

    t_low = t.lower()
    unit_suggested = max(500, int(round((lot_price / len(detected)) / 500.0) * 500)) if lot_price > 0 else 0
    out: list[dict] = []
    for pos, (label, pub) in enumerate(detected):
        p_low = (pub or "").lower()
        if "japon" in t_low or "japanese" in t_low:
            lang = "Japonés"
        elif "ingl" in t_low or "english" in t_low or any(k in p_low for k in ("viz", "seven seas", "image", "kodansha", "yen press", "dark horse", "idw", "boom")):
            lang = "Inglés"
        else:
            lang = "Español"

        ref_p = estimate_volume_ref_price(
            title=title,
            publisher=pub,
            language=lang,
            category_name=category_name,
            editorial_defaults=defs,
            unit_price=unit_suggested,
        )
        ref_u = build_buscalibre_search_url(title, label, pub, affiliate_id=aff)
        out.append({
            "volume_label": label,
            "publisher": pub,
            "language": lang,
            "unit_price": unit_suggested,
            "condition": "Buen estado",
            "details": None,
            "is_sold": False,
            "ref_price": ref_p,
            "ref_url": ref_u,
            "ref_source": "buscalibre_editorial",
            "position": pos,
        })
    return out


def compute_ref_metrics(
    product_price: int,
    product_title: str,
    product_publisher: str | None,
    lot_items: list[dict],
    affiliate_id: str | None = None,
) -> dict:
    """Calcula total de referencia Buscalibre, ahorro en CLP/% y URL afiliada principal."""
    aff = (affiliate_id or DEFAULT_AFFILIATE_ID).strip()
    pool = [it for it in lot_items if not it.get("is_sold")] or lot_items
    with_ref = [it for it in pool if (it.get("ref_price") or 0) > 0]
    if not with_ref:
        return {
            "ref_total_price": None,
            "savings_amount": None,
            "savings_percent": None,
            "ref_url": build_buscalibre_search_url(product_title, None, product_publisher, aff) if product_title else None,
            "ref_volumes_count": 0,
        }

    ref_total = int(sum(int(it["ref_price"]) for it in with_ref))
    price_int = max(0, int(product_price or 0))
    savings_amt = max(0, ref_total - price_int) if price_int > 0 else 0
    savings_pct = int(round((savings_amt / ref_total) * 100)) if (ref_total > 0 and savings_amt > 0) else 0

    if len(with_ref) == 1 and with_ref[0].get("ref_url"):
        top_url = ensure_buscalibre_affiliate_url(with_ref[0]["ref_url"], aff)
    else:
        top_url = build_buscalibre_search_url(product_title, None, product_publisher, aff)

    return {
        "ref_total_price": ref_total,
        "savings_amount": savings_amt if savings_amt > 0 else None,
        "savings_percent": savings_pct if savings_pct > 0 else None,
        "ref_url": top_url,
        "ref_volumes_count": len(with_ref),
    }


def auto_populate_product_lot_references(
    db: Session,
    product: Product,
    *,
    cfg: dict | None = None,
    overwrite_editorial: bool = False,
) -> tuple[bool, int]:
    """Crea o completa `product_lot_items` con precios de referencia Buscalibre y enlaces de afiliado."""
    from app.api.routes.products import ensure_lot_items_table

    ensure_lot_items_table(db)
    cfg = cfg or get_ref_pricing_config(db)
    aff = cfg["affiliate_id"]
    defs = cfg["editorial_defaults"]
    cat_name = product.category.name if getattr(product, "category", None) else None

    existing = db.execute(
        text(
            "SELECT id, volume_label, publisher, COALESCE(language, 'Español'), unit_price, "
            "       ref_price, ref_url, COALESCE(ref_source, 'buscalibre') "
            "FROM product_lot_items WHERE product_id = :pid ORDER BY position ASC, id ASC"
        ),
        {"pid": product.id},
    ).all()

    if not existing:
        vols = detect_volumes_from_product(
            title=product.title,
            publisher=product.publisher,
            lot_price=int(product.price or 0),
            category_name=cat_name,
            cfg=cfg,
        )
        for v in vols:
            db.execute(
                text(
                    "INSERT INTO product_lot_items "
                    "(product_id, volume_label, publisher, language, unit_price, condition, "
                    " is_sold, position, ref_price, ref_url, ref_source, ref_updated_at, updated_at) "
                    "VALUES (:pid, :lbl, :pub, :lang, :up, 'Buen estado', false, :pos, :rp, :ru, :rs, now(), now())"
                ),
                {
                    "pid": product.id,
                    "lbl": v["volume_label"][:80],
                    "pub": v["publisher"],
                    "lang": v["language"],
                    "up": v["unit_price"],
                    "pos": v["position"],
                    "rp": v["ref_price"],
                    "ru": v["ref_url"],
                    "rs": v["ref_source"],
                },
            )
        return True, len(vols)

    updated_any = 0
    for r_id, v_lbl, v_pub, v_lang, v_up, cur_rp, cur_ru, cur_rs in existing:
        # Nunca pisar precios verificados manualmente o exactos de Buscalibre
        if cur_rs in ("manual", "buscalibre_exact"):
            if cur_ru and aff not in cur_ru:
                new_u = ensure_buscalibre_affiliate_url(cur_ru, aff)
                db.execute(text("UPDATE product_lot_items SET ref_url = :ru WHERE id = :id"), {"ru": new_u, "id": r_id})
                updated_any += 1
            continue

        need_rp = (cur_rp is None or int(cur_rp or 0) <= 0) or overwrite_editorial
        need_ru = (not cur_ru) or overwrite_editorial or (aff not in str(cur_ru))
        if not need_rp and not need_ru:
            continue

        new_rp = cur_rp
        if need_rp:
            new_rp = estimate_volume_ref_price(
                title=product.title,
                publisher=v_pub or product.publisher,
                language=v_lang or "Español",
                category_name=cat_name,
                editorial_defaults=defs,
                unit_price=int(v_up or 0),
            )
        new_ru = (
            ensure_buscalibre_affiliate_url(cur_ru, aff)
            if (cur_ru and not overwrite_editorial)
            else build_buscalibre_search_url(product.title, v_lbl, v_pub or product.publisher, affiliate_id=aff)
        )
        db.execute(
            text(
                "UPDATE product_lot_items "
                "SET ref_price = :rp, ref_url = :ru, ref_source = 'buscalibre_editorial', ref_updated_at = now(), updated_at = now() "
                "WHERE id = :id"
            ),
            {"rp": new_rp, "ru": new_ru, "id": r_id},
        )
        updated_any += 1
    return False, updated_any


# ── Admin Endpoints ──────────────────────────────────────────────────────────

class RefPricingConfigUpdate(BaseModel):
    affiliate_id: Optional[str] = None
    show_on_catalog: Optional[bool] = None
    show_affiliate_links: Optional[bool] = None
    editorial_defaults: Optional[dict[str, int]] = None
    check_schedule: Optional[str] = Field(default=None, pattern="^(manual|daily|weekly)$")
    commission_rate_pct: Optional[float] = Field(default=None, ge=0, le=50)


class AutoPopulateBody(BaseModel):
    overwrite_editorial: bool = False


class TrackClickBody(BaseModel):
    sku: Optional[str] = Field(default=None, max_length=60)
    product_title: Optional[str] = Field(default=None, max_length=220)
    volume_label: Optional[str] = Field(default=None, max_length=100)
    source: str = Field(default="product_banner", max_length=40)
    is_sold_item: bool = False
    target_url: Optional[str] = Field(default=None, max_length=700)


class PayoutCreateBody(BaseModel):
    period_label: str = Field(..., min_length=2, max_length=60)
    reported_clicks: int = Field(default=0, ge=0)
    confirmed_sales: int = Field(default=0, ge=0)
    commission_clp: int = Field(default=0, ge=0)
    status: str = Field(default="pendiente", pattern="^(pendiente|pagado)$")
    notes: Optional[str] = Field(default=None, max_length=400)


class BuildLinkBody(BaseModel):
    raw_url_or_query: str = Field(..., min_length=1, max_length=500)
    volume_label: Optional[str] = Field(default=None, max_length=80)
    publisher: Optional[str] = Field(default=None, max_length=80)


class WatchlistCreateBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    volume_label: Optional[str] = Field(default=None, max_length=80)
    publisher: Optional[str] = Field(default=None, max_length=100)
    isbn: Optional[str] = Field(default=None, max_length=30)
    source: str = Field(default="manual", max_length=40)
    target_price_clp: int = Field(default=9000, ge=0)
    last_seen_price_clp: Optional[int] = Field(default=None, ge=0)
    buscalibre_url: Optional[str] = Field(default=None, max_length=600)
    notes: Optional[str] = Field(default=None, max_length=400)


class WatchlistUpdateBody(BaseModel):
    target_price_clp: Optional[int] = Field(default=None, ge=0)
    last_seen_price_clp: Optional[int] = Field(default=None, ge=0)
    buscalibre_url: Optional[str] = Field(default=None, max_length=600)
    status: Optional[str] = Field(default=None, pattern="^(watching|deal_found|bought|paused)$")
    notes: Optional[str] = Field(default=None, max_length=400)


class WatchlistBulkBody(BaseModel):
    items: list[WatchlistCreateBody] = Field(..., min_length=1, max_length=50)


@router.get("/admin/integrations/buscalibre/status")
def get_buscalibre_status(db: Session = Depends(get_db), _=Depends(require_admin)):
    from app.api.routes.products import ensure_lot_items_table

    ensure_lot_items_table(db)
    cfg = get_ref_pricing_config(db)

    stats = db.execute(
        text(
            "SELECT "
            "  COUNT(DISTINCT p.id) FILTER (WHERE p.is_active = true) AS total_active, "
            "  COUNT(DISTINCT p.id) FILTER (WHERE p.is_active = true AND li.id IS NOT NULL) AS with_lots, "
            "  COUNT(DISTINCT p.id) FILTER (WHERE p.is_active = true AND li.ref_price > 0) AS with_ref, "
            "  COUNT(li.id) FILTER (WHERE p.is_active = true AND li.ref_source IN ('manual', 'buscalibre_exact')) AS exact_cnt, "
            "  COALESCE(SUM(li.ref_price) FILTER (WHERE p.is_active = true AND NOT li.is_sold AND li.ref_price > 0), 0) AS total_ref_val "
            "FROM products p "
            "LEFT JOIN product_lot_items li ON li.product_id = p.id"
        )
    ).first()

    total_store_val = int(
        db.execute(
            text(
                "SELECT COALESCE(SUM(p.price), 0) FROM products p "
                "WHERE p.is_active = true AND EXISTS ("
                "  SELECT 1 FROM product_lot_items li WHERE li.product_id = p.id AND li.ref_price > 0"
                ")"
            )
        ).scalar()
        or 0
    )
    total_ref_val = int(stats[4] or 0) if stats else 0
    total_savings = max(0, total_ref_val - total_store_val)
    avg_pct = int(round((total_savings / total_ref_val) * 100)) if total_ref_val > 0 and total_savings > 0 else 0

    aff_row = db.execute(
        text(
            "SELECT "
            "  (SELECT count(*) FROM buscalibre_affiliate_clicks), "
            "  (SELECT count(*) FROM buscalibre_affiliate_clicks WHERE clicked_at >= now() - interval '7 days'), "
            "  (SELECT count(*) FROM buscalibre_affiliate_clicks WHERE clicked_at >= now() - interval '30 days'), "
            "  (SELECT count(*) FROM buscalibre_affiliate_clicks WHERE is_sold_item = true), "
            "  (SELECT COALESCE(sum(commission_clp), 0) FROM buscalibre_affiliate_payouts), "
            "  (SELECT COALESCE(sum(confirmed_sales), 0) FROM buscalibre_affiliate_payouts), "
            "  (SELECT count(*) FROM buscalibre_watchlist WHERE status IN ('watching', 'deal_found')), "
            "  (SELECT count(*) FROM buscalibre_watchlist WHERE status = 'deal_found')"
        )
    ).first()

    return {
        "config": cfg,
        "summary": {
            "total_active": int(stats[0] or 0) if stats else 0,
            "with_lot_items": int(stats[1] or 0) if stats else 0,
            "with_ref_price": int(stats[2] or 0) if stats else 0,
            "exact_verified_count": int(stats[3] or 0) if stats else 0,
            "total_store_value": total_store_val,
            "total_ref_value": total_ref_val,
            "total_savings": total_savings,
            "avg_savings_percent": avg_pct,
        },
        "affiliate_stats": {
            "clicks_total": int(aff_row[0] or 0) if aff_row else 0,
            "clicks_7d": int(aff_row[1] or 0) if aff_row else 0,
            "clicks_30d": int(aff_row[2] or 0) if aff_row else 0,
            "clicks_sold_items": int(aff_row[3] or 0) if aff_row else 0,
            "total_commission_clp": int(aff_row[4] or 0) if aff_row else 0,
            "confirmed_sales_total": int(aff_row[5] or 0) if aff_row else 0,
            "watchlist_total": int(aff_row[6] or 0) if aff_row else 0,
            "watchlist_deals": int(aff_row[7] or 0) if aff_row else 0,
        },
        "affiliate_home_url": f"https://www.buscalibre.cl?afiliado={cfg['affiliate_id']}",
        "affiliate_portal_url": "https://www.buscalibre.cl/afiliados",
    }


@router.put("/admin/integrations/buscalibre/config")
def update_buscalibre_config(
    body: RefPricingConfigUpdate = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    data = body.model_dump(exclude_unset=True)
    new_aff = (data.get("affiliate_id") or cfg["affiliate_id"]).strip() or DEFAULT_AFFILIATE_ID
    show_cat = cfg["show_on_catalog"] if data.get("show_on_catalog") is None else bool(data["show_on_catalog"])
    show_lnk = cfg["show_affiliate_links"] if data.get("show_affiliate_links") is None else bool(data["show_affiliate_links"])
    new_sched = data.get("check_schedule") or cfg.get("check_schedule") or "manual"
    new_comm = (
        float(data["commission_rate_pct"])
        if data.get("commission_rate_pct") is not None
        else float(cfg.get("commission_rate_pct") or 5.0)
    )
    new_defs = cfg["editorial_defaults"]
    if isinstance(data.get("editorial_defaults"), dict):
        merged = dict(new_defs)
        for k, v in data["editorial_defaults"].items():
            try:
                merged[str(k).strip().lower()] = max(0, int(v))
            except Exception:
                pass
        new_defs = merged

    db.execute(
        text(
            "UPDATE reference_pricing_config SET "
            "  affiliate_id = :aff, show_on_catalog = :sc, show_affiliate_links = :sl, "
            "  editorial_defaults_json = :defs, check_schedule = :sched, "
            "  commission_rate_pct = :comm, updated_at = now() "
            "WHERE id = 1"
        ),
        {
            "aff": new_aff,
            "sc": show_cat,
            "sl": show_lnk,
            "defs": json.dumps(new_defs, ensure_ascii=False),
            "sched": new_sched,
            "comm": round(new_comm, 2),
        },
    )

    if new_aff != cfg["affiliate_id"]:
        rows = db.execute(text("SELECT id, ref_url FROM product_lot_items WHERE ref_url IS NOT NULL AND ref_url LIKE '%buscalibre%'")).all()
        for r_id, r_url in rows:
            upd = ensure_buscalibre_affiliate_url(r_url, new_aff)
            db.execute(text("UPDATE product_lot_items SET ref_url = :u WHERE id = :id"), {"u": upd, "id": r_id})

    db.commit()
    return {
        "ok": True,
        "affiliate_id": new_aff,
        "show_on_catalog": show_cat,
        "show_affiliate_links": show_lnk,
        "check_schedule": new_sched,
        "commission_rate_pct": round(new_comm, 2),
    }


@router.post("/admin/integrations/buscalibre/auto-populate")
def auto_populate_all_buscalibre(
    body: AutoPopulateBody = Body(default=AutoPopulateBody()),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    products = (
        db.query(Product)
        .options(joinedload(Product.category))
        .filter(Product.is_active.is_(True))
        .all()
    )
    created_lots = updated_lots = volumes_total = 0
    for p in products:
        was_created, cnt = auto_populate_product_lot_references(
            db, p, cfg=cfg, overwrite_editorial=body.overwrite_editorial
        )
        if was_created:
            created_lots += 1
        elif cnt > 0:
            updated_lots += 1
        volumes_total += cnt
    db.commit()
    return {
        "ok": True,
        "processed": len(products),
        "created_lots": created_lots,
        "updated_lots": updated_lots,
        "volumes_total": volumes_total,
    }


@router.get("/admin/integrations/buscalibre/export-excel")
def export_buscalibre_excel(db: Session = Depends(get_db), _=Depends(require_admin)):
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    cfg = get_ref_pricing_config(db)
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Referencias_Buscalibre"
    ws.append([
        "sku", "titulo", "tomo", "editorial", "idioma",
        "precio_alpacachino", "ref_buscalibre_clp", "link_buscalibre", "origen",
    ])
    rows = db.execute(
        text(
            "SELECT p.sku, p.title, li.volume_label, COALESCE(li.publisher, p.publisher, ''), "
            "       COALESCE(li.language, 'Español'), li.unit_price, li.ref_price, li.ref_url, "
            "       COALESCE(li.ref_source, 'buscalibre_editorial') "
            "FROM product_lot_items li "
            "JOIN products p ON p.id = li.product_id "
            "WHERE p.is_active = true "
            "ORDER BY p.sku ASC, li.position ASC, li.id ASC"
        )
    ).all()
    for r in rows:
        ws.append([
            r[0], r[1], r[2], r[3], r[4],
            int(r[5] or 0),
            int(r[6] or 0) if r[6] is not None else "",
            ensure_buscalibre_affiliate_url(r[7], cfg["affiliate_id"]) or "",
            r[8],
        ])

    ws.freeze_panes = "A2"
    hdr_fill = PatternFill("solid", fgColor="1E293B")
    hdr_font = Font(color="FFFFFF", bold=True, size=11)
    for idx_c in range(1, ws.max_column + 1):
        c = ws.cell(row=1, column=idx_c)
        c.fill = hdr_fill
        c.font = hdr_font
        c.alignment = Alignment(horizontal="center", vertical="center")
        ws.column_dimensions[get_column_letter(idx_c)].width = 42 if idx_c in (2, 8) else 18

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="Referencias_Buscalibre_Alpacachino.xlsx"'},
    )


@router.post("/admin/integrations/buscalibre/import-excel")
async def import_buscalibre_excel(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    import pandas as pd

    cfg = get_ref_pricing_config(db)
    raw = await file.read()
    fname = (file.filename or "").lower()
    if fname.endswith(".csv"):
        df = pd.read_csv(io.BytesIO(raw), dtype=str).fillna("")
    elif fname.endswith((".xlsx", ".xls")):
        df = pd.read_excel(io.BytesIO(raw), dtype=str).fillna("")
    else:
        raise HTTPException(400, "Sube un archivo .xlsx o .csv")
    df.columns = [str(c).strip().lower() for c in df.columns]

    updated = skipped = 0
    for _, r in df.iterrows():
        sku = str(r.get("sku") or "").strip().upper()
        tomo = str(r.get("tomo") or "").strip()
        raw_ref = re.sub(r"[^\d]", "", str(r.get("ref_buscalibre_clp") or ""))
        ref_url = ensure_buscalibre_affiliate_url(str(r.get("link_buscalibre") or "").strip(), cfg["affiliate_id"])
        if not sku or not tomo or (not raw_ref and not ref_url):
            skipped += 1
            continue
        ref_val = int(raw_ref) if raw_ref else None
        res = db.execute(
            text(
                "UPDATE product_lot_items li SET "
                "  ref_price = COALESCE(:rp, li.ref_price), "
                "  ref_url = COALESCE(:ru, li.ref_url), "
                "  ref_source = 'buscalibre_exact', "
                "  ref_updated_at = now(), updated_at = now() "
                "FROM products p "
                "WHERE li.product_id = p.id AND upper(p.sku) = :sku AND lower(li.volume_label) = lower(:tomo)"
            ),
            {"rp": ref_val, "ru": ref_url, "sku": sku, "tomo": tomo},
        )
        if res.rowcount and res.rowcount > 0:
            updated += res.rowcount
        else:
            skipped += 1
    db.commit()
    return {"ok": True, "updated": updated, "skipped": skipped}


# ── Tracking propio de clics afiliados (público) ─────────────────────────────


@router.post("/buscalibre/track-click")
def track_buscalibre_click(body: TrackClickBody = Body(...), db: Session = Depends(get_db)):
    """Registra clics salientes hacia Buscalibre desde la tienda sin bloquear al comprador."""
    try:
        ensure_ref_pricing_table(db)
        if not body.sku and not body.target_url and not body.product_title:
            return {"ok": False}
        db.execute(
            text(
                "INSERT INTO buscalibre_affiliate_clicks "
                "  (sku, product_title, volume_label, source, is_sold_item, target_url) "
                "VALUES (:sku, :title, :vol, :src, :sold, :url)"
            ),
            {
                "sku": (body.sku or "").strip()[:60] or None,
                "title": (body.product_title or "").strip()[:220] or None,
                "vol": (body.volume_label or "").strip()[:100] or None,
                "src": (body.source or "product_banner").strip()[:40],
                "sold": bool(body.is_sold_item),
                "url": (body.target_url or "").strip()[:700] or None,
            },
        )
        db.commit()
        return {"ok": True}
    except Exception:  # noqa: BLE001
        db.rollback()
        return {"ok": False}


# ── Analítica, comisiones y generador de enlaces afiliados ───────────────────


@router.get("/admin/integrations/buscalibre/analytics")
def buscalibre_analytics(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_ref_pricing_table(db)
    t_row = db.execute(
        text(
            "SELECT "
            "  count(*) FILTER (WHERE clicked_at >= date_trunc('day', now())), "
            "  count(*) FILTER (WHERE clicked_at >= now() - interval '7 days'), "
            "  count(*) FILTER (WHERE clicked_at >= now() - interval '30 days'), "
            "  count(*), "
            "  count(*) FILTER (WHERE is_sold_item = true) "
            "FROM buscalibre_affiliate_clicks"
        )
    ).first()

    src_rows = db.execute(
        text(
            "SELECT source, count(*) FROM buscalibre_affiliate_clicks "
            "WHERE clicked_at >= now() - interval '30 days' "
            "GROUP BY source ORDER BY count(*) DESC"
        )
    ).all()

    top_rows = db.execute(
        text(
            "SELECT COALESCE(sku, '—'), COALESCE(max(product_title), 'Sin título'), "
            "       count(*) AS cnt, max(clicked_at) AS last_at, "
            "       count(*) FILTER (WHERE is_sold_item = true) AS sold_cnt "
            "FROM buscalibre_affiliate_clicks "
            "WHERE clicked_at >= now() - interval '30 days' "
            "GROUP BY sku ORDER BY cnt DESC LIMIT 12"
        )
    ).all()

    daily_rows = db.execute(
        text(
            "SELECT to_char(date_trunc('day', clicked_at), 'YYYY-MM-DD') AS d, count(*) "
            "FROM buscalibre_affiliate_clicks "
            "WHERE clicked_at >= now() - interval '14 days' "
            "GROUP BY d ORDER BY d ASC"
        )
    ).all()

    payout_rows = db.execute(
        text(
            "SELECT id, period_label, reported_clicks, confirmed_sales, commission_clp, status, notes, created_at "
            "FROM buscalibre_affiliate_payouts ORDER BY id DESC LIMIT 30"
        )
    ).all()

    total_comm = sum(int(r[4] or 0) for r in payout_rows)
    total_sales = sum(int(r[3] or 0) for r in payout_rows)

    return {
        "totals": {
            "clicks_today": int(t_row[0] or 0) if t_row else 0,
            "clicks_7d": int(t_row[1] or 0) if t_row else 0,
            "clicks_30d": int(t_row[2] or 0) if t_row else 0,
            "clicks_total": int(t_row[3] or 0) if t_row else 0,
            "clicks_sold_items": int(t_row[4] or 0) if t_row else 0,
        },
        "by_source": [{"source": r[0], "clicks": int(r[1] or 0)} for r in src_rows],
        "top_products": [
            {
                "sku": r[0],
                "title": r[1],
                "clicks": int(r[2] or 0),
                "last_click_at": r[3].isoformat() if r[3] else None,
                "sold_clicks": int(r[4] or 0),
            }
            for r in top_rows
        ],
        "daily_clicks": [{"date": r[0], "clicks": int(r[1] or 0)} for r in daily_rows],
        "payouts": [
            {
                "id": r[0],
                "period_label": r[1],
                "reported_clicks": int(r[2] or 0),
                "confirmed_sales": int(r[3] or 0),
                "commission_clp": int(r[4] or 0),
                "status": r[5],
                "notes": r[6],
                "created_at": r[7].isoformat() if r[7] else None,
            }
            for r in payout_rows
        ],
        "payout_totals": {
            "total_commission_clp": total_comm,
            "total_sales": total_sales,
        },
    }


@router.post("/admin/integrations/buscalibre/payouts")
def buscalibre_add_payout(
    body: PayoutCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    ensure_ref_pricing_table(db)
    pid = db.execute(
        text(
            "INSERT INTO buscalibre_affiliate_payouts "
            "  (period_label, reported_clicks, confirmed_sales, commission_clp, status, notes) "
            "VALUES (:p, :cl, :sa, :co, :st, :no) RETURNING id"
        ),
        {
            "p": body.period_label.strip(),
            "cl": body.reported_clicks,
            "sa": body.confirmed_sales,
            "co": body.commission_clp,
            "st": body.status,
            "no": (body.notes or "").strip() or None,
        },
    ).scalar()
    db.commit()
    return {"ok": True, "id": pid}


@router.delete("/admin/integrations/buscalibre/payouts/{payout_id}")
def buscalibre_delete_payout(
    payout_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ref_pricing_table(db)
    db.execute(text("DELETE FROM buscalibre_affiliate_payouts WHERE id = :id"), {"id": payout_id})
    db.commit()
    return {"ok": True}


@router.post("/admin/integrations/buscalibre/build-link")
def buscalibre_build_link(
    body: BuildLinkBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    raw = body.raw_url_or_query.strip()
    if raw.lower().startswith(("http://", "https://")) and "buscalibre" in raw.lower():
        url = ensure_buscalibre_affiliate_url(raw, cfg["affiliate_id"])
    else:
        url = build_buscalibre_search_url(
            raw, body.volume_label, body.publisher, affiliate_id=cfg["affiliate_id"]
        )
    return {"ok": True, "affiliate_id": cfg["affiliate_id"], "url": url}


# ── Radar de ofertas y productos faltantes ───────────────────────────────────


@router.get("/admin/integrations/buscalibre/watchlist")
def buscalibre_list_watchlist(db: Session = Depends(get_db), _=Depends(require_admin)):
    ensure_ref_pricing_table(db)
    rows = db.execute(
        text(
            "SELECT id, title, volume_label, publisher, isbn, source, target_price_clp, "
            "       last_seen_price_clp, discount_pct, buscalibre_url, status, notes, "
            "       last_checked_at, created_at "
            "FROM buscalibre_watchlist "
            "ORDER BY (CASE WHEN status = 'deal_found' THEN 0 WHEN status = 'watching' THEN 1 ELSE 2 END), id DESC"
        )
    ).all()
    return {
        "items": [
            {
                "id": r[0],
                "title": r[1],
                "volume_label": r[2],
                "publisher": r[3],
                "isbn": r[4],
                "source": r[5],
                "target_price_clp": int(r[6] or 0),
                "last_seen_price_clp": int(r[7]) if r[7] is not None else None,
                "discount_pct": int(r[8]) if r[8] is not None else None,
                "buscalibre_url": r[9],
                "status": r[10],
                "notes": r[11],
                "last_checked_at": r[12].isoformat() if r[12] else None,
                "created_at": r[13].isoformat() if r[13] else None,
            }
            for r in rows
        ]
    }


def _insert_watchlist_item(db: Session, cfg: dict, body: WatchlistCreateBody) -> int:
    aff = cfg["affiliate_id"]
    url = (
        ensure_buscalibre_affiliate_url(body.buscalibre_url, aff)
        if body.buscalibre_url and body.buscalibre_url.strip()
        else build_buscalibre_search_url(body.title, body.volume_label, body.publisher, affiliate_id=aff)
    )
    status = "watching"
    disc = None
    if body.last_seen_price_clp is not None and body.last_seen_price_clp > 0:
        if body.last_seen_price_clp <= body.target_price_clp:
            status = "deal_found"
        retail = estimate_volume_ref_price(
            title=body.title,
            publisher=body.publisher,
            editorial_defaults=cfg["editorial_defaults"],
        )
        if retail > body.last_seen_price_clp:
            disc = int(round(((retail - body.last_seen_price_clp) / retail) * 100))

    return int(
        db.execute(
            text(
                "INSERT INTO buscalibre_watchlist "
                "  (title, volume_label, publisher, isbn, source, target_price_clp, "
                "   last_seen_price_clp, discount_pct, buscalibre_url, status, notes, last_checked_at) "
                "VALUES (:t, :v, :p, :isbn, :src, :tp, :lsp, :disc, :url, :st, :no, "
                "        CASE WHEN :lsp IS NOT NULL THEN now() ELSE NULL END) "
                "RETURNING id"
            ),
            {
                "t": body.title.strip(),
                "v": (body.volume_label or "").strip() or None,
                "p": (body.publisher or "").strip() or None,
                "isbn": (body.isbn or "").strip() or None,
                "src": (body.source or "manual").strip()[:40],
                "tp": int(body.target_price_clp),
                "lsp": body.last_seen_price_clp,
                "disc": disc,
                "url": url,
                "st": status,
                "no": (body.notes or "").strip() or None,
            },
        ).scalar()
    )


@router.post("/admin/integrations/buscalibre/watchlist")
def buscalibre_add_watchlist(
    body: WatchlistCreateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    wid = _insert_watchlist_item(db, cfg, body)
    db.commit()
    return {"ok": True, "id": wid}


@router.post("/admin/integrations/buscalibre/watchlist/bulk")
def buscalibre_bulk_watchlist(
    body: WatchlistBulkBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    ids = [_insert_watchlist_item(db, cfg, item) for item in body.items]
    db.commit()
    return {"ok": True, "added": len(ids), "ids": ids}


@router.patch("/admin/integrations/buscalibre/watchlist/{item_id}")
def buscalibre_update_watchlist(
    item_id: int,
    body: WatchlistUpdateBody = Body(...),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    cfg = get_ref_pricing_config(db)
    cur = db.execute(
        text(
            "SELECT title, publisher, target_price_clp, last_seen_price_clp, status "
            "FROM buscalibre_watchlist WHERE id = :id"
        ),
        {"id": item_id},
    ).first()
    if not cur:
        raise HTTPException(404, "Ítem no encontrado en el radar.")

    title, pub, cur_tp, cur_lsp, cur_st = cur
    new_tp = body.target_price_clp if body.target_price_clp is not None else int(cur_tp or 0)
    new_lsp = body.last_seen_price_clp if body.last_seen_price_clp is not None else cur_lsp
    new_st = body.status or cur_st

    if body.status is None and new_lsp is not None and new_lsp > 0 and cur_st in ("watching", "deal_found"):
        new_st = "deal_found" if new_lsp <= new_tp else "watching"

    disc = None
    if new_lsp is not None and new_lsp > 0:
        retail = estimate_volume_ref_price(
            title=title, publisher=pub, editorial_defaults=cfg["editorial_defaults"]
        )
        if retail > new_lsp:
            disc = int(round(((retail - new_lsp) / retail) * 100))

    sets = [
        "target_price_clp = :tp",
        "last_seen_price_clp = :lsp",
        "discount_pct = :disc",
        "status = :st",
    ]
    params: dict = {"id": item_id, "tp": new_tp, "lsp": new_lsp, "disc": disc, "st": new_st}
    if body.last_seen_price_clp is not None:
        sets.append("last_checked_at = now()")
    if body.buscalibre_url is not None:
        sets.append("buscalibre_url = :url")
        params["url"] = ensure_buscalibre_affiliate_url(body.buscalibre_url, cfg["affiliate_id"])
    if body.notes is not None:
        sets.append("notes = :no")
        params["no"] = body.notes.strip() or None

    db.execute(text(f"UPDATE buscalibre_watchlist SET {', '.join(sets)} WHERE id = :id"), params)
    db.commit()
    return {"ok": True, "status": new_st, "discount_pct": disc}


@router.delete("/admin/integrations/buscalibre/watchlist/{item_id}")
def buscalibre_delete_watchlist(
    item_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    ensure_ref_pricing_table(db)
    db.execute(text("DELETE FROM buscalibre_watchlist WHERE id = :id"), {"id": item_id})
    db.commit()
    return {"ok": True}


@router.post("/admin/integrations/buscalibre/detect-missing")
def buscalibre_detect_missing(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Detecta tomos vendidos (reposición) y brechas numéricas en tus series activas."""
    from app.api.routes.products import ensure_lot_items_table

    ensure_lot_items_table(db)
    cfg = get_ref_pricing_config(db)
    aff = cfg["affiliate_id"]

    existing_keys = {
        ((r[0] or "").strip().lower(), (r[1] or "").strip().lower())
        for r in db.execute(text("SELECT title, COALESCE(volume_label, '') FROM buscalibre_watchlist")).all()
    }

    rows = db.execute(
        text(
            "SELECT p.title, COALESCE(li.publisher, p.publisher, ''), li.volume_label, li.is_sold, li.ref_price "
            "FROM product_lot_items li "
            "JOIN products p ON p.id = li.product_id "
            "WHERE p.is_active = true "
            "ORDER BY p.title ASC, li.position ASC"
        )
    ).all()

    suggestions: list[dict] = []
    seen_sugg: set[tuple[str, str]] = set()
    series_nums: dict[str, dict] = {}

    for p_title, pub, vol_lbl, is_sold, ref_p in rows:
        base = _clean_series_title(p_title)
        key_base = base.lower()
        vl = (vol_lbl or "").strip()

        if is_sold and vl:
            k = (key_base, vl.lower())
            if k not in existing_keys and k not in seen_sugg:
                seen_sugg.add(k)
                retail = int(ref_p or 0) or estimate_volume_ref_price(
                    title=base, publisher=pub, editorial_defaults=cfg["editorial_defaults"]
                )
                suggestions.append({
                    "title": base,
                    "volume_label": vl,
                    "publisher": pub or None,
                    "source": "sold_restock",
                    "target_price_clp": max(4990, int(round(retail * 0.72 / 500.0) * 500)),
                    "buscalibre_url": build_buscalibre_search_url(base, vl, pub, affiliate_id=aff),
                    "reason": "Tomo vendido en tu tienda (reposición)",
                })

        m = re.search(r"\b(\d{1,3})\b", vl)
        if m:
            num = int(m.group(1))
            if 0 < num < 200:
                entry = series_nums.setdefault(key_base, {"title": base, "pub": pub, "nums": set(), "ref": int(ref_p or 0)})
                entry["nums"].add(num)

    # Buscar brechas numéricas dentro de cada serie (ej: 1, 2, 4 -> falta 3)
    for key_base, info in series_nums.items():
        nums = sorted(info["nums"])
        if len(nums) < 2:
            continue
        lo, hi = nums[0], nums[-1]
        if hi - lo > 35:
            continue
        for missing_n in range(lo, hi + 1):
            if missing_n in info["nums"]:
                continue
            vl = f"Tomo {missing_n}"
            k = (key_base, vl.lower())
            if k in existing_keys or k in seen_sugg:
                continue
            seen_sugg.add(k)
            retail = info["ref"] or estimate_volume_ref_price(
                title=info["title"], publisher=info["pub"], editorial_defaults=cfg["editorial_defaults"]
            )
            suggestions.append({
                "title": info["title"],
                "volume_label": vl,
                "publisher": info["pub"] or None,
                "source": "series_gap",
                "target_price_clp": max(4990, int(round(retail * 0.72 / 500.0) * 500)),
                "buscalibre_url": build_buscalibre_search_url(info["title"], vl, info["pub"], affiliate_id=aff),
                "reason": f"Falta en secuencia ({lo}–{hi})",
            })
            if len(suggestions) >= 25:
                break
        if len(suggestions) >= 25:
            break

    return {"ok": True, "suggestions": suggestions[:25]}


@router.post("/admin/integrations/buscalibre/watchlist/check-deals")
def buscalibre_check_deals(db: Session = Depends(get_db), _=Depends(require_admin)):
    """Intenta revisar precios públicos de forma respetuosa (sin evadir anti-bot/CAPTCHA)."""
    import httpx

    ensure_ref_pricing_table(db)
    cfg = get_ref_pricing_config(db)
    rows = db.execute(
        text(
            "SELECT id, title, publisher, target_price_clp, buscalibre_url "
            "FROM buscalibre_watchlist "
            "WHERE status IN ('watching', 'deal_found') AND buscalibre_url IS NOT NULL "
            "  AND buscalibre_url NOT LIKE '%/libros/search%' "
            "ORDER BY COALESCE(last_checked_at, '1970-01-01'::timestamptz) ASC "
            "LIMIT 8"
        )
    ).all()

    if not rows:
        return {
            "ok": True,
            "checked": 0,
            "updated": 0,
            "antibot_blocked": 0,
            "message": (
                "No hay URLs directas de ficha de producto en el radar (solo enlaces de búsqueda). "
                "Puedes pegar la URL exacta de un libro o actualizar el precio visto manualmente."
            ),
        }

    updated = blocked = 0
    for wid, title, pub, target_p, url in rows:
        try:
            with httpx.Client(
                timeout=10,
                follow_redirects=True,
                headers={"User-Agent": "AlpacachinoPriceCheck/1.0 (+https://alpacachino-store.vercel.app)"},
            ) as client:
                res = client.get(url)
            body_low = res.text[:2500].lower()
            if res.status_code in (403, 429, 503) or "cloudflare" in body_low or "captcha" in body_low:
                blocked += 1
                db.execute(
                    text("UPDATE buscalibre_watchlist SET last_checked_at = now() WHERE id = :id"),
                    {"id": wid},
                )
                continue

            # Extraer precio público estándar CLP (JSON-LD o meta product:price:amount)
            m_price = re.search(
                r'(?:"price"\s*:\s*"?(\d{4,6})"?|property="product:price:amount"\s+content="(\d{4,6})")',
                res.text,
            )
            if m_price:
                found = int(m_price.group(1) or m_price.group(2))
                if 1500 <= found <= 250000:
                    st = "deal_found" if found <= int(target_p or 0) else "watching"
                    retail = estimate_volume_ref_price(
                        title=title, publisher=pub, editorial_defaults=cfg["editorial_defaults"]
                    )
                    disc = int(round(((retail - found) / retail) * 100)) if retail > found else None
                    db.execute(
                        text(
                            "UPDATE buscalibre_watchlist SET last_seen_price_clp = :p, discount_pct = :d, "
                            "  status = :st, last_checked_at = now() WHERE id = :id"
                        ),
                        {"p": found, "d": disc, "st": st, "id": wid},
                    )
                    updated += 1
                    continue

            db.execute(
                text("UPDATE buscalibre_watchlist SET last_checked_at = now() WHERE id = :id"),
                {"id": wid},
            )
        except Exception:
            blocked += 1

    db.commit()
    return {
        "ok": True,
        "checked": len(rows),
        "updated": updated,
        "antibot_blocked": blocked,
        "message": (
            f"Revisados {len(rows)}: {updated} precios actualizados, {blocked} bloqueados por protección anti-bot."
            if blocked
            else f"Revisados {len(rows)}: {updated} precios actualizados correctamente."
        ),
    }
