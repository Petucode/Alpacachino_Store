import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface InfraConfig {
  provider: "fastapi" | "render" | "vercel" | "cloudflare";
  display_name: string;
  public_url: string;
  dashboard_url: string;
  has_api_token: boolean;
  api_token_masked: string | null;
  has_secondary_secret: boolean;
  secondary_secret_masked: string | null;
  account_or_team_id: string;
  resource_id: string;
  resource_name: string;
  domain_name: string;
  notes: string;
  last_check_ok: boolean | null;
  last_check_latency_ms: number | null;
  last_check_detail: string | null;
  last_check_at: string | null;
  extra: Record<string, unknown>;
}

interface InfraSummary {
  configs: Record<string, InfraConfig>;
  runtime: {
    app_name: string;
    env: string;
    debug: boolean;
    python_version: string;
    fastapi_version: string;
    uptime_seconds: number;
    db_ok: boolean;
    db_latency_ms: number;
    routes_count: number;
  };
}

type NotifyFn = (tono: "ok" | "error", texto: string) => void;

function fmtUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

function ModalShell({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
      <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl bg-superficie border border-humo shadow-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-humo pb-4">
          <div>
            <h3 className="font-display text-xl font-extrabold text-tinta">{title}</h3>
            {subtitle && <p className="text-xs text-tinta-suave mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-sm font-bold text-tinta-suave hover:bg-nube hover:text-tinta"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function useInfraSummary() {
  return useQuery({
    queryKey: ["admin-infra-summary"],
    queryFn: async () => (await api.get("/admin/integrations/infra/summary")).data as InfraSummary,
    refetchInterval: 30000,
  });
}

function methodBadgeClass(method: string): string {
  if (method === "GET") return "bg-emerald-100 text-emerald-800";
  if (method === "POST") return "bg-blue-100 text-blue-800";
  if (method === "PUT" || method === "PATCH") return "bg-amber-100 text-amber-800";
  if (method === "DELETE") return "bg-red-100 text-red-800";
  return "bg-nube-hondo text-tinta";
}

function deployStateClass(state: string): string {
  const s = (state || "").toLowerCase();
  if (s === "live" || s === "ready") return "bg-exito-tenue text-exito";
  if (s.includes("build") || s.includes("progress") || s.includes("queued") || s === "created") {
    return "bg-amber-100 text-amber-800";
  }
  return "bg-alerta-tenue text-alerta";
}

/* ── 1. FastAPI Card + Modal ───────────────────────────────── */

interface FastAPIOverview {
  config: InfraConfig;
  runtime: {
    app_name: string;
    env: string;
    debug: boolean;
    python_version: string;
    fastapi_version: string;
    pid: number;
    uptime_seconds: number;
    cors_origins: string[];
    public_site_url: string;
    public_api_url: string;
    db_ok: boolean;
    db_latency_ms: number;
    keepalive: Record<string, unknown>;
    env_flags: Record<string, boolean>;
  };
  routes_count: number;
  routes: Array<{ path: string; methods: string[]; name: string; tags: string[]; group: string }>;
}

export function FastAPIIntegrationCard({ onNotify }: { onNotify?: NotifyFn }) {
  const qc = useQueryClient();
  const { data } = useInfraSummary();
  const [open, setOpen] = useState(false);

  const cfg = data?.configs?.fastapi;
  const rt = data?.runtime;

  const verifyAllMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/infra/verify-all", null, { timeout: 45000 })).data as {
        results: Record<string, { ok: boolean | null; detail: string }>;
      },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      const parts = Object.entries(res.results).map(
        ([k, v]) => `${k.toUpperCase()}: ${v.ok === true ? "OK" : v.ok === false ? "FALLO" : "N/A"}`
      );
      onNotify?.("ok", `Stack verificado — ${parts.join(" · ")}`);
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo verificar el stack.")),
  });

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#009688]/15 text-[#009688] text-2xl font-black">
                ⚡
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">FastAPI Backend</h3>
                <p className="text-xs text-tinta-suave truncate">
                  Python {rt?.python_version ?? "—"} · FastAPI {rt?.fastapi_version ?? "—"}
                </p>
              </div>
            </div>
            <span className={`insignia ${rt?.db_ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${rt?.db_ok ? "bg-exito" : "bg-alerta"}`} />
              {rt ? `${rt.db_ok ? "Online" : "Degradado"} (${rt.db_latency_ms} ms)` : "Cargando"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Inspecciona en vivo tus <b>rutas API</b>, salud de base de datos, orígenes CORS, variables críticas y verifica todo el stack con un clic.
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">{rt?.routes_count ?? "—"}</p>
              <p className="text-[11px] text-tinta-suave">Rutas API</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">{rt ? fmtUptime(rt.uptime_seconds) : "—"}</p>
              <p className="text-[11px] text-tinta-suave">Uptime</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-[#009688] text-base">{rt?.env ?? "—"}</p>
              <p className="text-[11px] text-tinta-suave">Entorno</p>
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap gap-2">
          <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs flex-1" onClick={() => setOpen(true)}>
            🔍 Inspeccionar API
          </button>
          <button
            type="button"
            disabled={verifyAllMut.isPending}
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={() => verifyAllMut.mutate()}
          >
            {verifyAllMut.isPending ? "Verificando…" : "⚡ Verificar Stack"}
          </button>
        </div>
      </div>

      {open && <FastAPIModal cfg={cfg} onClose={() => setOpen(false)} onNotify={onNotify} />}
    </>
  );
}

function FastAPIModal({
  cfg,
  onClose,
  onNotify,
}: {
  cfg?: InfraConfig;
  onClose: () => void;
  onNotify?: NotifyFn;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"health" | "routes" | "config">("health");
  const [routeFilter, setRouteFilter] = useState("");
  const [pubUrl, setPubUrl] = useState(cfg?.public_url ?? "");
  const [dashUrl, setDashUrl] = useState(cfg?.dashboard_url ?? "");
  const [notes, setNotes] = useState(cfg?.notes ?? "");

  const { data, isLoading } = useQuery({
    queryKey: ["admin-infra-fastapi"],
    queryFn: async () => (await api.get("/admin/integrations/infra/fastapi/overview")).data as FastAPIOverview,
  });

  const probeMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/infra/fastapi/probe")).data as { ok: boolean; detail: string },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      qc.invalidateQueries({ queryKey: ["admin-infra-fastapi"] });
      onNotify?.(r.ok ? "ok" : "error", `FastAPI: ${r.detail}`);
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "Error al probar FastAPI.")),
  });

  const saveMut = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/infra/config/fastapi", {
        public_url: pubUrl,
        dashboard_url: dashUrl,
        notes,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      qc.invalidateQueries({ queryKey: ["admin-infra-fastapi"] });
      onNotify?.("ok", "Configuración de FastAPI guardada.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo guardar.")),
  });

  const filteredRoutes = (data?.routes ?? []).filter(
    (r) =>
      !routeFilter.trim() ||
      r.path.toLowerCase().includes(routeFilter.toLowerCase()) ||
      r.group.toLowerCase().includes(routeFilter.toLowerCase())
  );

  const envLabels: Record<string, string> = {
    database_url_set: "DATABASE_URL",
    supabase_url_set: "SUPABASE_URL",
    supabase_secret_set: "SUPABASE_SECRET_KEY",
    secret_key_set: "SECRET_KEY (JWT)",
    smtp_configured: "SMTP Correo",
    mp_configured: "MercadoPago",
    webpay_configured: "Webpay Plus",
  };

  return (
    <ModalShell
      title="⚡ FastAPI Backend — Diagnóstico y Rutas"
      subtitle={data ? `PID ${data.runtime.pid} · Python ${data.runtime.python_version} · FastAPI ${data.runtime.fastapi_version}` : "Cargando…"}
      onClose={onClose}
    >
      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "health" as const, label: "Salud y Entorno" },
          { id: "routes" as const, label: `Rutas API (${data?.routes_count ?? 0})` },
          { id: "config" as const, label: "Configuración" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 ${
              tab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Consultando backend…</p>}

      {tab === "health" && data && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-humo bg-nube/50 p-3">
              <p className="text-tinta-suave">Base de Datos</p>
              <p className={`font-bold text-base ${data.runtime.db_ok ? "text-exito" : "text-alerta"}`}>
                {data.runtime.db_ok ? "OK" : "ERROR"} ({data.runtime.db_latency_ms} ms)
              </p>
            </div>
            <div className="rounded-xl border border-humo bg-nube/50 p-3">
              <p className="text-tinta-suave">Entorno / Debug</p>
              <p className="font-bold text-base text-tinta">
                {data.runtime.env} · {data.runtime.debug ? "DEBUG" : "PROD"}
              </p>
            </div>
            <div className="rounded-xl border border-humo bg-nube/50 p-3">
              <p className="text-tinta-suave">Uptime proceso</p>
              <p className="font-bold text-base text-tinta">{fmtUptime(data.runtime.uptime_seconds)}</p>
            </div>
            <div className="rounded-xl border border-humo bg-nube/50 p-3">
              <p className="text-tinta-suave">Rutas registradas</p>
              <p className="font-bold text-base text-tinta">{data.routes_count}</p>
            </div>
          </div>

          <div className="rounded-xl border border-humo p-3 space-y-2">
            <p className="font-bold text-tinta">Checklist de variables críticas (solo presencia, sin valores)</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(data.runtime.env_flags).map(([k, ok]) => (
                <span
                  key={k}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    ok ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
                  }`}
                >
                  {ok ? "✅" : "⚪"} {envLabels[k] ?? k}
                </span>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-humo p-3 space-y-1">
            <p className="font-bold text-tinta">Orígenes CORS permitidos</p>
            <div className="flex flex-wrap gap-1.5">
              {data.runtime.cors_origins.map((orig) => (
                <span key={orig} className="rounded-md bg-nube px-2 py-0.5 font-mono text-[11px] text-tinta">
                  {orig}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={probeMut.isPending} onClick={() => probeMut.mutate()} className="btn btn-primario !py-2 !px-4 text-xs">
              {probeMut.isPending ? "Probando…" : "⚡ Ejecutar autodiagnóstico"}
            </button>
            {data.config.dashboard_url && (
              <a href={data.config.dashboard_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-2 !px-4 text-xs">
                Abrir /docs ↗
              </a>
            )}
          </div>
        </div>
      )}

      {tab === "routes" && data && (
        <div className="space-y-3">
          <input
            type="search"
            className="campo !py-1.5 !text-xs max-w-sm"
            placeholder="Filtrar por ruta o tag (ej: gemini, products, orders)…"
            value={routeFilter}
            onChange={(e) => setRouteFilter(e.target.value)}
          />
          <div className="max-h-96 overflow-y-auto rounded-xl border border-humo">
            <table className="w-full text-xs">
              <thead className="bg-nube/70 text-tinta-suave sticky top-0">
                <tr>
                  <th className="p-2 text-left">Métodos</th>
                  <th className="p-2 text-left">Ruta</th>
                  <th className="p-2 text-left">Grupo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-humo">
                {filteredRoutes.map((r) => (
                  <tr key={`${r.path}-${r.name}`} className="hover:bg-nube/30">
                    <td className="p-2 whitespace-nowrap space-x-1">
                      {r.methods.map((m) => (
                        <span key={m} className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${methodBadgeClass(m)}`}>
                          {m}
                        </span>
                      ))}
                    </td>
                    <td className="p-2 font-mono text-[11px] text-tinta">{r.path}</td>
                    <td className="p-2 text-tinta-suave">{r.group}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "config" && (
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            saveMut.mutate();
          }}
        >
          <div>
            <label className="font-semibold text-tinta-suave">URL pública de la API</label>
            <input className="campo mt-1 text-sm font-mono" value={pubUrl} onChange={(e) => setPubUrl(e.target.value)} />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">URL de documentación (/docs)</label>
            <input className="campo mt-1 text-sm font-mono" value={dashUrl} onChange={(e) => setDashUrl(e.target.value)} />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">Notas</label>
            <textarea className="campo mt-1 text-xs min-h-[70px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <button type="submit" disabled={saveMut.isPending} className="btn btn-primario !py-2 !px-4 text-xs">
            {saveMut.isPending ? "Guardando…" : "💾 Guardar"}
          </button>
        </form>
      )}
    </ModalShell>
  );
}

