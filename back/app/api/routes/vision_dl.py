"""Motor de Visión Digital (PDI) + Deep Learning & Aprendizaje Reforzado.

Implementado 100% con `numpy` y `Pillow` (ya presentes en `back/requirements.txt`,
0 créditos de IA y mínimo consumo de RAM en Render) aplicando directamente:
  - PROCESAMIENTO DE IMAGENES (Clases 4-10 + Tarea 1 `metricas_inspeccion_0.txt`):
      Luminancia Y (P1/P5/P50/P95/P99, % negro puro, % sombras, % saturadas),
      Histograma, Corrección Gamma, Filtros Pasa-Altos (UnsharpMask) y Laplaciano.
  - USM ELO328 Procesamiento Digital de Imágenes (Unidades 1-2 + VisualPDI):
      Espacio HSV, cuantización Median-Cut de paleta dominante, bordes Sobel,
      segmentación de cajas/tomos (concepto YOLO) y detección de duplicados dHash.
  - DEEP LEARNING (Clases 2-15 + Tareas 1-3):
      Red Neuronal Profunda vectorizada (MLP ReLU + Adam + L2 en numpy) comparada
      contra Ridge y KNN, más política de precios por Aprendizaje Reforzado (UCB1).
"""

from __future__ import annotations

import base64
import io
import math
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import httpx
import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query
from PIL import Image, ImageEnhance, ImageFilter, ImageOps
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.db.session import get_db

router = APIRouter(prefix="/admin/datascience", tags=["vision-dl"])

# Caché liviano en memoria para no re-descargar portadas repetidas
_IMAGE_CACHE: dict[str, tuple[float, bytes]] = {}
_CACHE_TTL_S = 600.0
_CACHE_MAX_ITEMS = 48


def _fetch_image(url: str, timeout_s: float = 6.0) -> Image.Image:
    now = time.time()
    cached = _IMAGE_CACHE.get(url)
    if cached and (now - cached[0]) < _CACHE_TTL_S:
        return Image.open(io.BytesIO(cached[1])).convert("RGB")
    with httpx.Client(timeout=timeout_s, follow_redirects=True) as client:
        r = client.get(url)
        r.raise_for_status()
        raw = r.content
    if len(_IMAGE_CACHE) >= _CACHE_MAX_ITEMS:
        oldest = min(_IMAGE_CACHE.items(), key=lambda kv: kv[1][0])[0]
        _IMAGE_CACHE.pop(oldest, None)
    _IMAGE_CACHE[url] = (now, raw)
    return Image.open(io.BytesIO(raw)).convert("RGB")


def _quantize_palette_hex(img: Image.Image, n_colors: int = 4) -> list[str]:
    """Paleta dominante usando cuantización Median-Cut (USM Clase 5)."""
    thumb = img.copy()
    thumb.thumbnail((120, 120))
    method = getattr(getattr(Image, "Quantize", Image), "MEDIANCUT", 0)
    q = thumb.quantize(colors=n_colors, method=method)
    pal = q.getpalette() or []
    counts = q.getcolors(maxcolors=n_colors + 4) or []
    counts.sort(key=lambda x: x[0], reverse=True)
    hexes: list[str] = []
    for _cnt, idx in counts[:n_colors]:
        base = idx * 3
        if base + 2 < len(pal):
            r, g, b = pal[base], pal[base + 1], pal[base + 2]
            hexes.append(f"#{r:02x}{g:02x}{b:02x}")
    return hexes


def _compute_dhash_hex(img: Image.Image) -> str:
    """Firma perceptual dHash de 64 bits (detecta copias aunque cambie resolución)."""
    g = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    arr = np.asarray(g, dtype=np.int16)
    diff = arr[:, 1:] > arr[:, :-1]
    bits = 0
    for b in diff.flatten():
        bits = (bits << 1) | int(bool(b))
    return f"{bits:016x}"


def _hamming_distance(h1: str, h2: str) -> int:
    try:
        return (int(h1, 16) ^ int(h2, 16)).bit_count()
    except Exception:
        return 64


def _hsv_hist(img: Image.Image) -> np.ndarray:
    small = img.resize((64, 64)).convert("HSV")
    arr = np.asarray(small, dtype=np.uint8)
    hh, _ = np.histogram(arr[:, :, 0], bins=16, range=(0, 256))
    sh, _ = np.histogram(arr[:, :, 1], bins=8, range=(0, 256))
    vec = np.concatenate([hh, sh]).astype(float)
    norm = float(np.linalg.norm(vec)) or 1.0
    return vec / norm


