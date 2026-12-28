import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface AgConversation {
  id: string;
  title: string;
  summary: string;
  runState: string;
  updateTime: string | null;
  pinned: boolean;
  starred: boolean;
  tags: string[];
}

interface AgTranscriptEvent {
  kind: "user" | "assistant" | "tool";
  name?: string;
  text: string;
  ts?: string;
}

interface AgJob {
  id: number;
  job_type: string;
  title: string | null;
  prompt_text: string | null;
  model: string;
  conversation_id: string | null;
  status: string;
  run_state: string | null;
  result_summary: string | null;
  error_message: string | null;
  created_at: string | null;
}

interface AgStatus {
  bridge_online: boolean;
  ls_connected: boolean;
  project_id: string | null;
  default_model: "flash_lite" | "flash" | "pro";
  conversations: AgConversation[];
  running_count: number;
  active_transcript_conv_id: string | null;
  active_transcript: AgTranscriptEvent[];
  last_error: string | null;
  heartbeat_at: string | null;
  jobs: AgJob[];
}

const TEMPLATES = [
  {
    label: "Revisar estado tienda",
    prompt: "Revisa el estado general de Alpacachino Store, últimos commits y salud del backend.",
  },
  {
    label: "Auditar stock multicanal",
    prompt: "Verifica si hay productos vendidos en Facebook o tienda web que falten por sincronizar en otros canales.",
  },
  {
    label: "Sugerir mejoras",
    prompt: "Revisa el repositorio Alpacachino_Store y propón 3 mejoras rápidas sin romper funcionalidades actuales.",
  },
];

export function AntigravityIntegrationCard({
  onOpenTab,
}: {
  onOpenTab?: () => void;
}) {
  const { data } = useQuery({
    queryKey: ["admin-antigravity-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/antigravity/status")).data as AgStatus,
    refetchInterval: 10000,
  });

  const online = Boolean(data?.bridge_online && data?.ls_connected);

  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#4F46E5] to-[#06B6D4] text-white shadow-xs text-2xl">
              🚀
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">Antigravity</h3>
              <p className="text-xs text-tinta-suave">
                Prompts remotos y monitor en vivo
              </p>
            </div>
          </div>

          <span
            className={`insignia ${
              online ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                online ? "bg-exito" : "bg-tinta-suave/60"
              }`}
            />
            {online ? "LS Conectado" : data?.bridge_online ? "Puente OK" : "Offline"}
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Envía nuevos prompts a <b>Antigravity</b> desde cualquier lugar y observa el progreso en tiempo real (mensajes y herramientas ejecutadas).
        </p>

        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-[#4F46E5] text-base">{data?.running_count ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Ejecutando</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{data?.conversations.length ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Chats</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-[#0891B2] text-base">{data?.jobs.length ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Prompts</p>
          </div>
        </div>
      </div>

      <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
        {onOpenTab && (
          <button
            type="button"
            onClick={onOpenTab}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            🚀 Abrir Consola Antigravity
          </button>
        )}
      </div>
    </div>
  );
}

