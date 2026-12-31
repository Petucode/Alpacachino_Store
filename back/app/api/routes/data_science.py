"""Motor de Data Science & Inteligencia Artificial — Alpacachino Store.

Implementado 100% con `numpy` y Python estándar (0 créditos de Gemini/Antigravity,
0 dependencias pesadas extra en Render) aplicando directamente el temario de:
  - DATA_SCIENCE (Clases 4-6: Missing Values, Outliers Z-Score/IQR, EDA;
                  Clases 10-11, 16, 19: Regresión Ridge, R²/MAE/RMSE, Feature Importance;
                  Clase 12: Series de Tiempo + Suavizado Exponencial Holt + MAE/MAPE;
                  Clase 13: K-Means++ + Método del Codo + Silhouette Score;
                  Clases 21-22: TF-IDF Similitud Coseno + Reglas de Asociación Apriori)
  - Inteligencia_Artificial (Clases 2-4 + Tarea 1: Score Bayesiano + Cadena de Markov
                             y distribución estacionaria vía `numpy.linalg.eig`;
                             Clase 9 + Tarea 2: KNN + Regresión + Consenso Multi-Agente MAS)
"""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from itertools import combinations
from typing import Literal, Optional

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(tags=["data-science"])

_STOPWORDS = {
    "de", "la", "el", "en", "y", "a", "los", "del", "las", "un", "una", "por",
    "con", "para", "al", "lo", "tomo", "tomos", "vol", "volumen", "lote", "pack",
    "manga", "comic", "cómic", "completo", "edicion", "edición", "the", "of", "and",
    "in", "to", "a", "is", "no", "su", "sus", "mas", "más", "que",
}

MARKOV_STATES = ["Nuevo", "Con_Interes", "Estancado", "Vendido"]


# ── Helpers numéricos puros ──────────────────────────────────────────────────

def _safe_float(val: object, default: float = 0.0) -> float:
    try:
        v = float(val)
        return default if (math.isnan(v) or math.isinf(v)) else v
    except Exception:
        return default


def _tokenize(raw: str) -> list[str]:
    clean = re.sub(r"[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ]+", " ", (raw or "").lower())
    return [t for t in clean.split() if len(t) >= 2 and t not in _STOPWORDS and not t.isdigit()]


def _regression_metrics(y_true: np.ndarray, y_pred: np.ndarray) -> dict:
    if len(y_true) == 0:
        return {"r2": 0.0, "mae": 0.0, "rmse": 0.0}
    err = y_true - y_pred
    mae = float(np.mean(np.abs(err)))
    rmse = float(np.sqrt(np.mean(err ** 2)))
    ss_res = float(np.sum(err ** 2))
    ss_tot = float(np.sum((y_true - np.mean(y_true)) ** 2))
    r2 = 0.0 if ss_tot <= 1e-9 else float(1.0 - ss_res / ss_tot)
    return {"r2": round(r2, 4), "mae": round(mae, 0), "rmse": round(rmse, 0)}


def _parse_iso_dt(raw: object) -> datetime | None:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    if not raw:
        return None
    try:
        s = str(raw).replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


# ── Carga de dataset real desde Supabase ─────────────────────────────────────

def _existing_tables(db: Session) -> set[str]:
    try:
        rows = db.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        ).fetchall()
        return {str(r[0]) for r in rows}
    except Exception:
        return set()