def _luminance_array(img: Image.Image, max_side: int = 256) -> np.ndarray:
    work = img.copy()
    work.thumbnail((max_side, max_side))
    rgb = np.asarray(work.convert("RGB"), dtype=np.float32)
    # Luminancia ITU-R BT.601 (exacta a PDI Tarea 1)
    return 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]


def _laplacian_variance(y: np.ndarray) -> float:
    if y.shape[0] < 3 or y.shape[1] < 3:
        return 0.0
    lap = (
        y[:-2, 1:-1]
        + y[2:, 1:-1]
        + y[1:-1, :-2]
        + y[1:-1, 2:]
        - 4.0 * y[1:-1, 1:-1]
    )
    return float(np.var(lap))


def _sobel_magnitude(y: np.ndarray) -> np.ndarray:
    if y.shape[0] < 3 or y.shape[1] < 3:
        return np.zeros_like(y)
    gx = (
        -y[:-2, :-2] + y[:-2, 2:]
        - 2.0 * y[1:-1, :-2] + 2.0 * y[1:-1, 2:]
        - y[2:, :-2] + y[2:, 2:]
    )
    gy = (
        -y[:-2, :-2] - 2.0 * y[:-2, 1:-1] - y[:-2, 2:]
        + y[2:, :-2] + 2.0 * y[2:, 1:-1] + y[2:, 2:]
    )
    return np.sqrt(gx * gx + gy * gy)


# ── 1. Funciones Puras PDI (unit-testables sin red ni DB) ────────────────────

def analyze_image_pdi(img: Image.Image) -> dict:
    rgb_img = img.convert("RGB")
    w, h = rgb_img.size
    y = _luminance_array(rgb_img, max_side=256)
    p1, p5, p50, p95, p99 = np.percentile(y, [1, 5, 50, 95, 99])

    pct_black = float(np.mean(y < 1.0) * 100.0)
    pct_low_shadow = float(np.mean(y < 15.0) * 100.0)
    pct_dark = float(np.mean(y < 30.0) * 100.0)
    pct_saturated = float(np.mean(y > 240.0) * 100.0)
    rms_contrast = float(np.std(y))
    sharpness = _laplacian_variance(y)

    hsv = np.asarray(rgb_img.resize((96, 96)).convert("HSV"), dtype=np.float32)
    sat_mean = float(np.mean(hsv[:, :, 1]) / 255.0 * 100.0)

    # Diagnóstico cuantitativo + score 0..100
    score = 100.0
    issues: list[str] = []
    diagnosis = "optima"
    if p50 < 62 or pct_dark > 55.0:
        score -= 30.0
        issues.append("Subexpuesta / oscura")
        diagnosis = "oscura"
    elif p50 > 218 or pct_saturated > 30.0:
        score -= 22.0
        issues.append("Sobreexpuesta")
        diagnosis = "sobreexpuesta"
    if sharpness < 95.0:
        score -= 25.0
        issues.append("Baja nitidez (posible desenfoque)")
        if diagnosis == "optima":
            diagnosis = "borrosa"
    if rms_contrast < 32.0:
        score -= 18.0
        issues.append("Bajo contraste")
        if diagnosis == "optima":
            diagnosis = "bajo_contraste"
    if max(w, h) < 400:
        score -= 12.0
        issues.append("Resolución baja")

    score = max(0.0, min(100.0, score))
    rec_map = {
        "optima": "Lista para publicar en Marketplace e Instagram",
        "oscura": "Aplicar Gamma 1.3–1.6 + Auto-Contraste en VisualPDI",
        "sobreexpuesta": "Reducir Gamma (~0.8) y aplicar contraste suave",
        "borrosa": "Aplicar Filtro Pasa-Altos (UnsharpMask) o volver a fotografiar",
        "bajo_contraste": "Activar Auto-Contraste o Ecualización de Histograma",
    }

    return {
        "width": int(w),
        "height": int(h),
        "luminance": {
            "min": round(float(np.min(y)), 1),
            "max": round(float(np.max(y)), 1),
            "p1": round(float(p1), 1),
            "p5": round(float(p5), 1),
            "p50": round(float(p50), 1),
            "p95": round(float(p95), 1),
            "p99": round(float(p99), 1),
            "pct_pure_black": round(pct_black, 2),
            "pct_low_shadows": round(pct_low_shadow, 2),
            "pct_dark": round(pct_dark, 2),
            "pct_saturated_highs": round(pct_saturated, 2),
            "rms_contrast": round(rms_contrast, 1),
        },
        "sharpness_laplacian": round(sharpness, 1),
        "saturation_mean_pct": round(sat_mean, 1),
        "palette_hex": _quantize_palette_hex(rgb_img, 4),
        "dhash": _compute_dhash_hex(rgb_img),
        "score": round(score, 1),
        "diagnosis": diagnosis,
        "issues": issues,
        "recommendation": rec_map.get(diagnosis, "Revisar manualmente"),
    }