export default function AntigravityTab() {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<"flash_lite" | "flash" | "pro">("flash");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const { data } = useQuery({
    queryKey: ["admin-antigravity-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/antigravity/status")).data as AgStatus,
    refetchInterval: (query) =>
      ((query.state.data as AgStatus | undefined)?.running_count ?? 0) > 0 ? 3000 : 7000,
  });

  const sendPrompt = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/antigravity/prompt", {
          title: title.trim() || undefined,
          prompt: prompt.trim(),
          model,
          tags: ["remote", "admin-web"],
        })
      ).data as { ok: boolean; id: number; bridge_online: boolean; ls_connected: boolean },
    onSuccess: (res) => {
      setTitle("");
      setPrompt("");
      qc.invalidateQueries({ queryKey: ["admin-antigravity-status"] });
      setMsg({
        tono: res.bridge_online && res.ls_connected ? "ok" : "atencion",
        texto:
          res.bridge_online && res.ls_connected
            ? `Prompt #${res.id} enviado a Antigravity. Aparecerá en el monitor en vivo en segundos.`
            : `Prompt #${res.id} encolado (el puente local de Antigravity aparecerá activo apenas lo inicies).`,
      });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo enviar el prompt.") }),
  });

  const watchConv = async (cid: string) => {
    await api.post(`/admin/integrations/antigravity/watch/${encodeURIComponent(cid)}`);
    qc.invalidateQueries({ queryKey: ["admin-antigravity-status"] });
  };

  const refreshList = async () => {
    await api.post("/admin/integrations/antigravity/refresh");
    qc.invalidateQueries({ queryKey: ["admin-antigravity-status"] });
  };

  const toggleAnnotation = async (cid: string, patch: { starred?: boolean; pinned?: boolean; archived?: boolean }) => {
    await api.patch(`/admin/integrations/antigravity/conversations/${encodeURIComponent(cid)}`, patch);
    qc.invalidateQueries({ queryKey: ["admin-antigravity-status"] });
  };

  const deleteJob = async (jid: number) => {
    await api.delete(`/admin/integrations/antigravity/jobs/${jid}`);
    qc.invalidateQueries({ queryKey: ["admin-antigravity-status"] });
  };

  const activeConv = data?.conversations.find((c) => c.id === data.active_transcript_conv_id);
  const activeRunning = activeConv?.runState === "RUN_STATE_RUNNING";

  return (
    <div className="space-y-6">
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-extrabold text-tinta">
            🚀 Consola Remota Antigravity
          </h2>
          <p className="text-xs text-tinta-suave">
            Puente PC:{" "}
            <b className={data?.bridge_online ? "text-exito" : "text-tinta-suave"}>
              {data?.bridge_online ? "🟢 Online" : "⚪ Offline"}
            </b>{" "}
            · Language Server:{" "}
            <b className={data?.ls_connected ? "text-exito" : "text-amber-600"}>
              {data?.ls_connected ? "🟢 Conectado" : "⚪ Esperando"}
            </b>{" "}
            · Ejecutando ahora: <b>{data?.running_count ?? 0}</b>
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshList()}
          className="btn btn-secundario !py-2 !px-3.5 text-xs font-bold"
        >
          🔄 Refrescar
        </button>
      </div>

      {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}
      {data?.last_error && (
        <Aviso tono="atencion">Último aviso del puente: {data.last_error}</Aviso>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Enviar prompt */}
        <section className="panel p-5 space-y-3">
          <h3 className="font-display text-lg font-bold text-tinta">Enviar prompt remoto</h3>
          <div className="flex flex-wrap gap-1.5">
            {TEMPLATES.map((t) => (
              <button
                key={t.label}
                type="button"
                onClick={() => {
                  setTitle(t.label);
                  setPrompt(t.prompt);
                }}
                className="rounded-full border border-humo bg-nube/60 px-2.5 py-1 text-[11px] font-semibold hover:border-morado hover:text-morado-texto"
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="grid sm:grid-cols-3 gap-2.5 text-xs">
            <input
              className="campo sm:col-span-2"
              placeholder="Título de la tarea (opcional)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <select
              className="campo"
              value={model}
              onChange={(e) => setModel(e.target.value as "flash_lite" | "flash" | "pro")}
            >
              <option value="flash">⚡ Flash</option>
              <option value="flash_lite">🪶 Flash Lite</option>
              <option value="pro">🧠 Pro</option>
            </select>
          </div>

          <textarea
            className="campo text-sm"
            rows={5}
            placeholder="Escribe el prompt que quieres que Antigravity ejecute en tu PC…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />

          <div className="flex justify-end">
            <button
              type="button"
              disabled={prompt.trim().length < 2 || sendPrompt.isPending}
              onClick={() => sendPrompt.mutate()}
              className="btn btn-primario !px-5 !py-2.5 text-xs font-bold disabled:opacity-50"
            >
              {sendPrompt.isPending ? "Enviando…" : "🚀 Enviar prompt a Antigravity"}
            </button>
          </div>
        </section>

        {/* Monitor en vivo */}
        <section className="panel p-5 flex flex-col gap-3 max-h-[30rem]">
          <div className="flex items-center justify-between gap-2 border-b border-humo pb-2">
            <div className="min-w-0">
              <h3 className="font-display text-lg font-bold text-tinta truncate">
                Monitor en vivo
              </h3>
              <p className="text-[11px] text-tinta-suave truncate">
                {activeConv ? activeConv.title : data?.active_transcript_conv_id || "Sin conversación seleccionada"}
              </p>
            </div>
            <span
              className={`insignia shrink-0 ${
                activeRunning ? "bg-[#4F46E5]/15 text-[#4F46E5]" : "bg-exito-tenue text-exito"
              }`}
            >
              {activeRunning ? "⚡ Ejecutando…" : "✓ Inactiva"}
            </span>
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1 text-xs">
            {(data?.active_transcript ?? []).length === 0 ? (
              <p className="text-tinta-suave text-center py-8">
                Aún no hay eventos en vivo para esta conversación.
              </p>
            ) : (
              data!.active_transcript.map((ev, idx) => (
                <div
                  key={`${ev.kind}-${idx}`}
                  className={`rounded-xl p-2.5 border ${
                    ev.kind === "user"
                      ? "bg-morado-tenue/20 border-morado/30"
                      : ev.kind === "tool"
                      ? "bg-nube/60 border-humo text-tinta-suave font-mono text-[11px]"
                      : "bg-superficie border-humo"
                  }`}
                >
                  <p className="font-bold text-[10px] uppercase tracking-wider mb-0.5 opacity-75">
                    {ev.kind === "user" ? "👤 Usuario" : ev.kind === "tool" ? `🛠️ ${ev.name || "Herramienta"}` : "🤖 Antigravity"}
                  </p>
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{ev.text || "—"}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Conversaciones locales */}
      <section className="panel p-5 space-y-3">
        <h3 className="font-display text-lg font-bold text-tinta">
          Conversaciones en Antigravity ({data?.conversations.length ?? 0})
        </h3>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-papel text-tinta-suave">
              <tr>
                <th className="p-2.5 text-left">Conversación</th>
                <th className="p-2.5 text-center">Estado</th>
                <th className="p-2.5 text-left">Última actividad</th>
                <th className="p-2.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-humo">
              {(data?.conversations ?? []).map((c) => {
                const isActive = c.id === data?.active_transcript_conv_id;
                const isRun = c.runState === "RUN_STATE_RUNNING";
                return (
                  <tr key={c.id} className={isActive ? "bg-morado-tenue/15" : ""}>
                    <td className="p-2.5">
                      <p className="font-semibold text-tinta">
                        {c.pinned ? "📌 " : ""}{c.starred ? "⭐ " : ""}{c.title}
                      </p>
                      <p className="text-[11px] text-tinta-suave font-mono">{c.id.slice(0, 8)}…</p>
                    </td>
                    <td className="p-2.5 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 font-bold ${
                          isRun ? "bg-[#4F46E5]/15 text-[#4F46E5]" : "bg-nube-hondo text-tinta-suave"
                        }`}
                      >
                        {isRun ? "Ejecutando" : "Lista"}
                      </span>
                    </td>
                    <td className="p-2.5 text-tinta-suave whitespace-nowrap">
                      {c.updateTime ? new Date(c.updateTime).toLocaleString("es-CL") : "—"}
                    </td>
                    <td className="p-2.5 text-right whitespace-nowrap space-x-2">
                      <button type="button" onClick={() => void watchConv(c.id)} className="font-bold text-morado-texto hover:underline">
                        👁️ Monitorear
                      </button>
                      <button type="button" onClick={() => void toggleAnnotation(c.id, { starred: !c.starred })} title="Destacar">
                        {c.starred ? "★" : "☆"}
                      </button>
                      <button type="button" onClick={() => void toggleAnnotation(c.id, { pinned: !c.pinned })} title="Fijar">
                        📌
                      </button>
                      <button type="button" onClick={() => void toggleAnnotation(c.id, { archived: true })} title="Archivar" className="text-tinta-suave hover:text-alerta">
                        🗄️
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Historial de prompts remotos */}
      <section className="panel p-5 space-y-3">
        <h3 className="font-display text-lg font-bold text-tinta">
          Historial de prompts remotos ({data?.jobs.length ?? 0})
        </h3>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-papel text-tinta-suave">
              <tr>
                <th className="p-2.5 text-left">#</th>
                <th className="p-2.5 text-left">Tipo / Prompt</th>
                <th className="p-2.5 text-center">Modelo</th>
                <th className="p-2.5 text-center">Estado</th>
                <th className="p-2.5 text-right">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-humo">
              {(data?.jobs ?? []).map((j) => (
                <tr key={j.id}>
                  <td className="p-2.5 font-mono">{j.id}</td>
                  <td className="p-2.5">
                    <p className="font-semibold text-tinta">{j.title || j.job_type}</p>
                    <p className="text-[11px] text-tinta-suave truncate max-w-md">
                      {j.result_summary || j.error_message || j.prompt_text || j.conversation_id || "—"}
                    </p>
                  </td>
                  <td className="p-2.5 text-center font-mono">{j.model}</td>
                  <td className="p-2.5 text-center">
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${
                        j.status === "completed"
                          ? "bg-exito-tenue text-exito"
                          : j.status === "error"
                          ? "bg-alerta-tenue text-alerta"
                          : "bg-amber-500/15 text-amber-700"
                      }`}
                    >
                      {j.status}
                    </span>
                  </td>
                  <td className="p-2.5 text-right space-x-2">
                    {j.conversation_id && (
                      <button type="button" onClick={() => void watchConv(j.conversation_id!)} className="text-morado-texto font-bold hover:underline">
                        Ver
                      </button>
                    )}
                    <button type="button" onClick={() => void deleteJob(j.id)} className="text-alerta hover:underline">
                      Borrar
                    </button>
                  </td>
                </tr>
              ))}
              {(data?.jobs ?? []).length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-tinta-suave">
                    Aún no se han enviado prompts desde el panel remoto.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