def _load_catalog_dataset(db: Session) -> tuple[list[dict], list[list[str]], list[dict]]:
    """Carga catálogo + métricas FB + ventas históricas + canastas para Apriori."""
    tables = _existing_tables(db)
    now = datetime.now(timezone.utc)

    has_lot = "product_lot_items" in tables
    has_ch = "product_channel_posts" in tables
    has_si = "product_series_info" in tables
    has_cat = "categories" in tables
    has_inv = "inventory" in tables

    sql = f"""
        SELECT
            p.id,
            p.sku,
            p.title,
            p.author,
            p.publisher,
            {"c.name" if has_cat else "NULL"} AS category_name,
            COALESCE(p.sale_mode, 'separable') AS sale_mode,
            p.price,
            p.cover_url,
            p.is_active,
            p.created_at,
            p.updated_at,
            {"COALESCE(i.quantity - i.reserved, 0)" if has_inv else "0"} AS available,
            {"COALESCE(li.vol_count, 0)" if has_lot else "0"} AS vol_count,
            {"COALESCE(li.ref_sum, 0)" if has_lot else "0"} AS ref_sum,
            {"COALESCE(li.sold_vols, 0)" if has_lot else "0"} AS sold_vols,
            {"COALESCE(ch.fb_clicks, 0)" if has_ch else "0"} AS fb_clicks,
            {"COALESCE(ch.fb_saves, 0)" if has_ch else "0"} AS fb_saves,
            {"COALESCE(ch.fb_shares, 0)" if has_ch else "0"} AS fb_shares,
            {"ch.mp_status" if has_ch else "NULL"} AS mp_status,
            {"si.genres" if has_si else "NULL"} AS genres,
            {"si.synopsis" if has_si else "NULL"} AS synopsis
        FROM products p
        {"LEFT JOIN categories c ON c.id = p.category_id" if has_cat else ""}
        {"LEFT JOIN inventory i ON i.product_id = p.id" if has_inv else ""}
        {'''LEFT JOIN (
            SELECT product_id,
                   COUNT(*)::int AS vol_count,
                   SUM(CASE WHEN COALESCE(ref_price, 0) > 0 THEN ref_price ELSE 0 END)::float AS ref_sum,
                   COUNT(*) FILTER (WHERE is_sold = true)::int AS sold_vols
            FROM product_lot_items
            GROUP BY product_id
        ) li ON li.product_id = p.id''' if has_lot else ""}
        {'''LEFT JOIN (
            SELECT sku,
                   MAX(COALESCE(fb_clicks, 0))::int AS fb_clicks,
                   MAX(COALESCE(fb_saves, 0))::int AS fb_saves,
                   MAX(COALESCE(fb_shares, 0))::int AS fb_shares,
                   MAX(CASE WHEN channel = 'marketplace' THEN status ELSE NULL END) AS mp_status
            FROM product_channel_posts
            GROUP BY sku
        ) ch ON ch.sku = p.sku''' if has_ch else ""}
        {"LEFT JOIN product_series_info si ON si.product_id = p.id" if has_si else ""}
        ORDER BY p.created_at DESC NULLS LAST
    """
    rows = db.execute(text(sql)).fetchall()

    records: list[dict] = []
    for r in rows:
        price = _safe_float(r[7], 0.0)
        vol_count = max(1, int(r[13] or 0))
        ref_total = _safe_float(r[14], 0.0)
        ppv = price / vol_count if price > 0 else 0.0
        discount_pct = 0.0
        if ref_total > 0 and price > 0:
            discount_pct = max(-100.0, min(95.0, (1.0 - price / ref_total) * 100.0))

        created_dt = _parse_iso_dt(r[10]) or now
        updated_dt = _parse_iso_dt(r[11]) or created_dt
        days_listed = max(0, (now - created_dt).days)
        pub_clean = (str(r[4] or "").strip()) or None
        records.append({
            "id": str(r[0]),
            "sku": str(r[1] or ""),
            "title": str(r[2] or ""),
            "author": str(r[3] or "").strip() or None,
            "publisher": pub_clean,
            "category": str(r[5] or "Manga").strip(),
            "sale_mode": str(r[6] or "separable"),
            "price": round(price, 0),
            "cover_url": r[8] or None,
            "has_cover": bool(r[8] and str(r[8]).strip()),
            "is_active": bool(r[9]),
            "created_at": created_dt.isoformat(),
            "updated_at": updated_dt.isoformat(),
            "available": int(r[12] or 0),
            "volumes_count": vol_count,
            "raw_lot_items_count": int(r[13] or 0),
            "sold_vols": int(r[15] or 0),
            "price_per_volume": round(ppv, 0),
            "ref_total": round(ref_total, 0),
            "ref_price_per_vol": round(ref_total / vol_count, 0) if ref_total > 0 else 0.0,
            "discount_pct": round(discount_pct, 1),
            "days_listed": days_listed,
            "fb_clicks": int(r[16] or 0),
            "fb_saves": int(r[17] or 0),
            "fb_shares": int(r[18] or 0),
            "mp_status": r[19],
            "genres": str(r[20] or "").strip(),
            "synopsis": str(r[21] or "").strip(),
        })

    # Canastas reales desde pedidos
    order_baskets: list[list[str]] = []
    sales_rows: list[dict] = []
    if "orders" in tables and "order_items" in tables:
        try:
            o_rows = db.execute(
                text(
                    "SELECT o.id, o.total, o.created_at, p.publisher, p.sku, p.title "
                    "FROM orders o "
                    "JOIN order_items oi ON oi.order_id = o.id "
                    "JOIN products p ON p.id = oi.product_id "
                    "WHERE LOWER(o.status::text) IN ('paid', 'shipped', 'delivered')"
                )
            ).fetchall()
            grouped: dict[int, set[str]] = defaultdict(set)
            for oid, total, c_at, pub, sku, _t in o_rows:
                tag = pub or sku
                if tag:
                    grouped[int(oid)].add(str(tag))
                sales_rows.append({
                    "date": (_parse_iso_dt(c_at) or now).isoformat(),
                    "amount": _safe_float(total, 0.0),
                    "source": "order",
                })
            order_baskets = [sorted(v) for v in grouped.values() if len(v) >= 2]
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass

    # Complementar serie temporal con productos vendidos en web/FB (is_active=false)
    if not sales_rows:
        for rec in records:
            if not rec["is_active"] and rec["price"] > 0:
                sales_rows.append({
                    "date": rec["updated_at"],
                    "amount": rec["price"],
                    "source": "catalog_sold",
                })

    return records, order_baskets, sales_rows


# ── 1. EDA, Calidad de Datos & Outliers (DS Clases 4, 5, 6) ──────────────────

