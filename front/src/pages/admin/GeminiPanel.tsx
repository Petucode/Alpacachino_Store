import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";
import { GoogleAiStudioManager } from "./GoogleAiStudioPanel";

/* ── Tipos ─────────────────────────────────────────────────── */

interface GeminiModelInfo {
  id: string;
  label: string;
  tier: string;
  speed: string;
  input_usd_per_1m: number;
  output_usd_per_1m: number;
  default_rpd_free: number;
  note: string;
}

interface GeminiProfile {
  id: number;
  label: string;
  has_api_key: boolean;
  api_key_masked: string | null;
  tier: "free" | "paid";
  default_model: string;
  system_instruction: string;
  daily_request_limit: number;
  daily_token_limit: number;
  monthly_budget_usd: number;
  external_used_usd: number;
  is_active: boolean;
  is_connected: boolean;
  last_test_ok: boolean | null;
  last_test_detail: string | null;
  available_models: string[];
  updated_at: string | null;
  today_requests: number;
  remaining_requests_today: number;
}

interface GeminiUsage {
  profile_id: number;
  tier: "free" | "paid";
  today_requests: number;
  today_ok_requests: number;
  today_rate_limited: number;
  today_prompt_tokens: number;
  today_output_tokens: number;
  today_thought_tokens: number;
  today_total_tokens: number;
  today_cost_usd: number;
  month_requests: number;
  month_total_tokens: number;
  month_cost_usd: number;
  external_used_usd: number;
  total_month_usd: number;
  daily_request_limit: number;
  remaining_requests_today: number;
  pct_requests_used: number;
  daily_token_limit: number;
  remaining_tokens_today: number;
  pct_tokens_used: number;
  monthly_budget_usd: number;
  remaining_budget_usd: number;
  pct_budget_used: number;
  remaining_pct_primary: number;
}

interface GeminiLogItem {
  id: number;
  profile_id: number;
  profile_label: string;
  model: string;
  title: string | null;
  prompt_preview: string;
  response_text: string;
  prompt_tokens: number;
  output_tokens: number;
  thought_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  status: string;
  error_message: string | null;
  created_at: string | null;
}

interface GeminiStatusResponse {
  active_profile: GeminiProfile;
  profiles: GeminiProfile[];
  usage: GeminiUsage;
  global_usage: {
    today_requests: number;
    today_total_tokens: number;
    today_cost_usd: number;
    month_requests: number;
    month_total_tokens: number;
    month_cost_usd: number;
  };
  model_catalog: GeminiModelInfo[];
  recent_logs: GeminiLogItem[];
  links: {
    api_keys: string;
    usage_dashboard: string;
    pricing: string;
  };
}

interface ChatMessage {
  id: string;
  role: "user" | "model";
  text: string;
  model?: string;
  prompt_tokens?: number;
  output_tokens?: number;
  thought_tokens?: number;
  estimated_cost_usd?: number;
  paid_equivalent_usd?: number;
  latency_ms?: number;
}

/* ── Helpers UI ────────────────────────────────────────────── */

function GeminiIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2c.2 5.4 4.6 9.8 10 10-5.4.2-9.8 4.6-10 10-.2-5.4-4.6-9.8-10-10 5.4-.2 9.8-4.6 10-10z" />
    </svg>
  );
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(4)}`;
}

function barColorByRemaining(remainingPct: number): string {
  if (remainingPct > 40) return "bg-exito";
  if (remainingPct > 15) return "bg-amber-500";
  return "bg-alerta";
}

const PROMPT_TEMPLATES = [
  {
    label: "📸 Copy para Instagram / Marketplace",
    prompt:
      "Redacta un copy atractivo para publicar en Instagram y Facebook Marketplace un lote de mangas usados en excelente estado de Alpacachino Store (Chile). Incluye gancho corto, detalles claros, llamado a la acción y 6 hashtags relevantes.",
  },
  {
    label: "📊 Analizar catálogo y sugerir ofertas",
    prompt:
      "Con el contexto actual de mi tienda Alpacachino Store, dime 5 acciones concretas para mejorar ventas, rotar el stock disponible y armar combos atractivos para coleccionistas en Chile.",
  },
  {
    label: "💬 Redactar respuesta a cliente",
    prompt:
      "Redacta una respuesta amable y profesional en español chileno para un cliente que pregunta si un tomo está disponible, si hacemos envíos por Blue Express/Starken a regiones y si aceptamos permuta.",
  },
  {
    label: "📦 Ideas de packs y promociones",
    prompt:
      "Propón 4 ideas de packs promocionales o campañas cortas para aumentar el ticket promedio en una tienda de mangas y cómics en Chile.",
  },
];

/* ── Tarjeta para IntegracionesTab ─────────────────────────── */

export function GeminiIntegrationCard({ onOpenTab }: { onOpenTab?: () => void }) {
  const { data } = useQuery({
    queryKey: ["admin-gemini-status"],
    queryFn: async () => (await api.get("/admin/integrations/gemini/status")).data as GeminiStatusResponse,
    refetchInterval: 20000,
  });

  const active = data?.active_profile;
  const usage = data?.usage;
  const isConnected = Boolean(active?.has_api_key);
  const reqRemPct =
    usage && usage.daily_request_limit > 0
      ? Math.max(0, Math.min(100, Math.round((usage.remaining_requests_today / usage.daily_request_limit) * 100)))
      : 100;
  const primaryRemPct = usage?.remaining_pct_primary ?? 100;

  return (
    <div className="panel p-6 flex flex-col justify-between gap-4 border border-humo">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-2xl shrink-0"
              style={{
                background: "linear-gradient(135deg, rgba(66,133,244,0.16) 0%, rgba(161,66,244,0.16) 100%)",
                color: "#4285F4",
              }}
            >
              <GeminiIcon className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-base font-extrabold text-tinta">
                Google Gemini API (Agente Propio)
              </h3>
              <p className="text-[11px] text-tinta-suave">
                {active ? `${active.label} · ${active.tier === "paid" ? "Plan Pago" : "Plan Gratis"}` : "Sin configurar"}
              </p>
            </div>
          </div>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold shrink-0 ${
              isConnected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            {isConnected ? "• Conectado" : "• Sin API Key"}
          </span>
        </div>

        <p className="text-xs text-tinta-suave leading-relaxed">
          Conecta tu propia API Key de Google AI Studio para usar Gemini directo desde el panel sin gastar créditos de Antigravity, con medidor en vivo de solicitudes, tokens y presupuesto restante.
        </p>

        {active && usage && (
          <div className="rounded-xl border border-humo bg-nube/60 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-tinta-suave">
                Modelo: <b className="text-tinta font-mono">{active.default_model}</b>
              </span>
              <span className="text-tinta-suave">
                Key: <b className="text-tinta font-mono">{active.api_key_masked ?? "—"}</b>
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-tinta">Cuota / Créditos restantes</span>
                <span className="font-bold text-tinta">{primaryRemPct}%</span>
              </div>
              <div className="h-2 w-full rounded-full bg-nube-hondo overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${barColorByRemaining(primaryRemPct)}`}
                  style={{ width: `${primaryRemPct}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tinta-suave">
              <span>
                Hoy: <b className="text-tinta">{usage.remaining_requests_today}</b> / {usage.daily_request_limit} reqs restantes ({reqRemPct}%)
              </span>
              {active.tier === "paid" ? (
                <span>
                  Mes: <b className="text-tinta">{fmtUsd(usage.remaining_budget_usd)}</b> / {fmtUsd(usage.monthly_budget_usd)} USD
                </span>
              ) : (
                <span>
                  Tokens hoy: <b className="text-tinta">{fmtTokens(usage.remaining_tokens_today)}</b> rest. · <b className="text-exito">$0.00</b>
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-humo/60">
        {onOpenTab && (
          <button type="button" onClick={onOpenTab} className="btn btn-primario !py-2 !px-4 text-xs flex-1">
            ✨ Abrir Consola Gemini
          </button>
        )}
        <a
          href={data?.links?.usage_dashboard ?? "https://aistudio.google.com/usage"}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secundario !py-2 !px-3 text-xs"
        >
          Google AI Studio ↗
        </a>
      </div>
    </div>
  );
}

/* ── Pestaña Principal: Consola Gemini ─────────────────────── */

export default function GeminiTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"chat" | "aistudio" | "config" | "history">("chat");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  // Chat state
  const [selectedModel, setSelectedModel] = useState("gemini-4-hydrogen");
  const [includeStoreContext, setIncludeStoreContext] = useState(true);
  const [promptText, setPromptText] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [healthResults, setHealthResults] = useState<
    Array<{ model: string; ok: boolean; status_code: number; latency_ms: number; reply: string; detail: string }> | null
  >(null);
  const [recommendedModel, setRecommendedModel] = useState<string | null>(null);

  // Profile editor state
  const [editingProfileId, setEditingProfileId] = useState<number | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [form, setForm] = useState({
    label: "",
    api_key: "",
    tier: "free" as "free" | "paid",
    default_model: "gemini-4-hydrogen",
    system_instruction: "",
    daily_request_limit: 250,
    daily_token_limit: 1_000_000,
    monthly_budget_usd: 5.0,
    external_used_usd: 0.0,
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-gemini-status"],
    queryFn: async () => (await api.get("/admin/integrations/gemini/status")).data as GeminiStatusResponse,
    refetchInterval: 20000,
  });

  const activeProfile = data?.active_profile;
  const profiles = data?.profiles ?? [];
  const usage = data?.usage;
  const modelCatalog = data?.model_catalog ?? [];
  const recentLogs = data?.recent_logs ?? [];

  // Sincronizar modelo elegido con el perfil activo cuando carga
  useEffect(() => {
    if (activeProfile?.default_model) {
      setSelectedModel(activeProfile.default_model);
    }
    if (activeProfile && editingProfileId === null && !creatingNew) {
      setEditingProfileId(activeProfile.id);
      setForm({
        label: activeProfile.label,
        api_key: "",
        tier: activeProfile.tier,
        default_model: activeProfile.default_model,
        system_instruction: activeProfile.system_instruction,
        daily_request_limit: activeProfile.daily_request_limit,
        daily_token_limit: activeProfile.daily_token_limit,
        monthly_budget_usd: activeProfile.monthly_budget_usd,
        external_used_usd: activeProfile.external_used_usd,
      });
    }
  }, [activeProfile, editingProfileId, creatingNew]);

  // Combinar catálogo curado + modelos vivos devueltos por Google API
  const allModelOptions = useMemo(() => {
    const known = new Set(modelCatalog.map((m) => m.id));
    const extras = (activeProfile?.available_models ?? []).filter((id) => !known.has(id));
    return { catalog: modelCatalog, extras };
  }, [modelCatalog, activeProfile]);

  const loadProfileIntoForm = (p: GeminiProfile) => {
    setCreatingNew(false);
    setEditingProfileId(p.id);
    setShowKey(false);
    setForm({
      label: p.label,
      api_key: "",
      tier: p.tier,
      default_model: p.default_model,
      system_instruction: p.system_instruction,
      daily_request_limit: p.daily_request_limit,
      daily_token_limit: p.daily_token_limit,
      monthly_budget_usd: p.monthly_budget_usd,
      external_used_usd: p.external_used_usd,
    });
  };

  const refreshStatus = () => qc.invalidateQueries({ queryKey: ["admin-gemini-status"] });

  const activateMut = useMutation({
    mutationFn: async (profileId: number) =>
      (await api.post(`/admin/integrations/gemini/profiles/${profileId}/activate`)).data,
    onSuccess: (_, profileId) => {
      const p = profiles.find((x) => x.id === profileId);
      if (p) {
        setSelectedModel(p.default_model);
        loadProfileIntoForm(p);
      }
      setAviso({ tono: "ok", texto: `Cuenta activa cambiada a «${p?.label ?? profileId}».` });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo cambiar de cuenta.") }),
  });

  const saveProfileMut = useMutation({
    mutationFn: async () => {
      if (creatingNew) {
        return (
          await api.post("/admin/integrations/gemini/profiles", {
            label: form.label.trim() || "Nueva cuenta Gemini",
            api_key: form.api_key.trim() || undefined,
            tier: form.tier,
            default_model: form.default_model,
            system_instruction: form.system_instruction,
            daily_request_limit: Number(form.daily_request_limit) || 250,
            daily_token_limit: Number(form.daily_token_limit) || 1_000_000,
            monthly_budget_usd: Number(form.monthly_budget_usd) || 0,
            external_used_usd: Number(form.external_used_usd) || 0,
            activate: true,
          })
        ).data as { ok: boolean; profile: GeminiProfile };
      }
      const targetId = editingProfileId ?? activeProfile?.id;
      const payload: Record<string, unknown> = {
        label: form.label.trim() || undefined,
        tier: form.tier,
        default_model: form.default_model,
        system_instruction: form.system_instruction,
        daily_request_limit: Number(form.daily_request_limit) || 250,
        daily_token_limit: Number(form.daily_token_limit) || 1_000_000,
        monthly_budget_usd: Number(form.monthly_budget_usd) || 0,
        external_used_usd: Number(form.external_used_usd) || 0,
      };
      if (form.api_key.trim()) payload.api_key = form.api_key.trim();
      return (await api.put(`/admin/integrations/gemini/profiles/${targetId}`, payload)).data as {
        ok: boolean;
        profile: GeminiProfile;
      };
    },
    onSuccess: (res) => {
      setCreatingNew(false);
      setEditingProfileId(res.profile.id);
      setForm((prev) => ({ ...prev, api_key: "" }));
      setAviso({ tono: "ok", texto: `Configuración guardada para «${res.profile.label}».` });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo guardar la configuración.") }),
  });

  const testMut = useMutation({
    mutationFn: async (profileId?: number) => {
      const qs = profileId ? `?profile_id=${profileId}` : "";
      return (await api.post(`/admin/integrations/gemini/test${qs}`)).data as {
        ok: boolean;
        detail: string;
        models_count: number;
      };
    },
    onSuccess: (res) => {
      setAviso({
        tono: res.ok ? "ok" : "error",
        texto: res.ok ? `✅ ${res.detail}` : `❌ ${res.detail}`,
      });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error al probar la API Key.") }),
  });

  const deleteProfileMut = useMutation({
    mutationFn: async (profileId: number) =>
      (await api.delete(`/admin/integrations/gemini/profiles/${profileId}`)).data as { mode: string },
    onSuccess: (res) => {
      setEditingProfileId(null);
      setCreatingNew(false);
      setAviso({
        tono: "ok",
        texto: res.mode === "disconnected" ? "API Key desconectada." : "Perfil eliminado correctamente.",
      });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo eliminar/desconectar.") }),
  });

  const sendPromptMut = useMutation({
    mutationFn: async (textToSend: string) => {
      const historyPayload = messages.slice(-10).map((m) => ({
        role: m.role,
        text: m.text,
      }));
      return (
        await api.post(
          "/admin/integrations/gemini/prompt",
          {
            prompt: textToSend,
            model: selectedModel,
            include_store_context: includeStoreContext,
            history: historyPayload,
            profile_id: activeProfile?.id,
          },
          { timeout: 95000 }
        )
      ).data as {
        ok: boolean;
        model: string;
        response_text: string;
        usage: {
          prompt_tokens: number;
          output_tokens: number;
          thought_tokens: number;
          total_tokens: number;
          estimated_cost_usd: number;
          paid_equivalent_usd: number;
          latency_ms: number;
        };
      };
    },
    onSuccess: (res) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}`,
          role: "model",
          text: res.response_text,
          model: res.model,
          prompt_tokens: res.usage.prompt_tokens,
          output_tokens: res.usage.output_tokens,
          thought_tokens: res.usage.thought_tokens,
          estimated_cost_usd: res.usage.estimated_cost_usd,
          paid_equivalent_usd: res.usage.paid_equivalent_usd,
          latency_ms: res.usage.latency_ms,
        },
      ]);
      refreshStatus();
    },
    onError: (err) => {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo obtener respuesta de Gemini.") });
      refreshStatus();
    },
  });

  const deleteLogMut = useMutation({
    mutationFn: async (logId: number) => api.delete(`/admin/integrations/gemini/logs/${logId}`),
    onSuccess: () => refreshStatus(),
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo borrar el registro.") }),
  });

  const clearLogsMut = useMutation({
    mutationFn: async () => api.post("/admin/integrations/gemini/logs/clear"),
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Historial y contadores locales reiniciados." });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo limpiar el historial.") }),
  });

  const healthCheckMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/gemini/health-check")).data as {
        ok: boolean;
        recommended_model: string | null;
        results: Array<{ model: string; ok: boolean; status_code: number; latency_ms: number; reply: string; detail: string }>;
      },
    onSuccess: (res) => {
      setHealthResults(res.results);
      setRecommendedModel(res.recommended_model);
      setAviso({
        tono: res.recommended_model ? "ok" : "error",
        texto: res.recommended_model
          ? `Prueba en vivo completada. Modelo recomendado más rápido: ${res.recommended_model}`
          : "Ningún modelo respondió OK en este momento.",
      });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo ejecutar la prueba de modelos.") }),
  });

  const setDefaultModelMut = useMutation({
    mutationFn: async (modelId: string) =>
      api.put("/admin/integrations/gemini/config", { default_model: modelId }),
    onSuccess: (_, modelId) => {
      setSelectedModel(modelId);
      setAviso({ tono: "ok", texto: `Modelo predeterminado cambiado a ${modelId}.` });
      refreshStatus();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo cambiar el modelo.") }),
  });

  const handleSend = () => {
    const clean = promptText.trim();
    if (!clean || sendPromptMut.isPending) return;
    if (!activeProfile?.has_api_key) {
      setAviso({ tono: "error", texto: "Primero conecta una API Key en 'API Keys y Cuotas'." });
      setSubTab("config");
      return;
    }
    setAviso(null);
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: clean }]);
    setPromptText("");
    sendPromptMut.mutate(clean);
  };

  if (isLoading) return <p className="text-sm text-tinta-suave">Cargando consola Gemini...</p>;
  if (error || !data || !activeProfile || !usage) {
    return <p className="text-sm text-alerta">No se pudo cargar la integración con Google Gemini.</p>;
  }

  const reqRemPct =
    usage.daily_request_limit > 0
      ? Math.max(0, Math.min(100, Math.round((usage.remaining_requests_today / usage.daily_request_limit) * 100)))
      : 0;
  const tokRemPct =
    usage.daily_token_limit > 0
      ? Math.max(0, Math.min(100, Math.round((usage.remaining_tokens_today / usage.daily_token_limit) * 100)))
      : 0;
  const budgetRemPct =
    usage.monthly_budget_usd > 0
      ? Math.max(0, Math.min(100, Math.round((usage.remaining_budget_usd / usage.monthly_budget_usd) * 100)))
      : 0;

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-2xl shrink-0"
            style={{
              background: "linear-gradient(135deg, rgba(66,133,244,0.18) 0%, rgba(161,66,244,0.18) 100%)",
              color: "#4285F4",
            }}
          >
            <GeminiIcon className="h-6 w-6" />
          </div>
          <div>
            <h2 className="font-display text-xl font-extrabold text-tinta sm:text-2xl">
              Google Gemini API — Consola y Créditos
            </h2>
            <p className="text-xs sm:text-sm text-tinta-suave">
              Usa tu propia cuota de Gemini API separada de Antigravity. Cambia de cuenta o modelo cuando quieras.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {profiles.length > 0 && (
            <select
              className="campo !py-1.5 !text-xs min-w-[200px]"
              value={activeProfile.id}
              onChange={(e) => activateMut.mutate(Number(e.target.value))}
              aria-label="Seleccionar cuenta Gemini activa"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.has_api_key ? "🟢" : "⚪"} {p.label} ({p.remaining_requests_today} req rest.)
                </option>
              ))}
            </select>
          )}
          <a
            href={data.links.usage_dashboard}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
          >
            Uso oficial AI Studio ↗
          </a>
          <a
            href={data.links.api_keys}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
          >
            Mis API Keys ↗
          </a>
        </div>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      {/* Integraciones activas de Gemini en toda la tienda */}
      <div className="panel p-4 border border-morado/30 bg-morado-tenue/20 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-bold text-tinta flex items-center gap-1.5">
            <GeminiIcon className="h-4 w-4 text-morado" />
            Integraciones activas de Gemini en tu tienda (0 créditos de Antigravity)
          </p>
          {activeProfile.has_api_key && (
            <button
              type="button"
              disabled={healthCheckMut.isPending}
              onClick={() => healthCheckMut.mutate()}
              className="rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-60"
            >
              {healthCheckMut.isPending ? "🧪 Probando modelos…" : "🧪 Probar modelos en vivo"}
            </button>
          )}
          {!activeProfile.has_api_key && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSubTab("aistudio")}
                className="rounded-full bg-sky-600 px-3 py-1 text-[11px] font-bold text-white hover:opacity-90"
              >
                ☁️ Gestionar desde AI Studio
              </button>
              <button
                type="button"
                onClick={() => setSubTab("config")}
                className="rounded-full bg-alerta px-3 py-1 text-[11px] font-bold text-white hover:opacity-90"
              >
                ⚠️ Pegar API Key manual
              </button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-[11px]">
          {[
            { icon: "👁️", title: "Visión de Tomos", desc: "Lee todas las fotos del pack, editorial, idioma y coordenadas X." },
            { icon: "📖", title: "Sinopsis y Ficha", desc: "Sinopsis en español, autor, géneros y links Whakoom/ListadoManga." },
            { icon: "💰", title: "Precios Buscalibre", desc: "Busca precios CLP y URLs reales con tu código de afiliado." },
            { icon: "✨", title: "Descripciones [Santiago]", desc: "Redacta copy listo para Web, Marketplace, IG y Página FB." },
            { icon: "💬", title: "Respuestas Chat/Correo", desc: "Sugiere respuestas con stock y precio real de Supabase." },
          ].map((f) => (
            <div key={f.title} className="rounded-lg border border-humo bg-superficie p-2.5 space-y-0.5">
              <p className="font-bold text-tinta">{f.icon} {f.title}</p>
              <p className="text-tinta-suave leading-snug">{f.desc}</p>
            </div>
          ))}
        </div>
        {healthResults && (
          <div className="rounded-xl border border-humo bg-superficie p-3 space-y-2 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-tinta">
                Resultados de prueba rápida en vivo {recommendedModel ? `· Recomendado: ${recommendedModel}` : ""}
              </span>
              <button type="button" onClick={() => setHealthResults(null)} className="text-tinta-suave hover:text-tinta">
                ✕
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {healthResults.map((hr) => (
                <div
                  key={hr.model}
                  className={`rounded-lg border p-2 flex items-center justify-between gap-2 ${
                    hr.ok ? "border-exito/40 bg-exito-tenue/40" : "border-alerta/40 bg-alerta-tenue/40"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-mono font-bold text-tinta truncate">
                      {hr.ok ? "🟢" : "🔴"} {hr.model}
                    </p>
                    <p className="text-[10px] text-tinta-suave truncate">
                      HTTP {hr.status_code || "ERR"} · {(hr.latency_ms / 1000).toFixed(1)}s · {hr.ok ? hr.reply : hr.detail}
                    </p>
                  </div>
                  {hr.ok && activeProfile.default_model !== hr.model && (
                    <button
                      type="button"
                      disabled={setDefaultModelMut.isPending}
                      onClick={() => setDefaultModelMut.mutate(hr.model)}
                      className="rounded bg-morado px-2 py-0.5 text-[10px] font-bold text-white shrink-0"
                    >
                      Usar
                    </button>
                  )}
                  {hr.ok && activeProfile.default_model === hr.model && (
                    <span className="text-[10px] font-bold text-exito shrink-0">Activo</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Panel de Créditos / Cuota Restante */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="panel p-4 space-y-2 border border-humo">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-tinta-suave">Créditos / Cuota Restante</span>
            <span className="rounded-full bg-nube-hondo px-2 py-0.5 text-[10px] font-bold text-tinta">
              {activeProfile.tier === "paid" ? "Plan Pago" : "Plan Gratis"}
            </span>
          </div>
          <p className="font-display text-3xl font-extrabold text-tinta">
            {usage.remaining_pct_primary}%
          </p>
          <div className="h-2 w-full rounded-full bg-nube-hondo overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${barColorByRemaining(usage.remaining_pct_primary)}`}
              style={{ width: `${usage.remaining_pct_primary}%` }}
            />
          </div>
          <p className="text-[11px] text-tinta-suave">
            {activeProfile.has_api_key
              ? `Key activa: ${activeProfile.api_key_masked}`
              : "Agrega tu API Key para empezar"}
          </p>
        </div>

        <div className="panel p-4 space-y-2 border border-humo">
          <span className="text-xs font-semibold text-tinta-suave">Solicitudes Hoy (RPD)</span>
          <p className="font-display text-2xl font-extrabold text-tinta">
            {usage.remaining_requests_today} <span className="text-xs font-normal text-tinta-suave">rest.</span>
          </p>
          <div className="h-2 w-full rounded-full bg-nube-hondo overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${barColorByRemaining(reqRemPct)}`}
              style={{ width: `${reqRemPct}%` }}
            />
          </div>
          <p className="text-[11px] text-tinta-suave">
            Usadas: <b>{usage.today_requests}</b> / {usage.daily_request_limit}
            {usage.today_rate_limited > 0 ? ` · ${usage.today_rate_limited} con 429` : ""}
          </p>
        </div>

        <div className="panel p-4 space-y-2 border border-humo">
          <span className="text-xs font-semibold text-tinta-suave">Tokens Hoy</span>
          <p className="font-display text-2xl font-extrabold text-tinta">
            {fmtTokens(usage.remaining_tokens_today)} <span className="text-xs font-normal text-tinta-suave">rest.</span>
          </p>
          <div className="h-2 w-full rounded-full bg-nube-hondo overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${barColorByRemaining(tokRemPct)}`}
              style={{ width: `${tokRemPct}%` }}
            />
          </div>
          <p className="text-[11px] text-tinta-suave">
            In: <b>{fmtTokens(usage.today_prompt_tokens)}</b> · Out: <b>{fmtTokens(usage.today_output_tokens)}</b>
            {usage.today_thought_tokens > 0 ? ` · Think: ${fmtTokens(usage.today_thought_tokens)}` : ""}
          </p>
        </div>

        <div className="panel p-4 space-y-2 border border-humo">
          <span className="text-xs font-semibold text-tinta-suave">Presupuesto Mensual USD</span>
          {activeProfile.tier === "paid" ? (
            <>
              <p className="font-display text-2xl font-extrabold text-tinta">
                {fmtUsd(usage.remaining_budget_usd)} <span className="text-xs font-normal text-tinta-suave">rest.</span>
              </p>
              <div className="h-2 w-full rounded-full bg-nube-hondo overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${barColorByRemaining(budgetRemPct)}`}
                  style={{ width: `${budgetRemPct}%` }}
                />
              </div>
              <p className="text-[11px] text-tinta-suave">
                Gastado: <b>{fmtUsd(usage.total_month_usd)}</b> / {fmtUsd(usage.monthly_budget_usd)} USD
              </p>
            </>
          ) : (
            <>
              <p className="font-display text-2xl font-extrabold text-exito">$0.00 USD</p>
              <div className="h-2 w-full rounded-full bg-exito-tenue overflow-hidden">
                <div className="h-full w-full rounded-full bg-exito/50" />
              </div>
              <p className="text-[11px] text-tinta-suave">
                {usage.month_requests} consultas este mes · {fmtTokens(usage.month_total_tokens)} tokens
              </p>
            </>
          )}
        </div>
      </div>

      <p className="text-[11px] text-tinta-suave bg-nube/60 border border-humo rounded-xl px-3.5 py-2">
        ℹ️ Google no expone el saldo de facturación por API. Este medidor calcula tu uso exacto en tiempo real usando los metadatos reales (<code className="font-mono">usageMetadata</code>) de cada respuesta y se compara contra tus límites configurados en <b>API Keys y Cuotas</b>. Para el saldo oficial de Google Cloud / AI Studio, abre{" "}
        <a href={data.links.usage_dashboard} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
          aistudio.google.com/usage ↗
        </a>.
      </p>

      {/* Sub-pestañas */}
      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "chat" as const, label: "💬 Chat / Consola IA" },
          { id: "aistudio" as const, label: "☁️ Google AI Studio (API Keys)" },
          { id: "config" as const, label: `⚙️ API Keys y Cuotas (${profiles.length})` },
          { id: "history" as const, label: `📜 Historial de Uso (${recentLogs.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-4 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
              subTab === t.id
                ? "border-morado text-morado-texto"
                : "border-transparent text-tinta-suave hover:text-tinta"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── SUBTAB: GOOGLE AI STUDIO ─────────────────────────── */}
      {subTab === "aistudio" && <GoogleAiStudioManager />}

      {/* ── SUBTAB: CHAT ─────────────────────────────────────── */}
      {subTab === "chat" && (
        <div className="panel p-5 space-y-4 border border-humo">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-tinta-suave">Modelo:</label>
                <select
                  className="campo !py-1.5 !text-xs min-w-[260px]"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                >
                  <optgroup label="Modelos actuales recomendados">
                    {allModelOptions.catalog.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} — ${m.input_usd_per_1m}/${m.output_usd_per_1m} por 1M
                      </option>
                    ))}
                  </optgroup>
                  {allModelOptions.extras.length > 0 && (
                    <optgroup label="Otros modelos detectados en tu API Key">
                      {allModelOptions.extras.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeStoreContext}
                  onChange={(e) => setIncludeStoreContext(e.target.checked)}
                />
                Incluir contexto real de la tienda
              </label>
            </div>

            {messages.length > 0 && (
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-3 text-xs"
                onClick={() => setMessages([])}
              >
                🧹 Nueva conversación
              </button>
            )}
          </div>

          {/* Plantillas rápidas */}
          <div className="flex flex-wrap gap-2">
            {PROMPT_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => setPromptText(tpl.prompt)}
                className="rounded-full border border-humo bg-nube/60 hover:bg-morado-tenue hover:text-morado-texto px-3 py-1 text-[11px] font-medium transition-colors"
              >
                {tpl.label}
              </button>
            ))}
          </div>

          {/* Conversación */}
          <div className="rounded-2xl border border-humo bg-nube/40 p-4 min-h-[260px] max-h-[480px] overflow-y-auto space-y-3">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12 text-tinta-suave space-y-2">
                <GeminiIcon className="h-8 w-8 opacity-40" />
                <p className="text-sm font-semibold text-tinta">Lista para ayudarte</p>
                <p className="text-xs max-w-md">
                  Elige una plantilla rápida o escribe tu prompt abajo. Cada respuesta descuenta automáticamente de tus contadores en vivo.
                </p>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-xs sm:text-sm whitespace-pre-wrap leading-relaxed ${
                      m.role === "user"
                        ? "bg-morado text-white"
                        : "bg-superficie border border-humo text-tinta shadow-sm"
                    }`}
                  >
                    {m.text}
                  </div>
                  {m.role === "model" && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-tinta-suave px-1">
                      <span className="font-mono">{m.model}</span>
                      <span>·</span>
                      <span>
                        {m.prompt_tokens ?? 0} in / {m.output_tokens ?? 0} out
                        {(m.thought_tokens ?? 0) > 0 ? ` / ${m.thought_tokens} think` : ""} tokens
                      </span>
                      <span>·</span>
                      <span>
                        {activeProfile.tier === "paid"
                          ? fmtUsd(m.estimated_cost_usd ?? 0)
                          : `$0.00 (eq. ${fmtUsd(m.paid_equivalent_usd ?? 0)})`}
                      </span>
                      <span>·</span>
                      <span>{((m.latency_ms ?? 0) / 1000).toFixed(1)}s</span>
                      <button
                        type="button"
                        className="text-morado-texto font-semibold hover:underline ml-1"
                        onClick={() => {
                          navigator.clipboard.writeText(m.text);
                          setAviso({ tono: "ok", texto: "Respuesta copiada al portapapeles." });
                        }}
                      >
                        📋 Copiar
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
            {sendPromptMut.isPending && (
              <div className="text-xs text-tinta-suave italic px-2">✨ Gemini está pensando...</div>
            )}
          </div>

          {/* Input prompt */}
          <div className="space-y-2">
            <textarea
              className="campo min-h-[88px] text-sm"
              placeholder="Escribe tu consulta para Gemini… (Ctrl+Enter para enviar)"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-tinta-suave">
                {activeProfile.has_api_key
                  ? `Usando «${activeProfile.label}» · ${usage.remaining_requests_today} solicitudes restantes hoy`
                  : "⚠️ Aún no hay API Key conectada en la cuenta activa."}
              </span>
              <button
                type="button"
                disabled={sendPromptMut.isPending || !promptText.trim()}
                onClick={handleSend}
                className="btn btn-primario !py-2 !px-5 text-xs sm:text-sm"
              >
                {sendPromptMut.isPending ? "Generando…" : "✨ Enviar a Gemini"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── SUBTAB: CONFIG Y CUENTAS ─────────────────────────── */}
      {subTab === "config" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Lista de cuentas */}
          <div className="panel p-4 space-y-3 border border-humo">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-extrabold text-tinta">Cuentas / API Keys</h3>
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                onClick={() => {
                  setCreatingNew(true);
                  setEditingProfileId(null);
                  setShowKey(false);
                  setForm({
                    label: "Cuenta Gemini Secundaria",
                    api_key: "",
                    tier: "free",
                    default_model: "gemini-4-hydrogen",
                    system_instruction: "",
                    daily_request_limit: 250,
                    daily_token_limit: 1_000_000,
                    monthly_budget_usd: 5.0,
                    external_used_usd: 0.0,
                  });
                }}
              >
                + Agregar cuenta
              </button>
            </div>

            <div className="space-y-2">
              {profiles.map((p) => {
                const isSelected = !creatingNew && editingProfileId === p.id;
                return (
                  <div
                    key={p.id}
                    onClick={() => loadProfileIntoForm(p)}
                    className={`rounded-xl border p-3 cursor-pointer transition-colors space-y-1.5 ${
                      isSelected ? "border-morado bg-morado-tenue/30" : "border-humo bg-nube/40 hover:bg-nube"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-tinta truncate">{p.label}</span>
                      {p.is_active && (
                        <span className="rounded-full bg-exito-tenue text-exito px-2 py-0.5 text-[10px] font-bold shrink-0">
                          Activa
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-tinta-suave">
                      {p.has_api_key ? `Key: ${p.api_key_masked}` : "Sin API Key"} ·{" "}
                      {p.tier === "paid" ? "Pago" : "Gratis"}
                    </p>
                    <p className="text-[11px] text-tinta-suave">
                      Hoy: <b>{p.remaining_requests_today}</b> / {p.daily_request_limit} req rest.
                    </p>
                    {!p.is_active && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2 text-[10px] w-full mt-1"
                        onClick={(e) => {
                          e.stopPropagation();
                          activateMut.mutate(p.id);
                        }}
                      >
                        Usar esta cuenta ahora
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl border border-humo bg-nube/60 p-3 text-[11px] text-tinta-suave space-y-1.5">
              <p className="font-bold text-tinta">Cómo obtener tu API Key gratis (3 pasos):</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>
                  Abre{" "}
                  <a href={data.links.api_keys} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                    Google AI Studio ↗
                  </a>.
                </li>
                <li>Pulsa <b>Create API key</b> y cópiala (empieza con <code className="font-mono">AIzaSy...</code>).</li>
                <li>Pégala aquí a la derecha, guarda y pulsa <b>Probar API Key</b>.</li>
              </ol>
              <p className="pt-1">
                Tip: puedes agregar una key de <code className="font-mono">alpacachino.store@gmail.com</code> y otra de <code className="font-mono">lucasvic99@gmail.com</code> para repartir cuotas gratuitas.
              </p>
            </div>
          </div>

          {/* Formulario */}
          <form
            className="panel p-5 space-y-4 border border-humo lg:col-span-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveProfileMut.mutate();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-base font-extrabold text-tinta">
                {creatingNew ? "Nueva cuenta / API Key Gemini" : `Editar: ${form.label || "Cuenta"}`}
              </h3>
              {!creatingNew && activeProfile && editingProfileId === activeProfile.id && activeProfile.last_test_detail && (
                <span
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-full ${
                    activeProfile.last_test_ok
                      ? "bg-exito-tenue text-exito"
                      : activeProfile.last_test_ok === false
                        ? "bg-alerta-tenue text-alerta"
                        : "bg-nube-hondo text-tinta-suave"
                  }`}
                >
                  {activeProfile.last_test_detail}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-tinta-suave">Nombre de la cuenta</label>
                <input
                  type="text"
                  className="campo mt-1 text-sm"
                  value={form.label}
                  onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                  placeholder="Ej: Alpacachino Store (Gratis)"
                  required
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-tinta-suave">Plan de API</label>
                <select
                  className="campo mt-1 text-sm"
                  value={form.tier}
                  onChange={(e) => setForm((f) => ({ ...f, tier: e.target.value as "free" | "paid" }))}
                >
                  <option value="free">Gratis (Free Tier — control por RPD/Tokens)</option>
                  <option value="paid">Pago (Pay-as-you-go — control por USD/mes)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-tinta-suave">
                Gemini API Key{" "}
                {!creatingNew &&
                  editingProfileId !== null &&
                  profiles.find((p) => p.id === editingProfileId)?.api_key_masked && (
                    <span className="font-mono text-tinta">
                      (actual: {profiles.find((p) => p.id === editingProfileId)?.api_key_masked})
                    </span>
                  )}
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  type={showKey ? "text" : "password"}
                  className="campo font-mono text-sm flex-1"
                  value={form.api_key}
                  onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
                  placeholder={creatingNew ? "AIzaSy..." : "Deja vacío para conservar la key guardada"}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn btn-secundario !px-3 text-xs shrink-0"
                  onClick={() => setShowKey((v) => !v)}
                >
                  {showKey ? "Ocultar" : "Ver"}
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-tinta-suave">Modelo por defecto</label>
              <select
                className="campo mt-1 text-sm"
                value={form.default_model}
                onChange={(e) => setForm((f) => ({ ...f, default_model: e.target.value }))}
              >
                {modelCatalog.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} — ${m.input_usd_per_1m}/${m.output_usd_per_1m} por 1M tokens
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-tinta-suave">Límite Req/día (RPD)</label>
                <input
                  type="number"
                  min={1}
                  className="campo mt-1 text-xs"
                  value={form.daily_request_limit}
                  onChange={(e) => setForm((f) => ({ ...f, daily_request_limit: Number(e.target.value) }))}
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-tinta-suave">Límite Tokens/día</label>
                <input
                  type="number"
                  min={1000}
                  step={10000}
                  className="campo mt-1 text-xs"
                  value={form.daily_token_limit}
                  onChange={(e) => setForm((f) => ({ ...f, daily_token_limit: Number(e.target.value) }))}
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-tinta-suave">Presupuesto USD/mes</label>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  className="campo mt-1 text-xs"
                  value={form.monthly_budget_usd}
                  onChange={(e) => setForm((f) => ({ ...f, monthly_budget_usd: Number(e.target.value) }))}
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-tinta-suave">Gasto externo USD</label>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  className="campo mt-1 text-xs"
                  value={form.external_used_usd}
                  onChange={(e) => setForm((f) => ({ ...f, external_used_usd: Number(e.target.value) }))}
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-tinta-suave">Instrucción base del sistema (opcional)</label>
              <textarea
                className="campo mt-1 text-xs min-h-[70px]"
                value={form.system_instruction}
                onChange={(e) => setForm((f) => ({ ...f, system_instruction: e.target.value }))}
                placeholder="Ej: Eres el asistente de Alpacachino Store en Chile. Responde breve, amigable y usa pesos chilenos (CLP)."
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-humo/60">
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={saveProfileMut.isPending}
                  className="btn btn-primario !py-2 !px-4 text-xs"
                >
                  {saveProfileMut.isPending ? "Guardando…" : "💾 Guardar configuración"}
                </button>
                {!creatingNew && editingProfileId !== null && (
                  <button
                    type="button"
                    disabled={testMut.isPending}
                    onClick={() => testMut.mutate(editingProfileId)}
                    className="btn btn-secundario !py-2 !px-4 text-xs"
                  >
                    {testMut.isPending ? "Probando…" : "🔌 Probar API Key y modelos"}
                  </button>
                )}
              </div>

              {!creatingNew && editingProfileId !== null && (
                <button
                  type="button"
                  disabled={deleteProfileMut.isPending}
                  onClick={() => {
                    const label = profiles.length > 1 ? "eliminar este perfil" : "desconectar la API Key";
                    if (window.confirm(`¿Seguro que deseas ${label}?`)) {
                      deleteProfileMut.mutate(editingProfileId);
                    }
                  }}
                  className="btn btn-peligro !py-2 !px-3 text-xs"
                >
                  {profiles.length > 1 ? "Eliminar perfil" : "Desconectar"}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* ── SUBTAB: HISTORIAL ────────────────────────────────── */}
      {subTab === "history" && (
        <div className="panel p-5 space-y-4 border border-humo">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-extrabold text-tinta">Historial de uso y respuestas</h3>
              <p className="text-xs text-tinta-suave">
                Total global hoy: <b>{data.global_usage.today_requests}</b> reqs ·{" "}
                <b>{fmtTokens(data.global_usage.today_total_tokens)}</b> tokens ·{" "}
                <b>{fmtUsd(data.global_usage.today_cost_usd)}</b> USD
              </p>
            </div>
            {recentLogs.length > 0 && (
              <button
                type="button"
                disabled={clearLogsMut.isPending}
                className="btn btn-peligro !py-1.5 !px-3 text-xs"
                onClick={() => {
                  if (window.confirm("¿Limpiar todo el historial local y reiniciar los contadores?")) {
                    clearLogsMut.mutate();
                  }
                }}
              >
                🗑 Limpiar historial local
              </button>
            )}
          </div>

          {recentLogs.length === 0 ? (
            <p className="text-xs text-tinta-suave py-8 text-center">Aún no hay consultas registradas.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-humo">
              <table className="w-full text-xs">
                <thead className="bg-nube/70 text-tinta-suave">
                  <tr>
                    <th className="p-2.5 text-left">Fecha</th>
                    <th className="p-2.5 text-left">Cuenta / Modelo</th>
                    <th className="p-2.5 text-left">Prompt</th>
                    <th className="p-2.5 text-right">Tokens</th>
                    <th className="p-2.5 text-right">Costo</th>
                    <th className="p-2.5 text-center">Estado</th>
                    <th className="p-2.5 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-humo">
                  {recentLogs.map((l) => (
                    <>
                      <tr key={l.id} className="hover:bg-nube/40">
                        <td className="p-2.5 whitespace-nowrap text-tinta-suave">
                          {l.created_at ? new Date(l.created_at).toLocaleString("es-CL") : "—"}
                        </td>
                        <td className="p-2.5">
                          <div className="font-semibold text-tinta">{l.profile_label}</div>
                          <div className="font-mono text-[10px] text-tinta-suave">{l.model}</div>
                        </td>
                        <td className="p-2.5 max-w-xs truncate text-tinta">{l.prompt_preview}</td>
                        <td className="p-2.5 text-right whitespace-nowrap text-tinta">
                          <b>{fmtTokens(l.total_tokens)}</b>
                          <div className="text-[10px] text-tinta-suave">
                            {l.prompt_tokens}/{l.output_tokens}
                          </div>
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap text-tinta">
                          {fmtUsd(l.estimated_cost_usd)}
                          <div className="text-[10px] text-tinta-suave">{(l.latency_ms / 1000).toFixed(1)}s</div>
                        </td>
                        <td className="p-2.5 text-center">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              l.status === "ok"
                                ? "bg-exito-tenue text-exito"
                                : l.status === "rate_limited"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-alerta-tenue text-alerta"
                            }`}
                          >
                            {l.status === "ok" ? "OK" : l.status === "rate_limited" ? "429 Cuota" : "Error"}
                          </span>
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            className="text-morado-texto font-semibold hover:underline"
                            onClick={() => setExpandedLogId(expandedLogId === l.id ? null : l.id)}
                          >
                            {expandedLogId === l.id ? "Ocultar" : "Ver"}
                          </button>
                          <button
                            type="button"
                            className="text-alerta font-semibold hover:underline"
                            onClick={() => deleteLogMut.mutate(l.id)}
                          >
                            Borrar
                          </button>
                        </td>
                      </tr>
                      {expandedLogId === l.id && (
                        <tr key={`exp-${l.id}`} className="bg-nube/30">
                          <td colSpan={7} className="p-3 text-xs whitespace-pre-wrap text-tinta leading-relaxed">
                            {l.status === "ok" ? l.response_text : l.error_message || "Sin detalles"}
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