def enhance_image_pdi(
    img: Image.Image,
    *,
    auto_contrast: bool = True,
    equalize: bool = False,
    sharpen: float = 1.4,
    saturation: float = 1.15,
    gamma: float = 1.0,
) -> tuple[Image.Image, dict]:
    out = img.convert("RGB")
    before = analyze_image_pdi(out)

    # 1. Corrección Gamma (PDI Clase 5)
    g_val = max(0.35, min(3.0, float(gamma)))
    if abs(g_val - 1.0) > 0.02:
        inv_g = 1.0 / g_val
        lut = [int(round(((i / 255.0) ** inv_g) * 255.0)) for i in range(256)]
        out = out.point(lut * 3)

    # 2. Mejoramiento de Histograma (PDI Clase 5)
    # Si el usuario subió Gamma para aclarar una foto oscura, evitamos que autocontrast
    # aplaste el fondo oscuro hacia negro puro (mezcla suave 50/50 con la salida gamma).
    if equalize:
        out = ImageOps.equalize(out)
    elif auto_contrast:
        ac = ImageOps.autocontrast(out, cutoff=0)
        if g_val > 1.05:
            out = Image.blend(out, ac, alpha=0.4)
        else:
            out = ac

    # 3. Saturación en espacio de color (PDI Clase 6)
    sat_val = max(0.5, min(2.0, float(saturation)))
    if abs(sat_val - 1.0) > 0.02:
        out = ImageEnhance.Color(out).enhance(sat_val)

    # 4. Filtro Pasa-Altos / Nitidez (PDI Clase 8 · UnsharpMask)
    sh_val = max(0.0, min(3.0, float(sharpen)))
    if sh_val > 0.05:
        pct = int(min(220, sh_val * 95))
        out = out.filter(ImageFilter.UnsharpMask(radius=1.6, percent=pct, threshold=3))

    after = analyze_image_pdi(out)
    return out, {"before": before, "after": after}


def compute_visual_duplicates(signatures: list[dict], max_hamming: int = 10) -> list[dict]:
    """Detecta posibles duplicados comparando distancia de Hamming dHash + coseno HSV."""
    dups: list[dict] = []
    n = len(signatures)
    for i in range(n):
        for j in range(i + 1, n):
            a, b = signatures[i], signatures[j]
            hd = _hamming_distance(a["dhash"], b["dhash"])
            if hd > max_hamming:
                continue
            hash_sim = (1.0 - hd / 64.0) * 100.0
            hsv_sim = float(np.dot(a["hsv_hist"], b["hsv_hist"])) * 100.0 if ("hsv_hist" in a and "hsv_hist" in b) else hash_sim
            combined = 0.65 * hash_sim + 0.35 * hsv_sim
            if combined >= 82.0:
                dups.append({
                    "sku_a": a["sku"],
                    "title_a": a["title"],
                    "sku_b": b["sku"],
                    "title_b": b["title"],
                    "hamming_distance": hd,
                    "similarity_pct": round(combined, 1),
                })
    dups.sort(key=lambda x: x["similarity_pct"], reverse=True)
    return dups[:15]