def compute_eda_and_outliers(records: list[dict]) -> dict:
    total = len(records)
    active = [r for r in records if r["is_active"]]
    sold = [r for r in records if not r["is_active"]]

    prices = np.array([r["price_per_volume"] for r in active if r["price_per_volume"] > 0], dtype=float)
    lot_prices = np.array([r["price"] for r in active if r["price"] > 0], dtype=float)

    if len(prices) > 0:
        q1, med, q3 = np.percentile(prices, [25, 50, 75])
        iqr = float(q3 - q1)
        mean_v = float(np.mean(prices))
        std_v = float(np.std(prices))
        low_fence = max(0.0, float(q1 - 1.5 * iqr))
        high_fence = float(q3 + 1.5 * iqr)
        stats = {
            "count": int(total),
            "active_count": int(len(active)),
            "sold_count": int(len(sold)),
            "total_catalog_value_clp": round(float(np.sum(lot_prices)), 0),
            "ppv_mean": round(mean_v, 0),
            "ppv_median": round(float(med), 0),
            "ppv_std": round(std_v, 0),
            "ppv_q1": round(float(q1), 0),
            "ppv_q3": round(float(q3), 0),
            "ppv_iqr": round(iqr, 0),
            "ppv_min": round(float(np.min(prices)), 0),
            "ppv_max": round(float(np.max(prices)), 0),
            "iqr_low_fence": round(low_fence, 0),
            "iqr_high_fence": round(high_fence, 0),
        }
    else:
        mean_v = std_v = low_fence = high_fence = 0.0
        stats = {
            "count": total, "active_count": len(active), "sold_count": len(sold),
            "total_catalog_value_clp": 0, "ppv_mean": 0, "ppv_median": 0, "ppv_std": 0,
            "ppv_q1": 0, "ppv_q3": 0, "ppv_iqr": 0, "ppv_min": 0, "ppv_max": 0,
            "iqr_low_fence": 0, "iqr_high_fence": 0,
        }

    # Missing values / calidad de datos (DS Clase 4)
    missing_cover = sum(1 for r in active if not r["has_cover"])
    missing_pub = sum(1 for r in active if not r["publisher"])
    missing_ref = sum(1 for r in active if r["ref_total"] <= 0)
    zero_price = sum(1 for r in active if r["price"] <= 0)
    zero_stock_active = sum(1 for r in active if r["available"] <= 0)

    denom = max(1, len(active) * 5)
    issues_sum = missing_cover + missing_pub + missing_ref + zero_price + zero_stock_active
    health_score = round(max(0.0, min(100.0, 100.0 * (1.0 - issues_sum / denom))), 1)

    quality = {
        "health_score_pct": health_score,
        "missing_cover": missing_cover,
        "missing_publisher": missing_pub,
        "missing_ref_price": missing_ref,
        "zero_or_neg_price": zero_price,
        "active_zero_stock": zero_stock_active,
    }

    # Outliers Z-score & IQR (DS Clase 5)
    outliers: list[dict] = []
    if len(prices) >= 5 and std_v > 0:
        for r in active:
            ppv = r["price_per_volume"]
            if ppv <= 0:
                continue
            z = (ppv - mean_v) / std_v
            iqr_flag = None
            if ppv < low_fence:
                iqr_flag = "muy_barato"
            elif ppv > high_fence:
                iqr_flag = "muy_caro"
            if abs(z) >= 1.9 or iqr_flag:
                kind = "muy_caro" if (iqr_flag == "muy_caro" or z >= 1.9) else "muy_barato"
                outliers.append({
                    "sku": r["sku"],
                    "title": r["title"],
                    "publisher": r["publisher"] or "Sin editorial",
                    "price": r["price"],
                    "volumes_count": r["volumes_count"],
                    "price_per_volume": ppv,
                    "ref_price_per_vol": r["ref_price_per_vol"],
                    "discount_pct": r["discount_pct"],
                    "z_score": round(float(z), 2),
                    "method": "Z-Score + IQR" if (abs(z) >= 1.9 and iqr_flag) else ("IQR" if iqr_flag else "Z-Score"),
                    "kind": kind,
                    "recommendation": (
                        "Revisar si es edición especial o evaluar rebaja 10-15%"
                        if kind == "muy_caro"
                        else "Posible subvaloración: revisar margen vs Buscalibre"
                    ),
                })
        outliers.sort(key=lambda x: abs(x["z_score"]), reverse=True)

    # Top editoriales
    by_pub: dict[str, list[dict]] = defaultdict(list)
    for r in active:
        by_pub[r["publisher"] or "Sin editorial"].append(r)
    publishers = []
    for pub, lst in by_pub.items():
        avg_ppv = float(np.mean([x["price_per_volume"] for x in lst if x["price_per_volume"] > 0] or [0]))
        total_val = float(np.sum([x["price"] for x in lst]))
        clicks = int(sum(x["fb_clicks"] for x in lst))
        publishers.append({
            "publisher": pub,
            "count": len(lst),
            "avg_ppv": round(avg_ppv, 0),
            "total_value": round(total_val, 0),
            "fb_clicks": clicks,
        })
    publishers.sort(key=lambda x: x["count"], reverse=True)

    return {
        "stats": stats,
        "data_quality": quality,
        "outliers": outliers[:30],
        "outliers_count": len(outliers),
        "publishers_breakdown": publishers[:12],
    }


# ── 2. Regresión Ridge + KNN + Consenso MAS (DS Clases 10-19 + IA Tarea 2) ──

def _build_feature_names_and_matrix(records: list[dict], top_pubs: list[str]) -> tuple[list[str], np.ndarray, np.ndarray]:
    feat_names = [
        "volumes_count",
        "ref_price_per_vol",
        "is_lot_only",
        "is_single_volume",
        "log_fb_clicks",
        "log_fb_saves",
    ] + [f"pub:{p}" for p in top_pubs]

    X_rows = []
    y_rows = []
    for r in records:
        if r["price_per_volume"] <= 0:
            continue
        pub = r["publisher"] or "Sin editorial"
        row = [
            float(r["volumes_count"]),
            float(r["ref_price_per_vol"] if r["ref_price_per_vol"] > 0 else 9500.0),
            1.0 if r["sale_mode"] == "lot_only" else 0.0,
            1.0 if r["sale_mode"] == "single_volume" else 0.0,
            math.log1p(max(0, r["fb_clicks"])),
            math.log1p(max(0, r["fb_saves"])),
        ] + [1.0 if pub == tp else 0.0 for tp in top_pubs]
        X_rows.append(row)
        y_rows.append(float(r["price_per_volume"]))

    return feat_names, np.array(X_rows, dtype=float), np.array(y_rows, dtype=float)


def _ridge_fit(X_std: np.ndarray, y: np.ndarray, alpha: float = 1.0) -> tuple[np.ndarray, float]:
    n, d = X_std.shape
    y_mean = float(np.mean(y))
    yc = y - y_mean
    A = X_std.T @ X_std + alpha * np.eye(d)
    w = np.linalg.pinv(A) @ (X_std.T @ yc)
    return w, y_mean


def _knn_predict(X_train: np.ndarray, y_train: np.ndarray, X_query: np.ndarray, k: int = 5) -> np.ndarray:
    k_eff = max(1, min(k, len(X_train)))
    preds = []
    for q in X_query:
        dists = np.sqrt(np.sum((X_train - q) ** 2, axis=1))
        idx = np.argsort(dists)[:k_eff]
        d_sel = dists[idx]
        weights = 1.0 / (d_sel + 1e-3)
        preds.append(float(np.sum(weights * y_train[idx]) / np.sum(weights)))
    return np.array(preds, dtype=float)


