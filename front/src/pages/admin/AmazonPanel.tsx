import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface MarketplaceInfo {
  id: string;
  name: string;
  short: string;
  country: string;
  currency: string;
  sp_endpoint: string;
  dp_base: string;
  fba_channel: string;
  seller_central: string;
}

interface AmazonStatus {
  seller_id: string | null;
  marketplace_id: string;
  marketplace: MarketplaceInfo;
  marketplaces: MarketplaceInfo[];
  lwa_client_id_masked: string | null;
  lwa_client_secret_masked: string | null;
  lwa_refresh_token_masked: string | null;
  has_sp_credentials: boolean;
  is_connected: boolean;
  fulfillment_channel: "FBM" | "FBA";
  usd_exchange_rate: number;
  intl_shipping_usd: number;
  default_condition: string;
  auto_sync_edits: boolean;
  auto_sync_sold: boolean;
  last_test_ok: boolean | null;
  last_test_detail: Record<string, unknown> | null;
  updated_at?: string | null;
  catalog_summary: {
    total_active: number;
    with_isbn: number;
    without_isbn: number;
    published: number;
    manual_pending: number;
    missing: number;
    published_amount_clp: number;
    published_amount_amazon: number;
    currency: string;
  };
}

interface AmazonCatalogItem {
  sku: string;
  title: string;
  publisher: string | null;
  isbn: string | null;
  isbn_clean: string;
  price_clp: number;
  price_amazon: number;
  currency: string;
  cover_url: string | null;
  stock: number;
  amz_status: string;
  amz_url: string | null;
  amz_note: string | null;
}

interface AmazonStats {
  marketplace: MarketplaceInfo;
  local: {
    published: number;
    sold_synced: number;
    manual_pending: number;
  };
  orders_30d: {
    count: number;
    total_amount: number;
    currency: string;
  } | null;
  orders_note: string;
}

const CONDITIONS = [
  { value: "used_very_good", label: "Usado - Muy bueno (recomendado)" },
  { value: "used_like_new", label: "Usado - Como nuevo" },
  { value: "used_good", label: "Usado - Bueno" },
  { value: "collectible_very_good", label: "Coleccionable - Muy bueno" },
  { value: "new_new", label: "Nuevo (puede requerir aprobación editorial)" },
];