def detect_lot_regions_pdi(img: Image.Image, expected_count: int = 0) -> list[dict]:
    """Segmenta regiones/tomos candidatos vía gradientes Sobel + proyección (sin Gemini)."""
    y = _luminance_array(img, max_side=240)
    mag = _sobel_magnitude(y)
    h, w = mag.shape
    if h < 12 or w < 12:
        return [{"index": 1, "x_pct": 10.0, "y_pct": 10.0, "w_pct": 80.0, "h_pct": 80.0, "cx_pct": 50.0, "cy_pct": 50.0, "confidence": 0.5}]

    # Umbral adaptativo sobre energía de bordes
    thr = float(np.percentile(mag, 68))
    mask = (mag > max(thr, 18.0)).astype(np.float32)

    # Buscar caja principal de contenido (elimina márgenes de fondo)
    row_energy = mask.mean(axis=1)
    col_energy = mask.mean(axis=0)
    ys = np.where(row_energy > max(0.06, float(row_energy.max()) * 0.16))[0]
    xs = np.where(col_energy > max(0.06, float(col_energy.max()) * 0.16))[0]
    if len(ys) < 4 or len(xs) < 4:
        y0, y1, x0, x1 = int(h * 0.08), int(h * 0.92), int(w * 0.08), int(w * 0.92)
    else:
        y0, y1 = int(ys[0]), int(ys[-1]) + 1
        x0, x1 = int(xs[0]), int(xs[-1]) + 1

    # Si se conoce expected_count (o inferimos grilla simple), subdividimos dentro de la región activa
    bw = max(1, x1 - x0)
    bh = max(1, y1 - y0)
    if expected_count <= 0:
        aspect = bw / max(1, bh)
        if aspect >= 1.55:
            cols, rows = 3, 1
        elif aspect >= 1.15:
            cols, rows = 2, 1
        else:
            cols, rows = 1, 1
        total_boxes = cols * rows
    else:
        total_boxes = max(1, min(expected_count, 24))
        cols = max(1, int(math.ceil(math.sqrt(total_boxes * (bw / max(1.0, bh))))))
        rows = max(1, int(math.ceil(total_boxes / cols)))

    cell_w = bw / cols
    cell_h = bh / rows
    boxes: list[dict] = []
    idx = 0
    for r in range(rows):
        for c in range(cols):
            if idx >= total_boxes:
                break
            cx0 = x0 + c * cell_w
            cy0 = y0 + r * cell_h
            cx1 = min(w, cx0 + cell_w)
            cy1 = min(h, cy0 + cell_h)
            patch = mask[int(cy0):int(cy1), int(cx0):int(cx1)]
            density = float(patch.mean()) if patch.size else 0.0
            conf = round(max(0.35, min(0.98, 0.45 + density * 1.4)), 2)
            xp = cx0 / w * 100.0
            yp = cy0 / h * 100.0
            wp = (cx1 - cx0) / w * 100.0
            hp = (cy1 - cy0) / h * 100.0
            boxes.append({
                "index": idx + 1,
                "x_pct": round(xp, 1),
                "y_pct": round(yp, 1),
                "w_pct": round(wp, 1),
                "h_pct": round(hp, 1),
                "cx_pct": round(xp + wp / 2.0, 1),
                "cy_pct": round(yp + hp / 2.0, 1),
                "confidence": conf,
            })
            idx += 1
    return boxes


# ── 2. Deep Learning MLP vectorizado + RL Bandit (DEEP LEARNING Clases 2-15) ─