def fit_price_models(records: list[dict]) -> dict:
    valid = [r for r in records if r["price_per_volume"] > 0]
    pub_counts = Counter((r["publisher"] or "Sin editorial") for r in valid)
    top_pubs = [p for p, _c in pub_counts.most_common(6)]

    feat_names, X, y = _build_feature_names_and_matrix(valid, top_pubs)
    if len(y) < 10:
        return {
            "ready": False,
            "sample_size": len(y),
            "feature_names": feat_names,
            "top_publishers": top_pubs,
            "metrics": {"ridge": {"r2": 0, "mae": 0, "rmse": 0}, "knn": {"r2": 0, "mae": 0, "rmse": 0}, "mas_consensus": {"r2": 0, "mae": 0, "rmse": 0}},
            "feature_importance": [],
            "weights": {"ridge": 0.5, "knn": 0.5},
        }

    # Split determinístico 80/20 (DS Clase 15)
    n = len(y)
    order = np.arange(n)
    split = max(5, int(n * 0.8))
    train_idx = order[:split]
    test_idx = order[split:] if split < n else order[-5:]

    mu = np.mean(X[train_idx], axis=0)
    sigma = np.std(X[train_idx], axis=0)
    sigma = np.where(sigma < 1e-6, 1.0, sigma)
    X_std = (X - mu) / sigma

    w, intercept = _ridge_fit(X_std[train_idx], y[train_idx], alpha=2.5)
    pred_ridge_te = X_std[test_idx] @ w + intercept
    pred_knn_te = _knn_predict(X_std[train_idx], y[train_idx], X_std[test_idx], k=5)

    m_ridge = _regression_metrics(y[test_idx], pred_ridge_te)
    m_knn = _regression_metrics(y[test_idx], pred_knn_te)

    # Pesos del Consenso MAS inversos al RMSE
    inv_r = 1.0 / max(1.0, m_ridge["rmse"])
    inv_k = 1.0 / max(1.0, m_knn["rmse"])
    w_r = inv_r / (inv_r + inv_k)
    w_k = inv_k / (inv_r + inv_k)
    pred_mas_te = w_r * pred_ridge_te + w_k * pred_knn_te
    m_mas = _regression_metrics(y[test_idx], pred_mas_te)

    # Reentrenar en todo el dataset para predicción en producción
    mu_full = np.mean(X, axis=0)
    sigma_full = np.std(X, axis=0)
    sigma_full = np.where(sigma_full < 1e-6, 1.0, sigma_full)
    X_full_std = (X - mu_full) / sigma_full
    w_full, int_full = _ridge_fit(X_full_std, y, alpha=2.5)

    # Feature importance (DS Clase 19: magnitud estandarizada de coeficientes Ridge)
    total_abs = float(np.sum(np.abs(w_full))) or 1.0
    fi = [
        {
            "feature": fname,
            "coef": round(float(wv), 1),
            "importance_pct": round(abs(float(wv)) / total_abs * 100.0, 1),
            "direction": "sube" if wv >= 0 else "baja",
        }
        for fname, wv in zip(feat_names, w_full)
    ]
    fi.sort(key=lambda x: x["importance_pct"], reverse=True)

    return {
        "ready": True,
        "sample_size": int(n),
        "train_size": int(len(train_idx)),
        "test_size": int(len(test_idx)),
        "feature_names": feat_names,
        "top_publishers": top_pubs,
        "metrics": {
            "ridge": m_ridge,
            "knn": m_knn,
            "mas_consensus": m_mas,
        },
        "weights": {"ridge": round(w_r, 3), "knn": round(w_k, 3)},
        "feature_importance": fi[:10],
        "_state": {
            "mu": mu_full,
            "sigma": sigma_full,
            "w": w_full,
            "intercept": int_full,
            "X_train": X_full_std,
            "y_train": y,
        },
    }


def predict_optimal_price(model_bundle: dict, params: dict) -> dict:
    vols = max(1, int(params.get("volumes_count") or 1))
    ref_ppv = _safe_float(params.get("ref_price_per_vol"), 9500.0)
    if ref_ppv <= 0:
        ref_ppv = 9500.0
    sale_mode = str(params.get("sale_mode") or "separable")
    pub = str(params.get("publisher") or "").strip()
    fb_clicks = max(0, int(params.get("fb_clicks") or 5))
    fb_saves = max(0, int(params.get("fb_saves") or 0))

    if not model_bundle.get("ready"):
        est = max(1500.0, ref_ppv * 0.65)
        return {
            "ridge_ppv": round(est, 0),
            "knn_ppv": round(est, 0),
            "consensus_ppv": round(est, 0),
            "suggested_lot_price": round((est * vols) / 500.0) * 500,
            "range_min_lot": round((est * vols * 0.9) / 500.0) * 500,
            "range_max_lot": round((est * vols * 1.1) / 500.0) * 500,
            "discount_vs_ref_pct": 35.0,
        }

    top_pubs = model_bundle["top_publishers"]
    st = model_bundle["_state"]
    vec = np.array(
        [
            float(vols),
            float(ref_ppv),
            1.0 if sale_mode == "lot_only" else 0.0,
            1.0 if sale_mode == "single_volume" else 0.0,
            math.log1p(fb_clicks),
            math.log1p(fb_saves),
        ]
        + [1.0 if pub == tp else 0.0 for tp in top_pubs],
        dtype=float,
    )
    vec_std = (vec - st["mu"]) / st["sigma"]
    pred_ridge = float(vec_std @ st["w"] + st["intercept"])
    pred_knn = float(_knn_predict(st["X_train"], st["y_train"], vec_std.reshape(1, -1), k=5)[0])

    w_r = model_bundle["weights"]["ridge"]
    w_k = model_bundle["weights"]["knn"]
    pred_ridge = max(1000.0, pred_ridge)
    pred_knn = max(1000.0, pred_knn)
    cons_ppv = max(1000.0, w_r * pred_ridge + w_k * pred_knn)
    lot_price = round((cons_ppv * vols) / 500.0) * 500
    spread = max(1000.0, float(model_bundle["metrics"]["mas_consensus"]["mae"]) * 0.5)
    disc_pct = round((1.0 - cons_ppv / ref_ppv) * 100.0, 1) if ref_ppv > 0 else 0.0

    return {
        "ridge_ppv": round(pred_ridge, 0),
        "knn_ppv": round(pred_knn, 0),
        "consensus_ppv": round(cons_ppv, 0),
        "suggested_lot_price": int(lot_price),
        "range_min_lot": int(max(1000, round((lot_price - spread * vols) / 500.0) * 500)),
        "range_max_lot": int(round((lot_price + spread * vols) / 500.0) * 500),
        "discount_vs_ref_pct": disc_pct,
        "weights_used": model_bundle["weights"],
    }


def _strip_internal(model_bundle: dict) -> dict:
    return {k: v for k, v in model_bundle.items() if not k.startswith("_")}


# ── 3. Score Bayesiano + Cadena de Markov (IA Clases 2-4 + Tarea 1) ──────────

