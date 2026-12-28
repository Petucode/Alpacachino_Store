import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface BuscalibreStatus {
  config: {
    affiliate_id: string;
    show_on_catalog: boolean;
    show_affiliate_links: boolean;
    editorial_defaults: Record<string, number>;
    check_schedule?: "manual" | "daily" | "weekly";
    commission_rate_pct?: number;
  };
  summary: {
    total_active: number;
    with_lot_items: number;
    with_ref_price: number;
    exact_verified_count: number;
    total_store_value: number;
    total_ref_value: number;
    total_savings: number;
    avg_savings_percent: number;
  };
  affiliate_stats?: {
    clicks_total: number;
    clicks_7d: number;
    clicks_30d: number;
    clicks_sold_items: number;
    total_commission_clp: number;
    confirmed_sales_total: number;
    watchlist_total: number;
    watchlist_deals: number;
  };
  affiliate_home_url: string;
  affiliate_portal_url?: string;
}

interface AnalyticsData {
  totals: {
    clicks_today: number;
    clicks_7d: number;
    clicks_30d: number;
    clicks_total: number;
    clicks_sold_items: number;
  };
  by_source: Array<{ source: string; clicks: number }>;
  top_products: Array<{
    sku: string;
    title: string;
    clicks: number;
    last_click_at: string | null;
    sold_clicks: number;
  }>;
  daily_clicks: Array<{ date: string; clicks: number }>;
  payouts: Array<{
    id: number;
    period_label: string;
    reported_clicks: number;
    confirmed_sales: number;
    commission_clp: number;
    status: string;
    notes: string | null;
  }>;
  payout_totals: {
    total_commission_clp: number;
    total_sales: number;
  };
}

interface WatchlistItem {
  id: number;
  title: string;
  volume_label: string | null;
  publisher: string | null;
  isbn: string | null;
  source: string;
  target_price_clp: number;
  last_seen_price_clp: number | null;
  discount_pct: number | null;
  buscalibre_url: string | null;
  status: "watching" | "deal_found" | "bought" | "paused";
  notes: string | null;
  last_checked_at: string | null;
}

interface MissingSuggestion {
  title: string;
  volume_label: string;
  publisher: string | null;
  source: string;
  target_price_clp: number;
  buscalibre_url: string;
  reason: string;
}

const EDITABLE_KEYS = [
  "ivrea arg",
  "ivrea esp",
  "panini mex",
  "panini arg",
  "panini esp",
  "norma",
  "planeta",
  "ecc",
  "milky way",
  "ovni press",
  "viz media",
  "seven seas",
  "image comics",
  "dc comics",
  "marvel",
  "kanzenban_deluxe",
  "integral_omnibus",
  "artbook_fanbook",
  "novela_grafica",
  "default_manga",
];