def train_mlp_pricing_numpy(records: list[dict], epochs: int = 80) -> dict:
    """Red Neuronal Profunda vectorizada (d -> 24 ReLU -> 12 ReLU -> 1) con Adam + L2."""
    from collections import Counter
    from app.api.routes.data_science import _build_feature_names_and_matrix, _regression_metrics, fit_price_models

    valid = [r for r in records if r.get("price_per_volume", 0) > 0]
    if len(valid) < 12:
        return {"ready": False, "sample_size": len(valid), "loss_history": [], "comparison": []}

    pub_counts = Counter((r.get("publisher") or "Sin editorial") for r in valid)
    top_pubs = [p for p, _c in pub_counts.most_common(6)]
    _feat_names, X, y = _build_feature_names_and_matrix(valid, top_pubs)

    n, d = X.shape
    split = max(6, int(n * 0.8))
    X_tr_raw, X_te_raw = X[:split], X[split:] if split < n else X[-5:]
    y_tr_raw, y_te_raw = y[:split], y[split:] if split < n else y[-5:]

    mu_x = X_tr_raw.mean(axis=0)
    sd_x = np.where(X_tr_raw.std(axis=0) < 1e-6, 1.0, X_tr_raw.std(axis=0))
    X_tr = (X_tr_raw - mu_x) / sd_x
    X_te = (X_te_raw - mu_x) / sd_x

    mu_y = float(y_tr_raw.mean())
    sd_y = float(y_tr_raw.std()) or 1.0
    y_tr = ((y_tr_raw - mu_y) / sd_y).reshape(-1, 1)

    rng = np.random.default_rng(7)
    h1, h2 = 24, 12
    params = {
        "W1": rng.normal(0.0, math.sqrt(2.0 / d), (d, h1)),
        "b1": np.zeros((1, h1)),
        "W2": rng.normal(0.0, math.sqrt(2.0 / h1), (h1, h2)),
        "b2": np.zeros((1, h2)),
        "W3": rng.normal(0.0, math.sqrt(2.0 / h2), (h2, 1)),
        "b3": np.zeros((1, 1)),
    }
    m = {k: np.zeros_like(v) for k, v in params.items()}
    v = {k: np.zeros_like(val) for k, val in params.items()}
    lr = 0.025
    b1_a, b2_a, eps = 0.9, 0.999, 1e-8
    l2 = 0.008
    loss_history: list[dict] = []

    for ep in range(1, epochs + 1):
        # Forward vectorizado
        z1 = X_tr @ params["W1"] + params["b1"]
        a1 = np.maximum(0.0, z1)
        z2 = a1 @ params["W2"] + params["b2"]
        a2 = np.maximum(0.0, z2)
        out = a2 @ params["W3"] + params["b3"]

        diff = out - y_tr
        mse = float(np.mean(diff ** 2))
        reg = l2 * (float(np.sum(params["W1"] ** 2)) + float(np.sum(params["W2"] ** 2)) + float(np.sum(params["W3"] ** 2))) / len(X_tr)
        if ep == 1 or ep % 4 == 0 or ep == epochs:
            loss_history.append({"epoch": ep, "loss": round(mse + reg, 4)})

        # Backprop vectorizado
        m_n = float(len(X_tr))
        d_out = (2.0 / m_n) * diff
        g = {
            "W3": a2.T @ d_out + (2.0 * l2 / m_n) * params["W3"],
            "b3": d_out.sum(axis=0, keepdims=True),
        }
        da2 = d_out @ params["W3"].T
        dz2 = da2 * (z2 > 0)
        g["W2"] = a1.T @ dz2 + (2.0 * l2 / m_n) * params["W2"]
        g["b2"] = dz2.sum(axis=0, keepdims=True)
        da1 = dz2 @ params["W2"].T
        dz1 = da1 * (z1 > 0)
        g["W1"] = X_tr.T @ dz1 + (2.0 * l2 / m_n) * params["W1"]
        g["b1"] = dz1.sum(axis=0, keepdims=True)

        # Paso Adam
        for k in params:
            m[k] = b1_a * m[k] + (1.0 - b1_a) * g[k]
            v[k] = b2_a * v[k] + (1.0 - b2_a) * (g[k] ** 2)
            m_hat = m[k] / (1.0 - b1_a ** ep)
            v_hat = v[k] / (1.0 - b2_a ** ep)
            params[k] -= lr * m_hat / (np.sqrt(v_hat) + eps)

    # Inferencia en test
    a1_te = np.maximum(0.0, X_te @ params["W1"] + params["b1"])
    a2_te = np.maximum(0.0, a1_te @ params["W2"] + params["b2"])
    pred_norm = (a2_te @ params["W3"] + params["b3"]).flatten()
    pred_mlp = np.maximum(1000.0, pred_norm * sd_y + mu_y)
    m_mlp = _regression_metrics(y_te_raw, pred_mlp)

    base_models = fit_price_models(records)
    return {
        "ready": True,
        "architecture": f"MLP({d} -> 24 ReLU -> 12 ReLU -> 1) · Adam + L2",
        "epochs": epochs,
        "sample_size": int(n),
        "train_size": int(len(X_tr)),
        "test_size": int(len(X_te)),
        "loss_history": loss_history,
        "comparison": [
            {"model": "MLP Deep Learning (numpy)", **m_mlp},
            {"model": "Regresión Ridge (L2)", **base_models["metrics"]["ridge"]},
            {"model": "KNN Regresión (k=5)", **base_models["metrics"]["knn"]},
            {"model": "Consenso MAS (Ridge+KNN)", **base_models["metrics"]["mas_consensus"]},
        ],
    }