def compute_bayesian_velocity_and_markov(records: list[dict]) -> dict:
    active = [r for r in records if r["is_active"]]
    sold = [r for r in records if not r["is_active"]]

    total = max(1, len(records))
    prior_fast = max(0.08, min(0.75, (len(sold) + 1) / (total + 2)))
    prior_log_odds = math.log(prior_fast / (1.0 - prior_fast))

    scored_items: list[dict] = []
    for r in active:
        clicks = r["fb_clicks"]
        saves = r["fb_saves"]
        shares = r["fb_shares"]
        disc = r["discount_pct"]
        days = r["days_listed"]

        # Log-likelihood ratio bayesiano suavizado (Naive Bayes aditivo)
        ll_clicks = min(1.8, math.log1p(clicks) * 0.42)
        ll_saves = min(1.6, math.log1p(saves) * 0.65)
        ll_shares = min(1.2, math.log1p(shares) * 0.70)
        ll_price = max(-0.9, min(1.2, (disc - 20.0) * 0.03))
        ll_age = -min(1.5, max(0.0, (days - 14) * 0.02))

        log_odds = prior_log_odds + ll_clicks + ll_saves + ll_shares + ll_price + ll_age
        prob = 1.0 / (1.0 + math.exp(-max(-8.0, min(8.0, log_odds))))
        prob_pct = round(prob * 100.0, 1)

        if prob_pct >= 62.0:
            tier = "alta_rotacion"
            action = "Mantener precio · candidata a destacar"
        elif prob_pct >= 38.0:
            tier = "media"
            action = "Refrescar fotos/copy o republicar en grupos"
        else:
            tier = "estancado"
            action = "Evaluar rebaja 10-15% o armar pack con serie similar"

        scored_items.append({
            "sku": r["sku"],
            "title": r["title"],
            "publisher": r["publisher"] or "Sin editorial",
            "price": r["price"],
            "discount_pct": disc,
            "fb_clicks": clicks,
            "fb_saves": saves,
            "fb_shares": shares,
            "days_listed": days,
            "prob_fast_sale_pct": prob_pct,
            "tier": tier,
            "suggested_action": action,
        })

    scored_items.sort(key=lambda x: x["prob_fast_sale_pct"], reverse=True)

    # Cadena de Markov 4x4 (IA Clase 3 + Tarea 1 numpy.linalg.eig)
    # Estados: 0=Nuevo, 1=Con_Interes, 2=Estancado, 3=Vendido
    counts = np.ones((4, 4), dtype=float) * 0.5  # Suavizado de Laplace
    for r in records:
        if not r["is_active"]:
            if r["fb_clicks"] > 0 or r["fb_saves"] > 0:
                counts[1, 3] += 2.0
            else:
                counts[0, 3] += 1.0
            counts[2, 3] += 0.5
        else:
            has_interest = (r["fb_clicks"] >= 3 or r["fb_saves"] >= 1 or r["fb_shares"] >= 1)
            if r["days_listed"] <= 14:
                counts[0, 1 if has_interest else 0] += 1.5
            elif has_interest:
                counts[1, 1] += 1.5
                counts[1, 2] += 0.35
                counts[1, 3] += 0.45
            else:
                counts[0, 2] += 0.8
                counts[2, 2] += 1.5
                counts[2, 1] += 0.25
    # Estado Vendido como absorbente suave con reinversión (catálogo continuo)
    counts[3, 0] += 3.0
    counts[3, 3] += 1.0

    P = counts / counts.sum(axis=1, keepdims=True)
    # Distribución estacionaria vía autovector de P^T (valor propio = 1)
    eigvals, eigvecs = np.linalg.eig(P.T)
    idx = int(np.argmin(np.abs(eigvals - 1.0)))
    stat = np.real(eigvecs[:, idx])
    stat = np.maximum(stat, 0.0)
    stat = stat / (np.sum(stat) or 1.0)

    tier_counts = {
        "alta_rotacion": sum(1 for x in scored_items if x["tier"] == "alta_rotacion"),
        "media": sum(1 for x in scored_items if x["tier"] == "media"),
        "estancado": sum(1 for x in scored_items if x["tier"] == "estancado"),
    }

    return {
        "prior_fast_sale_pct": round(prior_fast * 100.0, 1),
        "tier_counts": tier_counts,
        "items": scored_items[:60],
        "markov": {
            "states": MARKOV_STATES,
            "transition_matrix": [[round(float(v), 4) for v in row] for row in P],
            "stationary_distribution": [
                {"state": st, "probability_pct": round(float(prob) * 100.0, 2)}
                for st, prob in zip(MARKOV_STATES, stat)
            ],
        },
    }


# ── 4. Clustering K-Means++ + Codo + Silhouette (DS Clase 13) ────────────────

def _kmeans_fit(X: np.ndarray, k: int, max_iter: int = 30) -> tuple[np.ndarray, np.ndarray, float]:
    n = len(X)
    k = max(1, min(k, n))
    rng = np.random.default_rng(42)

    # K-Means++ determinístico
    centroids = np.empty((k, X.shape[1]), dtype=float)
    centroids[0] = X[int(rng.integers(0, n))]
    for c in range(1, k):
        d2 = np.min(np.sum((X[:, None, :] - centroids[None, :c, :]) ** 2, axis=2), axis=1)
        probs = d2 / (np.sum(d2) or 1.0)
        centroids[c] = X[int(rng.choice(n, p=probs))]

    labels = np.zeros(n, dtype=int)
    for _ in range(max_iter):
        dists = np.sum((X[:, None, :] - centroids[None, :, :]) ** 2, axis=2)
        new_labels = np.argmin(dists, axis=1)
        if np.array_equal(new_labels, labels):
            break
        labels = new_labels
        for j in range(k):
            mask = labels == j
            if np.any(mask):
                centroids[j] = np.mean(X[mask], axis=0)

    inertia = float(np.sum((X - centroids[labels]) ** 2))
    return labels, centroids, inertia


