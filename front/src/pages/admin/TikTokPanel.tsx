import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface TikTokStatus {
  account_handle: string;
  client_key_masked: string | null;
  client_secret_masked: string | null;
  has_client_creds: boolean;
  oauth_connected: boolean;
  display_name: string | null;
  stats: {
    follower_count: number;
    likes_count: number;
    video_count: number;
  };
  default_hashtags: string;
  default_privacy: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "SELF_ONLY";
  post_mode: "photo" | "video";
  auto_sync_sold: boolean;
  redirect_uri: string;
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

interface TikTokCatalogItem {
  sku: string;
  title: string;
  price: number;
  publisher: string | null;
  cover_url: string | null;
  tt_status: "published" | "queued" | "missing" | string;
  tt_url: string | null;
}

function TikTokIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.76a8.18 8.18 0 0 0 4.76 1.52V6.84a4.84 4.84 0 0 1-1-.15z" />
    </svg>
  );
}

export function TikTokIntegrationCard({
  onGoToMonitoreo,
  onNotify,
}: {
  onGoToMonitoreo?: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-tiktok-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/tiktok/status")).data as TikTokStatus,
    refetchInterval: 12000,
  });

  const botAlive = Boolean(data?.bot_telemetry?.alive);
  const ready = Boolean(data?.oauth_connected || data?.pc_online);

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-black text-white shadow-xs">
                <TikTokIcon className="h-6 w-6" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">TikTok</h3>
                <p className="text-xs text-tinta-suave">
                  {data?.account_handle || "@alpacachino_store"} ·{" "}
                  {data?.pc_online ? "🟢 Puente PC" : "⚪ PC Offline"}
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                ready ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  ready ? "bg-exito" : "bg-tinta-suave/60"
                }`}
              />
              {botAlive ? "Publicando" : data?.oauth_connected ? "OAuth OK" : data?.pc_online ? "Bot listo" : "Pendiente"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Carga masiva en <b>TikTok Studio</b> con láminas verticales <b>9:16 automáticas</b> (precio CLP + branding) y conexión opcional a TikTok Developer API OAuth 2.0.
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
              <p className="font-bold text-morado-texto text-base">{data?.catalog_summary.missing ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Faltan</p>
            </div>
          </div>

          {data?.oauth_connected && (
            <p className="mt-3 text-xs text-tinta-suave">
              Seguidores: <b className="text-tinta">{data.stats.follower_count}</b> · Likes:{" "}
              <b className="text-tinta">{data.stats.likes_count}</b> · Videos:{" "}
              <b className="text-tinta">{data.stats.video_count}</b>
            </p>
          )}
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
        <TikTokConfigModal
          status={data}
          onClose={() => setModalOpen(false)}
          onNotify={onNotify}
        />
      )}
    </>
  );
}

function TikTokConfigModal({
  status,
  onClose,
  onNotify,
}: {
  status?: TikTokStatus;
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"bulk" | "config">("bulk");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  // Carga masiva
  const [catStatus, setCatStatus] = useState<"missing" | "queued" | "published" | "all">("missing");
  const [q, setQ] = useState("");
  const [selectedSkus, setSelectedSkus] = useState<string[]>([]);
  const [batchLimit, setBatchLimit] = useState(25);

  // Config / OAuth
  const [handle, setHandle] = useState(status?.account_handle ?? "@alpacachino_store");
  const [hashtags, setHashtags] = useState(
    status?.default_hashtags ?? "#manga #mangachile #comics #otaku #coleccionismo #alpacachinostore #chile",
  );
  const [privacy, setPrivacy] = useState<"PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "SELF_ONLY">(
    status?.default_privacy ?? "PUBLIC_TO_EVERYONE",
  );
  const [postMode, setPostMode] = useState<"photo" | "video">(status?.post_mode ?? "photo");
  const [autoSyncSold, setAutoSyncSold] = useState(status?.auto_sync_sold ?? true);
  const [clientKey, setClientKey] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const { data: catalogData, isLoading: loadingCat } = useQuery({
    queryKey: ["admin-tiktok-catalog", catStatus, q],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/tiktok/catalog", {
          params: { status: catStatus, limit: 80, ...(q.trim() ? { q: q.trim() } : {}) },
        })
      ).data as { items: TikTokCatalogItem[] },
    enabled: tab === "bulk",
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin-tiktok-status"] });
    qc.invalidateQueries({ queryKey: ["admin-tiktok-catalog"] });
  };

  const enqueueSelected = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/tiktok/enqueue", { skus: selectedSkus, auto_start: false })).data as {
        queued: number;
      },
    onSuccess: (res) => {
      setSelectedSkus([]);
      refresh();
      setAviso({ tono: "ok", texto: `✅ ${res.queued} producto(s) encolados para TikTok. Pulsa «Iniciar Bot» cuando quieras subirlos.` });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo encolar.") }),
  });

  const enqueueMissing = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/tiktok/enqueue-missing", { limit: batchLimit, auto_start: false })).data as {
        queued: number;
        message?: string;
      },
    onSuccess: (res) => {
      refresh();
      setAviso({
        tono: "ok",
        texto: res.queued > 0
          ? `✅ ${res.queued} producto(s) faltantes encolados para TikTok.`
          : (res.message || "No hay productos faltantes."),
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo encolar faltantes.") }),
  });

  const sendBotCmd = useMutation({
    mutationFn: async (type: string) =>
      (await api.post("/admin/integrations/tiktok/command", { type, payload: {} })).data,
    onSuccess: (_, type) => {
      refresh();
      setAviso({ tono: "ok", texto: `Comando ${type} enviado al puente del PC.` });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo enviar el comando.") }),
  });

  const saveConfig = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/tiktok/config", {
        account_handle: handle,
        default_hashtags: hashtags,
        default_privacy: privacy,
        post_mode: postMode,
        auto_sync_sold: autoSyncSold,
        ...(clientKey.trim() ? { client_key: clientKey.trim() } : {}),
        ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
      }),
    onSuccess: () => {
      setClientKey("");
      setClientSecret("");
      refresh();
      setAviso({ tono: "ok", texto: "Configuración de TikTok guardada." });
      onNotify?.("ok", "Configuración de TikTok guardada.");
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const testConn = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/tiktok/test")).data as { ok: boolean; message?: string; error?: string },
    onSuccess: (res) => {
      refresh();
      setAviso({
        tono: res.ok ? "ok" : "atencion",
        texto: res.message || res.error || (res.ok ? "Conexión TikTok OK." : "Sin conexión."),
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "Error probando conexión.") }),
  });

  const startOAuth = async () => {
    try {
      const res = await api.get("/admin/integrations/tiktok/oauth-start");
      const url = (res.data as { auth_url?: string }).auth_url;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setAviso({ tono: "error", texto: mensajeError(e, "Guarda primero Client Key y Client Secret.") });
    }
  };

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
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-black text-white">
              <TikTokIcon className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-xl font-extrabold text-tinta">
                TikTok · Carga Masiva y Configuración
              </h3>
              <p className="text-xs text-tinta-suave">
                {status?.account_handle || "@alpacachino_store"} ·{" "}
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
              tab === "bulk" ? "bg-black text-white" : "bg-nube text-tinta-suave"
            }`}
          >
            🚀 Carga Masiva y Catálogo
          </button>
          <button
            type="button"
            onClick={() => setTab("config")}
            className={`rounded-xl px-4 py-2 text-xs font-bold ${
              tab === "config" ? "bg-black text-white" : "bg-nube text-tinta-suave"
            }`}
          >
            ⚙️ Cuenta y API OAuth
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
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                  onClick={() => sendBotCmd.mutate("TT_START")}
                >
                  ▶️ Iniciar Bot
                </button>
                <button
                  type="button"
                  className="btn btn-secundario !py-1.5 !px-3 text-xs"
                  onClick={() => sendBotCmd.mutate("TT_PAUSE")}
                >
                  ⏸️ Pausar
                </button>
                <button
                  type="button"
                  className="btn btn-peligro !py-1.5 !px-3 text-xs"
                  onClick={() => sendBotCmd.mutate("TT_STOP")}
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
                <option value="missing">Faltan en TikTok</option>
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
                  🎵 Encolar ({selectedSkus.length})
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
                          disabled={it.tt_status === "published"}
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
                          it.tt_status === "published"
                            ? "bg-exito-tenue text-exito"
                            : it.tt_status === "queued"
                              ? "bg-amber-500/15 text-amber-700"
                              : "bg-nube-hondo text-tinta-suave"
                        }`}
                      >
                        {it.tt_status === "published" ? "Publicado" : it.tt_status === "queued" ? "En cola" : "Pendiente"}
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
                <label className="etiqueta-campo">Usuario / Handle de TikTok</label>
                <input className="campo !text-sm" value={handle} onChange={(e) => setHandle(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Formato por defecto</label>
                <select className="campo !text-sm" value={postMode} onChange={(e) => setPostMode(e.target.value as "photo" | "video")}>
                  <option value="photo">Carrusel de Fotos 9:16 (Recomendado)</option>
                  <option value="video">Video vertical 9:16</option>
                </select>
              </div>
              <div>
                <label className="etiqueta-campo">Privacidad por defecto</label>
                <select className="campo !text-sm" value={privacy} onChange={(e) => setPrivacy(e.target.value as typeof privacy)}>
                  <option value="PUBLIC_TO_EVERYONE">Público (todos)</option>
                  <option value="SELF_ONLY">Solo yo (modo pruebas)</option>
                  <option value="MUTUAL_FOLLOW_FRIENDS">Solo amigos mutuos</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs pt-6 cursor-pointer">
                <input type="checkbox" checked={autoSyncSold} onChange={(e) => setAutoSyncSold(e.target.checked)} />
                <span>Sincronizar productos vendidos automáticamente</span>
              </label>
            </div>

            <div>
              <label className="etiqueta-campo">Hashtags por defecto</label>
              <textarea rows={2} className="campo !text-xs" value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
            </div>

            <div className="rounded-xl border border-humo bg-nube/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase text-tinta-suave">TikTok Developer API OAuth 2.0 (Opcional)</p>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(status?.redirect_uri ?? "");
                    setAviso({ tono: "ok", texto: "Redirect URI copiado." });
                  }}
                  className="text-[11px] font-bold text-morado-texto underline"
                >
                  📋 Copiar Redirect URI
                </button>
              </div>
              <input
                readOnly
                className="campo !py-1.5 !text-[11px] font-mono"
                value={status?.redirect_uri ?? ""}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  className="campo !text-xs font-mono"
                  placeholder={status?.client_key_masked ? `Actual: ${status.client_key_masked}` : "Client Key"}
                  value={clientKey}
                  onChange={(e) => setClientKey(e.target.value)}
                />
                <input
                  type="password"
                  className="campo !text-xs font-mono"
                  placeholder={status?.client_secret_masked ? `Actual: ${status.client_secret_masked}` : "Client Secret"}
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void startOAuth()} className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold">
                  🔗 Conectar con TikTok OAuth
                </button>
                <button type="button" onClick={() => testConn.mutate()} className="btn btn-secundario !py-1.5 !px-3 text-xs">
                  🔌 Probar conexión
                </button>
              </div>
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
