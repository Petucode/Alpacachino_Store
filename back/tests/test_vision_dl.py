"""Tests unitarios puros (sin DB ni red) para Visión PDI y Deep Learning / RL."""

from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

import numpy as np
from PIL import Image

BACK_DIR = Path(__file__).resolve().parents[1]
ROUTES_DIR = BACK_DIR / "app" / "api" / "routes"


def _load_mod(name: str, filename: str):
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
    spec = importlib.util.spec_from_file_location(name, str(ROUTES_DIR / filename))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def _make_dark_image() -> Image.Image:
    arr = np.full((180, 180, 3), 18, dtype=np.uint8)
    arr[40:140, 40:140] = 35
    return Image.fromarray(arr, mode="RGB")


def _make_crisp_image() -> Image.Image:
    arr = np.full((420, 420, 3), 235, dtype=np.uint8)
    # Checkerboard edges for high sharpness & contrast
    for y in range(40, 380, 40):
        for x in range(40, 380, 40):
            if ((x + y) // 40) % 2 == 0:
                arr[y:y + 36, x:x + 36] = (40, 80, 200)
            else:
                arr[y:y + 36, x:x + 36] = (230, 180, 50)
    return Image.fromarray(arr, mode="RGB")


def test_pdi_analyze_dark_vs_crisp():
    v = _load_mod("v_test", "vision_dl.py")
    d_dark = v.analyze_image_pdi(_make_dark_image())
    d_crisp = v.analyze_image_pdi(_make_crisp_image())
    assert d_dark["diagnosis"] == "oscura"
    assert d_dark["luminance"]["pct_dark"] > 60.0
    assert d_crisp["diagnosis"] == "optima"
    assert d_crisp["score"] > d_dark["score"]
    assert len(d_crisp["palette_hex"]) >= 2
    assert len(d_crisp["dhash"]) == 16


def test_pdi_enhance_improves_dark_image():
    v = _load_mod("v_test", "vision_dl.py")
    enh, stats = v.enhance_image_pdi(_make_dark_image(), auto_contrast=True, gamma=1.6, sharpen=1.4, saturation=1.15)
    assert enh.size == (180, 180)
    assert stats["after"]["luminance"]["p50"] > stats["before"]["luminance"]["p50"]


def test_visual_duplicates_dhash():
    v = _load_mod("v_test", "vision_dl.py")
    crisp = _make_crisp_image()
    dark = _make_dark_image()
    s1 = {"sku": "ALP-1", "title": "A", "dhash": v._compute_dhash_hex(crisp), "hsv_hist": v._hsv_hist(crisp)}
    s2 = {"sku": "ALP-2", "title": "A copy", "dhash": v._compute_dhash_hex(crisp.resize((200, 200))), "hsv_hist": v._hsv_hist(crisp)}
    s3 = {"sku": "ALP-3", "title": "Dark", "dhash": v._compute_dhash_hex(dark), "hsv_hist": v._hsv_hist(dark)}
    dups = v.compute_visual_duplicates([s1, s2, s3])
    assert len(dups) == 1
    assert dups[0]["sku_a"] == "ALP-1" and dups[0]["sku_b"] == "ALP-2"
    assert dups[0]["similarity_pct"] >= 95.0


def test_detect_lot_regions_bounds():
    v = _load_mod("v_test", "vision_dl.py")
    boxes = v.detect_lot_regions_pdi(_make_crisp_image(), expected_count=3)
    assert len(boxes) == 3
    for b in boxes:
        assert 0.0 <= b["x_pct"] <= 100.0
        assert 0.0 <= b["y_pct"] <= 100.0
        assert 0.0 <= b["cx_pct"] <= 100.0
        assert 0.0 <= b["cy_pct"] <= 100.0


def test_mlp_training_and_rl_policy():
    ds = _load_mod("app.api.routes.data_science", "data_science.py")
    sys.modules["app.api.routes.data_science"] = ds
    v = _load_mod("v_test", "vision_dl.py")

    records = []
    for i in range(24):
        ppv = 6500.0 + (i % 5) * 800.0
        records.append({
            "sku": f"ALP-{i:03d}",
            "publisher": "Panini" if i % 2 == 0 else "Ivrea",
            "volumes_count": 1 + (i % 4),
            "ref_price_per_vol": 11500.0,
            "sale_mode": "lot_only" if i % 4 == 0 else "separable",
            "price_per_volume": ppv,
            "discount_pct": 10.0 + (i % 6) * 7.0,
            "fb_clicks": i % 7,
            "fb_saves": i % 3,
            "fb_shares": i % 2,
            "days_listed": 5 + i * 2,
            "is_active": i < 18,
        })

    mlp = v.train_mlp_pricing_numpy(records, epochs=40)
    assert mlp["ready"] is True
    assert mlp["loss_history"][-1]["loss"] < mlp["loss_history"][0]["loss"]
    assert len(mlp["comparison"]) == 4

    rl = v.compute_rl_pricing_policy(records)
    assert len(rl["policy"]) == 4
    for row in rl["policy"]:
        assert row["optimal_action"] in rl["actions"]