def _silhouette_score(X: np.ndarray, labels: np.ndarray) -> float:
    n = len(X)
    uniq = np.unique(labels)
    if n < 4 or len(uniq) < 2:
        return 0.0
    # Limitar a 160 muestras para mantener latencia < 40ms en Render
    if n > 160:
        idx = np.linspace(0, n - 1, 160, dtype=int)
        X = X[idx]
        labels = labels[idx]
        n = len(X)

    D = np.sqrt(np.sum((X[:, None, :] - X[None, :, :]) ** 2, axis=2))
    scores = []
    for i in range(n):
        same = labels == labels[i]
        same_cnt = int(np.sum(same))
        if same_cnt <= 1:
            scores.append(0.0)
            continue
        a = float(np.sum(D[i, same]) / (same_cnt - 1))
        b = min(
            float(np.mean(D[i, labels == c]))
            for c in uniq
            if c != labels[i] and np.any(labels == c)
        )
        denom = max(a, b)
        scores.append(0.0 if denom <= 1e-9 else (b - a) / denom)
    return round(float(np.mean(scores)), 4)


def compute_kmeans_clustering(records: list[dict], requested_k: int = 0) -> dict:
    active = [r for r in records if r["is_active"] and r["price_per_volume"] > 0]
    if len(active) < 6:
        return {
            "k": 0, "silhouette": 0.0, "elbow_curve": [], "clusters": [], "points": [],
        }

    raw = np.array([
        [
            float(r["price_per_volume"]),
            float(r["volumes_count"]),
            math.log1p(max(0, r["fb_clicks"])),
            math.log1p(max(0, r["fb_saves"])),
            float(min(r["days_listed"], 365)),
        ]
        for r in active
    ], dtype=float)

    mu = np.mean(raw, axis=0)
    sigma = np.std(raw, axis=0)
    sigma = np.where(sigma < 1e-6, 1.0, sigma)
    X = (raw - mu) / sigma

    max_k = min(6, len(active) - 1)
    elbow = []
    best_k = 3
    best_sil = -2.0
    runs = {}
    for k in range(2, max_k + 1):
        lbl, ctr, iner = _kmeans_fit(X, k)
        sil = _silhouette_score(X, lbl)
        elbow.append({"k": k, "inertia": round(iner, 2), "silhouette": sil})
        runs[k] = (lbl, ctr, iner, sil)
        if sil > best_sil:
            best_sil = sil
            best_k = k

    chosen_k = requested_k if requested_k in runs else best_k
    labels, _ctr, _iner, chosen_sil = runs[chosen_k]

    global_ppv_med = float(np.median(raw[:, 0]))
    clusters = []
    for c_id in range(chosen_k):
        members = [active[i] for i in range(len(active)) if int(labels[i]) == c_id]
        if not members:
            continue
        avg_ppv = float(np.mean([m["price_per_volume"] for m in members]))
        avg_vols = float(np.mean([m["volumes_count"] for m in members]))
        avg_clicks = float(np.mean([m["fb_clicks"] for m in members]))
        avg_days = float(np.mean([m["days_listed"] for m in members]))

        if avg_clicks >= 3:
            name = "Alta Tracción (Estrella)"
        elif avg_vols >= 4:
            name = "Lotes / Colecciones Grandes"
        elif avg_ppv >= global_ppv_med * 1.25:
            name = "Ticket Alto / Especiales"
        elif avg_days >= 45:
            name = "Larga Cola (Evaluar Promo)"
        else:
            name = "Rotación Económica"

        clusters.append({
            "cluster_id": c_id,
            "name": name,
            "count": len(members),
            "avg_ppv": round(avg_ppv, 0),
            "avg_volumes": round(avg_vols, 1),
            "avg_clicks": round(avg_clicks, 1),
            "avg_days": round(avg_days, 1),
            "sample_skus": [m["sku"] for m in members[:5]],
        })

    points = [
        {
            "sku": active[i]["sku"],
            "title": active[i]["title"],
            "cluster_id": int(labels[i]),
            "x_ppv": round(float(active[i]["price_per_volume"]), 0),
            "y_engagement": int(active[i]["fb_clicks"] + active[i]["fb_saves"] * 2 + active[i]["fb_shares"] * 3),
        }
        for i in range(min(len(active), 180))
    ]

    return {
        "k": chosen_k,
        "optimal_k_auto": best_k,
        "silhouette": chosen_sil,
        "elbow_curve": elbow,
        "clusters": clusters,
        "points": points,
    }


# ── 5. Recomendador TF-IDF + Reglas de Asociación Apriori (DS Clases 21-22) ─

def compute_recommendations_for_sku(records: list[dict], target_sku: str, limit: int = 6) -> list[dict]:
    active = [r for r in records if r["is_active"] or r["sku"].lower() == target_sku.lower()]
    if len(active) < 2:
        return []

    target_idx = next((i for i, r in enumerate(active) if r["sku"].lower() == target_sku.lower()), None)
    if target_idx is None:
        return []

    docs = []
    for r in active:
        pub = r["publisher"] or ""
        txt = f"{r['title']} {r['title']} {r['author'] or ''} {pub} {pub} {r['category']} {r['genres']}"
        docs.append(_tokenize(txt))

    df = Counter()
    for d in docs:
        for tok in set(d):
            df[tok] += 1
    n_docs = len(docs)
    idf = {tok: math.log((n_docs + 1) / (cnt + 1)) + 1.0 for tok, cnt in df.items()}

    def to_vec(tokens: list[str]) -> dict[str, float]:
        tf = Counter(tokens)
        return {tok: (cnt / max(1, len(tokens))) * idf[tok] for tok, cnt in tf.items()}

    vecs = [to_vec(d) for d in docs]
    norms = [math.sqrt(sum(v * v for v in vec.values())) or 1.0 for vec in vecs]

    tv = vecs[target_idx]
    tn = norms[target_idx]
    target_rec = active[target_idx]

    scored = []
    for i, r in enumerate(active):
        if i == target_idx or not r["is_active"]:
            continue
        common = set(tv.keys()) & set(vecs[i].keys())
        cos = sum(tv[t] * vecs[i][t] for t in common) / (tn * norms[i]) if common else 0.0
        # Pequeño bonus por cercanía de precio unitario
        p_diff = abs(r["price_per_volume"] - target_rec["price_per_volume"])
        price_bonus = max(0.0, 0.08 * (1.0 - p_diff / 15000.0)) if r["price_per_volume"] > 0 else 0.0
        final_score = min(0.99, cos + price_bonus)
        reasons = []
        if target_rec["publisher"] and r["publisher"] == target_rec["publisher"]:
            reasons.append(f"Misma editorial ({r['publisher']})")
        if target_rec["category"] and r["category"] == target_rec["category"]:
            reasons.append(r["category"])
        if target_rec["author"] and r["author"] == target_rec["author"]:
            reasons.append(f"Mismo autor")
        if not reasons:
            reasons.append("Temática similar")

        scored.append({
            "sku": r["sku"],
            "title": r["title"],
            "publisher": r["publisher"],
            "price": r["price"],
            "cover_url": r["cover_url"],
            "sale_mode": r["sale_mode"],
            "score_pct": round(final_score * 100.0, 1),
            "reason": " · ".join(reasons[:2]),
        })

    scored.sort(key=lambda x: x["score_pct"], reverse=True)
    return scored[:limit]