/* ── 2. Render Card + Modal ────────────────────────────────── */

interface RenderOverview {
  connected: boolean;
  error?: string | null;
  config: InfraConfig;
  services: Array<{
    id: string;
    name: string;
    type: string;
    repo?: string;
    branch?: string;
    suspended?: string;
    dashboard_url?: string;
    service_url?: string;
    plan?: string;
    region?: string;
  }>;
  selected_service?: {
    id: string;
    name: string;
    branch?: string;
    suspended?: string;
    dashboard_url?: string;
    service_url?: string;
  } | null;
  deploys: Array<{
    id: string;
    status: string;
    trigger: string;
    commit_id: string;
    commit_message: string;
    created_at: string;
    finished_at?: string;
  }>;
  env_var_names: string[];
}

export function RenderIntegrationCard({ onNotify }: { onNotify?: NotifyFn }) {
  const qc = useQueryClient();
  const { data } = useInfraSummary();
  const [open, setOpen] = useState(false);

  const cfg = data?.configs?.render;

  const probeMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/infra/render/probe", null, { timeout: 25000 })).data as {
        ok: boolean;
        detail: string;
      },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      onNotify?.(r.ok ? "ok" : "error", `Render: ${r.detail}`);
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo probar Render.")),
  });

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#111827] text-[#46E3B7] text-xl font-black">
                ◆
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">Render</h3>
                <p className="text-xs text-tinta-suave truncate">{cfg?.resource_name || "Backend Hosting"}</p>
              </div>
            </div>
            <span
              className={`insignia ${
                cfg?.last_check_ok === true
                  ? "bg-exito-tenue text-exito"
                  : cfg?.last_check_ok === false
                    ? "bg-alerta-tenue text-alerta"
                    : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              {cfg?.has_api_token ? "API Conectada" : "Solo monitoreo HTTP"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Controla tu backend en <b>Render</b>: despierta el servicio, lanza deploys (con o sin caché), reinicia el servidor y revisa historial y variables.
          </p>

          <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-2.5 text-[11px] text-tinta-suave space-y-1">
            <p className="truncate font-mono text-tinta">{cfg?.public_url || "Sin URL"}</p>
            <p>
              Último chequeo:{" "}
              <b className="text-tinta">{cfg?.last_check_detail || "Pendiente"}</b>
            </p>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={probeMut.isPending}
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={() => probeMut.mutate()}
          >
            {probeMut.isPending ? "Probando…" : "⚡ Probar / Despertar"}
          </button>
          <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs flex-1" onClick={() => setOpen(true)}>
            ⚙️ Gestionar Render
          </button>
        </div>
      </div>

      {open && <RenderModal cfg={cfg} onClose={() => setOpen(false)} onNotify={onNotify} />}
    </>
  );
}

function RenderModal({
  cfg,
  onClose,
  onNotify,
}: {
  cfg?: InfraConfig;
  onClose: () => void;
  onNotify?: NotifyFn;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"deploys" | "env" | "config">(cfg?.has_api_token ? "deploys" : "config");
  const [apiToken, setApiToken] = useState("");
  const [publicUrl, setPublicUrl] = useState(cfg?.public_url ?? "https://alpacachino-store-api.onrender.com");
  const [resourceId, setResourceId] = useState(cfg?.resource_id ?? "");
  const [resourceName, setResourceName] = useState(cfg?.resource_name ?? "alpacachino-store-api");
  const [notes, setNotes] = useState(cfg?.notes ?? "");

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-infra-render"],
    queryFn: async () => (await api.get("/admin/integrations/infra/render/overview")).data as RenderOverview,
  });

  useEffect(() => {
    if (data?.selected_service?.id && !resourceId) {
      setResourceId(data.selected_service.id);
      setResourceName(data.selected_service.name);
    }
  }, [data, resourceId]);

  const saveMut = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/infra/config/render", {
        public_url: publicUrl,
        ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
        resource_id: resourceId,
        resource_name: resourceName,
        notes,
      }),
    onSuccess: () => {
      setApiToken("");
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "Configuración de Render guardada.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo guardar Render.")),
  });

  const deployMut = useMutation({
    mutationFn: async (clearCache: boolean) =>
      (await api.post("/admin/integrations/infra/render/deploy", { clear_cache: clearCache })).data,
    onSuccess: () => {
      refetch();
      onNotify?.("ok", "Deploy lanzado en Render.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo lanzar el deploy.")),
  });

  const restartMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/infra/render/restart")).data,
    onSuccess: () => onNotify?.("ok", "Reinicio solicitado en Render."),
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo reiniciar Render.")),
  });

  const disconnectMut = useMutation({
    mutationFn: async () => api.delete("/admin/integrations/infra/config/render/credentials"),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "API Key de Render desconectada.");
    },
  });

  return (
    <ModalShell title="◆ Render — Deploys y Servicio" subtitle={resourceName || "alpacachino-store-api"} onClose={onClose}>
      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "deploys" as const, label: "Deploys y Control" },
          { id: "env" as const, label: `Variables (${data?.env_var_names?.length ?? 0})` },
          { id: "config" as const, label: "Configuración" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 ${
              tab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Consultando Render API…</p>}
      {data?.error && <p className="text-xs text-alerta">{data.error}</p>}

      {tab === "deploys" && (
        <div className="space-y-4 text-xs">
          {!data?.connected ? (
            <p className="text-tinta-suave">
              Agrega tu <b>Render API Key</b> en la pestaña <b>Configuración</b> para ver deploys y reiniciar desde aquí.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={deployMut.isPending} onClick={() => deployMut.mutate(false)} className="btn btn-primario !py-2 !px-4 text-xs">
                  🚀 Nuevo Deploy
                </button>
                <button type="button" disabled={deployMut.isPending} onClick={() => deployMut.mutate(true)} className="btn btn-secundario !py-2 !px-4 text-xs">
                  🧹 Deploy limpiando caché
                </button>
                <button
                  type="button"
                  disabled={restartMut.isPending}
                  onClick={() => {
                    if (window.confirm("¿Reiniciar el servicio backend en Render?")) restartMut.mutate();
                  }}
                  className="btn btn-secundario !py-2 !px-4 text-xs"
                >
                  🔄 Reiniciar servicio
                </button>
                {data.selected_service?.dashboard_url && (
                  <a href={data.selected_service.dashboard_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-2 !px-3 text-xs">
                    Dashboard ↗
                  </a>
                )}
              </div>

              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2 text-left">Estado</th>
                      <th className="p-2 text-left">Commit</th>
                      <th className="p-2 text-left">Trigger</th>
                      <th className="p-2 text-left">Fecha</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {data.deploys.map((d) => (
                      <tr key={d.id}>
                        <td className="p-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${deployStateClass(d.status)}`}>
                            {d.status}
                          </span>
                        </td>
                        <td className="p-2">
                          <span className="font-mono text-tinta-suave mr-1.5">{d.commit_id}</span>
                          <span className="text-tinta">{d.commit_message || "—"}</span>
                        </td>
                        <td className="p-2 text-tinta-suave">{d.trigger}</td>
                        <td className="p-2 text-tinta-suave whitespace-nowrap">
                          {d.created_at ? new Date(d.created_at).toLocaleString("es-CL") : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "env" && (
        <div className="space-y-2 text-xs">
          <p className="text-tinta-suave">Por seguridad, solo se muestran los <b>nombres</b> de las variables configuradas en Render (nunca sus valores).</p>
          <div className="flex flex-wrap gap-2">
            {(data?.env_var_names ?? []).map((name) => (
              <span key={name} className="rounded-lg border border-humo bg-nube px-2.5 py-1 font-mono text-[11px] text-tinta">
                {name}
              </span>
            ))}
            {(data?.env_var_names?.length ?? 0) === 0 && <span className="text-tinta-suave">Sin variables cargadas.</span>}
          </div>
        </div>
      )}

      {tab === "config" && (
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            saveMut.mutate();
          }}
        >
          <p className="text-tinta-suave">
            Obtén tu API Key en{" "}
            <a href="https://dashboard.render.com/u/settings#api-keys" target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
              Render Account Settings → API Keys ↗
            </a>.
          </p>
          <div>
            <label className="font-semibold text-tinta-suave">
              Render API Key {cfg?.api_token_masked ? `(actual: ${cfg.api_token_masked})` : ""}
            </label>
            <input
              type="password"
              className="campo mt-1 font-mono text-sm"
              placeholder="rnd_..."
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
            />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">URL pública del servicio</label>
            <input className="campo mt-1 font-mono text-sm" value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} />
          </div>
          {(data?.services?.length ?? 0) > 0 && (
            <div>
              <label className="font-semibold text-tinta-suave">Servicio detectado</label>
              <select
                className="campo mt-1 text-sm"
                value={resourceId}
                onChange={(e) => {
                  const s = data?.services.find((x) => x.id === e.target.value);
                  setResourceId(e.target.value);
                  if (s) setResourceName(s.name);
                }}
              >
                <option value="">Selecciona un servicio…</option>
                {data?.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.type} · {s.id})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-semibold text-tinta-suave">Service ID</label>
              <input className="campo mt-1 font-mono text-xs" placeholder="srv-..." value={resourceId} onChange={(e) => setResourceId(e.target.value)} />
            </div>
            <div>
              <label className="font-semibold text-tinta-suave">Nombre</label>
              <input className="campo mt-1 text-xs" value={resourceName} onChange={(e) => setResourceName(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">Notas</label>
            <textarea className="campo mt-1 text-xs min-h-[60px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-humo/60">
            <button type="submit" disabled={saveMut.isPending} className="btn btn-primario !py-2 !px-4 text-xs">
              💾 Guardar Render
            </button>
            {cfg?.has_api_token && (
              <button type="button" onClick={() => disconnectMut.mutate()} className="btn btn-peligro !py-2 !px-3 text-xs">
                Desconectar API Key
              </button>
            )}
          </div>
        </form>
      )}
    </ModalShell>
  );
}

