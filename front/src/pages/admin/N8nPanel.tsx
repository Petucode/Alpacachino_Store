import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface N8nEventRoute {
  id: number;
  name: string;
  event_type: string;
  webhook_url: string;
  http_method: string;
  is_active: boolean;
  description: string;
  last_triggered_at: string | null;
  last_status_code: number | null;
}

interface N8nLog {
  id: number;
  direction: "inbound" | "outbound";
  event_or_action: string;
  target_url: string | null;
  status: string;
  http_status: number | null;
  latency_ms: number;
  payload_preview: string | null;
  response_preview: string | null;
  error_message: string | null;
  created_at: string | null;
}

interface N8nTemplateMeta {
  id: string;
  name: string;
  description: string;
  integrations: string[];
}

interface N8nActionDoc {
  action: string;
  description: string;
  example: Record<string, unknown>;
}

interface N8nStatus {
  config: {
    base_url: string;
    has_api_key: boolean;
    api_key_masked: string | null;
    webhook_base_url: string;
    bridge_secret_masked: string | null;
    is_connected: boolean;
    last_test_ok: boolean | null;
    last_test_detail: string | null;
    notes: string;
  };
  bridge_urls: {
    context_url: string;
    actions_url: string;
    secret_header: string;
  };
  event_routes: N8nEventRoute[];
  recent_logs: N8nLog[];
  templates: N8nTemplateMeta[];
  supported_actions: N8nActionDoc[];
  supported_events: Array<{ id: string; label: string }>;
}

interface N8nWorkflowsResponse {
  connected: boolean;
  error?: string | null;
  workflows: Array<{ id: string; name: string; active: boolean; updatedAt?: string; nodes_count: number }>;
  executions: Array<{ id: string; workflowId: string; status: string; startedAt?: string; stoppedAt?: string; mode?: string }>;
}

function N8nIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="5" cy="12" r="2.5" />
      <circle cx="12" cy="6" r="2.5" />
      <circle cx="12" cy="18" r="2.5" />
      <circle cx="19" cy="12" r="2.5" />
      <path d="M7.5 11L9.7 7.6M7.5 13l2.2 3.4M14.3 7.6l2.2 3.4M14.3 16.4l2.2-3.4" />
    </svg>
  );
}

/* ── Tarjeta para IntegracionesTab ─────────────────────────── */