export function BuscalibreIntegrationCard({
  onNotify,
}: {
  onNotify: (tono: "ok" | "error", texto: string) => void;
}) {
  const queryClient = useQueryClient();
  const [hubOpen, setHubOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["admin-buscalibre-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/buscalibre/status")).data as BuscalibreStatus,
    refetchInterval: 30000,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-buscalibre-status"] });
    queryClient.invalidateQueries({ queryKey: ["admin-buscalibre-analytics"] });
    queryClient.invalidateQueries({ queryKey: ["admin-buscalibre-watchlist"] });
    queryClient.invalidateQueries({ queryKey: ["admin-products"] });
    queryClient.invalidateQueries({ queryKey: ["products"] });
  };

  const handleQuickPopulate = async () => {
    setBusy("populate");
    try {
      const res = await api.post("/admin/integrations/buscalibre/auto-populate", {
        overwrite_editorial: false,
      });
      const d = res.data as {
        processed: number;
        created_lots: number;
        updated_lots: number;
        volumes_total: number;
      };
      refresh();
      onNotify(
        "ok",
        `Buscalibre actualizado: ${d.processed} productos · ${d.created_lots} lotes creados · ${d.updated_lots} completados (${d.volumes_total} tomos).`,
      );
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudieron calcular las referencias de Buscalibre."));
    } finally {
      setBusy(null);
    }
  };

  const s = data?.summary;
  const st = data?.affiliate_stats;

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-xs text-xl"
                style={{ background: "rgba(249, 115, 22, 0.14)", color: "#EA580C" }}
              >
                📚
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Buscalibre</h3>
                <p className="text-xs text-tinta-suave">
                  Afiliado:{" "}
                  <span className="font-mono font-semibold text-tinta">
                    {data?.config.affiliate_id ?? "eca8fc2a1ffd96a20372"}
                  </span>
                </p>
              </div>
            </div>

            <span className="insignia bg-exito-tenue text-exito">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-exito" />
              Activo
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Mide clics y comisiones de tu link de <b>afiliados</b>, compara precios retail y usa el <b>radar de ofertas</b> para encontrar tomos faltantes y reposiciones.
          </p>

          <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Con ref.</span>
              <span className="font-display text-base font-extrabold text-tinta">
                {s ? `${s.with_ref_price}/${s.total_active}` : "…"}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Ahorro</span>
              <span className="font-display text-base font-extrabold text-exito">
                {s ? `${s.avg_savings_percent}%` : "…"}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Clics 30d</span>
              <span className="font-display text-base font-extrabold text-[#EA580C]">
                {st ? st.clicks_30d : "0"}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Radar</span>
              <span className="font-display text-base font-extrabold text-morado-texto">
                {st ? (st.watchlist_deals > 0 ? `🔥 ${st.watchlist_deals}` : st.watchlist_total) : "0"}
              </span>
            </div>
          </div>

          {st && st.total_commission_clp > 0 && (
            <p className="mt-2 text-[11px] text-tinta-suave">
              Comisiones registradas: <b className="text-exito">{clp(st.total_commission_clp)}</b> ({st.confirmed_sales_total} ventas)
            </p>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setHubOpen(true)}
              className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
            >
              📊 Afiliados, Estadísticas y Radar
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleQuickPopulate()}
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
            >
              {busy === "populate" ? "Calculando…" : "⚡ Completar"}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <a
              href={data?.affiliate_portal_url || "https://www.buscalibre.cl/afiliados"}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-[#EA580C] hover:underline"
            >
              Portal Afiliados ↗
            </a>
            <a
              href={data?.affiliate_home_url || "https://www.buscalibre.cl?afiliado=eca8fc2a1ffd96a20372"}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-morado-texto hover:underline"
            >
              Abrir Buscalibre afiliado ↗
            </a>
          </div>
        </div>
      </div>

      {hubOpen && (
        <BuscalibreHubModal
          initialData={data ?? null}
          onClose={() => setHubOpen(false)}
          onNotify={onNotify}
          onRefreshParent={refresh}
        />
      )}
    </>
  );
}

type HubTab = "estadisticas" | "radar" | "catalogo" | "config";

