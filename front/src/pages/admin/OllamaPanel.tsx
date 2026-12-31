import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface OllamaModelInfo {
  name: string;
  size_gb: number;
  parameter_size: string;
  quantization: string;
  family: string;
  context_length: number;
  capabilities?: string[];
}

interface OllamaConfig {
  base_url: string;
  has_auth_secret: boolean;
  auth_secret_masked: string | null;
  default_model: string;
  fallback_on_gemini_error: boolean;
  timeout_seconds: number;
  system_instruction: string;
  is_connected: boolean;
  installed_models: OllamaModelInfo[];
  last_test_ok: boolean | null;
  last_test_detail: string | null;
  last_test_at: string | null;
  total_requests: number;
  total_fallback_rescues: number;
  updated_at: string | null;
}

interface OllamaLogItem {
  id: number;
  source: string;
  model: string;
  title: string;
  prompt_preview: string;
  response_text: string;
  prompt_tokens: number;
  output_tokens: number;
  latency_ms: number;
  status: string;
  error_message: string | null;
  created_at: string | null;
}

interface OllamaStatusResponse {
  config: OllamaConfig;
  stats: {
    today_requests: number;
    today_rescues: number;
    total_requests: number;
    total_fallback_rescues: number;
    models_count: number;
    cost_usd: number;
  };
  recent_logs: OllamaLogItem[];
}

interface PromptResponse {
  text: string;
  model: string;
  prompt_tokens: number;
  output_tokens: number;
  total_tokens: number;
  latency_ms: number;
  source: string;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-CL", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function sourceBadge(source: string): { label: string; cls: string } {
  if (source === "gemini_fallback") {
    return { label: "🛡️ Respaldo Gemini", cls: "bg-exito-tenue text-exito" };
  }
  if (source === "n8n") {
    return { label: "🤖 n8n", cls: "bg-morado-tenue text-morado-texto" };
  }
  return { label: "💬 Manual", cls: "bg-nube-hondo text-tinta-suave" };
}

/* ── Tarjeta para IntegracionesTab ─────────────────────────── */