export function N8nIntegrationCard({ onOpenTab }: { onOpenTab?: () => void }) {
  const { data } = useQuery({
    queryKey: ["admin-n8n-status"],
    queryFn: async () => (await api.get("/admin/integrations/n8n/status")).data as N8nStatus,
    refetchInterval: 25000,
  });

  const cfg = data?.config;
  const activeRoutes = (data?.event_routes ?? []).filter((r) => r.is_active).length;

  return (
    <div className="panel p-6 flex flex-col justify-between gap-4 border border-humo">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EA4B71]/15 text-[#EA4B71] shrink-0">
              <N8nIcon className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-base font-extrabold text-tinta">n8n — Agentes y Orquestador</h3>
              <p className="text-[11px] text-tinta-suave truncate max-w-[200px]">
                {cfg?.base_url || "Cloud o Self-Hosted"}
              </p>
            </div>
          </div>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold shrink-0 ${
              cfg?.has_api_key ? "bg-exito-tenue text-exito" : "bg-morado-tenue text-morado-texto"
            }`}
          >
            {cfg?.has_api_key ? "• API Conectada" : "• Bridge Listo"}
          </span>
        </div>

        <p className="text-xs text-tinta-suave leading-relaxed">
          Orquesta agentes IA y conecta <b>Gemini, Antigravity, WhatsApp, Telegram, Catálogo e Infra</b> entre sí con workflows visuales y 4 plantillas listas.
        </p>

        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{activeRoutes}</p>
            <p className="text-[11px] text-tinta-suave">Webhooks</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{data?.templates?.length ?? 4}</p>
            <p className="text-[11px] text-tinta-suave">Plantillas</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-[#EA4B71] text-base">{data?.recent_logs?.length ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Logs</p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-humo/60">
        {onOpenTab && (
          <button type="button" onClick={onOpenTab} className="btn btn-primario !py-2 !px-4 text-xs flex-1">
            ⚡ Abrir Orquestador n8n
          </button>
        )}
        <a
          href={cfg?.base_url || "https://n8n.io"}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secundario !py-2 !px-3 text-xs"
        >
          {cfg?.base_url ? "Abrir n8n ↗" : "n8n.io ↗"}
        </a>
      </div>
    </div>
  );
}

/* ── Pestaña Principal: Orquestador n8n ────────────────────── */

export default function N8nTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"workflows" | "bridges" | "config" | "logs">("workflows");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);

  // Config form
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [whBaseUrl, setWhBaseUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [configHydrated, setConfigHydrated] = useState(false);

  // New Event Route form
  const [routeName, setRouteName] = useState("");
  const [routeEvent, setRouteEvent] = useState("product.created");
  const [routeUrl, setRouteUrl] = useState("");
  const [routeDesc, setRouteDesc] = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-n8n-status"],
    queryFn: async () => (await api.get("/admin/integrations/n8n/status")).data as N8nStatus,
    refetchInterval: 20000,
  });

  const { data: wfData, refetch: refetchWf } = useQuery({
    queryKey: ["admin-n8n-workflows"],
    queryFn: async () => (await api.get("/admin/integrations/n8n/workflows")).data as N8nWorkflowsResponse,
    enabled: Boolean(data?.config?.has_api_key),
  });

  useEffect(() => {
    if (data?.config && !configHydrated) {
      setBaseUrl(data.config.base_url);
      setWhBaseUrl(data.config.webhook_base_url);
      setNotes(data.config.notes);
      setConfigHydrated(true);
    }
  }, [data, configHydrated]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin-n8n-status"] });
    if (data?.config?.has_api_key) refetchWf();
  };

  const saveCfgMut = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/n8n/config", {
        base_url: baseUrl,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        webhook_base_url: whBaseUrl,
        notes,
      }),
    onSuccess: () => {
      setApiKey("");
      setAviso({ tono: "ok", texto: "Configuración de n8n guardada." });
      refresh();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo guardar la configuración.") }),
  });

  const testMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/n8n/test")).data as { ok: boolean; detail: string },
    onSuccess: (r) => {
      setAviso({ tono: r.ok ? "ok" : "error", texto: r.ok ? `✅ ${r.detail}` : `❌ ${r.detail}` });
      refresh();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error al probar conexión con n8n.") }),
  });

  const disconnectMut = useMutation({
    mutationFn: async () => api.delete("/admin/integrations/n8n/config"),
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Instancia de n8n desconectada." });
      refresh();
    },
  });

  const toggleWfMut = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) =>
      api.post(`/admin/integrations/n8n/workflows/${id}/toggle`, { active }),
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Estado del workflow actualizado en n8n." });
      refetchWf();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo cambiar el estado.") }),
  });

  const pushTemplateMut = useMutation({
    mutationFn: async (templateId: string) =>
      (await api.post(`/admin/integrations/n8n/templates/${templateId}/push`)).data as { ok: boolean; name: string },
    onSuccess: (r) => {
      setAviso({ tono: "ok", texto: `🚀 Workflow «${r.name}» enviado a tu n8n (inactivo hasta que lo revises y actives).` });
      refetchWf();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo enviar la plantilla a n8n.") }),
  });

  const createRouteMut = useMutation({
    mutationFn: async () =>
      api.post("/admin/integrations/n8n/event-routes", {
        name: routeName.trim(),
        event_type: routeEvent,
        webhook_url: routeUrl.trim(),
        description: routeDesc.trim() || undefined,
      }),
    onSuccess: () => {
      setRouteName("");
      setRouteUrl("");
      setRouteDesc("");
      setAviso({ tono: "ok", texto: "Ruta de webhook creada." });
      refresh();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo crear la ruta.") }),
  });

  const triggerRouteMut = useMutation({
    mutationFn: async (routeId: number) =>
      (await api.post(`/admin/integrations/n8n/event-routes/${routeId}/trigger`, { payload: {} })).data as {
        ok: boolean;
        status_code: number;
        latency_ms: number;
      },
    onSuccess: (r) => {
      setAviso({ tono: r.ok ? "ok" : "error", texto: `Webhook disparado: HTTP ${r.status_code} (${r.latency_ms} ms).` });
      refresh();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error al disparar webhook.") }),
  });

  const deleteRouteMut = useMutation({
    mutationFn: async (id: number) => api.delete(`/admin/integrations/n8n/event-routes/${id}`),
    onSuccess: () => refresh(),
  });

  const toggleRouteMut = useMutation({
    mutationFn: async ({ id, is_active }: { id: number; is_active: boolean }) =>
      api.patch(`/admin/integrations/n8n/event-routes/${id}`, { is_active }),
    onSuccess: () => refresh(),
  });

  const clearLogsMut = useMutation({
    mutationFn: async () => api.post("/admin/integrations/n8n/logs/clear"),
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Historial de n8n limpiado." });
      refresh();
    },
  });

  const handleRevealSecret = async () => {
    try {
      const res = await api.get("/admin/integrations/n8n/bridge-secret");
      const sec = (res.data as { bridge_secret: string }).bridge_secret;
      setRevealedSecret(sec);
      await navigator.clipboard.writeText(sec).catch(() => {});
      setAviso({ tono: "ok", texto: "Secreto del bridge revelado y copiado al portapapeles." });
    } catch (err) {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo leer el secreto.") });
    }
  };

  const handleRotateSecret = async () => {
    if (!window.confirm("¿Rotar el secreto del bridge? Tendrás que actualizarlo en los workflows de n8n.")) return;
    try {
      const res = await api.post("/admin/integrations/n8n/rotate-secret");
      const sec = (res.data as { bridge_secret: string }).bridge_secret;
      setRevealedSecret(sec);
      setAviso({ tono: "ok", texto: "Nuevo secreto generado. Actualízalo en tus nodos HTTP Request de n8n." });
      refresh();
    } catch (err) {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo rotar el secreto.") });
    }
  };

  const handleDownloadTemplate = async (id: string) => {
    try {
      const res = await api.get(`/admin/integrations/n8n/templates/${id}`);
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `alpacachino-n8n-${id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setAviso({ tono: "ok", texto: `Plantilla ${id}.json descargada. Impórtala en n8n y reemplaza PEGAR_TU_BRIDGE_SECRET.` });
    } catch (err) {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo descargar la plantilla.") });
    }
  };

  if (isLoading) return <p className="text-sm text-tinta-suave">Cargando orquestador n8n…</p>;
  if (error || !data) return <p className="text-sm text-alerta">No se pudo cargar la integración con n8n.</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EA4B71]/15 text-[#EA4B71] shrink-0">
            <N8nIcon className="h-6 w-6" />
          </div>
          <div>
            <h2 className="font-display text-xl font-extrabold text-tinta sm:text-2xl">
              n8n — Orquestador de Agentes e Integraciones
            </h2>
            <p className="text-xs sm:text-sm text-tinta-suave">
              Conecta Gemini, Antigravity, WhatsApp, Telegram, Catálogo e Infraestructura en flujos automáticos visuales.
            </p>
          </div>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            data.config.has_api_key ? "bg-exito-tenue text-exito" : "bg-morado-tenue text-morado-texto"
          }`}
        >
          {data.config.has_api_key ? "● n8n API conectada" : "● Bridge bidireccional activo"}
        </span>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "workflows" as const, label: "🧩 Workflows y Plantillas" },
          { id: "bridges" as const, label: `🔗 Puentes entre Integraciones (${data.event_routes.length})` },
          { id: "config" as const, label: "⚙️ Conexión n8n" },
          { id: "logs" as const, label: `📜 Historial (${data.recent_logs.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-4 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
              subTab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave hover:text-tinta"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── WORKFLOWS Y PLANTILLAS ─────────────────────────── */}
      {subTab === "workflows" && (
        <div className="space-y-6">
          <div className="space-y-3">
            <h3 className="font-display text-base font-extrabold text-tinta">
              Plantillas listas para Alpacachino Store
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.templates.map((tpl) => (
                <div key={tpl.id} className="panel p-4 border border-humo flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <h4 className="font-bold text-sm text-tinta">{tpl.name}</h4>
                    <p className="text-xs text-tinta-suave leading-relaxed">{tpl.description}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {tpl.integrations.map((tag) => (
                        <span key={tag} className="rounded-full bg-nube border border-humo px-2 py-0.5 text-[10px] font-semibold text-tinta">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-humo/60">
                    <button
                      type="button"
                      disabled={!data.config.has_api_key || pushTemplateMut.isPending}
                      onClick={() => pushTemplateMut.mutate(tpl.id)}
                      className="btn btn-primario !py-1.5 !px-3 text-xs flex-1"
                    >
                      🚀 Enviar a mi n8n (1 clic)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadTemplate(tpl.id)}
                      className="btn btn-secundario !py-1.5 !px-3 text-xs"
                    >
                      📥 Descargar JSON
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel p-5 border border-humo space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-base font-extrabold text-tinta">Workflows en tu instancia de n8n</h3>
              {data.config.has_api_key && (
                <button type="button" onClick={() => refetchWf()} className="btn btn-secundario !py-1 !px-3 text-xs">
                  🔄 Actualizar
                </button>
              )}
            </div>
            {!data.config.has_api_key ? (
              <p className="text-xs text-tinta-suave">
                Conecta tu URL y API Key en <b>Conexión n8n</b> para listar, activar/desactivar workflows y enviar plantillas en 1 clic.
              </p>
            ) : wfData?.error ? (
              <p className="text-xs text-alerta">{wfData.error}</p>
            ) : (wfData?.workflows?.length ?? 0) === 0 ? (
              <p className="text-xs text-tinta-suave">No se encontraron workflows aún. Envía una plantilla arriba para empezar.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2.5 text-left">Workflow</th>
                      <th className="p-2.5 text-center">Nodos</th>
                      <th className="p-2.5 text-center">Estado</th>
                      <th className="p-2.5 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {wfData?.workflows.map((w) => (
                      <tr key={w.id}>
                        <td className="p-2.5 font-semibold text-tinta">{w.name}</td>
                        <td className="p-2.5 text-center text-tinta-suave">{w.nodes_count}</td>
                        <td className="p-2.5 text-center">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${w.active ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
                            {w.active ? "Activo" : "Inactivo"}
                          </span>
                        </td>
                        <td className="p-2.5 text-right">
                          <button
                            type="button"
                            className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                            onClick={() => toggleWfMut.mutate({ id: w.id, active: !w.active })}
                          >
                            {w.active ? "Desactivar" : "Activar"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── PUENTES BIDIRECCIONALES ─────────────────────────── */}
      {subTab === "bridges" && (
        <div className="space-y-6">
          <div className="panel p-5 border border-humo space-y-4 text-xs">
            <div>
              <h3 className="font-display text-base font-extrabold text-tinta">
                1. Entrada (n8n → Alpacachino Store)
              </h3>
              <p className="text-tinta-suave mt-0.5">
                Usa estos endpoints desde nodos <b>HTTP Request</b> o <b>AI Agent Tool</b> en n8n con el header <code className="font-mono">{data.bridge_urls.secret_header}</code>.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-humo bg-nube/60 p-3 space-y-1">
                <p className="font-bold text-tinta">GET · Leer contexto real</p>
                <code className="block font-mono text-[11px] break-all text-morado-texto">{data.bridge_urls.context_url}?scope=products</code>
              </div>
              <div className="rounded-xl border border-humo bg-nube/60 p-3 space-y-1">
                <p className="font-bold text-tinta">POST · Ejecutar acción en integraciones</p>
                <code className="block font-mono text-[11px] break-all text-morado-texto">{data.bridge_urls.actions_url}</code>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-humo bg-nube/40 p-3">
              <span className="font-semibold text-tinta">Header secreto:</span>
              <code className="font-mono text-[11px] text-tinta bg-superficie px-2 py-1 rounded border border-humo">
                {revealedSecret ?? data.config.bridge_secret_masked ?? "—"}
              </code>
              <button type="button" onClick={() => void handleRevealSecret()} className="btn btn-secundario !py-1 !px-2.5 text-[11px]">
                👁 Ver y copiar
              </button>
              <button type="button" onClick={() => void handleRotateSecret()} className="btn btn-secundario !py-1 !px-2.5 text-[11px]">
                🔄 Rotar secreto
              </button>
            </div>

            <div className="space-y-2">
              <p className="font-bold text-tinta">Acciones disponibles para tus agentes en n8n</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {data.supported_actions.map((a) => (
                  <div key={a.action} className="rounded-xl border border-humo p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <code className="font-mono font-bold text-morado-texto">{a.action}</code>
                      <button
                        type="button"
                        className="text-[11px] text-morado-texto font-semibold hover:underline"
                        onClick={() => {
                          navigator.clipboard.writeText(JSON.stringify(a.example, null, 2));
                          setAviso({ tono: "ok", texto: `JSON de ejemplo para ${a.action} copiado.` });
                        }}
                      >
                        📋 Copiar JSON
                      </button>
                    </div>
                    <p className="text-[11px] text-tinta-suave">{a.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="panel p-5 border border-humo space-y-4 text-xs">
            <h3 className="font-display text-base font-extrabold text-tinta">
              2. Salida (Alpacachino Store → Webhooks n8n)
            </h3>

            <form
              className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end rounded-xl border border-humo bg-nube/40 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                createRouteMut.mutate();
              }}
            >
              <div className="sm:col-span-2">
                <label className="text-[10px] font-semibold text-tinta-suave">Nombre</label>
                <input className="campo !py-1.5 !text-xs mt-0.5" placeholder="Ej: Aviso producto nuevo" value={routeName} onChange={(e) => setRouteName(e.target.value)} required />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-tinta-suave">Evento</label>
                <select className="campo !py-1.5 !text-xs mt-0.5" value={routeEvent} onChange={(e) => setRouteEvent(e.target.value)}>
                  {data.supported_events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.label}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="text-[10px] font-semibold text-tinta-suave">Webhook URL de n8n</label>
                <input className="campo !py-1.5 !text-xs mt-0.5 font-mono" placeholder="https://.../webhook/..." value={routeUrl} onChange={(e) => setRouteUrl(e.target.value)} required />
              </div>
              <button type="submit" disabled={createRouteMut.isPending} className="btn btn-primario !py-1.5 !px-3 text-xs">
                + Agregar
              </button>
            </form>

            {data.event_routes.length === 0 ? (
              <p className="text-tinta-suave">Aún no hay webhooks salientes configurados.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2 text-left">Nombre / Evento</th>
                      <th className="p-2 text-left">Webhook URL</th>
                      <th className="p-2 text-center">Último HTTP</th>
                      <th className="p-2 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {data.event_routes.map((r) => (
                      <tr key={r.id}>
                        <td className="p-2">
                          <div className="font-semibold text-tinta">{r.name}</div>
                          <code className="text-[10px] text-tinta-suave">{r.event_type}</code>
                        </td>
                        <td className="p-2 font-mono text-[11px] text-tinta-suave max-w-xs truncate">{r.webhook_url}</td>
                        <td className="p-2 text-center">{r.last_status_code ?? "—"}</td>
                        <td className="p-2 text-right whitespace-nowrap space-x-2">
                          <button type="button" onClick={() => triggerRouteMut.mutate(r.id)} className="text-morado-texto font-semibold hover:underline">
                            🧪 Probar
                          </button>
                          <button type="button" onClick={() => toggleRouteMut.mutate({ id: r.id, is_active: !r.is_active })} className="text-tinta-suave font-semibold hover:underline">
                            {r.is_active ? "Pausar" : "Activar"}
                          </button>
                          <button type="button" onClick={() => deleteRouteMut.mutate(r.id)} className="text-alerta font-semibold hover:underline">
                            Borrar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── CONEXIÓN N8N ────────────────────────────────────── */}
      {subTab === "config" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            className="panel p-5 border border-humo space-y-4 lg:col-span-2 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              saveCfgMut.mutate();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-base font-extrabold text-tinta">Conectar instancia de n8n</h3>
              {data.config.last_test_detail && (
                <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${data.config.last_test_ok ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
                  {data.config.last_test_detail}
                </span>
              )}
            </div>

            <div>
              <label className="font-semibold text-tinta-suave">URL base de tu instancia n8n</label>
              <input className="campo mt-1 font-mono text-sm" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://tu-instancia.app.n8n.cloud" />
            </div>

            <div>
              <label className="font-semibold text-tinta-suave">
                n8n Public API Key {data.config.api_key_masked ? `(actual: ${data.config.api_key_masked})` : ""}
              </label>
              <input type="password" className="campo mt-1 font-mono text-sm" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Deja vacío para conservar la API Key" />
            </div>

            <div>
              <label className="font-semibold text-tinta-suave">Webhook Base URL (opcional)</label>
              <input className="campo mt-1 font-mono text-sm" value={whBaseUrl} onChange={(e) => setWhBaseUrl(e.target.value)} placeholder="Opcional si usas un dominio distinto para webhooks" />
            </div>

            <div>
              <label className="font-semibold text-tinta-suave">Notas</label>
              <textarea className="campo mt-1 text-xs min-h-[64px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>

            <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-humo/60">
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={saveCfgMut.isPending} className="btn btn-primario !py-2 !px-4 text-xs">
                  💾 Guardar
                </button>
                <button type="button" disabled={testMut.isPending} onClick={() => testMut.mutate()} className="btn btn-secundario !py-2 !px-4 text-xs">
                  {testMut.isPending ? "Probando…" : "🔌 Probar conexión"}
                </button>
              </div>
              {data.config.has_api_key && (
                <button type="button" onClick={() => disconnectMut.mutate()} className="btn btn-peligro !py-2 !px-3 text-xs">
                  Desconectar
                </button>
              )}
            </div>
          </form>

          <div className="panel p-5 border border-humo space-y-3 text-xs text-tinta-suave">
            <h4 className="font-display text-sm font-extrabold text-tinta">2 formas de usar n8n</h4>
            <div className="space-y-1">
              <p className="font-bold text-tinta">Opción A · n8n Cloud / VPS (24/7)</p>
              <p>Crea una API Key en <b>n8n → Settings → n8n API</b>, pégala aquí con tu URL pública HTTPS y listo.</p>
            </div>
            <div className="space-y-1 pt-2 border-t border-humo/60">
              <p className="font-bold text-tinta">Opción B · n8n Gratis en tu PC</p>
              <p>
                Ejecuta <code className="font-mono">Automatizacion\Iniciar_n8n_Local.bat</code> (abre <code className="font-mono">localhost:5678</code>).
              </p>
              <p>
                Para conectar webhooks desde Render hacia tu PC, expón el puerto 5678 con Cloudflare Tunnel y pega esa URL HTTPS aquí.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── HISTORIAL ───────────────────────────────────────── */}
      {subTab === "logs" && (
        <div className="panel p-5 border border-humo space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-base font-extrabold text-tinta">Historial de llamadas (Entrada y Salida)</h3>
            {data.recent_logs.length > 0 && (
              <button type="button" onClick={() => clearLogsMut.mutate()} className="btn btn-peligro !py-1.5 !px-3 text-xs">
                🗑 Limpiar historial
              </button>
            )}
          </div>
          {data.recent_logs.length === 0 ? (
            <p className="text-xs text-tinta-suave py-6 text-center">Sin ejecuciones registradas aún.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-humo">
              <table className="w-full text-xs">
                <thead className="bg-nube/70 text-tinta-suave">
                  <tr>
                    <th className="p-2 text-left">Fecha</th>
                    <th className="p-2 text-left">Dirección</th>
                    <th className="p-2 text-left">Evento / Acción</th>
                    <th className="p-2 text-center">HTTP</th>
                    <th className="p-2 text-right">Latencia</th>
                    <th className="p-2 text-right">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-humo">
                  {data.recent_logs.map((l) => (
                    <>
                      <tr key={l.id}>
                        <td className="p-2 whitespace-nowrap text-tinta-suave">
                          {l.created_at ? new Date(l.created_at).toLocaleString("es-CL") : "—"}
                        </td>
                        <td className="p-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${l.direction === "inbound" ? "bg-morado-tenue text-morado-texto" : "bg-blue-100 text-blue-800"}`}>
                            {l.direction === "inbound" ? "n8n → Tienda" : "Tienda → n8n"}
                          </span>
                        </td>
                        <td className="p-2 font-mono text-[11px] text-tinta">{l.event_or_action}</td>
                        <td className="p-2 text-center">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${l.status === "ok" ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
                            {l.http_status ?? l.status}
                          </span>
                        </td>
                        <td className="p-2 text-right text-tinta-suave">{l.latency_ms} ms</td>
                        <td className="p-2 text-right">
                          <button type="button" className="text-morado-texto font-semibold hover:underline" onClick={() => setExpandedLogId(expandedLogId === l.id ? null : l.id)}>
                            {expandedLogId === l.id ? "Ocultar" : "Ver"}
                          </button>
                        </td>
                      </tr>
                      {expandedLogId === l.id && (
                        <tr key={`exp-${l.id}`} className="bg-nube/30">
                          <td colSpan={6} className="p-3 text-[11px] font-mono whitespace-pre-wrap text-tinta">
                            {l.error_message ? `ERROR: ${l.error_message}\n` : ""}
                            {l.payload_preview ? `PAYLOAD: ${l.payload_preview}\n` : ""}
                            {l.response_preview ? `RESPONSE: ${l.response_preview}` : ""}
                          </td>
                        </tr>
                      )}
                    </>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