/* ── 3. Vercel Card + Modal ────────────────────────────────── */

interface VercelOverview {
  connected: boolean;
  error?: string | null;
  config: InfraConfig;
  projects: Array<{ id: string; name: string; framework?: string; updatedAt?: number }>;
  selected_project?: { id: string; name: string } | null;
  deployments: Array<{
    uid: string;
    url: string;
    state: string;
    target: string;
    created: number;
    commit_sha: string;
    commit_message: string;
    inspector_url?: string;
  }>;
  domains: Array<{ name: string; verified: boolean; redirect?: string; gitBranch?: string }>;
  env_var_names: Array<{ key: string; target: string[]; type: string }>;
}

export function VercelIntegrationCard({ onNotify }: { onNotify?: NotifyFn }) {
  const qc = useQueryClient();
  const { data } = useInfraSummary();
  const [open, setOpen] = useState(false);

  const cfg = data?.configs?.vercel;

  const probeMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/infra/vercel/probe", null, { timeout: 20000 })).data as {
        ok: boolean;
        detail: string;
      },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      onNotify?.(r.ok ? "ok" : "error", `Vercel: ${r.detail}`);
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo probar Vercel.")),
  });

  const badgeText = cfg?.has_api_token
    ? "API Conectada"
    : cfg?.has_secondary_secret
      ? "Deploy Hook"
      : "Solo monitoreo HTTP";

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-black text-white text-2xl font-black">
                ▲
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">Vercel</h3>
                <p className="text-xs text-tinta-suave truncate">{cfg?.resource_name || "Frontend Hosting"}</p>
              </div>
            </div>
            <span
              className={`insignia ${
                cfg?.last_check_ok === true
                  ? "bg-exito-tenue text-exito"
                  : cfg?.last_check_ok === false
                    ? "bg-alerta-tenue text-alerta"
                    : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              {badgeText}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Supervisa tu frontend en <b>Vercel</b>: despliegues recientes, dominios verificados, variables configuradas y redeploy en producción.
          </p>

          <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-2.5 text-[11px] text-tinta-suave space-y-1">
            <p className="truncate font-mono text-tinta">{cfg?.public_url || "Sin URL"}</p>
            <p>
              Último chequeo: <b className="text-tinta">{cfg?.last_check_detail || "Pendiente"}</b>
            </p>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap gap-2">
          <button type="button" disabled={probeMut.isPending} className="btn btn-secundario !py-1.5 !px-3 text-xs" onClick={() => probeMut.mutate()}>
            {probeMut.isPending ? "Probando…" : "⚡ Probar sitio"}
          </button>
          <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs flex-1" onClick={() => setOpen(true)}>
            ⚙️ Gestionar Vercel
          </button>
        </div>
      </div>

      {open && <VercelModal cfg={cfg} onClose={() => setOpen(false)} onNotify={onNotify} />}
    </>
  );
}

function VercelModal({
  cfg,
  onClose,
  onNotify,
}: {
  cfg?: InfraConfig;
  onClose: () => void;
  onNotify?: NotifyFn;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"deploys" | "env" | "config">(cfg?.has_api_token ? "deploys" : "config");
  const [apiToken, setApiToken] = useState("");
  const [deployHook, setDeployHook] = useState("");
  const [teamId, setTeamId] = useState(cfg?.account_or_team_id ?? "");
  const [publicUrl, setPublicUrl] = useState(cfg?.public_url ?? "https://alpacachino-store.vercel.app");
  const [projectId, setProjectId] = useState(cfg?.resource_id ?? "");
  const [projectName, setProjectName] = useState(cfg?.resource_name ?? "alpacachino-store");
  const [notes, setNotes] = useState(cfg?.notes ?? "");

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-infra-vercel"],
    queryFn: async () => (await api.get("/admin/integrations/infra/vercel/overview")).data as VercelOverview,
  });

  useEffect(() => {
    if (data?.selected_project?.id && !projectId) {
      setProjectId(data.selected_project.id);
      setProjectName(data.selected_project.name);
    }
  }, [data, projectId]);

  const saveMut = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/infra/config/vercel", {
        public_url: publicUrl,
        ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
        ...(deployHook.trim() ? { secondary_secret: deployHook.trim() } : {}),
        account_or_team_id: teamId,
        resource_id: projectId,
        resource_name: projectName,
        notes,
      }),
    onSuccess: () => {
      setApiToken("");
      setDeployHook("");
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "Configuración de Vercel guardada.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo guardar Vercel.")),
  });

  const redeployMut = useMutation({
    mutationFn: async (useHook: boolean) =>
      (await api.post("/admin/integrations/infra/vercel/redeploy", { use_deploy_hook: useHook })).data,
    onSuccess: () => {
      refetch();
      onNotify?.("ok", "Redeploy de producción iniciado en Vercel.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo iniciar redeploy.")),
  });

  const disconnectMut = useMutation({
    mutationFn: async () => api.delete("/admin/integrations/infra/config/vercel/credentials"),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "Credenciales de Vercel desconectadas.");
    },
  });

  return (
    <ModalShell title="▲ Vercel — Deployments y Dominios" subtitle={projectName || "alpacachino-store"} onClose={onClose}>
      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "deploys" as const, label: "Deploys y Dominios" },
          { id: "env" as const, label: `Variables (${data?.env_var_names?.length ?? 0})` },
          { id: "config" as const, label: "Configuración" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 ${
              tab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Consultando Vercel API…</p>}
      {data?.error && <p className="text-xs text-alerta">{data.error}</p>}

      {tab === "deploys" && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap gap-2">
            {(data?.connected || cfg?.has_secondary_secret) && (
              <button
                type="button"
                disabled={redeployMut.isPending}
                onClick={() => redeployMut.mutate(!data?.connected && Boolean(cfg?.has_secondary_secret))}
                className="btn btn-primario !py-2 !px-4 text-xs"
              >
                🚀 Redeploy Producción
              </button>
            )}
            <a href={publicUrl || "https://alpacachino-store.vercel.app"} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-2 !px-3 text-xs">
              Abrir tienda ↗
            </a>
          </div>

          {!data?.connected ? (
            <p className="text-tinta-suave">
              Agrega tu <b>Vercel Token</b> en <b>Configuración</b> para ver deployments, dominios verificados y variables.
            </p>
          ) : (
            <>
              {data.domains.length > 0 && (
                <div className="rounded-xl border border-humo p-3 space-y-2">
                  <p className="font-bold text-tinta">Dominios conectados</p>
                  <div className="flex flex-wrap gap-2">
                    {data.domains.map((dom) => (
                      <span
                        key={dom.name}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          dom.verified ? "bg-exito-tenue text-exito" : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {dom.verified ? "✅" : "⏳"} {dom.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2 text-left">Estado</th>
                      <th className="p-2 text-left">Commit</th>
                      <th className="p-2 text-left">Target</th>
                      <th className="p-2 text-left">Fecha</th>
                      <th className="p-2 text-right">Ver</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {data.deployments.map((d) => (
                      <tr key={d.uid}>
                        <td className="p-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${deployStateClass(d.state)}`}>
                            {d.state}
                          </span>
                        </td>
                        <td className="p-2">
                          <span className="font-mono text-tinta-suave mr-1.5">{d.commit_sha}</span>
                          <span className="text-tinta">{d.commit_message || "—"}</span>
                        </td>
                        <td className="p-2 text-tinta-suave">{d.target}</td>
                        <td className="p-2 text-tinta-suave whitespace-nowrap">
                          {d.created ? new Date(d.created).toLocaleString("es-CL") : "—"}
                        </td>
                        <td className="p-2 text-right">
                          {d.inspector_url ? (
                            <a href={d.inspector_url} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                              Inspector ↗
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "env" && (
        <div className="space-y-2 text-xs">
          <p className="text-tinta-suave">Por seguridad, solo se muestran los <b>nombres</b> de las variables y su entorno (nunca sus valores).</p>
          <div className="flex flex-wrap gap-2">
            {(data?.env_var_names ?? []).map((ev) => (
              <span key={ev.key} className="rounded-lg border border-humo bg-nube px-2.5 py-1 font-mono text-[11px] text-tinta">
                {ev.key} <span className="text-tinta-suave font-sans">({ev.target.join(", ")})</span>
              </span>
            ))}
            {(data?.env_var_names?.length ?? 0) === 0 && <span className="text-tinta-suave">Sin variables cargadas.</span>}
          </div>
        </div>
      )}

      {tab === "config" && (
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            saveMut.mutate();
          }}
        >
          <p className="text-tinta-suave">
            Crea un token en{" "}
            <a href="https://vercel.com/account/tokens" target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
              Vercel Account Settings → Tokens ↗
            </a>.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-semibold text-tinta-suave">
                Vercel API Token {cfg?.api_token_masked ? `(actual: ${cfg.api_token_masked})` : ""}
              </label>
              <input type="password" className="campo mt-1 font-mono text-sm" value={apiToken} onChange={(e) => setApiToken(e.target.value)} placeholder="Token Vercel…" />
            </div>
            <div>
              <label className="font-semibold text-tinta-suave">Team ID (opcional)</label>
              <input className="campo mt-1 font-mono text-sm" value={teamId} onChange={(e) => setTeamId(e.target.value)} placeholder="team_..." />
            </div>
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">
              Deploy Hook URL opcional {cfg?.secondary_secret_masked ? `(actual: ${cfg.secondary_secret_masked})` : ""}
            </label>
            <input type="password" className="campo mt-1 font-mono text-xs" value={deployHook} onChange={(e) => setDeployHook(e.target.value)} placeholder="https://api.vercel.com/v1/integrations/deploy/..." />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">URL pública del sitio</label>
            <input className="campo mt-1 font-mono text-sm" value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} />
          </div>
          {(data?.projects?.length ?? 0) > 0 && (
            <div>
              <label className="font-semibold text-tinta-suave">Proyecto detectado</label>
              <select
                className="campo mt-1 text-sm"
                value={projectId}
                onChange={(e) => {
                  const p = data?.projects.find((x) => x.id === e.target.value);
                  setProjectId(e.target.value);
                  if (p) setProjectName(p.name);
                }}
              >
                <option value="">Selecciona un proyecto…</option>
                {data?.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="font-semibold text-tinta-suave">Project ID</label>
              <input className="campo mt-1 font-mono text-xs" placeholder="prj_..." value={projectId} onChange={(e) => setProjectId(e.target.value)} />
            </div>
            <div>
              <label className="font-semibold text-tinta-suave">Nombre del proyecto</label>
              <input className="campo mt-1 text-xs" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">Notas</label>
            <textarea className="campo mt-1 text-xs min-h-[60px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-humo/60">
            <button type="submit" disabled={saveMut.isPending} className="btn btn-primario !py-2 !px-4 text-xs">
              💾 Guardar Vercel
            </button>
            {(cfg?.has_api_token || cfg?.has_secondary_secret) && (
              <button type="button" onClick={() => disconnectMut.mutate()} className="btn btn-peligro !py-2 !px-3 text-xs">
                Desconectar
              </button>
            )}
          </div>
        </form>
      )}
    </ModalShell>
  );
}

