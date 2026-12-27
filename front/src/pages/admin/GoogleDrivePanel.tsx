import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { mensajeError } from "./comun";

interface DriveStatusResponse {
  drive_folder_url: string;
  cloud_configured: boolean;
  config: {
    folder_id: string;
    mode: "apps_script" | "oauth2" | "pc_bridge";
    webhook_url: string;
    webhook_secret: string;
    oauth_client_id: string;
    oauth_client_secret_masked: string | null;
    oauth_refresh_token_masked: string | null;
    realtime_enabled: boolean;
    auto_backup_catalog: boolean;
    last_sync_at: string | null;
    last_sync_status: string | null;
    last_error: string | null;
  };
  apps_script_code: string;
  summary: {
    total_active: number;
    synced_linked: number;
    up_to_date: number;
    pending: number;
    errors: number;
    synced_images_total: number;
  };
  batch_job: {
    running: boolean;
    total: number;
    done: number;
    synced: number;
    errors: number;
    current_sku: string | null;
    started_at: string | null;
    finished_at: string | null;
    last_error: string | null;
    excel_backed_up: boolean;
  };
  pc_online: boolean;
  pc_drive_telemetry: {
    backend_mode?: string;
    local_folders_count?: number;
    drive_synced_folders?: number;
    last_sync_at?: string | null;
    last_synced_sku?: string | null;
    last_error?: string | null;
  };
  recent_items: Array<{
    sku: string;
    title: string;
    cover_url: string | null;
    status: "synced" | "pending" | "error";
    drive_folder_url: string | null;
    drive_folder_name: string | null;
    last_synced_at: string | null;
    last_error: string | null;
    needs_update: boolean;
  }>;
}

