"""Suite automática de pruebas unitarias (sin DB ni red externa) para Alpacachino Store.

Se ejecuta localmente con `pytest -q back/tests` y en GitHub Actions en cada push/PR.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import types
from pathlib import Path

BACK_DIR = Path(__file__).resolve().parents[1]
ROUTES_DIR = BACK_DIR / "app" / "api" / "routes"


def _load_route_isolated(name: str, filename: str):
    """Carga un módulo de rutas en aislamiento (stubbing deps/config/db)."""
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
        deps.get_current_user = lambda: None
        sys.modules["app.api.deps"] = deps
    if "app.core.config" not in sys.modules:
        cfg = types.ModuleType("app.core.config")
        cfg.settings = types.SimpleNamespace(
            PUBLIC_API_URL="https://alpacachino-store-api.onrender.com",
            PUBLIC_SITE_URL="https://alpacachino.com",
            BUSCALIBRE_AFFILIATE_ID="eca8fc2a1ffd96a20372",
            ENV="test",
            DEBUG=False,
        )
        sys.modules["app.core.config"] = cfg
    if "app.db.session" not in sys.modules:
        dbs = types.ModuleType("app.db.session")
        dbs.SessionLocal = lambda: None
        dbs.get_db = lambda: None
        sys.modules["app.db.session"] = dbs
    if "app.core.rate_limit" not in sys.modules:
        rl = types.ModuleType("app.core.rate_limit")
        class _DummyLimiter:
            def limit(self, *_a, **_kw):
                return lambda fn: fn
        rl.limiter = _DummyLimiter()
        sys.modules["app.core.rate_limit"] = rl

    spec = importlib.util.spec_from_file_location(name, str(ROUTES_DIR / filename))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_n8n_templates_and_graphs_valid():
    mod = _load_route_isolated("n8n_test_mod", "n8n_integration.py")
    assert len(mod.TEMPLATE_META) == 6

    for meta in mod.TEMPLATE_META:
        wf = mod._build_template_workflow(
            meta["id"],
            "https://alpacachino-store-api.onrender.com",
            "PEGAR_TU_BRIDGE_SECRET",
        )
        names = {n["name"] for n in wf["nodes"]}
        for src, conns in wf["connections"].items():
            assert src in names, f"{meta['code']}: source node missing: {src}"
            for branches in conns.values():
                for branch in branches:
                    for edge in branch:
                        assert edge["node"] in names, f"{meta['code']}: target node missing: {edge['node']}"
        raw = json.dumps(wf)
        assert "PEGAR_TU_BRIDGE_SECRET" in raw
        for leaked in ("AIzaSy", "ghp_", "sk-proj-", "eyJhbGci"):
            assert leaked not in raw


def test_n8n_actions_parity_and_aliases():
    mod = _load_route_isolated("n8n_test_mod", "n8n_integration.py")
    src = (ROUTES_DIR / "n8n_integration.py").read_text(encoding="utf-8")
    dispatch_src = src.split("def _dispatch_action(")[1]
    handled = set(re.findall(r'if action == "([^"]+)"', dispatch_src))
    declared = {a["action"] for a in mod.SUPPORTED_ACTIONS}
    assert declared == handled, f"Mismatch declared={declared ^ handled}"
    assert "inbox.reply_conversation" in declared
    assert "bluex.prepare_draft" in declared

    for old_id, new_id in mod._TEMPLATE_ALIASES.items():
        w1 = mod._build_template_workflow(old_id, "https://example.com", "SEC")
        w2 = mod._build_template_workflow(new_id, "https://example.com", "SEC")
        assert w1["name"] == w2["name"]


def test_bluex_quote_and_no_fake_priority():
    mod = _load_route_isolated("bx_test_mod", "shipping_bluex.py")
    q_std = mod._compute_quote("Región Metropolitana", "Valparaíso", "punto_blue", "estandar", "S", 0.8, 25, 20, 8)
    assert q_std["quoted_price"] > 0
    assert q_std["delivery_type"] == "punto_blue"
    # Even if someone sends legacy service_type='priority', Blue Express no longer charges +20%
    q_pri = mod._compute_quote("Región Metropolitana", "Valparaíso", "punto_blue", "priority", "S", 0.8, 25, 20, 8)
    assert q_pri["quoted_price"] == q_std["quoted_price"]


def test_starken_quote_basic():
    bx_mod = _load_route_isolated("app.api.routes.shipping_bluex", "shipping_bluex.py")
    sys.modules["app.api.routes.shipping_bluex"] = bx_mod
    mod = _load_route_isolated("st_test_mod", "shipping_starken.py")
    q = mod._compute_quote("Región Metropolitana", "Biobío", "sucursal", "normal", "por_pagar", "S", 0.8, 25, 20, 8)
    assert q["quoted_price"] > 0


def test_gemini_official_description_keeps_store_links():
    mod = _load_route_isolated("gem_test_mod", "gemini_integration.py")
    desc = mod._assemble_alpacachino_description(
        title="To Your Eternity Tomo 1",
        author="Yoshitoki Oima",
        publisher="Panini",
        price_clp=7000,
        sell_separately=True,
        sale_mode="single_volume",
        avail=[{"volume_label": "Tomo 1", "publisher": "Panini", "language": "Español", "unit_price": 7000, "is_sold": False}],
        series_info={"synopsis": "Un ente inmortal recorre la tierra."},
        ref_total_price=11990,
        savings_percent=42,
        sku="ALP-0999",
        current_description="",
        intro="Edición impecable de colección para fanáticos del manga.",
        hashtags="#AlpacachinoStore #ToYourEternity #MangaChile #Panini #Coleccionistas",
    )
    assert len(desc) <= 2120
    assert "alpacachino" in desc.lower()
    assert "instagram" in desc.lower()
    assert "ALP-0999" in desc