/* ── 4. Cloudflare Card + Modal ────────────────────────────── */

interface CloudflareOverview {
  connected: boolean;
  error?: string | null;
  config: InfraConfig;
  doh?: {
    nameservers: string[];
    a_records: string[];
    cname_records: string[];
    on_cloudflare_ns: boolean;
  } | null;
  zones: Array<{ id: string; name: string; status: string; plan?: string; name_servers: string[] }>;
  selected_zone?: { id: string; name: string; status: string; plan?: string; name_servers: string[] } | null;
  dns_records: Array<{ id: string; type: string; name: string; content: string; proxied: boolean; ttl: number }>;
  ssl_mode?: string | null;
  always_use_https?: string | null;
  development_mode?: string | null;
}

export function CloudflareIntegrationCard({ onNotify }: { onNotify?: NotifyFn }) {
  const qc = useQueryClient();
  const { data } = useInfraSummary();
  const [open, setOpen] = useState(false);

  const cfg = data?.configs?.cloudflare;

  const probeMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/infra/cloudflare/probe", null, { timeout: 20000 })).data as {
        ok: boolean;
        detail: string;
      },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      onNotify?.(r.ok ? "ok" : "error", `Cloudflare: ${r.detail}`);
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo verificar DNS/Cloudflare.")),
  });

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#F38020]/15 text-[#F38020] text-2xl">
                ☁️
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">Cloudflare (Dominio)</h3>
                <p className="text-xs text-tinta-suave truncate">{cfg?.domain_name || "Configura tu dominio"}</p>
              </div>
            </div>
            <span
              className={`insignia ${
                cfg?.last_check_ok === true
                  ? "bg-exito-tenue text-exito"
                  : cfg?.last_check_ok === false
                    ? "bg-alerta-tenue text-alerta"
                    : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              {cfg?.has_api_token ? "API Conectada" : "Solo DNS público"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Verifica propagación <b>DNS</b>, proxy naranja, modo <b>SSL/HTTPS</b>, administra registros DNS y purga la caché de Cloudflare.
          </p>

          <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-2.5 text-[11px] text-tinta-suave space-y-1">
            <p className="truncate font-mono text-tinta">{cfg?.domain_name || "Sin dominio aún"}</p>
            <p>
              Último chequeo: <b className="text-tinta">{cfg?.last_check_detail || "Pendiente"}</b>
            </p>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap gap-2">
          <button type="button" disabled={probeMut.isPending} className="btn btn-secundario !py-1.5 !px-3 text-xs" onClick={() => probeMut.mutate()}>
            {probeMut.isPending ? "Verificando…" : "🔍 Verificar DNS"}
          </button>
          <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs flex-1" onClick={() => setOpen(true)}>
            ⚙️ Gestionar Cloudflare
          </button>
        </div>
      </div>

      {open && <CloudflareModal cfg={cfg} onClose={() => setOpen(false)} onNotify={onNotify} />}
    </>
  );
}

function CloudflareModal({
  cfg,
  onClose,
  onNotify,
}: {
  cfg?: InfraConfig;
  onClose: () => void;
  onNotify?: NotifyFn;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"dns" | "ssl" | "config">(cfg?.has_api_token ? "dns" : "config");
  const [domainName, setDomainName] = useState(cfg?.domain_name ?? "");
  const [apiToken, setApiToken] = useState("");
  const [zoneId, setZoneId] = useState(cfg?.resource_id ?? "");
  const [notes, setNotes] = useState(cfg?.notes ?? "");

  // New DNS record form
  const [dnsType, setDnsType] = useState<"A" | "AAAA" | "CNAME" | "TXT" | "MX">("CNAME");
  const [dnsName, setDnsName] = useState("");
  const [dnsContent, setDnsContent] = useState("");
  const [dnsProxied, setDnsProxied] = useState(true);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-infra-cloudflare"],
    queryFn: async () => (await api.get("/admin/integrations/infra/cloudflare/overview")).data as CloudflareOverview,
  });

  useEffect(() => {
    if (data?.selected_zone?.id && !zoneId) {
      setZoneId(data.selected_zone.id);
    }
  }, [data, zoneId]);

  const saveMut = useMutation({
    mutationFn: async () =>
      api.put("/admin/integrations/infra/config/cloudflare", {
        domain_name: domainName,
        ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
        resource_id: zoneId,
        notes,
      }),
    onSuccess: () => {
      setApiToken("");
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "Configuración de Cloudflare guardada.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo guardar Cloudflare.")),
  });

  const addDnsMut = useMutation({
    mutationFn: async () =>
      api.post("/admin/integrations/infra/cloudflare/dns", {
        type: dnsType,
        name: dnsName,
        content: dnsContent,
        proxied: dnsProxied,
      }),
    onSuccess: () => {
      setDnsName("");
      setDnsContent("");
      refetch();
      onNotify?.("ok", "Registro DNS creado en Cloudflare.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo crear el registro DNS.")),
  });

  const delDnsMut = useMutation({
    mutationFn: async (id: string) => api.delete(`/admin/integrations/infra/cloudflare/dns/${id}`),
    onSuccess: () => {
      refetch();
      onNotify?.("ok", "Registro DNS eliminado.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo eliminar registro DNS.")),
  });

  const purgeMut = useMutation({
    mutationFn: async () => api.post("/admin/integrations/infra/cloudflare/purge-cache"),
    onSuccess: () => onNotify?.("ok", "Caché de Cloudflare purgada completamente."),
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo purgar la caché.")),
  });

  const toggleSettingMut = useMutation({
    mutationFn: async ({ setting, value }: { setting: "always_use_https" | "development_mode"; value: "on" | "off" }) =>
      api.post("/admin/integrations/infra/cloudflare/settings", { setting, value }),
    onSuccess: () => {
      refetch();
      onNotify?.("ok", "Ajuste actualizado en Cloudflare.");
    },
    onError: (err) => onNotify?.("error", mensajeError(err, "No se pudo actualizar ajuste.")),
  });

  const disconnectMut = useMutation({
    mutationFn: async () => api.delete("/admin/integrations/infra/config/cloudflare/credentials"),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-infra-summary"] });
      refetch();
      onNotify?.("ok", "Token de Cloudflare desconectado.");
    },
  });

  return (
    <ModalShell title="☁️ Cloudflare — Dominio, DNS, SSL y Caché" subtitle={domainName || "Sin dominio configurado"} onClose={onClose}>
      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "dns" as const, label: `DNS y Dominio (${data?.dns_records?.length ?? 0})` },
          { id: "ssl" as const, label: "SSL y Caché" },
          { id: "config" as const, label: "Configuración" },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-semibold border-b-2 ${
              tab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Consultando Cloudflare…</p>}
      {data?.error && <p className="text-xs text-alerta">{data.error}</p>}

      {tab === "dns" && (
        <div className="space-y-4 text-xs">
          {data?.doh && (
            <div className="rounded-xl border border-humo bg-nube/50 p-3 space-y-1">
              <p className="font-bold text-tinta">
                Estado DNS público (Cloudflare DoH):{" "}
                <span className={data.doh.on_cloudflare_ns ? "text-exito" : "text-amber-600"}>
                  {data.doh.on_cloudflare_ns ? "✅ Apuntando a Cloudflare NS" : "⚠️ Nameservers externos"}
                </span>
              </p>
              <p className="text-tinta-suave font-mono text-[11px]">
                NS: {data.doh.nameservers.join(", ") || "—"}
              </p>
              {(data.doh.a_records.length > 0 || data.doh.cname_records.length > 0) && (
                <p className="text-tinta-suave font-mono text-[11px]">
                  A: {data.doh.a_records.join(", ") || "—"} · CNAME: {data.doh.cname_records.join(", ") || "—"}
                </p>
              )}
            </div>
          )}

          {!data?.connected ? (
            <p className="text-tinta-suave">
              Agrega tu <b>Cloudflare API Token</b> en <b>Configuración</b> para administrar registros DNS y purgar caché desde aquí.
            </p>
          ) : (
            <>
              <form
                className="rounded-xl border border-humo p-3 grid grid-cols-1 sm:grid-cols-6 gap-2 items-end"
                onSubmit={(e) => {
                  e.preventDefault();
                  addDnsMut.mutate();
                }}
              >
                <div>
                  <label className="text-[10px] font-semibold text-tinta-suave">Tipo</label>
                  <select className="campo !py-1.5 !text-xs mt-0.5" value={dnsType} onChange={(e) => setDnsType(e.target.value as "A" | "AAAA" | "CNAME" | "TXT" | "MX")}>
                    {["A", "AAAA", "CNAME", "TXT", "MX"].map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[10px] font-semibold text-tinta-suave">Nombre</label>
                  <input className="campo !py-1.5 !text-xs mt-0.5 font-mono" placeholder="@ o www" value={dnsName} onChange={(e) => setDnsName(e.target.value)} required />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[10px] font-semibold text-tinta-suave">Contenido</label>
                  <input className="campo !py-1.5 !text-xs mt-0.5 font-mono" placeholder="cname.vercel-dns.com" value={dnsContent} onChange={(e) => setDnsContent(e.target.value)} required />
                </div>
                <button type="submit" disabled={addDnsMut.isPending} className="btn btn-primario !py-1.5 !px-3 text-xs">
                  + Agregar
                </button>
                {(dnsType === "A" || dnsType === "AAAA" || dnsType === "CNAME") && (
                  <label className="sm:col-span-6 flex items-center gap-2 text-[11px] text-tinta cursor-pointer">
                    <input type="checkbox" checked={dnsProxied} onChange={(e) => setDnsProxied(e.target.checked)} />
                    Activar Proxy Cloudflare (nube naranja ☁️)
                  </label>
                )}
              </form>

              <div className="max-h-72 overflow-y-auto rounded-xl border border-humo">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave sticky top-0">
                    <tr>
                      <th className="p-2 text-left">Tipo</th>
                      <th className="p-2 text-left">Nombre</th>
                      <th className="p-2 text-left">Contenido</th>
                      <th className="p-2 text-center">Proxy</th>
                      <th className="p-2 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {data.dns_records.map((rec) => (
                      <tr key={rec.id}>
                        <td className="p-2 font-bold text-tinta">{rec.type}</td>
                        <td className="p-2 font-mono text-[11px] text-tinta">{rec.name}</td>
                        <td className="p-2 font-mono text-[11px] text-tinta-suave max-w-xs truncate">{rec.content}</td>
                        <td className="p-2 text-center">{rec.proxied ? "🟠 Proxy" : "⚪ DNS"}</td>
                        <td className="p-2 text-right">
                          <button
                            type="button"
                            className="text-alerta font-semibold hover:underline"
                            onClick={() => {
                              if (window.confirm(`¿Eliminar registro ${rec.type} ${rec.name}?`)) delDnsMut.mutate(rec.id);
                            }}
                          >
                            Borrar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {tab === "ssl" && (
        <div className="space-y-4 text-xs">
          {!data?.connected ? (
            <p className="text-tinta-suave">Conecta tu Cloudflare API Token para controlar SSL y purgar caché.</p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-tinta-suave">Modo SSL/TLS</p>
                  <p className="font-bold text-base text-tinta uppercase">{data.ssl_mode || "—"}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-tinta-suave">Always Use HTTPS</p>
                    <p className="font-bold text-tinta">{data.always_use_https === "on" ? "Activo" : "Inactivo"}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    onClick={() =>
                      toggleSettingMut.mutate({
                        setting: "always_use_https",
                        value: data.always_use_https === "on" ? "off" : "on",
                      })
                    }
                  >
                    {data.always_use_https === "on" ? "Apagar" : "Activar"}
                  </button>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-tinta-suave">Development Mode</p>
                    <p className="font-bold text-tinta">{data.development_mode === "on" ? "Activo" : "Inactivo"}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    onClick={() =>
                      toggleSettingMut.mutate({
                        setting: "development_mode",
                        value: data.development_mode === "on" ? "off" : "on",
                      })
                    }
                  >
                    {data.development_mode === "on" ? "Apagar" : "Activar"}
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={purgeMut.isPending}
                onClick={() => {
                  if (window.confirm("¿Purgar TODA la caché de Cloudflare para este dominio?")) purgeMut.mutate();
                }}
                className="btn btn-primario !py-2 !px-4 text-xs"
              >
                {purgeMut.isPending ? "Purgando…" : "🧹 Purgar toda la caché de Cloudflare"}
              </button>
            </>
          )}
        </div>
      )}

      {tab === "config" && (
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            saveMut.mutate();
          }}
        >
          <p className="text-tinta-suave">
            Crea un API Token en{" "}
            <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
              Cloudflare API Tokens ↗
            </a>{" "}
            con permisos: <b>Zone:Read</b>, <b>DNS:Edit</b>, <b>Cache Purge:Purge</b> y <b>Zone Settings:Edit</b>.
          </p>
          <div>
            <label className="font-semibold text-tinta-suave">Dominio (ej: alpacachinostore.cl)</label>
            <input className="campo mt-1 font-mono text-sm" value={domainName} onChange={(e) => setDomainName(e.target.value)} placeholder="tudominio.cl" />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">
              Cloudflare API Token {cfg?.api_token_masked ? `(actual: ${cfg.api_token_masked})` : ""}
            </label>
            <input type="password" className="campo mt-1 font-mono text-sm" value={apiToken} onChange={(e) => setApiToken(e.target.value)} placeholder="Deja vacío para conservar el token" />
          </div>
          {(data?.zones?.length ?? 0) > 0 && (
            <div>
              <label className="font-semibold text-tinta-suave">Zona detectada</label>
              <select
                className="campo mt-1 text-sm"
                value={zoneId}
                onChange={(e) => {
                  const z = data?.zones.find((x) => x.id === e.target.value);
                  setZoneId(e.target.value);
                  if (z && !domainName) setDomainName(z.name);
                }}
              >
                <option value="">Selecciona una zona…</option>
                {data?.zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name} ({z.status} · {z.plan || "Plan"})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="font-semibold text-tinta-suave">Zone ID</label>
            <input className="campo mt-1 font-mono text-xs" value={zoneId} onChange={(e) => setZoneId(e.target.value)} placeholder="Se detecta automáticamente al conectar el token" />
          </div>
          <div>
            <label className="font-semibold text-tinta-suave">Notas</label>
            <textarea className="campo mt-1 text-xs min-h-[60px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-humo/60">
            <button type="submit" disabled={saveMut.isPending} className="btn btn-primario !py-2 !px-4 text-xs">
              💾 Guardar Cloudflare
            </button>
            {cfg?.has_api_token && (
              <button type="button" onClick={() => disconnectMut.mutate()} className="btn btn-peligro !py-2 !px-3 text-xs">
                Desconectar Token
              </button>
            )}
          </div>
        </form>
      )}
    </ModalShell>
  );
}
