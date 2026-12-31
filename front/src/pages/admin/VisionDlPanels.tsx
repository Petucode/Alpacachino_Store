import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { clp } from "../../lib/format";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface PdiMetrics {
  width: number;
  height: number;
  luminance: {
    p1: number;
    p5: number;
    p50: number;
    p95: number;
    p99: number;
    pct_pure_black: number;
    pct_low_shadows: number;
    pct_dark: number;
    pct_saturated_highs: number;
    rms_contrast: number;
  };
  sharpness_laplacian: number;
  saturation_mean_pct: number;
  palette_hex: string[];
  dhash: string;
  score: number;
  diagnosis: string;
  issues: string[];
  recommendation: string;
}

interface VisionAuditRes {
  audited_count: number;
  avg_score: number;
  diagnosis_counts: Record<string, number>;
  duplicates: Array<{
    sku_a: string;
    title_a: string;
    sku_b: string;
    title_b: string;
    hamming_distance: number;
    similarity_pct: number;
  }>;
  items: Array<{
    sku: string;
    title: string;
    cover_url: string;
    error?: string;
    metrics: PdiMetrics | null;
  }>;
}

interface EnhanceRes {
  sku: string;
  title: string;
  original_url: string;
  enhanced_data_url: string;
  before: PdiMetrics;
  after: PdiMetrics;
}

interface DetectBoxesRes {
  sku: string;
  title: string;
  cover_url: string;
  expected_count: number;
  boxes: Array<{
    index: number;
    x_pct: number;
    y_pct: number;
    w_pct: number;
    h_pct: number;
    cx_pct: number;
    cy_pct: number;
    confidence: number;
  }>;
}

interface DeepLearningRes {
  mlp: {
    ready: boolean;
    architecture?: string;
    epochs?: number;
    sample_size: number;
    train_size?: number;
    test_size?: number;
    loss_history: Array<{ epoch: number; loss: number }>;
    comparison: Array<{ model: string; r2: number; mae: number; rmse: number }>;
  };
  rl_policy: {
    algorithm: string;
    actions: string[];
    policy: Array<{
      state: string;
      products_count: number;
      optimal_action: string;
      q_values: Record<string, number>;
      ucb_scores: Record<string, number>;
    }>;
    local_llms_note: string;
  };
}

const DIAG_BADGE: Record<string, string> = {
  optima: "bg-exito-tenue text-exito",
  oscura: "bg-slate-800 text-white",
  sobreexpuesta: "bg-amber-100 text-amber-800",
  borrosa: "bg-alerta-tenue text-alerta",
  bajo_contraste: "bg-blue-100 text-blue-800",
};

const ACTION_LABEL: Record<string, string> = {
  mantener: "Mantener precio",
  rebajar_10: "Rebajar 10%",
  armar_pack: "Armar pack",
  republicar_redes: "Republicar redes",
};

/* ── Panel Visión PDI (Portadas + VisualPDI + Cajas Sobel) ── */