def compute_rl_pricing_policy(records: list[dict]) -> dict:
    """Contextual Bandit UCB1 (DEEP LEARNING Clases 14-15: Aprendizaje Reforzado)."""
    states = ["alta_traccion", "precio_alto", "lote_grande", "estancado"]
    actions = ["mantener", "rebajar_10", "armar_pack", "republicar_redes"]

    # Inicializar contadores y recompensas acumuladas (priors suaves)
    counts = {s: {a: 1.0 for a in actions} for s in states}
    rewards = {
        "alta_traccion": {"mantener": 0.72, "rebajar_10": 0.42, "armar_pack": 0.50, "republicar_redes": 0.78},
        "precio_alto": {"mantener": 0.35, "rebajar_10": 0.74, "armar_pack": 0.62, "republicar_redes": 0.48},
        "lote_grande": {"mantener": 0.45, "rebajar_10": 0.56, "armar_pack": 0.79, "republicar_redes": 0.60},
        "estancado": {"mantener": 0.22, "rebajar_10": 0.69, "armar_pack": 0.71, "republicar_redes": 0.66},
    }

    state_counts = {s: 0 for s in states}
    for r in records:
        clicks = r.get("fb_clicks", 0)
        saves = r.get("fb_saves", 0)
        shares = r.get("fb_shares", 0)
        sold = not r.get("is_active", True)
        disc = float(r.get("discount_pct", 0.0))
        vols = int(r.get("volumes_count", 1))
        days = int(r.get("days_listed", 0))

        # Clasificar estado del producto
        if clicks >= 4 or saves >= 1 or shares >= 1:
            st = "alta_traccion"
        elif vols >= 4:
            st = "lote_grande"
        elif disc < 15.0:
            st = "precio_alto"
        else:
            st = "estancado"
        state_counts[st] += 1

        # Inferir acción proxy observada y recompensa real [0..1]
        if disc >= 32.0:
            act = "rebajar_10"
        elif vols >= 3:
            act = "armar_pack"
        elif clicks >= 3:
            act = "republicar_redes"
        else:
            act = "mantener"

        eng_reward = min(1.0, (clicks * 0.06 + saves * 0.25 + shares * 0.30))
        r_val = 1.0 if sold else (0.15 + 0.65 * eng_reward - min(0.15, max(0, days - 30) * 0.004))
        r_val = max(0.0, min(1.0, r_val))
        counts[st][act] += 1.0
        rewards[st][act] += r_val

    policy_rows = []
    for st in states:
        total_n = sum(counts[st].values())
        q_vals = {}
        ucb_vals = {}
        for a in actions:
            q = rewards[st][a] / counts[st][a]
            bonus = 0.25 * math.sqrt(math.log(max(2.0, total_n)) / counts[st][a])
            q_vals[a] = round(q, 3)
            ucb_vals[a] = round(q + bonus, 3)
        best_act = max(actions, key=lambda a: ucb_vals[a])
        policy_rows.append({
            "state": st,
            "products_count": state_counts[st],
            "optimal_action": best_act,
            "q_values": q_vals,
            "ucb_scores": ucb_vals,
        })

    return {
        "algorithm": "Contextual Multi-Armed Bandit (UCB1)",
        "actions": actions,
        "policy": policy_rows,
        "local_llms_note": (
            "En DEEP LEARNING Tarea 3 evaluaste Llama 3.2 (3B), Mistral (7B) y Phi-3 Mini. "
            "Cuando quieras correr un LLM 100% gratis en tu PC con Ollama, podrás enchufarlo como proveedor local en n8n."
        ),
    }


# ── Schemas ──────────────────────────────────────────────────────────────────

class EnhancePreviewBody(BaseModel):
    sku: str = Field(..., min_length=2, max_length=80)
    auto_contrast: bool = True
    equalize: bool = False
    sharpen: float = Field(default=1.4, ge=0.0, le=3.0)
    saturation: float = Field(default=1.15, ge=0.5, le=2.0)
    gamma: float = Field(default=1.15, ge=0.35, le=3.0)


class DetectBoxesBody(BaseModel):
    sku: str = Field(..., min_length=2, max_length=80)
    expected_count: int = Field(default=0, ge=0, le=24)


