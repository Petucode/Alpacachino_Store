import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { clp } from "../../lib/format";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";
import { DeepLearningRlPanel, VisionPdiPanel } from "./VisionDlPanels";

/* ── Tipos ─────────────────────────────────────────────────── */

interface OutlierRow {
  sku: string;
  title: string;
  publisher: string;
  price: number;
  volumes_count: number;
  price_per_volume: number;
  ref_price_per_vol: number;
  discount_pct: number;
  z_score: number;
  method: string;
  kind: "muy_caro" | "muy_barato";
  recommendation: string;
}

interface DsOverview {
  dataset_size: number;
  orders_baskets_count: number;
  eda: {
    stats: {
      count: number;
      active_count: number;
      sold_count: number;
      total_catalog_value_clp: number;
      ppv_mean: number;
      ppv_median: number;
      ppv_std: number;
      ppv_q1: number;
      ppv_q3: number;
      ppv_iqr: number;
      iqr_low_fence: number;
      iqr_high_fence: number;
    };
    data_quality: {
      health_score_pct: number;
      missing_cover: number;
      missing_publisher: number;
      missing_ref_price: number;
      zero_or_neg_price: number;
      active_zero_stock: number;
    };
    outliers: OutlierRow[];
    outliers_count: number;
    publishers_breakdown: Array<{
      publisher: string;
      count: number;
      avg_ppv: number;
      total_value: number;
      fb_clicks: number;
    }>;
  };
  pricing_models: {
    ready: boolean;
    sample_size: number;
    train_size?: number;
    test_size?: number;
    top_publishers: string[];
    metrics: {
      ridge: { r2: number; mae: number; rmse: number };
      knn: { r2: number; mae: number; rmse: number };
      mas_consensus: { r2: number; mae: number; rmse: number };
    };
    weights: { ridge: number; knn: number };
    feature_importance: Array<{
      feature: string;
      coef: number;
      importance_pct: number;
      direction: "sube" | "baja";
    }>;
  };
  velocity_summary: {
    prior_fast_sale_pct: number;
    tier_counts: { alta_rotacion: number; media: number; estancado: number };
    stationary_distribution: Array<{ state: string; probability_pct: number }>;
  };
  mas_consensus: Array<{
    priority: string;
    agent_votes: string[];
    title: string;
    detail: string;
  }>;
}

interface VelocityResponse {
  prior_fast_sale_pct: number;
  tier_counts: { alta_rotacion: number; media: number; estancado: number };
  items: Array<{
    sku: string;
    title: string;
    publisher: string;
    price: number;
    discount_pct: number;
    fb_clicks: number;
    fb_saves: number;
    fb_shares: number;
    days_listed: number;
    prob_fast_sale_pct: number;
    tier: "alta_rotacion" | "media" | "estancado";
    suggested_action: string;
  }>;
  markov: {
    states: string[];
    transition_matrix: number[][];
    stationary_distribution: Array<{ state: string; probability_pct: number }>;
  };
}

interface ClusteringResponse {
  k: number;
  optimal_k_auto?: number;
  silhouette: number;
  elbow_curve: Array<{ k: number; inertia: number; silhouette: number }>;
  clusters: Array<{
    cluster_id: number;
    name: string;
    count: number;
    avg_ppv: number;
    avg_volumes: number;
    avg_clicks: number;
    avg_days: number;
    sample_skus: string[];
  }>;
  points: Array<{
    sku: string;
    title: string;
    cluster_id: number;
    x_ppv: number;
    y_engagement: number;
  }>;
}

interface RecommenderResponse {
  target_sku: string;
  recommendations: Array<{
    sku: string;
    title: string;
    publisher: string | null;
    price: number;
    cover_url: string | null;
    score_pct: number;
    reason: string;
  }>;
  association_rules: {
    source: string;
    baskets_count: number;
    rules: Array<{
      antecedent: string;
      consequent: string;
      support: number;
      confidence: number;
      lift: number;
      count: number;
    }>;
  };
  sample_skus: Array<{ sku: string; title: string }>;
}

interface ForecastResponse {
  history: Array<{ week: string; units: number; revenue: number }>;
  forecast: Array<{ week: string; forecast_revenue: number; horizon_week: number }>;
  metrics: { mae: number; mape_pct: number };
  source: string;
  mas_consensus: Array<{
    priority: string;
    agent_votes: string[];
    title: string;
    detail: string;
  }>;
}