export function VisionPdiPanel({ sampleSkus }: { sampleSkus: Array<{ sku: string; title: string }> }) {
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [labSku, setLabSku] = useState(sampleSkus[0]?.sku || "");
  const [gamma, setGamma] = useState(1.2);
  const [sharpen, setSharpen] = useState(1.4);
  const [saturation, setSaturation] = useState(1.15);
  const [autoContrast, setAutoContrast] = useState(true);
  const [equalize, setEqualize] = useState(false);
  const [expectedCount, setExpectedCount] = useState(0);
  const [enhRes, setEnhRes] = useState<EnhanceRes | null>(null);
  const [boxRes, setBoxRes] = useState<DetectBoxesRes | null>(null);

  const auditMut = useMutation({
    mutationFn: async () => (await api.get("/admin/datascience/vision/audit?limit=16")).data as VisionAuditRes,
    onSuccess: (r) => {
      if (!labSku && r.items[0]?.sku) setLabSku(r.items[0].sku);
      setAviso({
        tono: "ok",
        texto: `Auditadas ${r.audited_count} portadas · Score promedio: ${r.avg_score}/100 · ${r.duplicates.length} posible(s) duplicado(s).`,
      });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error auditando portadas.") }),
  });

  const enhMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/datascience/vision/enhance-preview", {
          sku: labSku,
          auto_contrast: autoContrast,
          equalize,
          sharpen,
          saturation,
          gamma,
        })
      ).data as EnhanceRes,
    onSuccess: (r) => {
      setEnhRes(r);
      setAviso({ tono: "ok", texto: `VisualPDI aplicado en ${r.sku}: Score ${r.before.score} → ${r.after.score}.` });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo mejorar la portada.") }),
  });

  const boxMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/datascience/vision/detect-boxes", { sku: labSku, expected_count: expectedCount })).data as DetectBoxesRes,
    onSuccess: (r) => {
      setBoxRes(r);
      setAviso({ tono: "ok", texto: `Segmentación Sobel detectó ${r.boxes.length} región(es) en ${r.sku}.` });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudieron detectar regiones.") }),
  });

  const audit = auditMut.data;

  return (
    <div className="space-y-5 text-xs">
      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      {/* Auditoría PDI */}
      <div className="panel p-5 border border-humo space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-extrabold text-tinta">
              Auditoría PDI de Portadas (Luminancia Y · Laplaciano · Median-Cut · dHash)
            </h3>
            <p className="text-tinta-suave">
              Basado en <b>PROCESAMIENTO DE IMAGENES (Tarea 1)</b> y <b>USM ELO328</b>. Analiza fotos reales sin gastar Gemini Vision.
            </p>
          </div>
          <button type="button" disabled={auditMut.isPending} onClick={() => auditMut.mutate()} className="btn btn-primario !py-2 !px-4 text-xs">
            {auditMut.isPending ? "Analizando…" : "👁️ Auditar 16 portadas reales"}
          </button>
        </div>

        {audit && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="rounded-xl border border-humo bg-nube/40 p-3">
                <p className="text-xl font-black text-tinta">{audit.audited_count}</p>
                <p className="text-[10px] text-tinta-suave">Portadas auditadas</p>
              </div>
              <div className="rounded-xl border border-humo bg-nube/40 p-3">
                <p className="text-xl font-black text-exito">{audit.avg_score}/100</p>
                <p className="text-[10px] text-tinta-suave">Score PDI promedio</p>
              </div>
              <div className="rounded-xl border border-humo bg-nube/40 p-3">
                <p className="text-xl font-black text-morado-texto">{audit.diagnosis_counts.optima ?? 0}</p>
                <p className="text-[10px] text-tinta-suave">Óptimas</p>
              </div>
              <div className="rounded-xl border border-humo bg-nube/40 p-3">
                <p className="text-xl font-black text-alerta">{audit.duplicates.length}</p>
                <p className="text-[10px] text-tinta-suave">Posibles duplicados</p>
              </div>
            </div>

            {audit.duplicates.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-1.5">
                <p className="font-bold text-amber-900">Posibles portadas duplicadas (dHash + HSV)</p>
                {audit.duplicates.map((d, i) => (
                  <p key={i} className="text-amber-800">
                    <b>{d.sku_a}</b> ({d.title_a}) ≈ <b>{d.sku_b}</b> ({d.title_b}) · Similitud: <b>{d.similarity_pct}%</b> (Hamming {d.hamming_distance})
                  </p>
                ))}
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-humo">
              <table className="w-full text-[11px]">
                <thead className="bg-nube/70 text-tinta-suave">
                  <tr>
                    <th className="p-2 text-left">Portada / SKU</th>
                    <th className="p-2 text-center">Paleta</th>
                    <th className="p-2 text-center">P50 (Y)</th>
                    <th className="p-2 text-center">% Oscuros</th>
                    <th className="p-2 text-center">Nitidez (Lap)</th>
                    <th className="p-2 text-center">Score</th>
                    <th className="p-2 text-left">Diagnóstico</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-humo">
                  {audit.items.map((it) => (
                    <tr key={it.sku}>
                      <td className="p-2">
                        <div className="flex items-center gap-2">
                          <img src={it.cover_url} alt={it.sku} className="h-10 w-8 rounded object-cover border border-humo shrink-0" />
                          <div className="min-w-0">
                            <p className="font-bold text-tinta truncate max-w-[160px]">{it.title}</p>
                            <button
                              type="button"
                              onClick={() => setLabSku(it.sku)}
                              className="font-mono text-[10px] text-morado-texto hover:underline"
                            >
                              {it.sku} · Abrir en VisualPDI
                            </button>
                          </div>
                        </div>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center justify-center gap-1">
                          {(it.metrics?.palette_hex ?? []).map((hex) => (
                            <span key={hex} title={hex} className="h-4 w-4 rounded-sm border border-humo" style={{ backgroundColor: hex }} />
                          ))}
                        </div>
                      </td>
                      <td className="p-2 text-center font-mono">{it.metrics?.luminance.p50 ?? "—"}</td>
                      <td className="p-2 text-center font-mono">{it.metrics ? `${it.metrics.luminance.pct_dark}%` : "—"}</td>
                      <td className="p-2 text-center font-mono">{it.metrics?.sharpness_laplacian ?? "—"}</td>
                      <td className="p-2 text-center font-bold">{it.metrics?.score ?? "—"}</td>
                      <td className="p-2">
                        {it.metrics ? (
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${DIAG_BADGE[it.metrics.diagnosis] || "bg-nube"}`}>
                            {it.metrics.diagnosis}
                          </span>
                        ) : (
                          <span className="text-alerta">{it.error || "Error"}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Laboratorio VisualPDI + Detector de cajas Sobel */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="panel p-5 border border-humo space-y-3">
          <h3 className="font-display text-base font-extrabold text-tinta">Laboratorio VisualPDI (Antes vs Después)</h3>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="col-span-2">
              <label className="font-semibold text-tinta-suave">SKU a mejorar / segmentar</label>
              <input className="campo mt-1 font-mono !text-xs" value={labSku} onChange={(e) => setLabSku(e.target.value)} placeholder="Ej: ALP-0243" list="pdi-skus" />
              <datalist id="pdi-skus">
                {sampleSkus.map((s) => (
                  <option key={s.sku} value={s.sku}>{s.title}</option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="text-tinta-suave">Gamma: <b>{gamma}</b></label>
              <input type="range" min={0.5} max={2.2} step={0.05} value={gamma} onChange={(e) => setGamma(Number(e.target.value))} className="w-full" />
            </div>
            <div>
              <label className="text-tinta-suave">Nitidez Unsharp: <b>{sharpen}</b></label>
              <input type="range" min={0} max={2.5} step={0.1} value={sharpen} onChange={(e) => setSharpen(Number(e.target.value))} className="w-full" />
            </div>
            <div>
              <label className="text-tinta-suave">Saturación HSV: <b>{saturation}</b></label>
              <input type="range" min={0.7} max={1.8} step={0.05} value={saturation} onChange={(e) => setSaturation(Number(e.target.value))} className="w-full" />
            </div>
            <div>
              <label className="text-tinta-suave">Tomos esperados (Sobel)</label>
              <input type="number" min={0} max={24} value={expectedCount} onChange={(e) => setExpectedCount(Number(e.target.value))} className="campo !py-1 !text-xs mt-0.5" />
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={autoContrast} onChange={(e) => setAutoContrast(e.target.checked)} />
              Auto-Contraste
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={equalize} onChange={(e) => setEqualize(e.target.checked)} />
              Ecualizar Histograma
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!labSku || enhMut.isPending} onClick={() => enhMut.mutate()} className="btn btn-primario !py-1.5 !px-3 text-xs flex-1">
              {enhMut.isPending ? "Procesando…" : "✨ Aplicar Filtros VisualPDI"}
            </button>
            <button type="button" disabled={!labSku || boxMut.isPending} onClick={() => boxMut.mutate()} className="btn btn-secundario !py-1.5 !px-3 text-xs flex-1">
              {boxMut.isPending ? "Detectando…" : "📦 Detectar Cajas (Sobel)"}
            </button>
          </div>

          {enhRes && (
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="space-y-1 text-center">
                <img src={enhRes.original_url} alt="Original" className="w-full max-h-56 object-contain rounded-lg border border-humo bg-nube/50" />
                <p className="text-[11px] font-bold">Original · Score {enhRes.before.score}</p>
                <p className="text-[10px] text-tinta-suave">P50={enhRes.before.luminance.p50} · Lap={enhRes.before.sharpness_laplacian}</p>
              </div>
              <div className="space-y-1 text-center">
                <img src={enhRes.enhanced_data_url} alt="Mejorada PDI" className="w-full max-h-56 object-contain rounded-lg border border-exito bg-nube/50" />
                <p className="text-[11px] font-bold text-exito">VisualPDI · Score {enhRes.after.score}</p>
                <p className="text-[10px] text-tinta-suave">P50={enhRes.after.luminance.p50} · Lap={enhRes.after.sharpness_laplacian}</p>
              </div>
            </div>
          )}
        </div>

        <div className="panel p-5 border border-humo space-y-3">
          <h3 className="font-display text-base font-extrabold text-tinta">Segmentación de Tomos (Sobel + Proyección)</h3>
          <p className="text-tinta-suave">
            Inspirado en <b>PDI Clases 8–9</b> y <b>YOLO (USM Clase 10)</b>. Estima cajas y centros <code>(cx, cy)</code> para tachar tomos con X sin llamar a Gemini Vision.
          </p>
          {!boxRes ? (
            <p className="text-tinta-suave py-10 text-center">Pulsa <b>📦 Detectar Cajas (Sobel)</b> para ver la segmentación sobre la portada.</p>
          ) : (
            <div className="space-y-3">
              <div className="relative rounded-xl overflow-hidden border border-humo bg-nube/40">
                <img src={boxRes.cover_url} alt={boxRes.sku} className="w-full max-h-72 object-contain block mx-auto" />
                <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
                  {boxRes.boxes.map((b) => (
                    <g key={b.index}>
                      <rect x={b.x_pct} y={b.y_pct} width={b.w_pct} height={b.h_pct} fill="rgba(234,75,113,0.12)" stroke="#EA4B71" strokeWidth="0.9" />
                      <circle cx={b.cx_pct} cy={b.cy_pct} r="1.6" fill="#6D28D9" />
                    </g>
                  ))}
                </svg>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {boxRes.boxes.map((b) => (
                  <span key={b.index} className="rounded bg-nube border border-humo px-2 py-0.5 font-mono text-[10px]">
                    #{b.index}: ({b.cx_pct}%, {b.cy_pct}%) conf {b.confidence}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Panel Deep Learning MLP + RL Bandit UCB1 ─────────────── */

export function DeepLearningRlPanel() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-ds-deep-learning"],
    queryFn: async () => (await api.get("/admin/datascience/deep-learning")).data as DeepLearningRes,
  });

  if (isLoading) return <p className="text-xs text-tinta-suave">Entrenando red neuronal MLP vectorizada (80 épocas Adam)…</p>;
  if (error || !data) return <p className="text-xs text-alerta">No se pudo ejecutar el módulo Deep Learning & RL.</p>;

  const { mlp, rl_policy: rl } = data;
  const maxLoss = Math.max(0.01, ...mlp.loss_history.map((p) => p.loss));

  return (
    <div className="space-y-5 text-xs">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Curva Loss MLP */}
        <div className="panel p-5 border border-humo space-y-3">
          <div>
            <h3 className="font-display text-base font-extrabold text-tinta">
              Red Neuronal Profunda (MLP vectorizada · Adam + L2)
            </h3>
            <p className="text-tinta-suave">{mlp.architecture || "Dataset insuficiente"} · {mlp.epochs ?? 0} épocas</p>
          </div>
          {mlp.loss_history.length >= 2 && (
            <svg viewBox="0 0 420 200" className="w-full h-48 rounded-xl bg-nube/40 border border-humo">
              <polyline
                fill="none"
                stroke="#6D28D9"
                strokeWidth="2.5"
                points={mlp.loss_history
                  .map((pt, i) => {
                    const x = 40 + (i / Math.max(1, mlp.loss_history.length - 1)) * 355;
                    const y = 170 - (pt.loss / maxLoss) * 140;
                    return `${x},${y}`;
                  })
                  .join(" ")}
              />
              <text x="215" y="192" fontSize="10" fill="#6b7280" textAnchor="middle">Épocas (1 → {mlp.epochs})</text>
              <text x="14" y="100" fontSize="10" fill="#6b7280" transform="rotate(-90 14 100)" textAnchor="middle">Loss MSE+L2</text>
            </svg>
          )}
        </div>

        {/* Comparativa MLP vs Ridge vs KNN */}
        <div className="panel p-5 border border-humo space-y-3">
          <h3 className="font-display text-base font-extrabold text-tinta">Comparativa de Modelos (Split 80/20)</h3>
          <div className="overflow-x-auto rounded-xl border border-humo">
            <table className="w-full text-xs">
              <thead className="bg-nube/70 text-tinta-suave">
                <tr>
                  <th className="p-2.5 text-left">Modelo</th>
                  <th className="p-2.5 text-center">R²</th>
                  <th className="p-2.5 text-right">MAE</th>
                  <th className="p-2.5 text-right">RMSE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-humo">
                {mlp.comparison.map((m) => (
                  <tr key={m.model}>
                    <td className="p-2.5 font-bold text-tinta">{m.model}</td>
                    <td className="p-2.5 text-center font-mono text-morado-texto font-bold">{m.r2}</td>
                    <td className="p-2.5 text-right font-mono">{clp(m.mae)}</td>
                    <td className="p-2.5 text-right font-mono">{clp(m.rmse)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-xl border border-humo bg-nube/40 p-3 text-tinta-suave leading-relaxed">
            <b className="text-tinta">LLMs Locales (DL Tarea 3):</b> {rl.local_llms_note}
          </div>
        </div>
      </div>

      {/* Aprendizaje Reforzado UCB1 */}
      <div className="panel p-5 border border-humo space-y-3">
        <div>
          <h3 className="font-display text-base font-extrabold text-tinta">
            Aprendizaje Reforzado · Política Óptima de Precios ({rl.algorithm})
          </h3>
          <p className="text-tinta-suave">
            Estima Q-Values empíricos <code>Q(estado, acción)</code> desde tu catálogo y métricas de Facebook Marketplace para sugerir la acción óptima π*(s).
          </p>
        </div>
        <div className="overflow-x-auto rounded-xl border border-humo">
          <table className="w-full text-[11px]">
            <thead className="bg-nube/70 text-tinta-suave">
              <tr>
                <th className="p-2 text-left">Segmento (Estado)</th>
                <th className="p-2 text-center">Prod.</th>
                {rl.actions.map((a) => (
                  <th key={a} className="p-2 text-center">{ACTION_LABEL[a] || a}</th>
                ))}
                <th className="p-2 text-left">Política óptima π*(s)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-humo">
              {rl.policy.map((row) => (
                <tr key={row.state}>
                  <td className="p-2 font-bold text-tinta">{row.state}</td>
                  <td className="p-2 text-center font-mono text-tinta-suave">{row.products_count}</td>
                  {rl.actions.map((a) => {
                    const q = row.q_values[a] ?? 0;
                    const best = a === row.optimal_action;
                    return (
                      <td
                        key={a}
                        className={`p-2 text-center font-mono ${best ? "font-black text-white" : "text-tinta"}`}
                        style={{ backgroundColor: `rgba(109,40,217,${Math.min(0.85, 0.08 + q * 0.85)})` }}
                      >
                        {q.toFixed(2)}
                      </td>
                    );
                  })}
                  <td className="p-2">
                    <span className="rounded-full bg-exito-tenue text-exito px-2.5 py-0.5 font-bold">
                      {ACTION_LABEL[row.optimal_action] || row.optimal_action}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