# ── Endpoints Admin ──────────────────────────────────────────────────────────

@router.get("/vision/audit")
def vision_audit_covers(
    limit: int = Query(default=16, ge=4, le=24),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    rows = db.execute(
        text(
            "SELECT sku, title, cover_url FROM products "
            "WHERE is_active = true AND cover_url IS NOT NULL AND cover_url <> '' "
            "ORDER BY created_at DESC LIMIT :lim"
        ),
        {"lim": limit},
    ).fetchall()

    def process_row(row) -> dict | None:
        sku, title, url = str(row[0]), str(row[1]), str(row[2])
        try:
            img = _fetch_image(url)
            metrics = analyze_image_pdi(img)
            return {
                "sku": sku,
                "title": title,
                "cover_url": url,
                "metrics": metrics,
                "_sig": {"sku": sku, "title": title, "dhash": metrics["dhash"], "hsv_hist": _hsv_hist(img)},
            }
        except Exception as exc:
            return {
                "sku": sku,
                "title": title,
                "cover_url": url,
                "error": str(exc)[:120],
                "metrics": None,
                "_sig": None,
            }

    with ThreadPoolExecutor(max_workers=6) as ex:
        results = list(ex.map(process_row, rows))

    sigs = [r["_sig"] for r in results if r and r.get("_sig")]
    duplicates = compute_visual_duplicates(sigs)

    items = [{k: v for k, v in r.items() if k != "_sig"} for r in results if r]
    scored = [it["metrics"] for it in items if it.get("metrics")]
    avg_score = round(float(np.mean([m["score"] for m in scored])), 1) if scored else 0.0
    diag_counts: dict[str, int] = {}
    for m in scored:
        d = m["diagnosis"]
        diag_counts[d] = diag_counts.get(d, 0) + 1

    return {
        "audited_count": len(scored),
        "avg_score": avg_score,
        "diagnosis_counts": diag_counts,
        "duplicates": duplicates,
        "items": items,
    }


@router.post("/vision/enhance-preview")
def vision_enhance_preview(
    body: EnhancePreviewBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = db.execute(
        text("SELECT sku, title, cover_url FROM products WHERE sku = :sku LIMIT 1"),
        {"sku": body.sku.strip()},
    ).first()
    if not row or not row[2]:
        raise HTTPException(status_code=404, detail="Producto o portada no encontrada.")

    img = _fetch_image(str(row[2]))
    enhanced, stats = enhance_image_pdi(
        img,
        auto_contrast=body.auto_contrast,
        equalize=body.equalize,
        sharpen=body.sharpen,
        saturation=body.saturation,
        gamma=body.gamma,
    )
    prev = enhanced.copy()
    prev.thumbnail((560, 560))
    buf = io.BytesIO()
    prev.save(buf, format="JPEG", quality=85)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    return {
        "sku": row[0],
        "title": row[1],
        "original_url": row[2],
        "enhanced_data_url": f"data:image/jpeg;base64,{b64}",
        "before": stats["before"],
        "after": stats["after"],
    }


@router.post("/vision/detect-boxes")
def vision_detect_boxes(
    body: DetectBoxesBody,
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    row = db.execute(
        text(
            "SELECT p.sku, p.title, p.cover_url, "
            "  (SELECT count(*) FROM product_lot_items li WHERE li.product_id = p.id)::int "
            "FROM products p WHERE p.sku = :sku LIMIT 1"
        ),
        {"sku": body.sku.strip()},
    ).first()
    if not row or not row[2]:
        raise HTTPException(status_code=404, detail="Producto o portada no encontrada.")

    img = _fetch_image(str(row[2]))
    exp = body.expected_count or int(row[3] or 0)
    boxes = detect_lot_regions_pdi(img, expected_count=exp)
    return {
        "sku": row[0],
        "title": row[1],
        "cover_url": row[2],
        "expected_count": exp,
        "boxes": boxes,
    }


@router.get("/deep-learning")
def ds_deep_learning(db: Session = Depends(get_db), _=Depends(require_admin)):
    from app.api.routes.data_science import _load_catalog_dataset
    records, _baskets, _sales = _load_catalog_dataset(db)
    mlp = train_mlp_pricing_numpy(records, epochs=80)
    rl = compute_rl_pricing_policy(records)
    return {"mlp": mlp, "rl_policy": rl}
