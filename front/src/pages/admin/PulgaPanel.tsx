import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface PulgaStatus {
  account_email: string | null;
  username: string;
  default_category: string;
  default_condition: string;
  default_shipping_size: string;
  auto_sync_edits: boolean;
  auto_sync_sold: boolean;
  pc_online: boolean;
  catalog_summary: {
    total_active: number;
    published: number;
    queued: number;
    missing: number;
    published_amount: number;
  };
  bot_telemetry?: {
    alive?: boolean;
    live?: { state?: string };
  };
}

interface PulgaCatalogItem {
  sku: string;
  title: string;
  price: number;
  publisher: string | null;
  cover_url: string | null;
  pg_status: string;
  pg_url: string | null;
}

export function PulgaIntegrationCard({
  onGoToMonitoreo,
  onNotify,
}: {
  onGoToMonitoreo?: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-pulga-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/pulga/status")).data as PulgaStatus,
    refetchInterval: 12000,
  });

  const botAlive = Boolean(data?.bot_telemetry?.alive);
  const pcOnline = Boolean(data?.pc_online);

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#00A884] text-white shadow-xs font-display font-black text-xl">
                P
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Pulga.cl</h3>
                <p className="text-xs text-tinta-suave">
                  @{data?.username || "alpacachino_store"} ·{" "}
                  {pcOnline ? "🟢 Puente PC" : "⚪ PC Offline"}
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                pcOnline ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  pcOnline ? "bg-exito" : "bg-tinta-suave/60"
                }`}
              />
              {botAlive ? "Publicando" : pcOnline ? "Bot listo" : "Pendiente"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Carga masiva y sincronización total con <b>Pulga.cl</b>: al editar o marcar vendido un producto en la web o celular, se actualiza o retira también en Pulga.cl.
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">{data?.catalog_summary.published ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Publicados</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-amber-600 text-base">{data?.catalog_summary.queued ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">En cola</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-[#00A884] text-base">{data?.catalog_summary.missing ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Faltan</p>
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap justify-end gap-2">
          {onGoToMonitoreo && (
            <button
              type="button"
              onClick={onGoToMonitoreo}
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
            >
              📊 Monitoreo
            </button>
          )}
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            Configurar y Carga Masiva
          </button>
        </div>
      </div>

      {modalOpen && (
        <PulgaConfigModal
          status={data}
          onClose={() => setModalOpen(false)}
          onNotify={onNotify}
        />
      )}
    </>
  );
}

function PulgaConfigModal({
  status,
  onClose,
  onNotify,
}: {
  status?: PulgaStatus;
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"bulk" | "config">("bulk");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const [catStatus, setCatStatus] = useState<"missing" | "queued" | "published" | "all">("missing");
  const [q, setQ] = useState("");
  const [selectedSkus, setSelectedSkus] = useState<string[]>([]);
  const [batchLimit, setBatchLimit] = useState(25);

  const [accountEmail, setAccountEmail] = useState(status?.account_email ?? "");
  const [username, setUsername] = useState(status?.username ?? "alpacachino_store");
  const [defaultCategory, setDefaultCategory] = useState(status?.default_category ?? "Libros, Revistas y Cómics");
  const [defaultCondition, setDefaultCondition] = useState(status?.default_condition ?? "Buen estado");
  const [defaultShippingSize, setDefaultShippingSize] = useState(status?.default_shipping_size ?? "Pequeño");
  const [autoSyncEdits, setAutoSyncEdits] = useState(status?.auto_sync_edits ?? true);
  const [autoSyncSold, setAutoSyncSold] = useState(status?.auto_sync_sold ?? true);

  const { data: catalogData, isLoading: loadingCat } = useQuery({
    queryKey: ["admin-pulga-catalog", catStatus, q],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/pulga/catalog", {
          params: { status: catStatus, limit: 80, ...(q.trim() ? { q: q.trim() } : {}) },
        })
      ).data as { items: PulgaCatalogItem[] },
    enabled: tab === "bulk",
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin-pulga-status"] });
    qc.invalidateQueries({ queryKey: ["admin-pulga-catalog"] });
  };

  const enqueueSelected = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/pulga/enqueue", { skus: selectedSkus, auto_start: false })).data as {
        queued: number;
      },
    onSuccess: (res) => {
      setSelectedSkus([]);
      refresh();
      setAviso({ tono: "ok", texto: `✅ ${res.queued} producto(s) encolados para Pulga.cl.` });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo encolar.") }),
  });

  const enqueueMissing = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/pulga/enqueue-missing", { limit: batchLimit, auto_start: false })).data as {
        queued: number;
        message?: string;
      },
    onSuccess: (res) => {
      refresh();
      setAviso({
        tono: "ok",
        texto: res.queued > 0
          ? `✅ ${res.queued} producto(s) faltantes encolados para Pulga.cl.`
          : (res.message || "No hay productos faltantes."),
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo encolar faltantes.") }),
  });

  const scanMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/pulga/scan")).data,
    onSuccess: () => {
      refresh();
      setAviso({ tono: "ok", texto: "Escaneo de publicaciones existentes iniciado en el puente del PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo iniciar el escaneo.") }),
  });

  const sendBotCmd = useMutation({
    mutationFn: async (type: string) =>
      (await api.post("/admin/integrations/pulga/command", { type, payload: {} })).data,
    onSuccess: (_, type) => {
      refresh();
      setAviso({ tono: "ok", texto: `Comando ${type} enviado al puente del PC.` });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo enviar el comando.") }),
  });

  const saveConfig = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/pulga/config", {
        account_email: accountEmail,
        username,
        default_category: defaultCategory,
        default_condition: defaultCondition,
        default_shipping_size: defaultShippingSize,
        auto_sync_edits: autoSyncEdits,
        auto_sync_sold: autoSyncSold,
      }),
    onSuccess: () => {
      refresh();
      setAviso({ tono: "ok", texto: "Configuración de Pulga.cl guardada." });
      onNotify?.("ok", "Configuración de Pulga.cl guardada.");
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const items = catalogData?.items ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="panel w-full max-w-4xl max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#00A884] text-white font-display font-black text-xl">
              P
            </div>
            <div>
              <h3 className="font-display text-xl font-extrabold text-tinta">
                Pulga.cl · Carga Masiva y Sincronización
              </h3>
              <p className="text-xs text-tinta-suave">
                @{status?.username || "alpacachino_store"} ·{" "}
                {status?.pc_online ? "🟢 Puente PC online" : "⚪ Puente PC apagado"}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-tinta-suave hover:text-tinta p-1 text-lg font-bold">
            ✕
          </button>
        </div>

        <div className="flex gap-2 border-b border-humo pb-2">
          <button
            type="button"
            onClick={() => setTab("bulk")}
            className={`rounded-xl px-4 py-2 text-xs font-bold ${
              tab === "bulk" ? "bg-[#00A884] text-white" : "bg-nube text-tinta-suave"
            }`}
          >
            🚀 Carga Masiva y Sincronización
          </button>
          <button
            type="button"
            onClick={() => setTab("config")}
            className={`rounded-xl px-4 py-2 text-xs font-bold ${
              tab === "config" ? "bg-[#00A884] text-white" : "bg-nube text-tinta-suave"
            }`}
          >
            ⚙️ Configuración Pulga.cl
          </button>
        </div>

        {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

        {tab === "bulk" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-humo bg-nube/50 p-3.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span>Encolar faltantes:</span>
                <select
                  className="campo !py-1 !text-xs w-28"
                  value={batchLimit}
                  onChange={(e) => setBatchLimit(Number(e.target.value))}
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={200}>Todos (200)</option>
                </select>
                <button
                  type="button"
                  disabled={enqueueMissing.isPending}
                  onClick={() => enqueueMissing.mutate()}
                  className="btn btn-primario !py-1.5 !px-3 text-xs font-bold"
                >
                  🚀 Encolar faltantes
                </button>
                <button
                  type="button"
                  disabled={scanMut.isPending}
                  onClick={() => scanMut.mutate()}
                  className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                >
                  🔍 Vincular existentes
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                  onClick={() => sendBotCmd.mutate("PG_START")}
                >
                  ▶️ Iniciar Bot
                </button>
                <button
                  type="button"
                  className="btn btn-secundario !py-1.5 !px-3 text-xs"
                  onClick={() => sendBotCmd.mutate("PG_PAUSE")}
                >
                  ⏸️ Pausar
                </button>
                <button
                  type="button"
                  className="btn btn-peligro !py-1.5 !px-3 text-xs"
                  onClick={() => sendBotCmd.mutate("PG_STOP")}
                >
                  ⏹️ Detener
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className="campo !py-1.5 !text-xs flex-1 min-w-[200px]"
                placeholder="Buscar SKU, título o editorial…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <select
                className="campo !py-1.5 !text-xs w-40"
                value={catStatus}
                onChange={(e) => setCatStatus(e.target.value as typeof catStatus)}
              >
                <option value="missing">Faltan en Pulga</option>
                <option value="queued">En cola</option>
                <option value="published">Publicados</option>
                <option value="all">Todos</option>
              </select>
              {selectedSkus.length > 0 && (
                <button
                  type="button"
                  disabled={enqueueSelected.isPending}
                  onClick={() => enqueueSelected.mutate()}
                  className="btn btn-primario !py-1.5 !px-3 text-xs font-bold"
                >
                  🟢 Encolar ({selectedSkus.length})
                </button>
              )}
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-humo rounded-xl border border-humo">
              {loadingCat ? (
                <p className="p-6 text-center text-xs text-tinta-suave">Cargando catálogo…</p>
              ) : items.length === 0 ? (
                <p className="p-6 text-center text-xs text-tinta-suave">Sin resultados para este filtro.</p>
              ) : (
                items.map((it) => {
                  const checked = selectedSkus.includes(it.sku);
                  return (
                    <label
                      key={it.sku}
                      className="p-2.5 flex items-center justify-between gap-3 text-xs hover:bg-nube/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={it.pg_status === "published"}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedSkus((p) => [...p, it.sku]);
                            else setSelectedSkus((p) => p.filter((s) => s !== it.sku));
                          }}
                        />
                        {it.cover_url && (
                          <img src={it.cover_url} alt="" className="h-11 w-8 rounded object-cover shrink-0 border border-humo" />
                        )}
                        <div className="min-w-0">
                          <p className="font-semibold text-tinta truncate">{it.title}</p>
                          <p className="text-[11px] text-tinta-suave">
                            {it.sku} · {clp(it.price)}{it.publisher ? ` · ${it.publisher}` : ""}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          it.pg_status === "published"
                            ? "bg-exito-tenue text-exito"
                            : it.pg_status === "queued" || it.pg_status === "edit_queued"
                              ? "bg-amber-500/15 text-amber-700"
                              : "bg-nube-hondo text-tinta-suave"
                        }`}
                      >
                        {it.pg_status === "published"
                          ? "Publicado"
                          : it.pg_status === "queued" || it.pg_status === "edit_queued"
                            ? "En cola"
                            : "Pendiente"}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveConfig.mutate();
            }}
            className="space-y-4"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="etiqueta-campo">Correo de tu cuenta Pulga.cl</label>
                <input type="email" className="campo !text-sm" value={accountEmail} onChange={(e) => setAccountEmail(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Usuario / tienda en Pulga.cl</label>
                <input className="campo !text-sm" value={username} onChange={(e) => setUsername(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Categoría por defecto</label>
                <input className="campo !text-sm" value={defaultCategory} onChange={(e) => setDefaultCategory(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Condición por defecto</label>
                <select className="campo !text-sm" value={defaultCondition} onChange={(e) => setDefaultCondition(e.target.value)}>
                  <option value="Buen estado">Buen estado</option>
                  <option value="Muy buen estado">Muy buen estado</option>
                  <option value="Como nuevo">Como nuevo</option>
                  <option value="Nuevo">Nuevo</option>
                </select>
              </div>
              <div>
                <label className="etiqueta-campo">Tamaño de envío</label>
                <select className="campo !text-sm" value={defaultShippingSize} onChange={(e) => setDefaultShippingSize(e.target.value)}>
                  <option value="Pequeño">Pequeño</option>
                  <option value="Mediano">Mediano</option>
                  <option value="Grande">Grande</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-humo bg-nube/40 p-3.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={autoSyncEdits} onChange={(e) => setAutoSyncEdits(e.target.checked)} />
                <span>Sincronizar automáticamente ediciones (título, precio, descripción y fotos)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={autoSyncSold} onChange={(e) => setAutoSyncSold(e.target.checked)} />
                <span>Eliminar / marcar vendido automáticamente en Pulga.cl cuando se venda en la tienda</span>
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-secundario" onClick={onClose}>
                Cerrar
              </button>
              <button type="submit" disabled={saveConfig.isPending} className="btn btn-primario">
                {saveConfig.isPending ? "Guardando…" : "Guardar configuración"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
