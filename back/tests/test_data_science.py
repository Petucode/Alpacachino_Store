"""Tests unitarios puros (sin DB ni red externa) para el motor Data Science & IA."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

BACK_DIR = Path(__file__).resolve().parents[1]
DS_FILE = BACK_DIR / "app" / "api" / "routes" / "data_science.py"


def _load_ds():
    if str(BACK_DIR) not in sys.path:
        sys.path.insert(0, str(BACK_DIR))
    for pkg in ("app", "app.api", "app.api.routes", "app.core", "app.db"):
        if pkg not in sys.modules:
            m = types.ModuleType(pkg)
            m.__path__ = []
            sys.modules[pkg] = m
    if "app.api.deps" not in sys.modules:
        deps = types.ModuleType("app.api.deps")
        deps.require_admin = lambda: None
        sys.modules["app.api.deps"] = deps
    if "app.db.session" not in sys.modules:
        dbs = types.ModuleType("app.db.session")
        dbs.get_db = lambda: None
        sys.modules["app.db.session"] = dbs
    spec = importlib.util.spec_from_file_location("ds_test_mod", str(DS_FILE))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def _synthetic_records() -> list[dict]:
    base = []
    for i in range(18):
        pub = "Panini" if i % 2 == 0 else "Ivrea"
        ppv = 7000.0 + (i % 4) * 500.0
        base.append({
            "id": str(i),
            "sku": f"ALP-{i:04d}",
            "title": f"{'Naruto' if i % 2 == 0 else 'Berserk'} Tomo {i + 1}",
            "author": "Masashi Kishimoto" if i % 2 == 0 else "Kentaro Miura",
            "publisher": pub,
            "category": "Manga",
            "sale_mode": "lot_only" if i % 5 == 0 else ("single_volume" if i % 3 == 0 else "separable"),
            "price": ppv * (2 if i % 4 == 0 else 1),
            "cover_url": "https://example.com/c.jpg",
            "has_cover": True,
            "is_active": i < 14,
            "created_at": "2026-12-01T12:00:00+00:00",
            "updated_at": f"2026-12-{10 + (i % 15):02d}T12:00:00+00:00",
            "available": 1 if i < 14 else 0,
            "volumes_count": 2 if i % 4 == 0 else 1,
            "raw_lot_items_count": 2 if i % 4 == 0 else 1,
            "sold_vols": 0 if i < 14 else 1,
            "price_per_volume": ppv,
            "ref_total": 12000.0 * (2 if i % 4 == 0 else 1),
            "ref_price_per_vol": 12000.0,
            "discount_pct": 38.0,
            "days_listed": 5 + i * 3,
            "fb_clicks": i * 2,
            "fb_saves": i % 3,
            "fb_shares": i % 2,
            "mp_status": "published",
            "genres": "Shonen, Aventura" if i % 2 == 0 else "Seinen, Fantasía",
            "synopsis": "",
        })
    # Outlier extremo caro
    base.append({
        **base[0],
        "id": "outlier",
        "sku": "ALP-9999",
        "title": "Edición Ultra Cara",
        "price": 55000.0,
        "volumes_count": 1,
        "price_per_volume": 55000.0,
        "is_active": True,
    })
    return base


def test_eda_detects_outlier():
    mod = _load_ds()
    recs = _synthetic_records()
    eda = mod.compute_eda_and_outliers(recs)
    assert eda["stats"]["active_count"] == 15
    assert eda["outliers_count"] >= 1
    assert any(o["sku"] == "ALP-9999" and o["kind"] == "muy_caro" for o in eda["outliers"])


def test_pricing_models_ridge_knn_and_mas():
    mod = _load_ds()
    recs = _synthetic_records()
    bundle = mod.fit_price_models(recs)
    assert bundle["ready"] is True
    pred = mod.predict_optimal_price(bundle, {"publisher": "Panini", "volumes_count": 2, "ref_price_per_vol": 12000, "sale_mode": "separable", "fb_clicks": 8})
    assert pred["suggested_lot_price"] > 0
    assert pred["range_min_lot"] <= pred["suggested_lot_price"] <= pred["range_max_lot"]


def test_bayesian_and_markov_valid_probabilities():
    mod = _load_ds()
    res = mod.compute_bayesian_velocity_and_markov(_synthetic_records())
    assert all(0.0 <= x["prob_fast_sale_pct"] <= 100.0 for x in res["items"])
    P = res["markov"]["transition_matrix"]
    assert len(P) == 4
    for row in P:
        assert abs(sum(row) - 1.0) < 1e-2
    stat_sum = sum(x["probability_pct"] for x in res["markov"]["stationary_distribution"])
    assert abs(stat_sum - 100.0) < 0.2


def test_kmeans_clustering_and_elbow():
    mod = _load_ds()
    res = mod.compute_kmeans_clustering(_synthetic_records(), requested_k=0)
    assert 2 <= res["k"] <= 6
    assert -1.0 <= res["silhouette"] <= 1.0
    assert len(res["elbow_curve"]) >= 2
    assert len(res["clusters"]) >= 1


def test_tfidf_recommender_and_apriori():
    mod = _load_ds()
    recs = _synthetic_records()
    similar = mod.compute_recommendations_for_sku(recs, "ALP-0000", limit=3)
    assert len(similar) == 3
    # Naruto (even index, Panini) should rank higher than Berserk (odd index, Ivrea)
    assert similar[0]["publisher"] == "Panini"
    rules = mod.compute_association_rules(recs, [])
    assert len(rules["rules"]) >= 1


def test_time_series_holt_forecast():
    mod = _load_ds()
    recs = _synthetic_records()
    eda = mod.compute_eda_and_outliers(recs)
    vel = mod.compute_bayesian_velocity_and_markov(recs)
    sales = [{"date": "2026-12-01T12:00:00+00:00", "amount": 15000, "source": "order"},
             {"date": "2026-12-15T12:00:00+00:00", "amount": 22000, "source": "order"},
             {"date": "2026-12-29T12:00:00+00:00", "amount": 28000, "source": "order"}]
    fc = mod.compute_time_series_and_mas(recs, sales, eda, vel)
    assert len(fc["history"]) == 12
    assert len(fc["forecast"]) == 4
    assert len(fc["mas_consensus"]) >= 1