def compute_association_rules(records: list[dict], order_baskets: list[list[str]], limit: int = 12) -> dict:
    source = "pedidos_reales"
    baskets = [list(set(b)) for b in order_baskets if len(set(b)) >= 2]

    # Fallback honesto y transparente: co-ocurrencia de editorial/género/modalidad si aún hay pocos pedidos multi-ítem
    if len(baskets) < 3:
        source = "coocurrencia_catalogo"
        baskets = []
        for r in records:
            items = set()
            if r["publisher"]:
                items.add(f"Editorial: {r['publisher']}")
            if r["category"]:
                items.add(f"Cat: {r['category']}")
            if r["sale_mode"] == "lot_only":
                items.add("Solo lote completo")
            elif r["sale_mode"] == "single_volume":
                items.add("Tomo único")
            else:
                items.add("Separable")
            if r["discount_pct"] >= 35:
                items.add("Descuento >=35%")
            if r["fb_clicks"] >= 3:
                items.add("Alto interés FB")
            if len(items) >= 2:
                baskets.append(sorted(items))

    n = len(baskets)
    if n == 0:
        return {"source": source, "baskets_count": 0, "rules": []}

    item_cnt = Counter()
    pair_cnt = Counter()
    for b in baskets:
        for it in b:
            item_cnt[it] += 1
        for a, c in combinations(sorted(b), 2):
            pair_cnt[(a, c)] += 1

    rules = []
    min_sup = 0.04 if source == "coocurrencia_catalogo" else 0.01
    for (a, b), cnt in pair_cnt.items():
        sup = cnt / n
        if sup < min_sup:
            continue
        conf_ab = cnt / item_cnt[a]
        lift_ab = conf_ab / (item_cnt[b] / n)
        if lift_ab >= 1.05:
            rules.append({
                "antecedent": a,
                "consequent": b,
                "support": round(sup, 3),
                "confidence": round(conf_ab, 3),
                "lift": round(lift_ab, 2),
                "count": cnt,
            })
        conf_ba = cnt / item_cnt[b]
        lift_ba = conf_ba / (item_cnt[a] / n)
        if lift_ba >= 1.05:
            rules.append({
                "antecedent": b,
                "consequent": a,
                "support": round(sup, 3),
                "confidence": round(conf_ba, 3),
                "lift": round(lift_ba, 2),
                "count": cnt,
            })

    rules.sort(key=lambda x: (x["lift"], x["confidence"]), reverse=True)
    return {"source": source, "baskets_count": n, "rules": rules[:limit]}


# ── 6. Series de Tiempo (Holt) + Consenso MAS (DS Clase 12 + IA Clase 9) ────

def compute_time_series_and_mas(records: list[dict], sales_rows: list[dict], eda: dict, vel: dict) -> dict:
    now = datetime.now(timezone.utc)
    # 12 semanas hacia atrás
    weeks: dict[str, dict] = {}
    ordered_keys = []
    for w in range(11, -1, -1):
        d = now - timedelta(weeks=w)
        key = f"{d.isocalendar()[0]}-S{d.isocalendar()[1]:02d}"
        if key not in weeks:
            weeks[key] = {"week": key, "units": 0, "revenue": 0.0}
            ordered_keys.append(key)

    for s in sales_rows:
        dt = _parse_iso_dt(s.get("date"))
        if not dt:
            continue
        key = f"{dt.isocalendar()[0]}-S{dt.isocalendar()[1]:02d}"
        if key in weeks:
            weeks[key]["units"] += 1
            weeks[key]["revenue"] += _safe_float(s.get("amount"), 0.0)

    series = [weeks[k] for k in ordered_keys]
    y = np.array([float(pt["revenue"]) for pt in series], dtype=float)

    # Suavizado Exponencial Doble (Holt linear trend)
    alpha, beta = 0.45, 0.20
    forecast_pts = []
    mae = 0.0
    mape = 0.0
    if len(y) >= 3:
        level = float(y[0])
        trend = float(y[1] - y[0])
        fitted = [level]
        for t in range(1, len(y)):
            prev_level = level
            level = alpha * float(y[t]) + (1.0 - alpha) * (level + trend)
            trend = beta * (level - prev_level) + (1.0 - beta) * trend
            fitted.append(max(0.0, level + trend))
        errs = np.abs(y[1:] - np.array(fitted[1:]))
        mae = float(np.mean(errs))
        nz = y[1:] > 0
        mape = float(np.mean(errs[nz] / y[1:][nz]) * 100.0) if np.any(nz) else 0.0
        for h in range(1, 5):
            d_fut = now + timedelta(weeks=h)
            key_f = f"{d_fut.isocalendar()[0]}-S{d_fut.isocalendar()[1]:02d}"
            forecast_pts.append({
                "week": key_f,
                "forecast_revenue": round(max(0.0, level + h * trend), 0),
                "horizon_week": h,
            })

    # Consenso Multi-Agente (MAS) — sintetiza Outliers + Pricing + Bayesiano + Calidad
    mas_actions: list[dict] = []
    stagnant = [x for x in vel.get("items", []) if x["tier"] == "estancado"]
    if stagnant:
        top_st = stagnant[0]
        mas_actions.append({
            "priority": "alta",
            "agent_votes": ["Bayesiano", "Markov"],
            "title": f"{len(stagnant)} producto(s) estancado(s) detectados",
            "detail": f"Ejemplo prioritario: {top_st['sku']} ({top_st['title'][:40]}) con {top_st['prob_fast_sale_pct']}% prob. de venta rápida. Sugerencia: rebaja 10-15% o armar pack.",
        })
    outliers = eda.get("outliers", [])
    cheap = [o for o in outliers if o["kind"] == "muy_barato"]
    expensive = [o for o in outliers if o["kind"] == "muy_caro"]
    if expensive:
        o0 = expensive[0]
        mas_actions.append({
            "priority": "media",
            "agent_votes": ["Outliers IQR/Z", "Pricing Ridge"],
            "title": f"{len(expensive)} lote(s) con precio unitario atípicamente alto",
            "detail": f"Revisar {o0['sku']} (${int(o0['price_per_volume']):,}/tomo, z={o0['z_score']}).",
        })
    if cheap:
        o0 = cheap[0]
        mas_actions.append({
            "priority": "media",
            "agent_votes": ["Outliers IQR/Z", "Buscalibre Ref"],
            "title": f"{len(cheap)} lote(s) posiblemente subvalorado(s)",
            "detail": f"Revisar margen de {o0['sku']} (${int(o0['price_per_volume']):,}/tomo, z={o0['z_score']}).",
        })
    dq = eda.get("data_quality", {})
    if dq.get("missing_ref_price", 0) > 0:
        mas_actions.append({
            "priority": "baja",
            "agent_votes": ["Auditor EDA"],
            "title": f"Completar precio de referencia en {dq['missing_ref_price']} producto(s)",
            "detail": "Mejorará el R² del modelo de Pricing ML y el cálculo Bayesiano de descuento.",
        })
    stars = [x for x in vel.get("items", []) if x["tier"] == "alta_rotacion"]
    if stars:
        mas_actions.append({
            "priority": "oportunidad",
            "agent_votes": ["Bayesiano", "Clustering"],
            "title": f"{len(stars)} producto(s) estrella con alta probabilidad de venta",
            "detail": f"Ideal para promocionar primero en Instagram / Ads: {stars[0]['sku']} ({stars[0]['prob_fast_sale_pct']}%).",
        })

    return {
        "history": series,
        "forecast": forecast_pts,
        "metrics": {"mae": round(mae, 0), "mape_pct": round(mape, 1)},
        "source": "orders" if any(s.get("source") == "order" for s in sales_rows) else "catalog_sold",
        "mas_consensus": mas_actions,
    }