export function AmazonIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-amazon-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/amazon/status")).data as AmazonStatus,
    refetchInterval: 20000,
  });

  const spConnected = Boolean(data?.is_connected);
  const mpShort = data?.marketplace?.short || "Amazon.com US";
  const currency = data?.catalog_summary?.currency || "USD";

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#232F3E] text-[#FF9900] shadow-xs font-display font-black text-2xl relative">
                <span>a</span>
                <span className="absolute bottom-2 h-0.5 w-6 rounded-full bg-[#FF9900]" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Amazon Seller</h3>
                <p className="text-xs text-tinta-suave">
                  🇨🇱 {mpShort} · {data?.fulfillment_channel || "FBM"} · {currency}
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                spConnected
                  ? "bg-exito-tenue text-exito"
                  : "bg-[#FF9900]/15 text-[#B45309]"
              }`}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  spConnected ? "bg-exito" : "bg-[#FF9900]"
                }`}
              />
              {spConnected ? "SP-API Conectada" : "Modo Planilla TSV"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Vende desde Chile en <b>Amazon.com (US) / MX / ES / CA</b>. Incluye <b>Planilla TSV lista</b> (Plan Individual) y conexión oficial <b>SP-API</b> (Plan Profesional) con conversión CLP → {currency}.
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">
                {data?.catalog_summary?.published ?? 0}
              </p>
              <p className="text-[11px] text-tinta-suave">Publicados</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-[#B45309] text-base">
                {data?.catalog_summary?.with_isbn ?? 0}
              </p>
              <p className="text-[11px] text-tinta-suave">Con ISBN</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta-suave text-base">
                {data?.catalog_summary?.missing ?? 0}
              </p>
              <p className="text-[11px] text-tinta-suave">Faltan</p>
            </div>
          </div>

          {(data?.catalog_summary?.manual_pending ?? 0) > 0 && (
            <p className="mt-2.5 text-[11px] font-semibold text-amber-700 bg-amber-500/10 rounded-lg px-2.5 py-1.5">
              ⚠️ {data?.catalog_summary?.manual_pending} producto(s) requieren actualización manual en Seller Central.
            </p>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            ⚙️ Configurar y Catálogo
          </button>
        </div>
      </div>

      {modalOpen && (
        <AmazonModal
          initialStatus={data ?? null}
          onClose={() => setModalOpen(false)}
          onNotify={onNotify}
        />
      )}
    </>
  );
}

type TabKey = "guia" | "catalogo" | "credenciales";

function AmazonModal({
  initialStatus,
  onClose,
  onNotify,
}: {
  initialStatus: AmazonStatus | null;
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>("guia");
  const [localMsg, setLocalMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  // Estado catálogo
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "with_isbn" | "published" | "missing">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [descargando, setDescargando] = useState(false);

  // Estado credenciales
  const [sellerId, setSellerId] = useState(initialStatus?.seller_id ?? "");
  const [marketplaceId, setMarketplaceId] = useState(initialStatus?.marketplace_id ?? "ATVPDKIKX0DER");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showRefresh, setShowRefresh] = useState(false);
  const [fulfillment, setFulfillment] = useState<"FBM" | "FBA">(
    initialStatus?.fulfillment_channel ?? "FBM"
  );
  const [fxRate, setFxRate] = useState(String(initialStatus?.usd_exchange_rate ?? 950));
  const [shipUsd, setShipUsd] = useState(String(initialStatus?.intl_shipping_usd ?? 12));
  const [condition, setCondition] = useState(initialStatus?.default_condition ?? "used_very_good");
  const [autoEdits, setAutoEdits] = useState(initialStatus?.auto_sync_edits ?? true);
  const [autoSold, setAutoSold] = useState(initialStatus?.auto_sync_sold ?? true);
  const [stats, setStats] = useState<AmazonStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-amazon-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/amazon/status")).data as AmazonStatus,
  });

  useEffect(() => {
    if (!status) return;
    setSellerId(status.seller_id ?? "");
    setMarketplaceId(status.marketplace_id);
    setFulfillment(status.fulfillment_channel);
    setFxRate(String(status.usd_exchange_rate));
    setShipUsd(String(status.intl_shipping_usd));
    setCondition(status.default_condition);
    setAutoEdits(status.auto_sync_edits);
    setAutoSold(status.auto_sync_sold);
  }, [status?.updated_at]);

  const { data: catalog, isLoading: loadingCatalog } = useQuery({
    queryKey: ["admin-amazon-catalog", filter, q],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/amazon/catalog", {
          params: { status: filter, q, limit: 100 },
        })
      ).data as {
        currency: string;
        exchange_rate: number;
        intl_shipping_usd: number;
        items: AmazonCatalogItem[];
      },
    enabled: tab === "catalogo",
  });

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-amazon-status"] });
    qc.invalidateQueries({ queryKey: ["admin-amazon-catalog"] });
    qc.invalidateQueries({ queryKey: ["admin-productos"] });
  };

  const guardarCfg = useMutation({
    mutationFn: async () =>
      (
        await api.put("/admin/integrations/amazon/config", {
          seller_id: sellerId.trim(),
          marketplace_id: marketplaceId,
          ...(clientId.trim() ? { lwa_client_id: clientId.trim() } : {}),
          ...(clientSecret.trim() ? { lwa_client_secret: clientSecret.trim() } : {}),
          ...(refreshToken.trim() ? { lwa_refresh_token: refreshToken.trim() } : {}),
          fulfillment_channel: fulfillment,
          usd_exchange_rate: Math.max(10, Number(fxRate) || 950),
          intl_shipping_usd: Math.max(0, Number(shipUsd) || 0),
          default_condition: condition,
          auto_sync_edits: autoEdits,
          auto_sync_sold: autoSold,
        })
      ).data as { ok: boolean; is_connected: boolean },
    onSuccess: (res) => {
      setClientId("");
      setClientSecret("");
      setRefreshToken("");
      refrescar();
      const msg = res.is_connected
        ? "Configuración guardada. Credenciales SP-API listas para probar."
        : "Parámetros comerciales guardados (modo Planilla TSV activo).";
      setLocalMsg({ tono: "ok", texto: msg });
      onNotify?.("ok", msg);
    },
    onError: (e) => setLocalMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const probarConexion = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/amazon/test")).data as {
        ok: boolean;
        detail?: { marketplaces?: Array<{ name?: string; country?: string }> };
        error?: string;
      },
    onSuccess: (res) => {
      refrescar();
      if (res.ok) {
        const mps = (res.detail?.marketplaces ?? [])
          .map((m) => m.name || m.country)
          .filter(Boolean)
          .join(", ");
        setLocalMsg({
          tono: "ok",
          texto: `Conexión SP-API verificada correctamente.${mps ? ` Marketplaces: ${mps}` : ""}`,
        });
      } else {
        setLocalMsg({ tono: "error", texto: res.error || "No se pudo validar SP-API." });
      }
    },
    onError: (e) =>
      setLocalMsg({ tono: "error", texto: mensajeError(e, "Error al probar SP-API.") }),
  });

  const desconectar = useMutation({
    mutationFn: async () => (await api.delete("/admin/integrations/amazon/config")).data,
    onSuccess: () => {
      refrescar();
      setLocalMsg({ tono: "ok", texto: "Credenciales SP-API eliminadas. Quedaste en modo Planilla TSV." });
    },
    onError: (e) => setLocalMsg({ tono: "error", texto: mensajeError(e, "Error al desconectar.") }),
  });

  const publicarSpApi = useMutation({
    mutationFn: async (skus: string[]) =>
      (await api.post("/admin/integrations/amazon/publish", { skus })).data as {
        published: Array<{ sku: string }>;
        failed: Array<{ sku: string; error: string }>;
      },
    onSuccess: (res) => {
      setSelected(new Set());
      refrescar();
      const msg = `SP-API: ${res.published.length} publicado(s), ${res.failed.length} con error.`;
      setLocalMsg({
        tono: res.failed.length > 0 ? "atencion" : "ok",
        texto:
          res.failed.length > 0
            ? `${msg} Primero: ${res.failed[0].sku} → ${res.failed[0].error}`
            : msg,
      });
    },
    onError: (e) => setLocalMsg({ tono: "error", texto: mensajeError(e, "Error al publicar.") }),
  });

  const marcarExportados = useMutation({
    mutationFn: async (skus: string[]) =>
      (await api.post("/admin/integrations/amazon/mark-exported", { skus })).data as {
        marked: number;
      },
    onSuccess: (res) => {
      setSelected(new Set());
      refrescar();
      setLocalMsg({
        tono: "ok",
        texto: `${res.marked} producto(s) marcados como publicados en Amazon (seguimiento omnicanal).`,
      });
    },
    onError: (e) => setLocalMsg({ tono: "error", texto: mensajeError(e, "No se pudo marcar.") }),
  });

  const syncVendidos = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/amazon/sync-sold")).data as {
        processed: number;
      },
    onSuccess: (res) => {
      refrescar();
      setLocalMsg({
        tono: "ok",
        texto: `Sincronización de vendidos lista: ${res.processed} producto(s) procesado(s).`,
      });
    },
    onError: (e) =>
      setLocalMsg({ tono: "error", texto: mensajeError(e, "No se pudieron sincronizar vendidos.") }),
  });

  const descargarTsv = async (onlyIsbn: boolean, useSelected: boolean) => {
    setDescargando(true);
    try {
      const params: Record<string, string | boolean> = {};
      if (onlyIsbn) params.only_with_isbn = true;
      if (useSelected && selected.size > 0) params.skus = Array.from(selected).join(",");
      const res = await api.get("/admin/integrations/amazon/export-csv", {
        params,
        responseType: "blob",
      });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement("a");
      a.href = url;
      const country = (status?.marketplace?.country || "us").toLowerCase();
      a.download = `alpacachino_amazon_${country}_inventory.tsv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setLocalMsg({
        tono: "ok",
        texto: "Planilla TSV descargada. Súbela en Seller Central → Catalog → Add Products via Upload.",
      });
    } catch (e) {
      setLocalMsg({ tono: "error", texto: mensajeError(e, "No se pudo descargar la planilla.") });
    } finally {
      setDescargando(false);
    }
  };

  const cargarStats = async () => {
    setStatsLoading(true);
    try {
      const res = await api.get("/admin/integrations/amazon/stats");
      setStats(res.data as AmazonStats);
    } catch (e) {
      setLocalMsg({ tono: "error", texto: mensajeError(e, "No se pudieron cargar estadísticas.") });
    } finally {
      setStatsLoading(false);
    }
  };

  const toggleSku = (sku: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      return next;
    });
  };

  const toggleTodos = () => {
    const items = catalog?.items ?? [];
    if (items.length === 0) return;
    if (selected.size === items.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(items.map((i) => i.sku)));
    }
  };

  const effStatus = status ?? initialStatus;
  const spReady = Boolean(effStatus?.is_connected);
  const currency = effStatus?.marketplace?.currency || "USD";
  const fxNum = Math.max(10, Number(fxRate) || 950);
  const shipNum = Math.max(0, Number(shipUsd) || 0);
  const ejemplo10k = ((10000 / fxNum) + shipNum).toFixed(2);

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
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#232F3E] text-[#FF9900] font-display font-black text-xl">
              a
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-tinta">
                Amazon Seller Central — {effStatus?.marketplace?.name || "Amazon.com (EE.UU.)"}
              </h3>
              <p className="text-xs text-tinta-suave">
                {spReady
                  ? "SP-API conectada · sincronización automática activa"
                  : "Modo Planilla TSV · sin costo de API ni créditos de IA"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-tinta-suave hover:text-tinta p-1.5 rounded-lg text-lg font-bold"
            aria-label="Cerrar"
          >
            ✕
          </button>
        </div>

        {/* Pestañas */}
        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel overflow-x-auto">
          {(
            [
              ["guia", "🇨🇱 Guía Chile (Requisitos)"],
              ["catalogo", "🚀 Catálogo, USD y Planilla / SP-API"],
              ["credenciales", "⚙️ Credenciales SP-API"],
            ] as Array<[TabKey, string]>
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setLocalMsg(null);
              }}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap transition-colors ${
                tab === k
                  ? "border-[#FF9900] text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Contenido */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {localMsg && <Aviso tono={localMsg.tono}>{localMsg.texto}</Aviso>}

          {tab === "guia" && (
            <div className="space-y-4 text-sm">
              <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/10 p-4">
                <p className="font-bold text-emerald-800">
                  ✅ Sí, Chile está oficialmente aceptado por Amazon Seller Central
                </p>
                <p className="text-xs text-emerald-900/80 mt-1 leading-relaxed">
                  Puedes registrarte como persona natural o empresa residente en Chile. Como aún no existe <b>Amazon.cl</b> local, se publica en <b>Amazon.com (USA)</b>, <b>Amazon.com.mx (México)</b> o <b>Amazon.es (España)</b>.
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-humo p-3.5 space-y-1.5 bg-superficie">
                  <p className="font-bold text-tinta">🏦 Cobros en USD desde Chile</p>
                  <p className="text-tinta-suave leading-relaxed">
                    Amazon no deposita directo en cuentas bancarias chilenas en CLP. Necesitas una cuenta virtual en USD con <b>Payoneer</b>, <b>Wise</b> o <b>Hyperwallet</b> y luego transfieres a tu banco en Chile.
                  </p>
                </div>
                <div className="rounded-xl border border-humo p-3.5 space-y-1.5 bg-superficie">
                  <p className="font-bold text-tinta">🪪 Verificación (KYC) e impuestos</p>
                  <p className="text-tinta-suave leading-relaxed">
                    Cédula o pasaporte vigente, boleta de servicio o estado de cuenta (&lt;180 días con tu misma dirección), tarjeta de crédito internacional (no prepago) y formulario digital <b>W-8BEN</b> (tratado Chile–EE.UU.).
                  </p>
                </div>
                <div className="rounded-xl border border-humo p-3.5 space-y-1.5 bg-superficie">
                  <p className="font-bold text-tinta">💳 Plan Individual vs Profesional</p>
                  <p className="text-tinta-suave leading-relaxed">
                    <b>Individual (US$0.99/venta):</b> no incluye SP-API, pero puedes usar la <b>Planilla TSV</b> de esta integración. <br />
                    <b>Profesional (US$39.99/mes):</b> desbloquea <b>SP-API</b> para publicar, editar precios y bajar stock a 0 automáticamente.
                  </p>
                </div>
                <div className="rounded-xl border border-humo p-3.5 space-y-1.5 bg-superficie">
                  <p className="font-bold text-tinta">📚 Mangas, cómics y envíos</p>
                  <p className="text-tinta-suave leading-relaxed">
                    Exige <b>ISBN / UPC</b> (o solicitar <i>GTIN Exemption</i> para cómics antiguos). Algunas editoriales bloquean condición <i>Nuevo</i>; partir en <b>Usado - Muy bueno</b> es más simple. <b>FBM</b> envía desde Chile (CorreosChile/DHL/FedEx); <b>FBA</b> requiere enviar lotes a bodegas EE.UU.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <a
                  href="https://sell.amazon.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
                >
                  🌐 Ir a sell.amazon.com ↗
                </a>
                <button
                  type="button"
                  onClick={() => setTab("catalogo")}
                  className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
                >
                  Ver catálogo y planilla TSV →
                </button>
              </div>
            </div>
          )}

          {tab === "catalogo" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#FF9900]/35 bg-[#FF9900]/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <p className="font-bold text-tinta">
                    Conversión automática: (Precio CLP ÷ {fxNum}) + {shipNum.toFixed(2)} {currency} envío
                  </p>
                  <p className="text-tinta-suave">
                    Ejemplo: un tomo de <b>$10.000 CLP</b> se publicará en <b>{ejemplo10k} {currency}</b>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab("credenciales")}
                  className="text-xs font-bold text-[#B45309] underline"
                >
                  Ajustar tipo de cambio
                </button>
              </div>

              {/* Acciones masivas */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={descargando}
                  onClick={() => void descargarTsv(filter === "with_isbn", selected.size > 0)}
                  className="btn btn-secundario !py-2 !px-3 text-xs font-bold"
                >
                  {descargando
                    ? "Generando…"
                    : selected.size > 0
                    ? `📥 Descargar TSV (${selected.size} sel.)`
                    : filter === "with_isbn"
                    ? "📥 Descargar TSV (solo con ISBN)"
                    : "📥 Descargar planilla Amazon (TSV)"}
                </button>

                <button
                  type="button"
                  disabled={selected.size === 0 || marcarExportados.isPending}
                  onClick={() => marcarExportados.mutate(Array.from(selected))}
                  className="btn btn-secundario !py-2 !px-3 text-xs font-semibold disabled:opacity-50"
                >
                  ✅ Marcar sel. como subidos
                </button>

                <button
                  type="button"
                  disabled={!spReady || selected.size === 0 || publicarSpApi.isPending}
                  title={
                    spReady
                      ? "Publica hasta 25 productos seleccionados vía SP-API"
                      : "Requiere Plan Profesional y credenciales SP-API guardadas"
                  }
                  onClick={() => publicarSpApi.mutate(Array.from(selected).slice(0, 25))}
                  className="btn btn-primario !py-2 !px-3 text-xs font-bold disabled:opacity-50"
                >
                  {publicarSpApi.isPending
                    ? "Publicando…"
                    : `☁️ Publicar vía SP-API (${Math.min(selected.size, 25)})`}
                </button>

                <button
                  type="button"
                  disabled={syncVendidos.isPending}
                  onClick={() => syncVendidos.mutate()}
                  className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
                >
                  🔄 Sincronizar vendidos (stock 0)
                </button>
              </div>

              {/* Filtros */}
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  className="campo !py-1.5 text-xs flex-1 min-w-48"
                  placeholder="Buscar por título, SKU o ISBN…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
                {(
                  [
                    ["all", "Todos"],
                    ["with_isbn", "Con ISBN"],
                    ["published", "Publicados"],
                    ["missing", "Faltan"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setFilter(k);
                      setSelected(new Set());
                    }}
                    className={`rounded-full px-3 py-1.5 text-xs font-bold border transition-colors ${
                      filter === k
                        ? "bg-[#232F3E] text-[#FF9900] border-[#232F3E]"
                        : "bg-superficie text-tinta-suave border-humo hover:border-tinta/40"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {loadingCatalog ? (
                <p className="text-center py-8 text-sm text-tinta-suave">Cargando catálogo…</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-humo">
                  <table className="min-w-full text-xs">
                    <thead className="bg-papel text-tinta-suave">
                      <tr>
                        <th className="p-2.5 text-left w-8">
                          <input
                            type="checkbox"
                            checked={
                              (catalog?.items.length ?? 0) > 0 &&
                              selected.size === (catalog?.items.length ?? 0)
                            }
                            onChange={toggleTodos}
                          />
                        </th>
                        <th className="p-2.5 text-left">Producto</th>
                        <th className="p-2.5 text-left">ISBN</th>
                        <th className="p-2.5 text-right">CLP</th>
                        <th className="p-2.5 text-right">Amazon ({currency})</th>
                        <th className="p-2.5 text-center">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-humo">
                      {(catalog?.items ?? []).map((it) => (
                        <tr key={it.sku} className="hover:bg-nube/40">
                          <td className="p-2.5">
                            <input
                              type="checkbox"
                              checked={selected.has(it.sku)}
                              onChange={() => toggleSku(it.sku)}
                            />
                          </td>
                          <td className="p-2.5">
                            <div className="flex items-center gap-2">
                              {it.cover_url && (
                                <img
                                  src={it.cover_url}
                                  alt=""
                                  className="h-9 w-7 rounded object-cover border border-humo shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <p className="font-semibold text-tinta truncate max-w-60">
                                  {it.title}
                                </p>
                                <p className="text-[11px] text-tinta-suave">
                                  {it.sku} · stock {it.stock}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="p-2.5 font-mono text-[11px]">
                            {it.isbn_clean ? (
                              <span className="text-emerald-700 font-semibold">{it.isbn_clean}</span>
                            ) : (
                              <span className="text-tinta-suave">Sin ISBN</span>
                            )}
                          </td>
                          <td className="p-2.5 text-right font-medium">{clp(it.price_clp)}</td>
                          <td className="p-2.5 text-right font-bold text-[#B45309]">
                            {it.price_amazon.toFixed(2)} {currency}
                          </td>
                          <td className="p-2.5 text-center">
                            {it.amz_status === "published" ? (
                              <a
                                href={it.amz_url || effStatus?.marketplace?.seller_central || "#"}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex rounded-full bg-emerald-500/15 text-emerald-700 px-2 py-0.5 font-bold"
                              >
                                Publicado ↗
                              </a>
                            ) : it.amz_status === "sold_manual" || it.amz_status === "delete_manual" ? (
                              <span
                                title={it.amz_note || ""}
                                className="inline-flex rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 font-bold"
                              >
                                ⚠️ Manual
                              </span>
                            ) : it.amz_status === "error" ? (
                              <span
                                title={it.amz_note || ""}
                                className="inline-flex rounded-full bg-alerta-tenue text-alerta px-2 py-0.5 font-bold"
                              >
                                Error
                              </span>
                            ) : (
                              <span className="inline-flex rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5">
                                Falta
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {(catalog?.items ?? []).length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-6 text-center text-tinta-suave">
                            No hay productos con ese filtro.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === "credenciales" && (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="etiqueta-campo" htmlFor="amz-mp">Marketplace destino</label>
                  <select
                    id="amz-mp"
                    className="campo"
                    value={marketplaceId}
                    onChange={(e) => setMarketplaceId(e.target.value)}
                  >
                    {(effStatus?.marketplaces ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} — {m.currency}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="etiqueta-campo" htmlFor="amz-ff">Modalidad logística</label>
                  <select
                    id="amz-ff"
                    className="campo"
                    value={fulfillment}
                    onChange={(e) => setFulfillment(e.target.value as "FBM" | "FBA")}
                  >
                    <option value="FBM">FBM — Envío desde Chile</option>
                    <option value="FBA">FBA — Bodega Amazon</option>
                  </select>
                </div>

                <div>
                  <label className="etiqueta-campo" htmlFor="amz-fx">
                    Tipo de cambio (CLP por 1 {currency})
                  </label>
                  <input
                    id="amz-fx"
                    type="number"
                    min="10"
                    step="1"
                    className="campo"
                    value={fxRate}
                    onChange={(e) => setFxRate(e.target.value)}
                  />
                </div>

                <div>
                  <label className="etiqueta-campo" htmlFor="amz-ship">
                    Margen envío internacional ({currency})
                  </label>
                  <input
                    id="amz-ship"
                    type="number"
                    min="0"
                    step="0.5"
                    className="campo"
                    value={shipUsd}
                    onChange={(e) => setShipUsd(e.target.value)}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="etiqueta-campo" htmlFor="amz-cond">Condición por defecto</label>
                  <select
                    id="amz-cond"
                    className="campo"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                  >
                    {CONDITIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <hr className="border-humo" />

              <div className="space-y-3">
                <p className="text-xs font-bold uppercase tracking-wide text-tinta-suave">
                  Credenciales SP-API (opcional — requiere Plan Profesional US$39.99/mes)
                </p>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="etiqueta-campo" htmlFor="amz-sid">Seller ID (Merchant Token)</label>
                    <input
                      id="amz-sid"
                      className="campo"
                      placeholder="A1B2C3D4E5F6G7"
                      value={sellerId}
                      onChange={(e) => setSellerId(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="amz-cid">LWA Client ID</label>
                    <input
                      id="amz-cid"
                      className="campo"
                      placeholder={
                        effStatus?.lwa_client_id_masked
                          ? `Actual: ${effStatus.lwa_client_id_masked} (vacío = mantener)`
                          : "amzn1.application-oa2-client...."
                      }
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="amz-csec">LWA Client Secret</label>
                    <div className="relative">
                      <input
                        id="amz-csec"
                        type={showSecret ? "text" : "password"}
                        className="campo pr-12"
                        placeholder={
                          effStatus?.lwa_client_secret_masked
                            ? `Actual: ${effStatus.lwa_client_secret_masked} (vacío = mantener)`
                            : "amzn1.oa2-cs.v1...."
                        }
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-tinta-suave"
                      >
                        {showSecret ? "🙈" : "👁️"}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="amz-rtok">LWA Refresh Token</label>
                    <div className="relative">
                      <input
                        id="amz-rtok"
                        type={showRefresh ? "text" : "password"}
                        className="campo pr-12"
                        placeholder={
                          effStatus?.lwa_refresh_token_masked
                            ? `Actual: ${effStatus.lwa_refresh_token_masked} (vacío = mantener)`
                            : "Atzr|IwEBIA..."
                        }
                        value={refreshToken}
                        onChange={(e) => setRefreshToken(e.target.value)}
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRefresh((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-tinta-suave"
                      >
                        {showRefresh ? "🙈" : "👁️"}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 pt-1 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoEdits}
                      onChange={(e) => setAutoEdits(e.target.checked)}
                    />
                    <span>Sincronizar ediciones de precio/stock automáticamente</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSold}
                      onChange={(e) => setAutoSold(e.target.checked)}
                    />
                    <span>Bajar stock a 0 al vender en la tienda web</span>
                  </label>
                </div>
              </div>

              {stats && (
                <div className="rounded-xl border border-humo bg-nube/50 p-3.5 text-xs space-y-1">
                  <p className="font-bold text-tinta">📊 Estadísticas Amazon ({stats.marketplace.short})</p>
                  <p>
                    Publicados: <b>{stats.local.published}</b> · Vendidos sincronizados:{" "}
                    <b>{stats.local.sold_synced}</b> · Pendientes manuales:{" "}
                    <b>{stats.local.manual_pending}</b>
                  </p>
                  {stats.orders_30d ? (
                    <p>
                      Órdenes últimos 30 días: <b>{stats.orders_30d.count}</b> (
                      <b>
                        {stats.orders_30d.total_amount.toFixed(2)} {stats.orders_30d.currency}
                      </b>
                      )
                    </p>
                  ) : (
                    <p className="text-tinta-suave">{stats.orders_note}</p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-humo">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!spReady || probarConexion.isPending}
                    onClick={() => probarConexion.mutate()}
                    className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {probarConexion.isPending ? "Probando…" : "🔌 Probar conexión SP-API"}
                  </button>
                  <button
                    type="button"
                    disabled={statsLoading}
                    onClick={() => void cargarStats()}
                    className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
                  >
                    {statsLoading ? "Cargando…" : "📊 Ver estadísticas"}
                  </button>
                  {spReady && (
                    <button
                      type="button"
                      disabled={desconectar.isPending}
                      onClick={() => desconectar.mutate()}
                      className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
                    >
                      Desconectar SP-API
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={guardarCfg.isPending}
                  onClick={() => guardarCfg.mutate()}
                  className="btn btn-primario !py-2 !px-5 text-xs font-bold"
                >
                  {guardarCfg.isPending ? "Guardando…" : "Guardar"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