const CLUSTER_COLORS = ["#6D28D9", "#059669", "#EA4B71", "#D97706", "#2563EB", "#0D9488"];

export default function DataScienceTab() {
  const [subTab, setSubTab] = useState<"eda" | "pricing" | "velocity" | "clustering" | "recommender" | "forecast" | "vision" | "dl">("eda");
  const [velFilter, setVelFilter] = useState<"all" | "alta_rotacion" | "media" | "estancado">("all");
  const [clusterK, setClusterK] = useState(0);
  const [recSku, setRecSku] = useState("");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  // Simulador Pricing ML
  const [pPublisher, setPPublisher] = useState("Panini");
  const [pVols, setPVols] = useState(1);
  const [pRef, setPRef] = useState(11990);
  const [pMode, setPMode] = useState<"separable" | "lot_only" | "single_volume">("separable");
  const [pClicks, setPClicks] = useState(5);
  const [predRes, setPredRes] = useState<{
    ridge_ppv: number;
    knn_ppv: number;
    consensus_ppv: number;
    suggested_lot_price: number;
    range_min_lot: number;
    range_max_lot: number;
    discount_vs_ref_pct: number;
  } | null>(null);

  const { data: ov, isLoading, error } = useQuery({
    queryKey: ["admin-ds-overview"],
    queryFn: async () => (await api.get("/admin/datascience/overview")).data as DsOverview,
  });

  const { data: vel } = useQuery({
    queryKey: ["admin-ds-velocity"],
    queryFn: async () => (await api.get("/admin/datascience/velocity")).data as VelocityResponse,
    enabled: subTab === "velocity",
  });

  const { data: clust } = useQuery({
    queryKey: ["admin-ds-clustering", clusterK],
    queryFn: async () => (await api.get(`/admin/datascience/clustering?k=${clusterK}`)).data as ClusteringResponse,
    enabled: subTab === "clustering",
  });

  const { data: rec } = useQuery({
    queryKey: ["admin-ds-recommender", recSku],
    queryFn: async () =>
      (await api.get(`/admin/datascience/recommender?sku=${encodeURIComponent(recSku)}`)).data as RecommenderResponse,
    enabled: subTab === "recommender",
  });

  const { data: fc } = useQuery({
    queryKey: ["admin-ds-forecast"],
    queryFn: async () => (await api.get("/admin/datascience/forecast")).data as ForecastResponse,
    enabled: subTab === "forecast",
  });

  const predictMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/datascience/predict-price", {
          publisher: pPublisher,
          volumes_count: pVols,
          ref_price_per_vol: pRef,
          sale_mode: pMode,
          fb_clicks: pClicks,
          fb_saves: 0,
        })
      ).data as { prediction: NonNullable<typeof predRes> },
    onSuccess: (r) => {
      setPredRes(r.prediction);
      setAviso({ tono: "ok", texto: `Consenso MAS calculado: ${clp(r.prediction.suggested_lot_price)} sugerido.` });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo predecir el precio.") }),
  });

  if (isLoading) return <p className="text-sm text-tinta-suave">Entrenando modelos Data Science con tu catálogo real…</p>;
  if (error || !ov) return <p className="text-sm text-alerta">No se pudo cargar el módulo de Data Science.</p>;

  const { stats, data_quality: dq } = ov.eda;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-extrabold text-tinta sm:text-2xl">
            📊 Data Science & IA Aplicada (0 Créditos IA)
          </h2>
          <p className="text-xs sm:text-sm text-tinta-suave">
            Modelos reales en <b>numpy</b> basados en tu materia universitaria (<b>DATA_SCIENCE + Inteligencia_Artificial</b>) sobre <b>{ov.dataset_size}</b> productos.
          </p>
        </div>
        <span className="rounded-full bg-exito-tenue text-exito px-3 py-1 text-xs font-bold">
          ● Salud catálogo: {dq.health_score_pct}%
        </span>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "eda" as const, label: `🔍 EDA & Outliers (${ov.eda.outliers_count})` },
          { id: "pricing" as const, label: "💰 Pricing ML (Ridge/KNN)" },
          { id: "velocity" as const, label: "🧠 Bayesiano & Markov" },
          { id: "clustering" as const, label: "🎯 K-Means Clustering" },
          { id: "recommender" as const, label: "🛒 Recomendador & Apriori" },
          { id: "forecast" as const, label: "📈 Series de Tiempo & MAS" },
          { id: "vision" as const, label: "👁️ Visión PDI (Portadas)" },
          { id: "dl" as const, label: "🧬 Deep Learning & RL" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
              subTab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave hover:text-tinta"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── 1. EDA & OUTLIERS (DS Clases 4, 5, 6) ───────────── */}
      {subTab === "eda" && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <div className="panel p-3.5 border border-humo">
              <p className="text-xl font-black text-tinta">{stats.active_count}</p>
              <p className="text-[11px] text-tinta-suave">Activos ({stats.sold_count} vendidos)</p>
            </div>
            <div className="panel p-3.5 border border-humo">
              <p className="text-xl font-black text-morado-texto">{clp(stats.ppv_median)}</p>
              <p className="text-[11px] text-tinta-suave">Mediana / tomo</p>
            </div>
            <div className="panel p-3.5 border border-humo">
              <p className="text-xl font-black text-tinta">{clp(stats.ppv_mean)}</p>
              <p className="text-[11px] text-tinta-suave">Media / tomo (±{clp(stats.ppv_std)})</p>
            </div>
            <div className="panel p-3.5 border border-humo">
              <p className="text-xl font-black text-exito">{clp(stats.total_catalog_value_clp)}</p>
              <p className="text-[11px] text-tinta-suave">Valor publicado activo</p>
            </div>
          </div>

          <div className="panel p-5 border border-humo space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-extrabold text-tinta">
                Calidad de datos (DS Clase 4 · Missing Values)
              </h3>
              <span className="font-mono text-tinta-suave">
                Rango IQR normal: {clp(stats.iqr_low_fence)} – {clp(stats.iqr_high_fence)} / tomo
              </span>
            </div>
            <div className="h-3 w-full rounded-full bg-nube-hondo overflow-hidden">
              <div
                className="h-full bg-exito transition-all"
                style={{ width: `${Math.min(100, Math.max(0, dq.health_score_pct))}%` }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
              {[
                { label: "Sin portada", val: dq.missing_cover },
                { label: "Sin editorial", val: dq.missing_publisher },
                { label: "Sin ref. Buscalibre", val: dq.missing_ref_price },
                { label: "Precio <= 0", val: dq.zero_or_neg_price },
                { label: "Activo stock 0", val: dq.active_zero_stock },
              ].map((m) => (
                <div key={m.label} className="rounded-lg border border-humo bg-nube/40 p-2">
                  <p className={`text-base font-extrabold ${m.val > 0 ? "text-amber-600" : "text-exito"}`}>{m.val}</p>
                  <p className="text-[10px] text-tinta-suave">{m.label}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="panel p-5 border border-humo space-y-3">
            <h3 className="font-display text-base font-extrabold text-tinta">
              Outliers de precio unitario (DS Clase 5 · Z-Score & IQR)
            </h3>
            {ov.eda.outliers.length === 0 ? (
              <p className="text-xs text-tinta-suave">No se detectaron precios atípicos fuera de rango.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2 text-left">Producto</th>
                      <th className="p-2 text-right">Precio / tomo</th>
                      <th className="p-2 text-center">Z-Score</th>
                      <th className="p-2 text-center">Tipo</th>
                      <th className="p-2 text-left">Recomendación</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {ov.eda.outliers.map((o) => (
                      <tr key={o.sku}>
                        <td className="p-2">
                          <div className="font-semibold text-tinta">{o.title}</div>
                          <div className="text-[10px] text-tinta-suave">{o.sku} · {o.publisher} · {o.volumes_count} tomo(s)</div>
                        </td>
                        <td className="p-2 text-right font-mono font-bold text-tinta">{clp(o.price_per_volume)}</td>
                        <td className="p-2 text-center font-mono text-tinta-suave">{o.z_score > 0 ? `+${o.z_score}` : o.z_score}</td>
                        <td className="p-2 text-center">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${o.kind === "muy_caro" ? "bg-alerta-tenue text-alerta" : "bg-blue-100 text-blue-800"}`}>
                            {o.kind === "muy_caro" ? "Muy caro" : "Muy barato"}
                          </span>
                        </td>
                        <td className="p-2 text-tinta-suave">{o.recommendation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="panel p-5 border border-humo space-y-3">
            <h3 className="font-display text-sm font-extrabold text-tinta">Distribución por Editorial (Top 12)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              {ov.eda.publishers_breakdown.map((p) => {
                const maxCnt = ov.eda.publishers_breakdown[0]?.count || 1;
                return (
                  <div key={p.publisher} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="font-semibold text-tinta">{p.publisher}</span>
                      <span className="text-tinta-suave">{p.count} prod · prom {clp(p.avg_ppv)} · {p.fb_clicks} clicks</span>
                    </div>
                    <div className="h-2 rounded-full bg-nube-hondo overflow-hidden">
                      <div className="h-full bg-morado" style={{ width: `${(p.count / maxCnt) * 100}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── 2. PRICING ML (DS Clases 10-19 + IA Tarea 2) ────── */}
      {subTab === "pricing" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-center text-xs">
            {[
              { name: "Regresión Ridge (L2)", m: ov.pricing_models.metrics.ridge, weight: ov.pricing_models.weights.ridge },
              { name: "KNN Regresión (k=5)", m: ov.pricing_models.metrics.knn, weight: ov.pricing_models.weights.knn },
              { name: "Consenso Multi-Agente (MAS)", m: ov.pricing_models.metrics.mas_consensus, weight: 1 },
            ].map((mod, idx) => (
              <div key={mod.name} className={`panel p-4 border ${idx === 2 ? "border-morado bg-morado-tenue/30" : "border-humo"}`}>
                <p className="font-bold text-tinta">{mod.name}</p>
                <div className="grid grid-cols-3 gap-1 mt-2">
                  <div><p className="text-base font-black text-morado-texto">{mod.m.r2}</p><p className="text-[10px] text-tinta-suave">R²</p></div>
                  <div><p className="text-base font-black text-tinta">{clp(mod.m.mae)}</p><p className="text-[10px] text-tinta-suave">MAE</p></div>
                  <div><p className="text-base font-black text-tinta">{clp(mod.m.rmse)}</p><p className="text-[10px] text-tinta-suave">RMSE</p></div>
                </div>
                {idx < 2 && <p className="text-[10px] text-tinta-suave mt-1">Peso MAS: {(mod.weight * 100).toFixed(0)}%</p>}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            <div className="panel p-5 border border-humo space-y-3">
              <h3 className="font-display text-base font-extrabold text-tinta">Simulador de Precio Óptimo</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-tinta-suave">Editorial</label>
                  <input className="campo mt-1 !text-xs" value={pPublisher} onChange={(e) => setPPublisher(e.target.value)} />
                </div>
                <div>
                  <label className="font-semibold text-tinta-suave">Cantidad tomos</label>
                  <input type="number" min={1} className="campo mt-1 !text-xs" value={pVols} onChange={(e) => setPVols(Math.max(1, Number(e.target.value)))} />
                </div>
                <div>
                  <label className="font-semibold text-tinta-suave">Ref. Buscalibre / tomo</label>
                  <input type="number" min={1000} step={100} className="campo mt-1 !text-xs" value={pRef} onChange={(e) => setPRef(Number(e.target.value))} />
                </div>
                <div>
                  <label className="font-semibold text-tinta-suave">Modalidad</label>
                  <select className="campo mt-1 !text-xs" value={pMode} onChange={(e) => setPMode(e.target.value as typeof pMode)}>
                    <option value="separable">Separables o juntos</option>
                    <option value="lot_only">Solo lote completo</option>
                    <option value="single_volume">Tomo único</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="font-semibold text-tinta-suave">Clicks esperados FB Marketplace</label>
                  <input type="number" min={0} className="campo mt-1 !text-xs" value={pClicks} onChange={(e) => setPClicks(Number(e.target.value))} />
                </div>
              </div>
              <button type="button" disabled={predictMut.isPending} onClick={() => predictMut.mutate()} className="btn btn-primario !py-2 !px-4 text-xs w-full">
                {predictMut.isPending ? "Calculando…" : "🧠 Predecir Precio Óptimo (Ridge + KNN)"}
              </button>

              {predRes && (
                <div className="rounded-xl border border-morado/30 bg-morado-tenue/40 p-4 space-y-2">
                  <div className="flex items-baseline justify-between">
                    <span className="font-bold text-tinta">Precio lote sugerido (MAS):</span>
                    <span className="text-xl font-black text-morado-texto">{clp(predRes.suggested_lot_price)}</span>
                  </div>
                  <p className="text-tinta-suave">
                    Rango competitivo: <b>{clp(predRes.range_min_lot)} – {clp(predRes.range_max_lot)}</b> · {predRes.discount_vs_ref_pct}% bajo referencia.
                  </p>
                  <p className="text-[11px] text-tinta-suave font-mono">
                    Ridge/tomo: {clp(predRes.ridge_ppv)} · KNN/tomo: {clp(predRes.knn_ppv)} · Consenso/tomo: {clp(predRes.consensus_ppv)}
                  </p>
                </div>
              )}
            </div>

            <div className="panel p-5 border border-humo space-y-3">
              <h3 className="font-display text-base font-extrabold text-tinta">Feature Importance (DS Clase 19)</h3>
              <p className="text-tinta-suave">Variables que más influyen en el precio por tomo según los pesos estandarizados de Ridge.</p>
              <div className="space-y-2">
                {ov.pricing_models.feature_importance.map((fi) => (
                  <div key={fi.feature} className="space-y-1">
                    <div className="flex justify-between">
                      <code className="font-mono text-tinta">{fi.feature}</code>
                      <span className={fi.direction === "sube" ? "text-exito font-bold" : "text-alerta font-bold"}>
                        {fi.direction === "sube" ? "↑" : "↓"} {fi.importance_pct}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-nube-hondo overflow-hidden">
                      <div className={`h-full ${fi.direction === "sube" ? "bg-exito" : "bg-[#EA4B71]"}`} style={{ width: `${Math.min(100, fi.importance_pct * 2.2)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── 3. VELOCIDAD BAYESIANA & MARKOV (IA Clases 2-4) ─── */}
      {subTab === "velocity" && (
        <div className="space-y-5">
          {!vel ? (
            <p className="text-xs text-tinta-suave">Calculando probabilidades Bayesianas y matriz de Markov…</p>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
                <div className="panel p-5 border border-humo space-y-3">
                  <h3 className="font-display text-base font-extrabold text-tinta">
                    Matriz de Transición de Markov 4×4 (IA Tarea 1)
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px] border-collapse">
                      <thead>
                        <tr>
                          <th className="p-1.5 text-left text-tinta-suave">De \ A</th>
                          {vel.markov.states.map((s) => (
                            <th key={s} className="p-1.5 text-center text-tinta">{s}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {vel.markov.transition_matrix.map((row, ri) => (
                          <tr key={vel.markov.states[ri]}>
                            <td className="p-1.5 font-bold text-tinta">{vel.markov.states[ri]}</td>
                            {row.map((val, ci) => (
                              <td
                                key={ci}
                                className="p-2 text-center font-mono rounded border border-white"
                                style={{
                                  backgroundColor: `rgba(109, 40, 217, ${Math.min(0.85, 0.08 + val * 0.85)})`,
                                  color: val > 0.45 ? "#fff" : "#1f2937",
                                }}
                              >
                                {(val * 100).toFixed(1)}%
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="panel p-5 border border-humo space-y-3">
                  <h3 className="font-display text-base font-extrabold text-tinta">
                    Distribución Estacionaria (eigenvector Pᵀ)
                  </h3>
                  <p className="text-tinta-suave">Prior empírico de venta rápida: <b>{vel.prior_fast_sale_pct}%</b>.</p>
                  <div className="space-y-2.5">
                    {vel.markov.stationary_distribution.map((st) => (
                      <div key={st.state} className="space-y-1">
                        <div className="flex justify-between">
                          <span className="font-bold text-tinta">{st.state}</span>
                          <span className="font-mono text-morado-texto font-bold">{st.probability_pct}%</span>
                        </div>
                        <div className="h-2.5 rounded-full bg-nube-hondo overflow-hidden">
                          <div className="h-full bg-morado" style={{ width: `${Math.min(100, st.probability_pct)}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="panel p-5 border border-humo space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-display text-base font-extrabold text-tinta">
                    Ranking Bayesiano de Velocidad de Venta
                  </h3>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {[
                      { id: "all" as const, label: `Todos (${vel.items.length})` },
                      { id: "alta_rotacion" as const, label: `Alta (${vel.tier_counts.alta_rotacion})` },
                      { id: "media" as const, label: `Media (${vel.tier_counts.media})` },
                      { id: "estancado" as const, label: `Estancados (${vel.tier_counts.estancado})` },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setVelFilter(f.id)}
                        className={`rounded-full px-2.5 py-1 font-semibold border ${
                          velFilter === f.id ? "bg-morado text-white border-morado" : "bg-nube text-tinta-suave border-humo"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="overflow-x-auto rounded-xl border border-humo">
                  <table className="w-full text-xs">
                    <thead className="bg-nube/70 text-tinta-suave">
                      <tr>
                        <th className="p-2 text-left">Producto</th>
                        <th className="p-2 text-center">Métricas FB</th>
                        <th className="p-2 text-center">Días</th>
                        <th className="p-2 text-center">P(Venta rápida)</th>
                        <th className="p-2 text-left">Acción sugerida</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-humo">
                      {vel.items
                        .filter((it) => velFilter === "all" || it.tier === velFilter)
                        .map((it) => (
                          <tr key={it.sku}>
                            <td className="p-2">
                              <div className="font-semibold text-tinta">{it.title}</div>
                              <div className="text-[10px] text-tinta-suave">{it.sku} · {clp(it.price)} ({it.discount_pct}% dto.)</div>
                            </td>
                            <td className="p-2 text-center font-mono text-tinta-suave">
                              {it.fb_clicks}c · {it.fb_saves}g · {it.fb_shares}s
                            </td>
                            <td className="p-2 text-center text-tinta-suave">{it.days_listed}d</td>
                            <td className="p-2 text-center">
                              <span
                                className={`rounded-full px-2 py-0.5 font-bold text-[10px] ${
                                  it.tier === "alta_rotacion"
                                    ? "bg-exito-tenue text-exito"
                                    : it.tier === "media"
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-alerta-tenue text-alerta"
                                }`}
                              >
                                {it.prob_fast_sale_pct}%
                              </span>
                            </td>
                            <td className="p-2 text-tinta-suave">{it.suggested_action}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── 4. CLUSTERING K-MEANS (DS Clase 13) ─────────────── */}
      {subTab === "clustering" && (
        <div className="space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 panel p-4 border border-humo">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-tinta">Número de clusters (k):</span>
              {[0, 2, 3, 4, 5, 6].map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setClusterK(val)}
                  className={`rounded-full px-3 py-1 font-semibold border ${
                    clusterK === val ? "bg-morado text-white border-morado" : "bg-nube text-tinta-suave border-humo"
                  }`}
                >
                  {val === 0 ? "Auto (Silhouette)" : `k = ${val}`}
                </button>
              ))}
            </div>
            {clust && (
              <span className="font-mono font-bold text-morado-texto">
                k={clust.k} · Silhouette: {clust.silhouette}
              </span>
            )}
          </div>

          {!clust ? (
            <p className="text-tinta-suave">Ejecutando K-Means++ y curva del codo…</p>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Scatter SVG */}
                <div className="panel p-5 border border-humo space-y-2">
                  <h3 className="font-display text-sm font-extrabold text-tinta">
                    Segmentación (Precio/tomo vs Interés FB)
                  </h3>
                  {(() => {
                    const maxX = Math.max(1000, ...clust.points.map((p) => p.x_ppv));
                    const maxY = Math.max(5, ...clust.points.map((p) => p.y_engagement));
                    return (
                      <svg viewBox="0 0 420 240" className="w-full h-56 rounded-xl bg-nube/40 border border-humo">
                        {clust.points.map((pt) => {
                          const cx = 36 + (pt.x_ppv / maxX) * 360;
                          const cy = 210 - (pt.y_engagement / maxY) * 180;
                          return (
                            <circle
                              key={pt.sku}
                              cx={cx}
                              cy={cy}
                              r={4.2}
                              fill={CLUSTER_COLORS[pt.cluster_id % CLUSTER_COLORS.length]}
                              fillOpacity={0.78}
                            >
                              <title>{`${pt.sku} · ${pt.title} (${clp(pt.x_ppv)}/tomo, eng=${pt.y_engagement})`}</title>
                            </circle>
                          );
                        })}
                        <text x="216" y="232" fontSize="10" fill="#6b7280" textAnchor="middle">Precio unitario (CLP / tomo)</text>
                        <text x="12" y="120" fontSize="10" fill="#6b7280" transform="rotate(-90 12 120)" textAnchor="middle">Interés FB</text>
                      </svg>
                    );
                  })()}
                </div>

                {/* Elbow Curve SVG */}
                <div className="panel p-5 border border-humo space-y-2">
                  <h3 className="font-display text-sm font-extrabold text-tinta">
                    Método del Codo (Inercia WCSS) + Silhouette
                  </h3>
                  {(() => {
                    const maxI = Math.max(1, ...clust.elbow_curve.map((e) => e.inertia));
                    const pts = clust.elbow_curve
                      .map((e, i) => {
                        const x = 50 + (i / Math.max(1, clust.elbow_curve.length - 1)) * 330;
                        const y = 195 - (e.inertia / maxI) * 160;
                        return `${x},${y}`;
                      })
                      .join(" ");
                    return (
                      <svg viewBox="0 0 420 240" className="w-full h-56 rounded-xl bg-nube/40 border border-humo">
                        <polyline points={pts} fill="none" stroke="#6D28D9" strokeWidth="2.5" />
                        {clust.elbow_curve.map((e, i) => {
                          const x = 50 + (i / Math.max(1, clust.elbow_curve.length - 1)) * 330;
                          const y = 195 - (e.inertia / maxI) * 160;
                          return (
                            <g key={e.k}>
                              <circle cx={x} cy={y} r={e.k === clust.k ? 6.5 : 4.5} fill={e.k === clust.k ? "#EA4B71" : "#6D28D9"} />
                              <text x={x} y="218" fontSize="10" fill="#374151" textAnchor="middle">k={e.k}</text>
                              <text x={x} y={y - 10} fontSize="9" fill="#6b7280" textAnchor="middle">s={e.silhouette}</text>
                            </g>
                          );
                        })}
                      </svg>
                    );
                  })()}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {clust.clusters.map((c) => (
                  <div key={c.cluster_id} className="panel p-4 border border-humo space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-3 w-3 rounded-full shrink-0"
                        style={{ backgroundColor: CLUSTER_COLORS[c.cluster_id % CLUSTER_COLORS.length] }}
                      />
                      <span className="font-extrabold text-tinta">{c.name}</span>
                    </div>
                    <p className="text-tinta-suave">
                      <b>{c.count}</b> productos · prom <b>{clp(c.avg_ppv)}</b>/tomo · {c.avg_volumes} tomos · {c.avg_clicks} clicks · {c.avg_days}d
                    </p>
                    <p className="font-mono text-[10px] text-tinta-suave">Ej: {c.sample_skus.join(", ")}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ── 5. RECOMENDADOR & APRIORI (DS Clases 21-22) ─────── */}
      {subTab === "recommender" && (
        <div className="space-y-5 text-xs">
          {!rec ? (
            <p className="text-tinta-suave">Calculando TF-IDF y reglas Apriori…</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="panel p-5 border border-humo space-y-3">
                <h3 className="font-display text-base font-extrabold text-tinta">
                  Probador TF-IDF + Similitud Coseno (DS Clase 21)
                </h3>
                <select className="campo !text-xs" value={recSku || rec.target_sku} onChange={(e) => setRecSku(e.target.value)}>
                  {rec.sample_skus.map((s) => (
                    <option key={s.sku} value={s.sku}>
                      {s.sku} · {s.title}
                    </option>
                  ))}
                </select>
                <div className="space-y-2">
                  {rec.recommendations.map((r) => (
                    <div key={r.sku} className="flex items-center justify-between gap-3 rounded-xl border border-humo bg-nube/40 p-2.5">
                      <div className="min-w-0">
                        <p className="font-bold text-tinta truncate">{r.title}</p>
                        <p className="text-[10px] text-tinta-suave">{r.sku} · {r.reason} · {clp(r.price)}</p>
                      </div>
                      <span className="rounded-full bg-morado-tenue text-morado-texto px-2 py-0.5 font-bold shrink-0">
                        {r.score_pct}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="panel p-5 border border-humo space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display text-base font-extrabold text-tinta">
                    Reglas de Asociación Apriori (DS Clase 22)
                  </h3>
                  <span className="rounded-full bg-nube border border-humo px-2 py-0.5 text-[10px] font-semibold text-tinta-suave">
                    Fuente: {rec.association_rules.source} ({rec.association_rules.baskets_count} canastas)
                  </span>
                </div>
                <div className="overflow-x-auto rounded-xl border border-humo">
                  <table className="w-full text-[11px]">
                    <thead className="bg-nube/70 text-tinta-suave">
                      <tr>
                        <th className="p-2 text-left">Si lleva → También</th>
                        <th className="p-2 text-center">Support</th>
                        <th className="p-2 text-center">Conf.</th>
                        <th className="p-2 text-center">Lift</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-humo">
                      {rec.association_rules.rules.map((rl, i) => (
                        <tr key={i}>
                          <td className="p-2 text-tinta">
                            <b>{rl.antecedent}</b> → {rl.consequent}
                          </td>
                          <td className="p-2 text-center font-mono">{(rl.support * 100).toFixed(1)}%</td>
                          <td className="p-2 text-center font-mono">{(rl.confidence * 100).toFixed(0)}%</td>
                          <td className="p-2 text-center font-mono font-bold text-exito">{rl.lift}×</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 6. SERIES DE TIEMPO & MAS (DS Clase 12 + IA 9) ──── */}
      {subTab === "forecast" && (
        <div className="space-y-5 text-xs">
          {!fc ? (
            <p className="text-tinta-suave">Generando pronóstico Holt y consenso MAS…</p>
          ) : (
            <>
              <div className="panel p-5 border border-humo space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-extrabold text-tinta">
                      Pronóstico Semanal (Holt Doble Exponencial · 4 semanas)
                    </h3>
                    <p className="text-tinta-suave">Fuente: {fc.source === "orders" ? "Pedidos pagados" : "Productos vendidos del catálogo"} · MAE: {clp(fc.metrics.mae)} · MAPE: {fc.metrics.mape_pct}%</p>
                  </div>
                </div>
                {(() => {
                  const all = [
                    ...fc.history.map((h) => ({ lbl: h.week.slice(5), val: h.revenue, isFc: false })),
                    ...fc.forecast.map((f) => ({ lbl: f.week.slice(5), val: f.forecast_revenue, isFc: true })),
                  ];
                  const maxV = Math.max(10000, ...all.map((x) => x.val));
                  const histPts = all
                    .filter((x) => !x.isFc)
                    .map((x, i) => `${36 + (i / Math.max(1, all.length - 1)) * 620},${190 - (x.val / maxV) * 155}`)
                    .join(" ");
                  const fcStartIdx = fc.history.length - 1;
                  const fcPts = all
                    .slice(Math.max(0, fcStartIdx))
                    .map((x, j) => `${36 + ((fcStartIdx + j) / Math.max(1, all.length - 1)) * 620},${190 - (x.val / maxV) * 155}`)
                    .join(" ");
                  return (
                    <svg viewBox="0 0 690 225" className="w-full h-56 rounded-xl bg-nube/40 border border-humo">
                      <polyline points={histPts} fill="none" stroke="#6D28D9" strokeWidth="2.5" />
                      <polyline points={fcPts} fill="none" stroke="#EA4B71" strokeWidth="2.5" strokeDasharray="6 4" />
                      {all.map((x, i) => {
                        const px = 36 + (i / Math.max(1, all.length - 1)) * 620;
                        const py = 190 - (x.val / maxV) * 155;
                        return (
                          <g key={`${x.lbl}-${i}`}>
                            <circle cx={px} cy={py} r={x.isFc ? 4 : 3.2} fill={x.isFc ? "#EA4B71" : "#6D28D9"}>
                              <title>{`${x.lbl}: ${clp(x.val)} ${x.isFc ? "(pronóstico)" : ""}`}</title>
                            </circle>
                            {i % 2 === 0 && (
                              <text x={px} y="212" fontSize="9.5" fill="#6b7280" textAnchor="middle">{x.lbl}</text>
                            )}
                          </g>
                        );
                      })}
                    </svg>
                  );
                })()}
              </div>

              <div className="panel p-5 border border-humo space-y-3">
                <h3 className="font-display text-base font-extrabold text-tinta">
                  Consenso Multi-Agente (MAS · IA Clase 9 + Tarea 2)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {fc.mas_consensus.map((m, i) => (
                    <div key={i} className="rounded-xl border border-humo bg-nube/40 p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-extrabold text-tinta">{m.title}</span>
                        <span className="rounded-full bg-morado-tenue text-morado-texto px-2 py-0.5 text-[10px] font-bold uppercase">
                          {m.priority}
                        </span>
                      </div>
                      <p className="text-tinta-suave leading-relaxed">{m.detail}</p>
                      <p className="text-[10px] text-tinta-suave font-mono">
                        Votos: {m.agent_votes.join(" + ")}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}
      {/* ── 7. VISIÓN PDI (PDI + USM ELO328) ────────────────── */}
      {subTab === "vision" && (
        <VisionPdiPanel
          sampleSkus={ov.eda.outliers.map((o) => ({ sku: o.sku, title: o.title }))}
        />
      )}

      {/* ── 8. DEEP LEARNING & RL (DL Clases 2-15) ──────────── */}
      {subTab === "dl" && <DeepLearningRlPanel />}
    </div>
  );
}