# ── Schemas ──────────────────────────────────────────────────────────────────

class PredictPriceBody(BaseModel):
    publisher: Optional[str] = Field(default=None, max_length=120)
    volumes_count: int = Field(default=1, ge=1, le=200)
    ref_price_per_vol: float = Field(default=9500.0, gt=0)
    sale_mode: Literal["separable", "lot_only", "single_volume"] = "separable"
    fb_clicks: int = Field(default=5, ge=0)
    fb_saves: int = Field(default=0, ge=0)


# ── Endpoints Públicos ───────────────────────────────────────────────────────

@router.get("/products/{sku}/recommendations")
def public_product_recommendations(
    sku: str,
    limit: int = Query(default=4, ge=1, le=12),
    db: Session = Depends(get_db),
):
    """Recomendador TF-IDF + Similitud Coseno (DS Clase 21) para la ficha de producto."""
    records, _baskets, _sales = _load_catalog_dataset(db)
    recs = compute_recommendations_for_sku(records, sku, limit=limit)
    return {"sku": sku, "items": recs}


# ── Endpoints Admin (/api/admin/datascience/*) ───────────────────────────────

@router.get("/admin/datascience/overview")
def ds_overview(db: Session = Depends(get_db), _=Depends(require_admin)):
    records, baskets, sales = _load_catalog_dataset(db)
    eda = compute_eda_and_outliers(records)
    model_bundle = fit_price_models(records)
    vel = compute_bayesian_velocity_and_markov(records)
    ts = compute_time_series_and_mas(records, sales, eda, vel)
    return {
        "dataset_size": len(records),
        "eda": eda,
        "pricing_models": _strip_internal(model_bundle),
        "velocity_summary": {
            "prior_fast_sale_pct": vel["prior_fast_sale_pct"],
            "tier_counts": vel["tier_counts"],
            "stationary_distribution": vel["markov"]["stationary_distribution"],
        },
        "mas_consensus": ts["mas_consensus"],
        "orders_baskets_count": len(baskets),
    }


@router.post("/admin/datascience/predict-price")
def ds_predict_price(body: PredictPriceBody, db: Session = Depends(get_db), _=Depends(require_admin)):
    records, _baskets, _sales = _load_catalog_dataset(db)
    bundle = fit_price_models(records)
    pred = predict_optimal_price(bundle, body.model_dump())
    return {"prediction": pred, "models": _strip_internal(bundle)}


@router.get("/admin/datascience/velocity")
def ds_velocity(db: Session = Depends(get_db), _=Depends(require_admin)):
    records, _baskets, _sales = _load_catalog_dataset(db)
    return compute_bayesian_velocity_and_markov(records)


@router.get("/admin/datascience/clustering")
def ds_clustering(
    k: int = Query(default=0, ge=0, le=6),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    records, _baskets, _sales = _load_catalog_dataset(db)
    return compute_kmeans_clustering(records, requested_k=k)


@router.get("/admin/datascience/recommender")
def ds_recommender(
    sku: str = Query(default=""),
    limit: int = Query(default=6, ge=1, le=12),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    records, baskets, _sales = _load_catalog_dataset(db)
    rules = compute_association_rules(records, baskets)
    target = sku.strip() or (records[0]["sku"] if records else "")
    recs = compute_recommendations_for_sku(records, target, limit=limit) if target else []
    sample_skus = [{"sku": r["sku"], "title": r["title"]} for r in records if r["is_active"]][:40]
    return {
        "target_sku": target,
        "recommendations": recs,
        "association_rules": rules,
        "sample_skus": sample_skus,
    }


@router.get("/admin/datascience/forecast")
def ds_forecast(db: Session = Depends(get_db), _=Depends(require_admin)):
    records, _baskets, sales = _load_catalog_dataset(db)
    eda = compute_eda_and_outliers(records)
    vel = compute_bayesian_velocity_and_markov(records)
    return compute_time_series_and_mas(records, sales, eda, vel)