export default function GoogleDrivePanel({
  onNotify,
}: {
  onNotify: (tono: "ok" | "error", texto: string) => void;
}) {
  const queryClient = useQueryClient();
  const [configOpen, setConfigOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [syncingSku, setSyncingSku] = useState<string | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  // Form del modal
  const [mode, setMode] = useState<"apps_script" | "oauth2" | "pc_bridge">("apps_script");
  const [folderId, setFolderId] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRefreshToken, setOauthRefreshToken] = useState("");
  const [realtimeEnabled, setRealtimeEnabled] = useState(true);
  const [savingCfg, setSavingCfg] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["admin-google-drive-status"],
    queryFn: async () => {
      const res = await api.get("/admin/integrations/google-drive/status");
      return res.data as DriveStatusResponse;
    },
    refetchInterval: (q) => ((q.state.data as DriveStatusResponse | undefined)?.batch_job?.running ? 3500 : 30000),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-google-drive-status"] });

  const openConfig = () => {
    if (data) {
      setMode(data.config.mode || "apps_script");
      setFolderId(data.config.folder_id || "");
      setWebhookUrl(data.config.webhook_url || "");
      setOauthClientId(data.config.oauth_client_id || "");
      setOauthClientSecret("");
      setOauthRefreshToken("");
      setRealtimeEnabled(data.config.realtime_enabled);
    }
    setTestResult(null);
    setConfigOpen(true);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    setTestResult(null);
    try {
      await api.put("/admin/integrations/google-drive/config", {
        mode,
        folder_id: folderId.trim() || undefined,
        webhook_url: webhookUrl.trim(),
        oauth_client_id: oauthClientId.trim() || undefined,
        oauth_client_secret: oauthClientSecret.trim() || undefined,
        oauth_refresh_token: oauthRefreshToken.trim() || undefined,
        realtime_enabled: realtimeEnabled,
      });
      await refresh();
      onNotify("ok", "Configuración de Google Drive guardada.");
      setTestResult({ ok: true, text: "Configuración guardada. Ahora puedes probar la conexión." });
    } catch (err) {
      setTestResult({ ok: false, text: mensajeError(err, "No se pudo guardar la configuración.") });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleToggleRealtime = async (nextVal: boolean) => {
    try {
      await api.put("/admin/integrations/google-drive/config", { realtime_enabled: nextVal });
      await refresh();
      onNotify("ok", nextVal ? "Respaldo en tiempo real activado." : "Respaldo en tiempo real pausado.");
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo cambiar el estado."));
    }
  };

  const handleTest = async (saveFirst = false) => {
    setBusyAction("test");
    setTestResult(null);
    try {
      if (saveFirst) {
        await api.put("/admin/integrations/google-drive/config", {
          mode,
          folder_id: folderId.trim() || undefined,
          webhook_url: webhookUrl.trim(),
          oauth_client_id: oauthClientId.trim() || undefined,
          oauth_client_secret: oauthClientSecret.trim() || undefined,
          oauth_refresh_token: oauthRefreshToken.trim() || undefined,
          realtime_enabled: realtimeEnabled,
        });
        await refresh();
      }
      const res = await api.post("/admin/integrations/google-drive/test");
      const d = res.data as { ok: boolean; detail?: string; error?: string };
      if (d.ok) {
        const msg = d.detail || "Conexión exitosa con Google Drive.";
        setTestResult({ ok: true, text: msg });
        onNotify("ok", msg);
      } else {
        const msg = d.error || "No se pudo conectar con Google Drive.";
        setTestResult({ ok: false, text: msg });
        onNotify("error", msg);
      }
    } catch (err) {
      const msg = mensajeError(err, "Error al probar conexión con Google Drive.");
      setTestResult({ ok: false, text: msg });
      onNotify("error", msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncAll = async (onlyPending: boolean) => {
    setBusyAction(onlyPending ? "sync_pending" : "sync_all");
    try {
      const res = await api.post("/admin/integrations/google-drive/sync-all", {
        only_pending: onlyPending,
        include_catalog_excel: true,
      });
      const d = res.data as { cloud_started: boolean; cloud_configured: boolean; pc_online: boolean };
      await refresh();
      if (d.cloud_started) {
        onNotify(
          "ok",
          onlyPending
            ? "Sincronización incremental iniciada en la nube (y PC local)."
            : "Resincronización completa iniciada en Google Drive.",
        );
      } else if (!d.cloud_configured) {
        onNotify(
          d.pc_online ? "ok" : "error",
          d.pc_online
            ? "Enviado al PC local. Configura Apps Script para respaldar 24/7 directo en Drive."
            : "Falta vincular la URL de Apps Script en Configurar Drive (o encender el PC local).",
        );
      } else {
        onNotify("ok", "Ya hay una sincronización en curso.");
      }
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo iniciar la sincronización con Drive."));
    } finally {
      setBusyAction(null);
    }
  };

  const handleBackupExcel = async () => {
    setBusyAction("excel");
    try {
      const res = await api.post("/admin/integrations/google-drive/backup-catalog");
      const d = res.data as { ok: boolean; filename?: string; message?: string; error?: string };
      if (d.ok) {
        onNotify("ok", d.message || `Excel respaldado en Drive (${d.filename ?? "Catalogo_Tienda_Actual.xlsx"}).`);
      } else {
        onNotify("error", d.error || "No se pudo respaldar el Excel.");
      }
    } catch (err) {
      onNotify("error", mensajeError(err, "Error respaldando el Excel en Drive."));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncSingle = async (sku: string) => {
    setSyncingSku(sku);
    try {
      const res = await api.post(`/admin/integrations/google-drive/sync-product/${encodeURIComponent(sku)}`);
      const d = res.data as { ok: boolean; message?: string; error?: string; queued_pc_only?: boolean };
      await refresh();
      if (d.ok) {
        onNotify("ok", d.message || `${sku} actualizado en Google Drive.`);
      } else {
        onNotify("error", d.error || `Error sincronizando ${sku}.`);
      }
    } catch (err) {
      onNotify("error", mensajeError(err, `No se pudo sincronizar ${sku}.`));
    } finally {
      setSyncingSku(null);
    }
  };

  const handleCopyScript = async () => {
    if (!data?.apps_script_code) return;
    try {
      await navigator.clipboard.writeText(data.apps_script_code);
      setCopiedScript(true);
      onNotify("ok", "Código de Apps Script copiado al portapapeles.");
      setTimeout(() => setCopiedScript(false), 3000);
    } catch {
      onNotify("error", "No se pudo copiar automáticamente. Selecciónalo manualmente.");
    }
  };

  const isRunning = Boolean(data?.batch_job?.running);
  const cloudReady = Boolean(data?.cloud_configured);
  const rtOn = Boolean(data?.config?.realtime_enabled);
  const pct =
    data?.batch_job?.total && data.batch_job.total > 0
      ? Math.min(100, Math.round((data.batch_job.done / data.batch_job.total) * 100))
      : 0;

  return (
    <div className="panel p-5 sm:p-6 space-y-4">
      {/* Cabecera */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-xs"
            style={{ background: "rgba(52, 168, 83, 0.14)", color: "#137333" }}
          >
            <svg className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7.71 3.5 1.15 15l3.43 6 6.55-11.5L7.71 3.5zm1.14 0 6.56 11.5h6.86L15.71 3.5H8.85zM15.14 16l-3.43 5H22l3.43-5H15.14z" transform="scale(0.86) translate(1,1)" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-lg font-bold text-tinta">
                Google Drive · Respaldo en Tiempo Real
              </h3>
              <span
                className={`insignia ${
                  isRunning
                    ? "bg-morado/15 text-morado-texto"
                    : cloudReady && rtOn
                      ? "bg-exito-tenue text-exito"
                      : "bg-nube-hondo text-tinta-suave"
                }`}
              >
                <span
                  className={`inline-block h-1.5 w-1.5 rounded-full ${
                    isRunning
                      ? "bg-morado animate-pulse"
                      : cloudReady && rtOn
                        ? "bg-exito"
                        : "bg-tinta-suave/60"
                  }`}
                />
                {isRunning
                  ? "Sincronizando…"
                  : cloudReady && rtOn
                    ? "Tiempo Real 24/7 Activo"
                    : cloudReady
                      ? "Pausado"
                      : "Falta vincular URL"}
              </span>
            </div>
            <p className="text-xs text-tinta-suave mt-0.5 max-w-2xl">
              Cada vez que subes una portada, agregas fotos a un pack, marcas un tomo vendido con X o importas un lote,
              se respalda automáticamente en tu carpeta <b className="text-tinta">Imagenes_Alpacachino</b> sin duplicar archivos.
            </p>
          </div>
        </div>

        <a
          href={data?.drive_folder_url || "https://drive.google.com/drive/folders/1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j"}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secundario !py-1.5 !px-3.5 text-xs font-semibold shrink-0"
        >
          📂 Abrir carpeta en Drive ↗
        </a>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-xl border border-humo bg-nube/50 p-3">
          <p className="text-[11px] uppercase tracking-wider text-tinta-suave font-semibold">Carpetas en Drive</p>
          <p className="text-2xl font-display font-extrabold text-tinta mt-0.5">
            {isLoading ? "…" : data?.summary.synced_linked ?? 0}
          </p>
          <p className="text-[11px] text-tinta-suave">
            {data?.summary.up_to_date ?? 0} al día · {data?.summary.synced_images_total ?? 0} imgs
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/50 p-3">
          <p className="text-[11px] uppercase tracking-wider text-tinta-suave font-semibold">Cambios Pendientes</p>
          <p className="text-2xl font-display font-extrabold text-tinta mt-0.5">
            {isLoading ? "…" : data?.summary.pending ?? 0}
          </p>
          <p className="text-[11px] text-tinta-suave">
            {(data?.summary.errors ?? 0) > 0 ? `${data?.summary.errors} con error` : "Sin errores"}
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/50 p-3">
          <p className="text-[11px] uppercase tracking-wider text-tinta-suave font-semibold">Activos en Tienda</p>
          <p className="text-2xl font-display font-extrabold text-tinta mt-0.5">
            {isLoading ? "…" : data?.summary.total_active ?? 0}
          </p>
          <p className="text-[11px] text-tinta-suave">Modo: {data?.config.mode ?? "apps_script"}</p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/50 p-3">
          <p className="text-[11px] uppercase tracking-wider text-tinta-suave font-semibold">Respaldo PC Local</p>
          <p className="text-2xl font-display font-extrabold text-tinta mt-0.5">
            {data?.pc_drive_telemetry?.local_folders_count ?? "—"}
          </p>
          <p className="text-[11px] text-tinta-suave">
            {data?.pc_online ? "🟢 Puente PC online" : "⚪ PC offline"}
          </p>
        </div>
      </div>

      {/* Barra de progreso si hay batch corriendo */}
      {isRunning && data?.batch_job && (
        <div className="rounded-xl border border-morado/30 bg-morado/5 p-3 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-tinta">
              Respaldando {data.batch_job.done} / {data.batch_job.total} productos
              {data.batch_job.current_sku ? ` · actual: ${data.batch_job.current_sku}` : ""}
            </span>
            <span className="font-mono text-morado-texto font-bold">{pct}%</span>
          </div>
          <div className="h-2 rounded-full bg-nube-hondo overflow-hidden">
            <div className="h-full bg-morado transition-all duration-300" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {/* Aviso si falta vincular URL */}
      {!cloudReady && (
        <div className="rounded-xl border border-humo bg-nube/60 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <p className="text-tinta-suave">
            <b className="text-tinta">Activa el respaldo 24/7 en 2 minutos:</b> haz clic en{" "}
            <b className="text-tinta">Configurar Drive</b>, copia el código de Google Apps Script pre-configurado,
            publícalo como Aplicación web y pega su URL <code className="font-mono">/exec</code>.
          </p>
          <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs" onClick={openConfig}>
            ⚙️ Configurar ahora
          </button>
        </div>
      )}

      {/* Controles */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer select-none">
          <input
            type="checkbox"
            checked={rtOn}
            onChange={(e) => void handleToggleRealtime(e.target.checked)}
          />
          <span>Sincronizar automáticamente cada cambio de imagen</span>
        </label>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primario !py-1.5 !px-3 text-xs font-semibold"
            disabled={busyAction !== null || isRunning}
            onClick={() => void handleSyncAll(true)}
          >
            {busyAction === "sync_pending" ? "Iniciando…" : "☁️ Sincronizar pendientes"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={busyAction !== null || isRunning}
            onClick={() => void handleSyncAll(false)}
          >
            {busyAction === "sync_all" ? "Iniciando…" : "🔄 Resincronizar todo"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={busyAction !== null}
            onClick={() => void handleBackupExcel()}
          >
            {busyAction === "excel" ? "Subiendo…" : "📊 Respaldar Excel"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={busyAction !== null}
            onClick={() => void handleTest()}
          >
            {busyAction === "test" ? "Probando…" : "🔌 Probar"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            onClick={openConfig}
          >
            ⚙️ Configurar Drive
          </button>
        </div>
      </div>

      {/* Última sincronización / error */}
      {(data?.config.last_sync_at || data?.config.last_error) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tinta-suave border-t border-humo/60 pt-2.5">
          <span>
            Última sincronización:{" "}
            {data.config.last_sync_at
              ? new Date(data.config.last_sync_at).toLocaleString("es-CL")
              : "Aún sin sincronizar en la nube"}
          </span>
          {data.config.last_error && (
            <span className="text-alerta truncate max-w-md" title={data.config.last_error}>
              ⚠️ {data.config.last_error}
            </span>
          )}
        </div>
      )}

      {/* Lista colapsable de productos recientes */}
      <div className="border-t border-humo/60 pt-2">
        <button
          type="button"
          className="text-xs font-semibold text-morado-texto hover:underline"
          onClick={() => setListOpen((v) => !v)}
        >
          {listOpen ? "▾ Ocultar estado por producto" : `▸ Ver estado por producto (${data?.recent_items.length ?? 0} recientes)`}
        </button>

        {listOpen && data && (
          <div className="mt-3 max-h-72 overflow-y-auto divide-y divide-humo rounded-xl border border-humo bg-superficie">
            {data.recent_items.map((it) => (
              <div key={it.sku} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  {it.cover_url ? (
                    <img src={it.cover_url} alt="" className="h-10 w-8 rounded object-cover border border-humo shrink-0" />
                  ) : (
                    <div className="h-10 w-8 rounded bg-nube-hondo shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold text-tinta truncate max-w-sm">
                      {it.sku} · {it.title}
                    </p>
                    <p className="text-[11px] text-tinta-suave">
                      {it.status === "error" ? (
                        <span className="text-alerta">❌ Error: {it.last_error || "revisar"}</span>
                      ) : it.needs_update ? (
                        <span>🟡 Cambio pendiente de subir</span>
                      ) : (
                        <span className="text-exito">
                          ✅ Actualizado{" "}
                          {it.last_synced_at ? `(${new Date(it.last_synced_at).toLocaleDateString("es-CL")})` : ""}
                        </span>
                      )}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {it.drive_folder_url && (
                    <a
                      href={it.drive_folder_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secundario !py-1 !px-2 text-[11px]"
                    >
                      📂 Ver en Drive
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2 text-[11px]"
                    disabled={syncingSku === it.sku}
                    onClick={() => void handleSyncSingle(it.sku)}
                    title="Sincronizar este producto ahora"
                  >
                    {syncingSku === it.sku ? "…" : "↻"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Modal de configuración */}
      {configOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="panel w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-humo pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-tinta">Configurar Google Drive</h3>
                <p className="text-xs text-tinta-suave">
                  Conecta la carpeta <b>Imagenes_Alpacachino</b> para respaldo en tiempo real.
                </p>
              </div>
              <button
                type="button"
                className="text-tinta-suave hover:text-tinta px-2 py-1 text-lg"
                onClick={() => setConfigOpen(false)}
                aria-label="Cerrar"
              >
                ✕
              </button>
            </div>

            {/* Selector de modo */}
            <div className="flex flex-wrap gap-2">
              {[
                { id: "apps_script", label: "Apps Script 24/7 (Recomendado)" },
                { id: "oauth2", label: "Google OAuth2" },
                { id: "pc_bridge", label: "Solo PC Local" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMode(t.id as "apps_script" | "oauth2" | "pc_bridge")}
                  className={`btn !py-1.5 !px-3 text-xs font-semibold ${
                    mode === t.id ? "btn-primario" : "btn-secundario"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSaveConfig} className="space-y-4">
              <div>
                <label className="etiqueta-campo" htmlFor="gd-folder-id">ID o link de la carpeta destino en Google Drive</label>
                <input
                  id="gd-folder-id"
                  type="text"
                  className="campo font-mono text-xs"
                  value={folderId}
                  onChange={(e) => setFolderId(e.target.value)}
                  placeholder="1LSRHjn-3HJlfHHVZ6iJ8hqKu6gn2Iq5j"
                />
              </div>

              {mode === "apps_script" && (
                <div className="space-y-3 rounded-xl border border-humo bg-nube/40 p-4">
                  <ol className="list-decimal list-inside text-xs text-tinta-suave space-y-1">
                    <li>
                      Inicia sesión con <b className="text-tinta">alpacachino.store@gmail.com</b> (dueña de{" "}
                      <code className="font-mono">Publicaciones_IMG / Imagenes_Alpacachino</code>), abre{" "}
                      <a
                        href="https://script.google.com/home/start"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-morado-texto font-semibold hover:underline"
                      >
                        Google Apps Script ↗
                      </a>{" "}
                      y crea un <b>Nuevo proyecto</b>.
                    </li>
                    <li>Copia el código pre-configurado de abajo y pégalo en <code className="font-mono">Code.gs</code>.</li>
                    <li>
                      Haz clic en <b>Implementar → Nueva implementación → Aplicación web</b> (Ejecutar como: <b>Yo</b>,
                      Acceso: <b>Cualquier persona</b>) y pega la URL <code className="font-mono">/exec</code> aquí abajo.
                    </li>
                  </ol>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-tinta">Código listo (con tu secret integrado)</span>
                    <button
                      type="button"
                      className="btn btn-secundario !py-1 !px-3 text-xs"
                      onClick={() => void handleCopyScript()}
                    >
                      {copiedScript ? "✅ Copiado" : "📋 Copiar código Apps Script"}
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={6}
                    value={data?.apps_script_code || ""}
                    className="campo font-mono text-[11px] leading-relaxed"
                  />

                  <div>
                    <label className="etiqueta-campo" htmlFor="gd-webhook-url">URL de la Aplicación web (/exec)</label>
                    <input
                      id="gd-webhook-url"
                      type="url"
                      className="campo text-xs font-mono"
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://script.google.com/macros/s/.../exec"
                    />
                  </div>
                </div>
              )}

              {mode === "oauth2" && (
                <div className="space-y-3 rounded-xl border border-humo bg-nube/40 p-4">
                  <p className="text-xs text-tinta-suave">
                    Usa credenciales OAuth2 de Google Cloud Console con Google Drive API habilitada.
                  </p>
                  <div>
                    <label className="etiqueta-campo" htmlFor="gd-cid">Client ID</label>
                    <input
                      id="gd-cid"
                      type="text"
                      className="campo text-xs font-mono"
                      value={oauthClientId}
                      onChange={(e) => setOauthClientId(e.target.value)}
                      placeholder="xxxx.apps.googleusercontent.com"
                    />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="gd-csec">Client Secret</label>
                    <input
                      id="gd-csec"
                      type="password"
                      className="campo text-xs font-mono"
                      value={oauthClientSecret}
                      onChange={(e) => setOauthClientSecret(e.target.value)}
                      placeholder={
                        data?.config.oauth_client_secret_masked
                          ? `Actual: ${data.config.oauth_client_secret_masked} (vacío = mantener)`
                          : "GOCSPX-..."
                      }
                    />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="gd-rtok">Refresh Token</label>
                    <input
                      id="gd-rtok"
                      type="password"
                      className="campo text-xs font-mono"
                      value={oauthRefreshToken}
                      onChange={(e) => setOauthRefreshToken(e.target.value)}
                      placeholder={
                        data?.config.oauth_refresh_token_masked
                          ? `Actual: ${data.config.oauth_refresh_token_masked} (vacío = mantener)`
                          : "1//0..."
                      }
                    />
                  </div>
                </div>
              )}

              {mode === "pc_bridge" && (
                <div className="rounded-xl border border-humo bg-nube/40 p-4 text-xs text-tinta-suave">
                  En este modo las imágenes se respaldan exclusivamente a través de tu PC local usando{" "}
                  <code className="font-mono">Panel_Control_Marketplace.bat</code> hacia{" "}
                  <code className="font-mono">Imagenes\Imagenes_Alpacachino\</code> (y Drive si tienes credenciales locales).
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
                <input
                  type="checkbox"
                  checked={realtimeEnabled}
                  onChange={(e) => setRealtimeEnabled(e.target.checked)}
                />
                <span>Activar sincronización automática en tiempo real</span>
              </label>

              {testResult && (
                <div
                  className={`rounded-xl px-3.5 py-2.5 text-xs ${
                    testResult.ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"
                  }`}
                >
                  {testResult.ok ? "✅ " : "❌ "}
                  {testResult.text}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-humo">
                <button
                  type="button"
                  className="btn btn-secundario text-xs"
                  onClick={() => void handleTest(true)}
                  disabled={busyAction === "test"}
                >
                  {busyAction === "test" ? "Probando…" : "🔌 Probar conexión"}
                </button>
                <button type="button" className="btn btn-secundario text-xs" onClick={() => setConfigOpen(false)}>
                  Cerrar
                </button>
                <button type="submit" className="btn btn-primario text-xs" disabled={savingCfg}>
                  {savingCfg ? "Guardando…" : "Guardar configuración"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