function BuscalibreHubModal({
  initialData,
  onClose,
  onNotify,
  onRefreshParent,
}: {
  initialData: BuscalibreStatus | null;
  onClose: () => void;
  onNotify: (tono: "ok" | "error", texto: string) => void;
  onRefreshParent: () => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<HubTab>("estadisticas");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Generador de enlaces
  const [linkInput, setLinkInput] = useState("");
  const [linkVol, setLinkVol] = useState("");
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);

  // Registro comisiones
  const [payPeriod, setPayPeriod] = useState("");
  const [payClicks, setPayClicks] = useState("");
  const [paySales, setPaySales] = useState("");
  const [payComm, setPayComm] = useState("");
  const [payStatus, setPayStatus] = useState<"pendiente" | "pagado">("pendiente");

  // Radar de ofertas
  const [wlTitle, setWlTitle] = useState("");
  const [wlVol, setWlVol] = useState("");
  const [wlPub, setWlPub] = useState("");
  const [wlTarget, setWlTarget] = useState("8500");
  const [wlUrl, setWlUrl] = useState("");
  const [suggestions, setSuggestions] = useState<MissingSuggestion[] | null>(null);
  const [seenDraft, setSeenDraft] = useState<Record<number, string>>({});

  // Config
  const [affiliateId, setAffiliateId] = useState(initialData?.config.affiliate_id ?? "eca8fc2a1ffd96a20372");
  const [showOnCatalog, setShowOnCatalog] = useState(initialData?.config.show_on_catalog ?? true);
  const [showLinks, setShowLinks] = useState(initialData?.config.show_affiliate_links ?? true);
  const [schedule, setSchedule] = useState<"manual" | "daily" | "weekly">(
    initialData?.config.check_schedule ?? "manual",
  );
  const [commRate, setCommRate] = useState(String(initialData?.config.commission_rate_pct ?? 5));
  const [defaultsMap, setDefaultsMap] = useState<Record<string, number>>({
    ...(initialData?.config.editorial_defaults ?? {}),
  });

  const { data: status } = useQuery({
    queryKey: ["admin-buscalibre-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/buscalibre/status")).data as BuscalibreStatus,
  });

  const { data: analytics } = useQuery({
    queryKey: ["admin-buscalibre-analytics"],
    queryFn: async () =>
      (await api.get("/admin/integrations/buscalibre/analytics")).data as AnalyticsData,
    enabled: tab === "estadisticas",
  });

  const { data: watchlist } = useQuery({
    queryKey: ["admin-buscalibre-watchlist"],
    queryFn: async () =>
      (await api.get("/admin/integrations/buscalibre/watchlist")).data as { items: WatchlistItem[] },
    enabled: tab === "radar",
  });

  const refreshAll = () => {
    onRefreshParent();
    qc.invalidateQueries({ queryKey: ["admin-buscalibre-analytics"] });
    qc.invalidateQueries({ queryKey: ["admin-buscalibre-watchlist"] });
    qc.invalidateQueries({ queryKey: ["admin-buscalibre-status"] });
  };

  const generarLink = async () => {
    if (!linkInput.trim()) return;
    setBusy("link");
    try {
      const res = await api.post("/admin/integrations/buscalibre/build-link", {
        raw_url_or_query: linkInput.trim(),
        volume_label: linkVol.trim() || null,
      });
      setGeneratedUrl((res.data as { url: string }).url);
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudo generar el enlace.") });
    } finally {
      setBusy(null);
    }
  };

  const addPayout = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/buscalibre/payouts", {
          period_label: payPeriod.trim(),
          reported_clicks: Math.max(0, Number(payClicks) || 0),
          confirmed_sales: Math.max(0, Number(paySales) || 0),
          commission_clp: Math.max(0, Number(payComm) || 0),
          status: payStatus,
        })
      ).data,
    onSuccess: () => {
      setPayPeriod("");
      setPayClicks("");
      setPaySales("");
      setPayComm("");
      refreshAll();
      setMsg({ tono: "ok", texto: "Corte de comisiones registrado." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error guardando comisión.") }),
  });

  const delPayout = useMutation({
    mutationFn: async (id: number) =>
      (await api.delete(`/admin/integrations/buscalibre/payouts/${id}`)).data,
    onSuccess: () => refreshAll(),
  });

  const addWatchlist = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/buscalibre/watchlist", {
          title: wlTitle.trim(),
          volume_label: wlVol.trim() || null,
          publisher: wlPub.trim() || null,
          target_price_clp: Math.max(0, Number(wlTarget) || 8500),
          buscalibre_url: wlUrl.trim() || null,
          source: "manual",
        })
      ).data,
    onSuccess: () => {
      setWlTitle("");
      setWlVol("");
      setWlPub("");
      setWlUrl("");
      refreshAll();
      setMsg({ tono: "ok", texto: "Producto agregado al radar de ofertas." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo agregar al radar.") }),
  });

  const detectarFaltantes = async () => {
    setBusy("detect");
    try {
      const res = await api.post("/admin/integrations/buscalibre/detect-missing");
      const list = (res.data as { suggestions: MissingSuggestion[] }).suggestions ?? [];
      setSuggestions(list);
      setMsg({
        tono: "ok",
        texto:
          list.length > 0
            ? `Se detectaron ${list.length} tomos faltantes o vendidos para vigilar.`
            : "No se encontraron nuevas brechas ni tomos vendidos pendientes.",
      });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "Error detectando faltantes.") });
    } finally {
      setBusy(null);
    }
  };

  const agregarSugerencias = async (items: MissingSuggestion[]) => {
    if (!items.length) return;
    setBusy("bulk");
    try {
      const res = await api.post("/admin/integrations/buscalibre/watchlist/bulk", {
        items: items.map((s) => ({
          title: s.title,
          volume_label: s.volume_label,
          publisher: s.publisher,
          source: s.source,
          target_price_clp: s.target_price_clp,
          buscalibre_url: s.buscalibre_url,
          notes: s.reason,
        })),
      });
      const added = (res.data as { added: number }).added;
      setSuggestions((prev) =>
        prev ? prev.filter((x) => !items.some((y) => y.title === x.title && y.volume_label === x.volume_label)) : null,
      );
      refreshAll();
      setMsg({ tono: "ok", texto: `${added} ítem(s) agregados al radar de ofertas.` });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudieron agregar al radar.") });
    } finally {
      setBusy(null);
    }
  };

  const verificarOfertas = async () => {
    setBusy("check");
    try {
      const res = await api.post("/admin/integrations/buscalibre/watchlist/check-deals");
      const d = res.data as { message: string; antibot_blocked: number };
      refreshAll();
      setMsg({ tono: d.antibot_blocked > 0 ? "atencion" : "ok", texto: d.message });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "Error al verificar precios.") });
    } finally {
      setBusy(null);
    }
  };

  const actualizarPrecioVisto = async (id: number) => {
    const raw = seenDraft[id];
    const num = Math.max(0, Number(String(raw ?? "").replace(/[^\d]/g, "")) || 0);
    if (!num) return;
    try {
      const res = await api.patch(`/admin/integrations/buscalibre/watchlist/${id}`, {
        last_seen_price_clp: num,
      });
      refreshAll();
      const st = (res.data as { status: string }).status;
      setMsg({
        tono: st === "deal_found" ? "ok" : "atencion",
        texto:
          st === "deal_found"
            ? "🔥 ¡Oferta detectada! El precio visto es menor o igual a tu objetivo."
            : "Precio visto actualizado (aún sobre tu precio objetivo).",
      });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "Error actualizando precio.") });
    }
  };

  const cambiarEstadoRadar = async (id: number, statusVal: string) => {
    await api.patch(`/admin/integrations/buscalibre/watchlist/${id}`, { status: statusVal });
    refreshAll();
  };

  const eliminarRadar = async (id: number) => {
    await api.delete(`/admin/integrations/buscalibre/watchlist/${id}`);
    refreshAll();
  };

  const handleAutoPopulate = async (overwrite: boolean) => {
    setBusy("populate");
    try {
      const res = await api.post("/admin/integrations/buscalibre/auto-populate", {
        overwrite_editorial: overwrite,
      });
      const d = res.data as { processed: number; created_lots: number; updated_lots: number; volumes_total: number };
      refreshAll();
      setMsg({
        tono: "ok",
        texto: `Catálogo actualizado: ${d.processed} productos · ${d.created_lots} lotes creados · ${d.updated_lots} completados (${d.volumes_total} tomos).`,
      });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudieron calcular referencias.") });
    } finally {
      setBusy(null);
    }
  };

  const handleEnrichSeries = async () => {
    setBusy("enrich");
    try {
      await api.post("/admin/series-info/enrich-all", { only_missing: true });
      setMsg({ tono: "ok", texto: "Enriquecimiento de info de series iniciado." });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudo iniciar enriquecimiento.") });
    } finally {
      setBusy(null);
    }
  };

  const handleExportExcel = async () => {
    setBusy("export");
    try {
      const res = await api.get("/admin/integrations/buscalibre/export-excel", { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement("a");
      a.href = url;
      a.download = "Referencias_Buscalibre_Alpacachino.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setMsg({ tono: "ok", texto: "Excel de referencias Buscalibre descargado." });
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudo exportar.") });
    } finally {
      setBusy(null);
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy("import");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api.post("/admin/integrations/buscalibre/import-excel", fd);
      const d = res.data as { updated: number; skipped: number };
      refreshAll();
      setMsg({ tono: "ok", texto: `Importados ${d.updated} tomos (${d.skipped} omitidos).` });
    } catch (err) {
      setMsg({ tono: "error", texto: mensajeError(err, "No se pudo importar Excel.") });
    } finally {
      setBusy(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("save");
    try {
      await api.put("/admin/integrations/buscalibre/config", {
        affiliate_id: affiliateId.trim(),
        show_on_catalog: showOnCatalog,
        show_affiliate_links: showLinks,
        check_schedule: schedule,
        commission_rate_pct: Math.max(0, Math.min(50, Number(commRate) || 5)),
        editorial_defaults: defaultsMap,
      });
      refreshAll();
      const text = "Configuración y precios de Buscalibre guardados.";
      setMsg({ tono: "ok", texto: text });
      onNotify("ok", text);
    } catch (err) {
      setMsg({ tono: "error", texto: mensajeError(err, "No se pudo guardar.") });
    } finally {
      setBusy(null);
    }
  };

  const s = (status ?? initialData)?.summary;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="panel w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Cabecera */}
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-humo bg-superficie">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-xl text-xl"
              style={{ background: "rgba(249, 115, 22, 0.14)", color: "#EA580C" }}
            >
              📚
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-tinta">
                Buscalibre — Afiliados, Estadísticas y Radar de Ofertas
              </h3>
              <p className="text-xs text-tinta-suave">
                Código afiliado: <span className="font-mono font-semibold">{status?.config.affiliate_id ?? initialData?.config.affiliate_id}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-tinta-suave hover:text-tinta p-1.5 font-bold text-lg"
          >
            ✕
          </button>
        </div>

        {/* Pestañas */}
        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel overflow-x-auto">
          {(
            [
              ["estadisticas", "📊 Estadísticas Afiliado"],
              ["radar", "🎯 Radar de Ofertas y Faltantes"],
              ["catalogo", "📚 Catálogo y Excel"],
              ["config", "⚙️ Configuración"],
            ] as Array<[HubTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setMsg(null);
              }}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap transition-colors ${
                tab === k
                  ? "border-[#EA580C] text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

          {tab === "estadisticas" && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center">
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Hoy</p>
                  <p className="font-display text-xl font-extrabold text-tinta">{analytics?.totals.clicks_today ?? 0}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">7 días</p>
                  <p className="font-display text-xl font-extrabold text-tinta">{analytics?.totals.clicks_7d ?? 0}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">30 días</p>
                  <p className="font-display text-xl font-extrabold text-[#EA580C]">{analytics?.totals.clicks_30d ?? 0}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">En vendidos</p>
                  <p className="font-display text-xl font-extrabold text-morado-texto">{analytics?.totals.clicks_sold_items ?? 0}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3 col-span-2 sm:col-span-1">
                  <p className="text-[10px] uppercase text-tinta-suave">Comisiones</p>
                  <p className="font-display text-lg font-extrabold text-exito">
                    {clp(analytics?.payout_totals.total_commission_clp ?? 0)}
                  </p>
                </div>
              </div>

              {/* Generador de enlace afiliado */}
              <div className="rounded-xl border border-[#EA580C]/30 bg-[#EA580C]/5 p-4 space-y-2.5">
                <p className="font-bold text-tinta text-sm">🔗 Generador rápido de enlaces con tu código de afiliado</p>
                <div className="flex flex-wrap gap-2">
                  <input
                    className="campo flex-1 min-w-52"
                    placeholder="Pega URL de buscalibre.cl o escribe título / ISBN…"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                  />
                  <input
                    className="campo w-28"
                    placeholder="Tomo (opc.)"
                    value={linkVol}
                    onChange={(e) => setLinkVol(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={busy === "link"}
                    onClick={() => void generarLink()}
                    className="btn btn-primario !py-2 !px-4 text-xs font-bold"
                  >
                    Generar link
                  </button>
                </div>
                {generatedUrl && (
                  <div className="flex flex-wrap items-center gap-2 bg-superficie rounded-lg border border-humo p-2">
                    <span className="font-mono text-[11px] break-all flex-1 text-tinta">{generatedUrl}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(generatedUrl);
                        setMsg({ tono: "ok", texto: "Enlace afiliado copiado al portapapeles." });
                      }}
                      className="btn btn-secundario !py-1 !px-2.5 text-[11px] font-bold"
                    >
                      Copiar
                    </button>
                    <a
                      href={generatedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secundario !py-1 !px-2.5 text-[11px] font-bold"
                    >
                      Abrir ↗
                    </a>
                  </div>
                )}
              </div>

              {/* Top productos */}
              <div className="space-y-2">
                <p className="font-bold text-sm text-tinta">🔥 Top productos con clics a Buscalibre (30 días)</p>
                <div className="overflow-x-auto rounded-xl border border-humo">
                  <table className="min-w-full">
                    <thead className="bg-papel text-tinta-suave">
                      <tr>
                        <th className="p-2.5 text-left">Producto</th>
                        <th className="p-2.5 text-right">Clics</th>
                        <th className="p-2.5 text-right">Tomos vendidos</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-humo">
                      {(analytics?.top_products ?? []).map((tp) => (
                        <tr key={`${tp.sku}-${tp.title}`}>
                          <td className="p-2.5">
                            <p className="font-semibold text-tinta">{tp.title}</p>
                            <p className="text-[11px] text-tinta-suave">{tp.sku}</p>
                          </td>
                          <td className="p-2.5 text-right font-bold text-[#EA580C]">{tp.clicks}</td>
                          <td className="p-2.5 text-right text-morado-texto font-semibold">{tp.sold_clicks}</td>
                        </tr>
                      ))}
                      {(analytics?.top_products ?? []).length === 0 && (
                        <tr>
                          <td colSpan={3} className="p-5 text-center text-tinta-suave">
                            Aún no hay clics registrados desde las fichas de producto. Cada clic nuevo se medirá aquí en tiempo real.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Registro de comisiones */}
              <div className="rounded-xl border border-humo bg-superficie p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-sm text-tinta">💰 Comisiones reportadas en Buscalibre Afiliados</p>
                  <a
                    href="https://www.buscalibre.cl/afiliados"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-semibold text-[#EA580C] hover:underline"
                  >
                    Ver reporte oficial ↗
                  </a>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <input
                    className="campo col-span-2"
                    placeholder="Período (ej. Dic 2026)"
                    value={payPeriod}
                    onChange={(e) => setPayPeriod(e.target.value)}
                  />
                  <input
                    className="campo"
                    type="number"
                    min="0"
                    placeholder="Clics"
                    value={payClicks}
                    onChange={(e) => setPayClicks(e.target.value)}
                  />
                  <input
                    className="campo"
                    type="number"
                    min="0"
                    placeholder="Ventas"
                    value={paySales}
                    onChange={(e) => setPaySales(e.target.value)}
                  />
                  <input
                    className="campo"
                    type="number"
                    min="0"
                    placeholder="Comisión CLP"
                    value={payComm}
                    onChange={(e) => setPayComm(e.target.value)}
                  />
                  <select
                    className="campo"
                    value={payStatus}
                    onChange={(e) => setPayStatus(e.target.value as "pendiente" | "pagado")}
                  >
                    <option value="pendiente">Pendiente</option>
                    <option value="pagado">Pagado</option>
                  </select>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={payPeriod.trim().length < 2 || addPayout.isPending}
                    onClick={() => addPayout.mutate()}
                    className="btn btn-primario !py-1.5 !px-3.5 text-xs font-bold disabled:opacity-50"
                  >
                    + Registrar corte
                  </button>
                </div>

                {(analytics?.payouts ?? []).length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-humo">
                    {analytics!.payouts.map((py) => (
                      <div key={py.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>
                          <b>{py.period_label}</b> · {py.reported_clicks} clics · {py.confirmed_sales} ventas ·{" "}
                          <b className="text-exito">{clp(py.commission_clp)}</b> ({py.status})
                        </span>
                        <button
                          type="button"
                          onClick={() => delPayout.mutate(py.id)}
                          className="text-alerta hover:underline"
                        >
                          Borrar
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "radar" && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-morado/30 bg-morado-tenue/20 p-3.5">
                <div>
                  <p className="font-bold text-tinta">Detector de tomos faltantes y reposiciones</p>
                  <p className="text-tinta-suave">
                    Escanea tus series activas (ej. tienes tomos 1, 2 y 4 → sugiere el 3) y tomos ya vendidos para vigilar ofertas en Buscalibre.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy === "detect"}
                    onClick={() => void detectarFaltantes()}
                    className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
                  >
                    {busy === "detect" ? "Escaneando…" : "🔍 Detectar faltantes"}
                  </button>
                  <button
                    type="button"
                    disabled={busy === "check"}
                    onClick={() => void verificarOfertas()}
                    className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
                  >
                    {busy === "check" ? "Revisando…" : "🔄 Verificar precios"}
                  </button>
                </div>
              </div>

              {suggestions && suggestions.length > 0 && (
                <div className="rounded-xl border border-[#EA580C]/35 bg-[#EA580C]/5 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold text-tinta">
                      Sugerencias detectadas ({suggestions.length})
                    </p>
                    <button
                      type="button"
                      disabled={busy === "bulk"}
                      onClick={() => void agregarSugerencias(suggestions)}
                      className="btn btn-primario !py-1.5 !px-3 text-[11px] font-bold"
                    >
                      + Agregar todas al radar
                    </button>
                  </div>
                  <div className="max-h-48 overflow-y-auto divide-y divide-humo/60">
                    {suggestions.map((sg) => (
                      <div key={`${sg.title}-${sg.volume_label}`} className="py-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-tinta">
                            {sg.title} — {sg.volume_label}
                          </span>{" "}
                          <span className="text-tinta-suave">({sg.reason} · obj. {clp(sg.target_price_clp)})</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void agregarSugerencias([sg])}
                          className="btn btn-secundario !py-1 !px-2 text-[11px] font-bold shrink-0"
                        >
                          + Agregar
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Agregar manual */}
              <div className="grid sm:grid-cols-5 gap-2 rounded-xl border border-humo bg-superficie p-3.5">
                <input
                  className="campo sm:col-span-2"
                  placeholder="Serie / Manga / Cómic"
                  value={wlTitle}
                  onChange={(e) => setWlTitle(e.target.value)}
                />
                <input
                  className="campo"
                  placeholder="Tomo (ej. Tomo 3)"
                  value={wlVol}
                  onChange={(e) => setWlVol(e.target.value)}
                />
                <input
                  className="campo"
                  placeholder="Editorial"
                  value={wlPub}
                  onChange={(e) => setWlPub(e.target.value)}
                />
                <input
                  className="campo"
                  type="number"
                  min="0"
                  placeholder="Objetivo CLP"
                  value={wlTarget}
                  onChange={(e) => setWlTarget(e.target.value)}
                />
                <input
                  className="campo sm:col-span-4"
                  placeholder="URL exacta de Buscalibre (opcional — si la dejas vacía genera búsqueda afiliada)"
                  value={wlUrl}
                  onChange={(e) => setWlUrl(e.target.value)}
                />
                <button
                  type="button"
                  disabled={!wlTitle.trim() || addWatchlist.isPending}
                  onClick={() => addWatchlist.mutate()}
                  className="btn btn-primario !py-2 text-xs font-bold disabled:opacity-50"
                >
                  + Vigilar
                </button>
              </div>

              {/* Lista watchlist */}
              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="min-w-full">
                  <thead className="bg-papel text-tinta-suave">
                    <tr>
                      <th className="p-2.5 text-left">Producto / Tomo</th>
                      <th className="p-2.5 text-right">Objetivo</th>
                      <th className="p-2.5 text-left">Último precio visto</th>
                      <th className="p-2.5 text-center">Estado</th>
                      <th className="p-2.5 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {(watchlist?.items ?? []).map((it) => (
                      <tr key={it.id}>
                        <td className="p-2.5">
                          <p className="font-semibold text-tinta">
                            {it.title} {it.volume_label ? `— ${it.volume_label}` : ""}
                          </p>
                          <p className="text-[11px] text-tinta-suave">
                            {it.publisher || "Editorial"} · {it.notes || it.source}
                          </p>
                        </td>
                        <td className="p-2.5 text-right font-semibold">{clp(it.target_price_clp)}</td>
                        <td className="p-2.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              className="campo !py-1 !px-2 w-24 text-xs"
                              placeholder={it.last_seen_price_clp ? String(it.last_seen_price_clp) : "CLP"}
                              value={seenDraft[it.id] ?? ""}
                              onChange={(e) =>
                                setSeenDraft((prev) => ({ ...prev, [it.id]: e.target.value }))
                              }
                            />
                            <button
                              type="button"
                              onClick={() => void actualizarPrecioVisto(it.id)}
                              className="btn btn-secundario !py-1 !px-2 text-[10px] font-bold"
                            >
                              OK
                            </button>
                          </div>
                          {it.last_seen_price_clp != null && (
                            <p className="text-[10px] text-tinta-suave mt-0.5">
                              Visto: {clp(it.last_seen_price_clp)}
                              {it.discount_pct ? ` (-${it.discount_pct}%)` : ""}
                            </p>
                          )}
                        </td>
                        <td className="p-2.5 text-center">
                          <select
                            className={`rounded-full px-2 py-0.5 text-[11px] font-bold border ${
                              it.status === "deal_found"
                                ? "bg-exito-tenue text-exito border-exito/30"
                                : it.status === "bought"
                                ? "bg-morado-tenue text-morado-texto border-morado/30"
                                : "bg-nube-hondo text-tinta border-humo"
                            }`}
                            value={it.status}
                            onChange={(e) => void cambiarEstadoRadar(it.id, e.target.value)}
                          >
                            <option value="watching">Vigilando</option>
                            <option value="deal_found">🔥 Oferta</option>
                            <option value="bought">Comprado</option>
                            <option value="paused">Pausado</option>
                          </select>
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap space-x-2">
                          {it.buscalibre_url && (
                            <a
                              href={it.buscalibre_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#EA580C] font-bold hover:underline"
                            >
                              Ver ↗
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => void eliminarRadar(it.id)}
                            className="text-alerta font-semibold hover:underline"
                          >
                            Quitar
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(watchlist?.items ?? []).length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-tinta-suave">
                          Tu radar está vacío. Pulsa <b>Detectar faltantes</b> o agrega un título arriba.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "catalogo" && (
            <div className="space-y-4 text-xs">
              {s && (
                <div className="rounded-xl border border-humo bg-nube/50 p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-bold text-sm text-tinta">
                      {s.with_ref_price} / {s.total_active} productos con precio de referencia Buscalibre
                    </p>
                    <p className="text-tinta-suave">
                      Catálogo: <b>{clp(s.total_store_value)}</b> vs ref. Buscalibre{" "}
                      <b>{clp(s.total_ref_value)}</b> · Ahorro total:{" "}
                      <b className="text-exito">
                        {clp(s.total_savings)} ({s.avg_savings_percent}%)
                      </b>
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleAutoPopulate(false)}
                  className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
                >
                  ⚡ Completar faltantes
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleAutoPopulate(true)}
                  className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
                >
                  🔄 Recalcular estimados (no pisa exactos)
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleEnrichSeries()}
                  className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
                >
                  📖 Info series
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleExportExcel()}
                  className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
                >
                  📥 Exportar Excel
                </button>
                <label className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold cursor-pointer">
                  📤 Importar Excel
                  <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImportExcel} />
                </label>
              </div>
            </div>
          )}

          {tab === "config" && (
            <form onSubmit={handleSaveConfig} className="space-y-4 text-xs">
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="etiqueta-campo" htmlFor="bl-aff">Código de afiliado Buscalibre</label>
                  <input
                    id="bl-aff"
                    className="campo font-mono"
                    value={affiliateId}
                    onChange={(e) => setAffiliateId(e.target.value)}
                    placeholder="eca8fc2a1ffd96a20372"
                  />
                </div>
                <div>
                  <label className="etiqueta-campo" htmlFor="bl-comm">Comisión est. (%)</label>
                  <input
                    id="bl-comm"
                    type="number"
                    min="0"
                    max="50"
                    step="0.5"
                    className="campo"
                    value={commRate}
                    onChange={(e) => setCommRate(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="etiqueta-campo" htmlFor="bl-sched">
                  Frecuencia programada para futura revisión automática de ofertas
                </label>
                <select
                  id="bl-sched"
                  className="campo max-w-xs"
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value as "manual" | "daily" | "weekly")}
                >
                  <option value="manual">Manual (recomendado)</option>
                  <option value="daily">Diaria</option>
                  <option value="weekly">Semanal</option>
                </select>
              </div>

              <div className="flex flex-wrap gap-4 text-tinta">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={showOnCatalog} onChange={(e) => setShowOnCatalog(e.target.checked)} />
                  Mostrar ahorro en catálogo y ficha
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={showLinks} onChange={(e) => setShowLinks(e.target.checked)} />
                  Mostrar enlaces con afiliado a Buscalibre
                </label>
              </div>

              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-tinta-suave mb-2">
                  Precios retail de referencia por tomo (CLP)
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {EDITABLE_KEYS.map((k) => (
                    <div key={k}>
                      <label className="block text-[10px] font-semibold uppercase text-tinta-suave truncate">{k}</label>
                      <input
                        type="number"
                        min={0}
                        step={100}
                        className="campo !py-1 !text-xs"
                        value={defaultsMap[k] ?? 0}
                        onChange={(e) =>
                          setDefaultsMap((prev) => ({
                            ...prev,
                            [k]: Math.max(0, Number(e.target.value) || 0),
                          }))
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-humo">
                <button type="submit" disabled={busy === "save"} className="btn btn-primario !py-2 !px-5 text-xs font-bold">
                  {busy === "save" ? "Guardando…" : "Guardar configuración"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