export function OllamaIntegrationCard({ onOpenTab }: { onOpenTab?: () => void }) {
  const queryClient = useQueryClient();
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const { data } = useQuery<OllamaStatusResponse>({
    queryKey: ["admin-ollama-status"],
    queryFn: async () => (await api.get("/admin/integrations/ollama/status")).data,
    refetchInterval: 30000,
  });

  const testMutation = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/ollama/test")).data,
    onSuccess: (res: { ok: boolean; detail: string }) => {
      setTestMsg({ ok: res.ok, text: res.detail });
      queryClient.invalidateQueries({ queryKey: ["admin-ollama-status"] });
    },
    onError: (err) => setTestMsg({ ok: false, text: mensajeError(err, "No se pudo probar Ollama.") }),
  });

  const cfg = data?.config;
  const connected = cfg?.is_connected ?? false;
  const fallbackOn = cfg?.fallback_on_gemini_error ?? true;
  const modelsCount = data?.stats.models_count ?? 0;
  const rescues = data?.stats.total_fallback_rescues ?? 0;

  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-slate-900 text-white text-2xl shadow-xs">
              🦙
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">Ollama Local (PC)</h3>
              <p className="text-xs text-tinta-suave">
                {cfg?.default_model ?? "mistral:7b"} · {modelsCount} modelo(s) · $0 CLP
              </p>
            </div>
          </div>

          <span className={`insignia ${connected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
            <span className={`inline-block h-1.5 w-1.5 rounded-full ${connected ? "bg-exito" : "bg-tinta-suave/60"}`} />
            {connected ? "Conectado" : "Desconectado"}
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Inferencia local gratuita en tu PC vía túnel autenticado (<code>ollama.alpacachino.com</code>). Rescata
          automáticamente llamadas de texto cuando Gemini devuelve 429 o 503.
        </p>

        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl bg-nube px-3 py-2">
            <div className="text-tinta-suave">Respaldo Gemini</div>
            <div className={`font-bold ${fallbackOn ? "text-exito" : "text-tinta-suave"}`}>
              {fallbackOn ? "Activado (429/503)" : "Desactivado"}
            </div>
          </div>
          <div className="rounded-xl bg-nube px-3 py-2">
            <div className="text-tinta-suave">Rescates totales</div>
            <div className="font-bold text-tinta">{rescues} consulta(s)</div>
          </div>
        </div>

        {testMsg && (
          <div
            className={`mt-3 rounded-xl px-3 py-2 text-xs ${
              testMsg.ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"
            }`}
          >
            {testMsg.text}
          </div>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => testMutation.mutate()}
          disabled={testMutation.isPending}
          className="btn btn-secundario !py-2 !px-3 text-xs"
        >
          {testMutation.isPending ? "Probando…" : "Probar puente"}
        </button>
        {onOpenTab && (
          <button type="button" onClick={onOpenTab} className="btn btn-primario !py-2 !px-3 text-xs">
            Abrir panel
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Pestaña Completa OllamaTab ────────────────────────────── */

const QUICK_PRESETS = [
  {
    label: "Copy Manga",
    title: "Copy rápido Manga",
    prompt:
      "Redacta un mensaje breve (máx 4 líneas) para Instagram anunciando Dragon Ball Super Tomo 9 disponible en Alpacachino Store con envíos por Blue Express y Starken.",
  },
  {
    label: "Respuesta Cliente",
    title: "Respuesta WhatsApp",
    prompt:
      "Responde cordialmente a un cliente que pregunta si un tomo sigue disponible y si enviamos a regiones. Indica entregas en Metro de Santiago y envíos por Blue Express/Starken.",
  },
  {
    label: "Evaluar Permuta",
    title: "Idea de permuta",
    prompt:
      "Un cliente ofrece permutar un tomo usado en buen estado de Chainsaw Man por uno de Jujutsu Kaisen. Dame 3 criterios breves y claros para evaluar la permuta de forma justa.",
  },
];

export default function OllamaTab() {
  const queryClient = useQueryClient();
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  const { data, isLoading } = useQuery<OllamaStatusResponse>({
    queryKey: ["admin-ollama-status"],
    queryFn: async () => (await api.get("/admin/integrations/ollama/status")).data,
    refetchInterval: 20000,
  });

  const cfg = data?.config;
  const stats = data?.stats;
  const models = cfg?.installed_models ?? [];
  const logs = data?.recent_logs ?? [];

  const [baseUrl, setBaseUrl] = useState("https://ollama.alpacachino.com");
  const [authSecret, setAuthSecret] = useState("");
  const [defaultModel, setDefaultModel] = useState("mistral:7b");
  const [timeoutSec, setTimeoutSec] = useState(45);
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [systemInst, setSystemInst] = useState("");

  useEffect(() => {
    if (!cfg) return;
    setBaseUrl(cfg.base_url);
    setDefaultModel(cfg.default_model);
    setTimeoutSec(cfg.timeout_seconds);
    setFallbackEnabled(cfg.fallback_on_gemini_error);
    setSystemInst(cfg.system_instruction);
  }, [cfg?.updated_at, cfg?.default_model, cfg?.base_url, cfg?.fallback_on_gemini_error, cfg?.timeout_seconds]);

  // Playground state
  const [promptText, setPromptText] = useState(QUICK_PRESETS[0].prompt);
  const [promptModel, setPromptModel] = useState("");
  const [promptTitle, setPromptTitle] = useState("Playground Ollama");
  const [responseJson, setResponseJson] = useState(false);
  const [lastReply, setLastReply] = useState<PromptResponse | null>(null);

  const saveMutation = useMutation({
    mutationFn: async (override?: Partial<{ default_model: string; fallback_on_gemini_error: boolean }>) => {
      const payload: Record<string, unknown> = {
        base_url: baseUrl.trim(),
        default_model: override?.default_model ?? defaultModel,
        fallback_on_gemini_error: override?.fallback_on_gemini_error ?? fallbackEnabled,
        timeout_seconds: timeoutSec,
        system_instruction: systemInst,
      };
      if (authSecret.trim()) payload.auth_secret = authSecret.trim();
      return (await api.put("/admin/integrations/ollama/config", payload)).data;
    },
    onSuccess: () => {
      setAuthSecret("");
      queryClient.invalidateQueries({ queryKey: ["admin-ollama-status"] });
      setAviso({ tono: "ok", texto: "Configuración de Ollama guardada correctamente." });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo guardar.") }),
  });

  const testMutation = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/ollama/test")).data,
    onSuccess: (res: { ok: boolean; detail: string }) => {
      queryClient.invalidateQueries({ queryKey: ["admin-ollama-status"] });
      setAviso({ tono: res.ok ? "ok" : "error", texto: res.detail });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error probando Ollama.") }),
  });

  const promptMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/ollama/prompt", {
          prompt: promptText,
          model: promptModel || defaultModel,
          title: promptTitle,
          response_json: responseJson,
        })
      ).data as PromptResponse,
    onSuccess: (res) => {
      setLastReply(res);
      queryClient.invalidateQueries({ queryKey: ["admin-ollama-status"] });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error ejecutando prompt en Ollama.") }),
  });

  const clearLogsMutation = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/ollama/logs/clear")).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-ollama-status"] });
      setAviso({ tono: "ok", texto: "Historial de Ollama limpiado." });
    },
  });

  const tokPerSec =
    lastReply && lastReply.latency_ms > 0
      ? ((lastReply.output_tokens / lastReply.latency_ms) * 1000).toFixed(1)
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-tinta flex items-center gap-2">
            <span>🦙</span> Ollama Local — Respaldo IA Gratuito
          </h2>
          <p className="mt-1 text-sm text-tinta-suave">
            Conectado vía túnel autenticado Cloudflare (<code>ollama.alpacachino.com</code>) sin exponer el puerto
            11434 ni gastar créditos de Antigravity o Gemini.
          </p>
        </div>
        <button
          type="button"
          onClick={() => testMutation.mutate()}
          disabled={testMutation.isPending}
          className="btn btn-primario text-xs"
        >
          {testMutation.isPending ? "Probando…" : "🔄 Probar conexión y refrescar modelos"}
        </button>
      </div>

      {aviso && (
        <Aviso tono={aviso.tono}>
          <div className="flex items-center justify-between gap-3">
            <span>{aviso.texto}</span>
            <button
              type="button"
              onClick={() => setAviso(null)}
              className="text-xs underline opacity-80 hover:opacity-100"
            >
              Cerrar
            </button>
          </div>
        </Aviso>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="panel p-4">
          <div className="text-xs text-tinta-suave">Estado del puente</div>
          <div className={`mt-1 font-display text-lg font-bold ${cfg?.is_connected ? "text-exito" : "text-alerta"}`}>
            {isLoading ? "…" : cfg?.is_connected ? "Online" : "Offline"}
          </div>
          <div className="mt-0.5 text-[11px] text-tinta-suave truncate">{cfg?.base_url}</div>
        </div>
        <div className="panel p-4">
          <div className="text-xs text-tinta-suave">Modelo activo</div>
          <div className="mt-1 font-display text-lg font-bold text-tinta truncate">
            {cfg?.default_model ?? "mistral:7b"}
          </div>
          <div className="mt-0.5 text-[11px] text-tinta-suave">Acción n8n #33: ollama.prompt</div>
        </div>
        <div className="panel p-4">
          <div className="text-xs text-tinta-suave">Modelos en PC</div>
          <div className="mt-1 font-display text-lg font-bold text-tinta">{stats?.models_count ?? 0}</div>
          <div className="mt-0.5 text-[11px] text-tinta-suave">Descargados localmente</div>
        </div>
        <div className="panel p-4">
          <div className="text-xs text-tinta-suave">Rescates de Gemini</div>
          <div className="mt-1 font-display text-lg font-bold text-exito">
            {stats?.total_fallback_rescues ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-tinta-suave">Hoy: {stats?.today_rescues ?? 0}</div>
        </div>
        <div className="panel p-4">
          <div className="text-xs text-tinta-suave">Costo estimado</div>
          <div className="mt-1 font-display text-lg font-bold text-morado-texto">$0 CLP</div>
          <div className="mt-0.5 text-[11px] text-tinta-suave">0 créditos · {stats?.total_requests ?? 0} consultas</div>
        </div>
      </div>

      {/* Configuración + Respaldo automático */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="panel p-6 space-y-4">
          <h3 className="font-display text-lg font-bold text-tinta">Configuración del puente autenticado</h3>

          <label className="block text-xs font-medium text-tinta-suave">
            URL del túnel / puente
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-sm text-tinta"
              placeholder="https://ollama.alpacachino.com"
            />
          </label>

          <label className="block text-xs font-medium text-tinta-suave">
            Secreto del puente (<code>X-Alpacachino-Ollama-Secret</code>)
            <input
              type="password"
              value={authSecret}
              onChange={(e) => setAuthSecret(e.target.value)}
              className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-sm text-tinta"
              placeholder={
                cfg?.has_auth_secret
                  ? `Configurado (${cfg.auth_secret_masked}) — dejar vacío para conservar`
                  : "Pega OLLAMA_BRIDGE_SECRET"
              }
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-tinta-suave">
              Modelo por defecto
              <select
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-sm text-tinta"
              >
                {models.length === 0 && <option value={defaultModel}>{defaultModel}</option>}
                {models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name} ({m.size_gb} GB)
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-medium text-tinta-suave">
              Timeout (segundos)
              <input
                type="number"
                min={5}
                max={115}
                value={timeoutSec}
                onChange={(e) => setTimeoutSec(Number(e.target.value) || 45)}
                className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-sm text-tinta"
              />
            </label>
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-humo bg-nube p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={fallbackEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                setFallbackEnabled(next);
                saveMutation.mutate({ fallback_on_gemini_error: next });
              }}
              className="mt-0.5 h-4 w-4 rounded border-humo text-morado"
            />
            <span className="text-xs leading-relaxed text-tinta">
              <strong>Respaldo automático cuando Gemini falle (429 / 503 / cuota agotada)</strong>
              <br />
              <span className="text-tinta-suave">
                Solo para consultas de texto (descripciones, respuestas a clientes, sinopsis, n8n). Las consultas con
                fotos de portadas siguen usando Gemini Vision.
              </span>
            </span>
          </label>

          <label className="block text-xs font-medium text-tinta-suave">
            Instrucción de sistema por defecto
            <textarea
              rows={3}
              value={systemInst}
              onChange={(e) => setSystemInst(e.target.value)}
              className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-xs text-tinta"
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => saveMutation.mutate(undefined)}
              disabled={saveMutation.isPending}
              className="btn btn-primario text-xs"
            >
              {saveMutation.isPending ? "Guardando…" : "Guardar configuración"}
            </button>
          </div>
          {cfg?.last_test_detail && (
            <p className={`text-[11px] ${cfg.last_test_ok ? "text-exito" : "text-alerta"}`}>
              Última verificación ({fmtDate(cfg.last_test_at)}): {cfg.last_test_detail}
            </p>
          )}
        </div>

        {/* Playground interactivo */}
        <div className="panel p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-lg font-bold text-tinta">Probar Ollama Local (0 créditos)</h3>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setPromptText(p.prompt);
                    setPromptTitle(p.title);
                  }}
                  className="rounded-lg border border-humo bg-nube px-2.5 py-1 text-[11px] font-medium text-tinta hover:border-morado"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-tinta-suave">
              Modelo para esta prueba
              <select
                value={promptModel || defaultModel}
                onChange={(e) => setPromptModel(e.target.value)}
                className="mt-1 w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-xs text-tinta"
              >
                {models.length === 0 && <option value={defaultModel}>{defaultModel}</option>}
                {models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-xs text-tinta-suave mt-5 cursor-pointer">
              <input
                type="checkbox"
                checked={responseJson}
                onChange={(e) => setResponseJson(e.target.checked)}
                className="h-4 w-4 rounded border-humo"
              />
              Forzar salida JSON (<code>format: json</code>)
            </label>
          </div>

          <textarea
            rows={4}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            className="w-full rounded-xl border border-humo bg-superficie px-3 py-2 text-sm text-tinta"
            placeholder="Escribe una consulta para ejecutar en tu PC..."
          />

          <button
            type="button"
            onClick={() => promptMutation.mutate()}
            disabled={promptMutation.isPending || !promptText.trim()}
            className="btn btn-primario text-xs"
          >
            {promptMutation.isPending ? "Generando en tu PC…" : "⚡ Ejecutar en Ollama Local"}
          </button>

          {lastReply && (
            <div className="rounded-xl border border-humo bg-nube p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tinta-suave">
                <span>
                  <strong className="text-tinta">{lastReply.model}</strong> · {lastReply.latency_ms} ms
                  {tokPerSec ? ` · ${tokPerSec} tok/s` : ""}
                </span>
                <span>
                  {lastReply.prompt_tokens} in / {lastReply.output_tokens} out · $0.00
                </span>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-sm text-tinta leading-relaxed">
                {lastReply.text}
              </pre>
            </div>
          )}
        </div>
      </div>

      {/* Modelos instalados */}
      <div className="panel p-6">
        <h3 className="font-display text-lg font-bold text-tinta mb-3">Modelos instalados en tu PC</h3>
        {models.length === 0 ? (
          <p className="text-sm text-tinta-suave">
            Aún no hay modelos cacheados. Haz clic en <strong>Probar conexión y refrescar modelos</strong>.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {models.map((m) => {
              const isDefault = m.name === cfg?.default_model;
              return (
                <div
                  key={m.name}
                  className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${
                    isDefault ? "border-morado bg-morado-tenue/30" : "border-humo bg-superficie"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-tinta">{m.name}</span>
                      {isDefault && <span className="insignia bg-morado-tenue text-morado-texto">Por defecto</span>}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-1 text-xs text-tinta-suave">
                      <span>Tamaño: {m.size_gb} GB</span>
                      <span>Params: {m.parameter_size || "—"}</span>
                      <span>Quant: {m.quantization || "—"}</span>
                      <span>Ctx: {m.context_length ? m.context_length.toLocaleString("es-CL") : "—"}</span>
                    </div>
                  </div>
                  {!isDefault && (
                    <button
                      type="button"
                      onClick={() => {
                        setDefaultModel(m.name);
                        saveMutation.mutate({ default_model: m.name });
                      }}
                      className="btn btn-secundario !py-1.5 !px-3 text-xs self-start"
                    >
                      Usar por defecto
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Historial de uso */}
      <div className="panel p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h3 className="font-display text-lg font-bold text-tinta">Historial reciente</h3>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => clearLogsMutation.mutate()}
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
            >
              Limpiar historial
            </button>
          )}
        </div>

        {logs.length === 0 ? (
          <p className="text-sm text-tinta-suave">Aún no hay consultas registradas en Ollama.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-humo text-tinta-suave">
                  <th className="py-2 pr-3">Origen</th>
                  <th className="py-2 pr-3">Modelo</th>
                  <th className="py-2 pr-3">Consulta</th>
                  <th className="py-2 pr-3">Tokens</th>
                  <th className="py-2 pr-3">Latencia</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2">Fecha</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => {
                  const badge = sourceBadge(log.source);
                  return (
                    <tr key={log.id} className="border-b border-humo/60 align-top">
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span className={`insignia ${badge.cls}`}>{badge.label}</span>
                      </td>
                      <td className="py-2.5 pr-3 font-medium text-tinta whitespace-nowrap">{log.model}</td>
                      <td className="py-2.5 pr-3 max-w-[320px]">
                        <div className="font-medium text-tinta truncate">{log.title}</div>
                        <div className="text-tinta-suave truncate">{log.error_message || log.prompt_preview}</div>
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        {log.prompt_tokens + log.output_tokens}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{log.latency_ms} ms</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span
                          className={`insignia ${
                            log.status === "ok" ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"
                          }`}
                        >
                          {log.status}
                        </span>
                      </td>
                      <td className="py-2.5 whitespace-nowrap text-tinta-suave">{fmtDate(log.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
