"""Pruebas unitarias aisladas para la integración de Ollama Local y su puente autenticado."""

from __future__ import annotations

import importlib.util
import re
import sys
import types
from pathlib import Path

import pytest

BACK_DIR = Path(__file__).resolve().parents[1]
ROUTES_DIR = BACK_DIR / "app" / "api" / "routes"
BRIDGE_PATH = Path(r"c:\Trabajo\AlpacachinoWebTics2\Imagenes\ollama_bridge.py")


def _load_route_isolated(name: str, filename: str):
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

    spec = importlib.util.spec_from_file_location(name, str(ROUTES_DIR / filename))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_ollama_bridge_secret_and_allowlist():
    if not BRIDGE_PATH.exists():
        pytest.skip("Local ollama_bridge.py is outside repo on CI runners.")
    spec = importlib.util.spec_from_file_location("ollama_bridge_test", str(BRIDGE_PATH))
    bridge = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(bridge)

    assert bridge.verify_bridge_secret("abc123", "abc123") is True
    assert bridge.verify_bridge_secret("abc124", "abc123") is False
    assert bridge.verify_bridge_secret("", "abc123") is False
    assert bridge.verify_bridge_secret(None, "abc123") is False
    assert bridge.verify_bridge_secret("abc123", "") is False

    for allowed in ("/api/tags", "/api/chat", "/api/generate", "/api/ps", "/api/version", "/api/show"):
        assert bridge.is_allowed_ollama_path(allowed) is True
        assert bridge.is_allowed_ollama_path(allowed + "?foo=bar") is True

    for blocked in ("/api/delete", "/api/pull", "/api/push", "/api/create", "/api/copy", "/../etc/passwd", "/api/tags/../../delete", "/"):
        assert bridge.is_allowed_ollama_path(blocked) is False


def test_ollama_fallback_trigger_rules():
    mod = _load_route_isolated("ollama_route_test", "ollama_integration.py")
    text_parts = [{"text": "Redacta un copy para manga"}]
    vision_parts = [{"text": "Analiza"}, {"inline_data": {"mime_type": "image/jpeg", "data": "AAAA"}}]

    for code in (429, 500, 502, 503, 504):
        ok, reason = mod.should_trigger_ollama_fallback(code, text_parts, True, True)
        assert ok is True and reason == "ok"

    assert mod.should_trigger_ollama_fallback(400, text_parts, True, True)[0] is False
    assert mod.should_trigger_ollama_fallback(401, text_parts, True, True)[0] is False
    assert mod.should_trigger_ollama_fallback(403, text_parts, True, True)[0] is False
    assert mod.should_trigger_ollama_fallback(503, text_parts, False, True) == (False, "fallback_disabled")
    assert mod.should_trigger_ollama_fallback(503, text_parts, True, False) == (False, "missing_base_url")
    assert mod.should_trigger_ollama_fallback(503, vision_parts, True, True) == (
        False,
        "vision_parts_not_supported",
    )


def test_ollama_chat_payload_and_json_mode():
    mod = _load_route_isolated("ollama_route_test", "ollama_integration.py")
    p_plain = mod.build_ollama_chat_payload(
        prompt="Hola",
        system_instruction="Eres asistente",
        model="mistral:7b",
        temperature=0.2,
        max_tokens=256,
        history=[{"role": "user", "text": "uno"}, {"role": "model", "text": "dos"}],
    )
    assert p_plain["model"] == "mistral:7b"
    assert p_plain["stream"] is False
    assert "format" not in p_plain
    assert len(p_plain["messages"]) == 4
    assert p_plain["messages"][0]["role"] == "system"
    assert p_plain["messages"][2]["role"] == "assistant"
    assert p_plain["options"] == {"temperature": 0.2, "num_predict": 256}

    p_json = mod.build_ollama_chat_payload(
        prompt="Devuelve JSON",
        system_instruction="Solo JSON",
        model="llama3:8b",
        response_mime_type="application/json",
    )
    assert p_json["format"] == "json"


def test_ollama_url_validation_anti_ssrf():
    mod = _load_route_isolated("ollama_route_test", "ollama_integration.py")
    assert mod._validate_ollama_url("https://ollama.alpacachino.com/") == "https://ollama.alpacachino.com"
    assert mod._validate_ollama_url("http://127.0.0.1:11435") == "http://127.0.0.1:11435"
    assert mod._validate_ollama_url("http://localhost:11434") == "http://localhost:11434"

    for bad in (
        "http://ollama.alpacachino.com",
        "file:///etc/passwd",
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.1",
        "https://192.168.1.50",
        "",
    ):
        with pytest.raises(ValueError):
            mod._validate_ollama_url(bad)


def test_n8n_includes_ollama_prompt_action_33():
    mod = _load_route_isolated("n8n_ollama_check", "n8n_integration.py")
    declared = {a["action"] for a in mod.SUPPORTED_ACTIONS}
    assert "ollama.prompt" in declared
    assert len(declared) == 33
    src = (ROUTES_DIR / "n8n_integration.py").read_text(encoding="utf-8")
    dispatch_src = src.split("def _dispatch_action(")[1]
    handled = set(re.findall(r'if action == "([^"]+)"', dispatch_src))
    assert declared == handled
