import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso, Cargando, ErrorCarga } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

export type PlatformId = "facebook" | "instagram" | "mercado_libre" | "metha";

export interface PlatformIntegration {
  platform: PlatformId;
  is_active: boolean;
  is_connected: boolean;
  credential_1_masked: string | null;
  credential_2_masked: string | null;
  credential_3_masked: string | null;
  credential_4_masked: string | null;
  connected_at: string | null;
}

export interface PlatformField {
  key: "credential_1" | "credential_2" | "credential_3" | "credential_4";
  label: string;
  isSecret?: boolean;
  placeholder?: string;
}

export interface PlatformConfig {
  id: PlatformId;
  name: string;
  description: string;
  colorBg: string;
  colorText: string;
  colorAccent: string;
  hasStats: boolean;
  hasPost: boolean;
  fields: PlatformField[];
}

/* ── Configuración de Plataformas ──────────────────────────── */

const PLATFORMS: PlatformConfig[] = [
  {
    id: "facebook",
    name: "Facebook",
    description: "Conecta tu página de Facebook para publicar productos, gestionar pedidos y ver estadísticas.",
    colorBg: "rgba(24, 119, 242, 0.12)",
    colorText: "#1877F2",
    colorAccent: "#1877F2",
    hasStats: true,
    hasPost: true,
    fields: [
      { key: "credential_1", label: "App ID", isSecret: false, placeholder: "1597192272..." },
      { key: "credential_2", label: "App Secret", isSecret: true, placeholder: "c91f5b38..." },
      { key: "credential_3", label: "Access Token (Page)", isSecret: true, placeholder: "EAAWso04..." },
      { key: "credential_4", label: "Page ID", isSecret: false, placeholder: "61595944425685" },
    ],
  },
  {
    id: "instagram",
    name: "Instagram",
    description: "Publica productos en tu tienda de Instagram, ve estadísticas de tu perfil y tus publicaciones recientes.",
    colorBg: "linear-gradient(135deg, rgba(225, 48, 108, 0.18) 0%, rgba(131, 58, 180, 0.18) 100%)",
    colorText: "#E1306C",
    colorAccent: "#E1306C",
    hasStats: true,
    hasPost: true,
    fields: [
      { key: "credential_1", label: "Access Token", isSecret: true, placeholder: "EAAQg9cs..." },
      { key: "credential_2", label: "Account ID", isSecret: false, placeholder: "17841464076374137" },
    ],
  },
  {
    id: "mercado_libre",
    name: "Mercado Libre",
    description: "Sincroniza tu catálogo con Mercado Libre y gestiona ventas automáticamente.",
    colorBg: "rgba(255, 230, 0, 0.25)",
    colorText: "#2D3277",
    colorAccent: "#FFE600",
    hasStats: false,
    hasPost: false,
    fields: [
      { key: "credential_1", label: "Client ID", isSecret: false, placeholder: "123456789" },
      { key: "credential_2", label: "Client Secret", isSecret: true, placeholder: "••••••••••••••••" },
      { key: "credential_3", label: "Access Token", isSecret: true, placeholder: "APP_USR-..." },
    ],
  },
  {
    id: "metha",
    name: "Metha API",
    description: "Integra la API de Metha para gestión logística y despachos automatizados.",
    colorBg: "rgba(124, 58, 237, 0.15)",
    colorText: "#7C3AED",
    colorAccent: "#7C3AED",
    hasStats: false,
    hasPost: false,
    fields: [
      { key: "credential_1", label: "API Key", isSecret: true, placeholder: "mth_live_..." },
      { key: "credential_2", label: "Secret Key", isSecret: true, placeholder: "••••••••••••••••" },
    ],
  },
];

/* ── Iconos SVG ─────────────────────────────────────────────── */

function PlatformIcon({ platform, className = "h-6 w-6" }: { platform: PlatformId; className?: string }) {
  if (platform === "facebook") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
      </svg>
    );
  }
  if (platform === "instagram") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
        <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
      </svg>
    );
  }
  if (platform === "mercado_libre") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m11 17 2 2a1 1 0 0 0 1.4 0l4.6-4.6a2 2 0 0 0 0-2.8l-3.4-3.4a2 2 0 0 0-2.8 0L9.4 11.6" />
        <path d="m14 14-2-2a1 1 0 0 0-1.4 0L6 16.6a2 2 0 0 0 0 2.8l3.4 3.4a2 2 0 0 0 2.8 0l3.4-3.4" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
      <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
    </svg>
  );
}

function EyeIcon({ show, className = "h-4 w-4" }: { show: boolean; className?: string }) {
  if (show) {
    return (
      <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
      </svg>
    );
  }
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18" />
    </svg>
  );
}

function CloseIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function SpinnerIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}

function CheckIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
    </svg>
  );
}

function XIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

/* ── Tipos de respuesta ─────────────────────────────────────── */

interface TestResult {
  ok: boolean;
  platform: string;
  detail?: Record<string, unknown>;
  error?: string;
}

type ActiveModal =
  | { type: "config"; platform: PlatformConfig }
  | { type: "disconnect"; platform: PlatformConfig }
  | { type: "stats"; platform: PlatformConfig }
  | { type: "post"; platform: PlatformConfig };

/* ── Componente Principal ──────────────────────────────────── */

export default function IntegracionesTab() {
  const queryClient = useQueryClient();
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal | null>(null);

  // Formulario de configuración
  const [formValues, setFormValues] = useState<Record<string, string>>({
    credential_1: "", credential_2: "", credential_3: "", credential_4: "",
  });
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [errorModal, setErrorModal] = useState<string | null>(null);

  // Estado de test por plataforma
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [testingPlatform, setTestingPlatform] = useState<string | null>(null);

  // Formulario de publicación
  const [postForm, setPostForm] = useState({ message: "", link: "", image_url: "", caption: "" });
  const [postResult, setPostResult] = useState<string | null>(null);

  // Datos de stats
  const [statsData, setStatsData] = useState<Record<string, unknown> | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  /* ── Queries ─────────────────────────────────────────────── */

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-integrations"],
    queryFn: async () => {
      const res = await api.get("/admin/integrations");
      return res.data as PlatformIntegration[];
    },
  });

  const integracionesMap = new Map<string, PlatformIntegration>();
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item?.platform) integracionesMap.set(item.platform, item);
    }
  }

  /* ── Mutations ───────────────────────────────────────────── */

  const guardarMutation = useMutation({
    mutationFn: async ({ platform, payload }: { platform: PlatformId; payload: Record<string, string> }) => {
      const res = await api.put(`/admin/integrations/${platform}`, payload);
      return res.data;
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["admin-integrations"] });
      const name = PLATFORMS.find((p) => p.id === variables.platform)?.name ?? variables.platform;
      setAviso({ tono: "ok", texto: `Integración con ${name} guardada correctamente.` });
      cerrarModal();
    },
    onError: (err) => setErrorModal(mensajeError(err, "No se pudo guardar la configuración.")),
  });

  const desconectarMutation = useMutation({
    mutationFn: async (platform: PlatformId) => {
      const res = await api.delete(`/admin/integrations/${platform}`);
      return res.data;
    },
    onSuccess: (_, platform) => {
      queryClient.invalidateQueries({ queryKey: ["admin-integrations"] });
      setTestResults((prev) => { const n = { ...prev }; delete n[platform]; return n; });
      const name = PLATFORMS.find((p) => p.id === platform)?.name ?? platform;
      setAviso({ tono: "ok", texto: `${name} desconectado.` });
      cerrarModal();
    },
    onError: (err) => {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo desconectar.") });
      cerrarModal();
    },
  });

  /* ── Handlers ────────────────────────────────────────────── */

  const abrirModal = (modal: ActiveModal) => {
    setActiveModal(modal);
    if (modal.type === "config") {
      setFormValues({ credential_1: "", credential_2: "", credential_3: "", credential_4: "" });
      setShowSecrets({});
      setErrorModal(null);
    }
    if (modal.type === "stats") {
      setStatsData(null);
      setStatsError(null);
      cargarStats(modal.platform.id);
    }
    if (modal.type === "post") {
      setPostForm({ message: "", link: "", image_url: "", caption: "" });
      setPostResult(null);
    }
  };

  const cerrarModal = () => {
    setActiveModal(null);
    setErrorModal(null);
    setStatsData(null);
    setStatsError(null);
    setPostResult(null);
  };

  const probarConexion = async (platformId: PlatformId) => {
    setTestingPlatform(platformId);
    try {
      const res = await api.post(`/admin/integrations/${platformId}/test`);
      setTestResults((prev) => ({ ...prev, [platformId]: res.data as TestResult }));
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [platformId]: { ok: false, platform: platformId, error: "Error de red al contactar el servidor." },
      }));
    } finally {
      setTestingPlatform(null);
    }
  };

  const cargarStats = async (platformId: PlatformId) => {
    setStatsLoading(true);
    setStatsError(null);
    try {
      const res = await api.get(`/admin/integrations/${platformId}/stats`);
      setStatsData(res.data as Record<string, unknown>);
    } catch (err) {
      setStatsError(mensajeError(err, "No se pudieron cargar las estadísticas."));
    } finally {
      setStatsLoading(false);
    }
  };

  const handleGuardar = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeModal?.type !== "config") return;
    const platform = activeModal.platform;
    setErrorModal(null);

    const isConnected = integracionesMap.get(platform.id)?.is_connected ?? false;
    if (!isConnected) {
      const faltantes = platform.fields.filter((f) => !formValues[f.key]?.trim());
      if (faltantes.length > 0) {
        setErrorModal(`Completa los campos requeridos: ${faltantes.map((f) => f.label).join(", ")}.`);
        return;
      }
    }

    const payload: Record<string, string> = {};
    for (const f of platform.fields) {
      const val = formValues[f.key]?.trim();
      if (val) payload[f.key] = val;
    }

    if (isConnected && Object.keys(payload).length === 0) {
      setErrorModal("Ingresa al menos un campo nuevo para actualizar, o cancela.");
      return;
    }

    guardarMutation.mutate({ platform: platform.id, payload });
  };

  const handlePublicar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeModal?.type !== "post") return;
    const platformId = activeModal.platform.id;
    setPostResult(null);

    try {
      if (platformId === "facebook") {
        if (!postForm.message.trim()) { setPostResult("❌ El mensaje es obligatorio."); return; }
        const res = await api.post("/admin/integrations/facebook/post", {
          message: postForm.message,
          link: postForm.link || null,
          image_url: postForm.image_url || null,
        });
        const d = res.data as { ok: boolean; post_id?: string };
        setPostResult(d.ok ? `✅ Publicado en Facebook. ID: ${d.post_id}` : "❌ No se pudo publicar.");
      } else if (platformId === "instagram") {
        if (!postForm.image_url.trim() || !postForm.caption.trim()) {
          setPostResult("❌ La URL de imagen y el caption son obligatorios para Instagram.");
          return;
        }
        const res = await api.post("/admin/integrations/instagram/post", {
          image_url: postForm.image_url,
          caption: postForm.caption,
        });
        const d = res.data as { ok: boolean; media_id?: string };
        setPostResult(d.ok ? `✅ Publicado en Instagram. ID: ${d.media_id}` : "❌ No se pudo publicar.");
      }
    } catch (err) {
      setPostResult(`❌ ${mensajeError(err, "Error al publicar.")}`);
    }
  };

  /* ── Render ──────────────────────────────────────────────── */

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-xl font-extrabold sm:text-2xl text-tinta">
          Integraciones de plataformas
        </h2>
        <p className="text-sm text-tinta-suave max-w-2xl">
          Conecta tus canales de venta. Prueba la conexión en tiempo real, publica productos y consulta estadísticas directamente desde el panel.
        </p>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}
      {isLoading && <Cargando texto="Cargando integraciones" />}
      {error && <ErrorCarga texto="No pudimos cargar las integraciones del servidor." />}

      {/* Centro de Sincronización Masiva: Catálogo Web + Portadas WebP + Marketplace */}
      <CatalogSyncHub onNotify={(tono, texto) => setAviso({ tono, texto })} />

      {/* Grid de tarjetas */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {PLATFORMS.map((platform) => {
          const integration = integracionesMap.get(platform.id);
          const isConnected = integration?.is_connected ?? false;
          const connectedDate = integration?.connected_at
            ? new Date(integration.connected_at).toLocaleDateString("es-CL")
            : null;
          const testResult = testResults[platform.id];
          const isTesting = testingPlatform === platform.id;

          return (
            <div
              key={platform.id}
              className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta"
            >
              <div>
                {/* Cabecera */}
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-xs"
                      style={{ background: platform.colorBg, color: platform.colorText }}
                    >
                      <PlatformIcon platform={platform.id} className="h-6 w-6" />
                    </div>
                    <div>
                      <h3 className="font-display text-lg font-bold text-tinta">{platform.name}</h3>
                      {isConnected && connectedDate && (
                        <p className="text-xs text-tinta-suave">Conectado el {connectedDate}</p>
                      )}
                    </div>
                  </div>

                  {/* Insignia de estado */}
                  <span className={`insignia ${isConnected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
                    <span className={`inline-block h-1.5 w-1.5 rounded-full ${isConnected ? "bg-exito" : "bg-tinta-suave/60"}`} />
                    {isConnected ? "Conectado" : "Desconectado"}
                  </span>
                </div>

                {/* Descripción */}
                <p className="mt-3 text-sm text-tinta-suave leading-relaxed">{platform.description}</p>

                {/* Credenciales enmascaradas */}
                {isConnected && (
                  <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-tinta-suave uppercase tracking-wider text-[11px]">
                        Credenciales vinculadas
                      </span>
                      <span className="text-[11px] text-exito font-medium flex items-center gap-1">
                        <span className="h-1.5 w-1.5 rounded-full bg-exito" />
                        Activa
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {platform.fields.map((f) => {
                        const maskedVal = integration?.[`${f.key}_masked` as keyof PlatformIntegration];
                        return (
                          <div key={f.key} className="rounded-lg border border-humo/50 bg-superficie p-2 flex flex-col">
                            <span className="text-[11px] text-tinta-suave">{f.label}</span>
                            <span className="font-mono text-xs font-semibold text-tinta truncate mt-0.5">
                              {maskedVal ? String(maskedVal) : "••••••••"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Resultado del test */}
                {testResult && (
                  <div className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs flex items-start gap-2 ${testResult.ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
                    {testResult.ok
                      ? <CheckIcon className="h-4 w-4 shrink-0 mt-0.5" />
                      : <XIcon className="h-4 w-4 shrink-0 mt-0.5" />}
                    <div>
                      {testResult.ok ? (
                        <div>
                          <span className="font-semibold">Conexión OK</span>
                          {testResult.detail && (
                            <ul className="mt-1 space-y-0.5 text-[11px] opacity-80">
                              {Boolean(testResult.detail.name) && <li>Cuenta: {String(testResult.detail.name)}</li>}
                              {Boolean(testResult.detail.page_name) && <li>Página: {String(testResult.detail.page_name)}</li>}
                              {testResult.detail.fan_count != null && <li>Fans: {String(testResult.detail.fan_count)}</li>}
                              {testResult.detail.followers_count != null && <li>Seguidores: {String(testResult.detail.followers_count)}</li>}
                              {Boolean(testResult.detail.username) && <li>@{String(testResult.detail.username)}</li>}
                              {Boolean((testResult.detail as { granted_permissions?: string[] }).granted_permissions) && (
                                <li>Permisos: {(testResult.detail as { granted_permissions: string[] }).granted_permissions.join(", ")}</li>
                              )}
                            </ul>
                          )}
                        </div>
                      ) : (
                        <div>
                          <span className="font-semibold">Error de conexión</span>
                          <p className="mt-0.5 text-[11px] opacity-80">{testResult.error}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Botones de acción */}
              <div className="mt-5 pt-4 border-t border-humo/60 space-y-2">
                {/* Fila 1: Probar + Stats + Publicar */}
                {isConnected && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold flex items-center gap-1.5"
                      onClick={() => probarConexion(platform.id)}
                      disabled={isTesting}
                    >
                      {isTesting ? <SpinnerIcon className="h-3.5 w-3.5" /> : <span>🔌</span>}
                      {isTesting ? "Probando…" : "Probar conexión"}
                    </button>

                    {platform.hasStats && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                        onClick={() => abrirModal({ type: "stats", platform })}
                      >
                        📊 Estadísticas
                      </button>
                    )}

                    {platform.hasPost && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                        onClick={() => abrirModal({ type: "post", platform })}
                      >
                        ✏️ Publicar
                      </button>
                    )}
                  </div>
                )}

                {/* Fila 2: Configurar + Desconectar */}
                <div className="flex items-center justify-end gap-2">
                  {isConnected ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-secundario !py-2 !px-4 text-xs font-semibold"
                        onClick={() => abrirModal({ type: "config", platform })}
                      >
                        Configurar
                      </button>
                      <button
                        type="button"
                        className="btn btn-peligro !py-2 !px-4 text-xs font-semibold"
                        onClick={() => abrirModal({ type: "disconnect", platform })}
                        disabled={desconectarMutation.isPending}
                      >
                        Desconectar
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primario !py-2 !px-5 text-xs font-semibold"
                      onClick={() => abrirModal({ type: "config", platform })}
                    >
                      Conectar
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Modal de Configuración ─────────────────────────────── */}
      {activeModal?.type === "config" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="modal-config-titulo">
          <div className="panel w-full max-w-lg p-6 sm:p-7 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: activeModal.platform.colorBg, color: activeModal.platform.colorText }}>
                  <PlatformIcon platform={activeModal.platform.id} className="h-6 w-6" />
                </div>
                <div>
                  <h3 id="modal-config-titulo" className="font-display text-xl font-bold text-tinta">
                    {integracionesMap.get(activeModal.platform.id)?.is_connected
                      ? `Actualizar ${activeModal.platform.name}`
                      : `Conectar con ${activeModal.platform.name}`}
                  </h3>
                  <p className="text-xs text-tinta-suave">Ingresa las credenciales API de la plataforma</p>
                </div>
              </div>
              <button type="button" onClick={cerrarModal} className="text-tinta-suave hover:text-tinta p-1 rounded-lg transition-colors" aria-label="Cerrar">
                <CloseIcon />
              </button>
            </div>

            {errorModal && <Aviso tono="error">{errorModal}</Aviso>}

            <form onSubmit={handleGuardar} className="space-y-4">
              {activeModal.platform.fields.map((f) => {
                const masked = integracionesMap.get(activeModal.platform.id)?.[`${f.key}_masked` as keyof PlatformIntegration];
                const isVisible = Boolean(showSecrets[f.key]);
                return (
                  <div key={f.key}>
                    <label className="etiqueta-campo" htmlFor={`cfg-${f.key}`}>{f.label}</label>
                    <div className="relative">
                      <input
                        id={`cfg-${f.key}`}
                        type={f.isSecret && !isVisible ? "password" : "text"}
                        className={`campo ${f.isSecret ? "pr-10" : ""}`}
                        value={formValues[f.key] ?? ""}
                        onChange={(e) => setFormValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={masked ? `Actual: ${masked} (vacío = mantener)` : (f.placeholder ?? `Ingresa ${f.label}`)}
                        autoComplete="off"
                      />
                      {f.isSecret && (
                        <button type="button" onClick={() => setShowSecrets((p) => ({ ...p, [f.key]: !p[f.key] }))}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-tinta-suave hover:text-tinta transition-colors" aria-label={isVisible ? "Ocultar" : "Mostrar"}>
                          <EyeIcon show={isVisible} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              <div className="pt-2 flex items-center justify-end gap-3">
                <button type="button" className="btn btn-secundario" onClick={cerrarModal} disabled={guardarMutation.isPending}>Cancelar</button>
                <button type="submit" className="btn btn-primario" disabled={guardarMutation.isPending}>
                  {guardarMutation.isPending ? "Guardando…" : "Guardar"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal de Desconexión ───────────────────────────────── */}
      {activeModal?.type === "disconnect" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="modal-disc-titulo">
          <div className="panel w-full max-w-md p-6 space-y-4 shadow-2xl">
            <h3 id="modal-disc-titulo" className="font-display text-lg font-bold text-tinta">
              ¿Desconectar {activeModal.platform.name}?
            </h3>
            <p className="text-sm text-tinta-suave leading-relaxed">
              Se eliminarán las credenciales del servidor y se pausará la sincronización. Podrás reconectarla en cualquier momento.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button type="button" className="btn btn-secundario text-xs !py-2 !px-4" onClick={cerrarModal} disabled={desconectarMutation.isPending}>Cancelar</button>
              <button type="button" className="btn btn-peligro text-xs !py-2 !px-4"
                onClick={() => desconectarMutation.mutate(activeModal.platform.id)}
                disabled={desconectarMutation.isPending}>
                {desconectarMutation.isPending ? "Desconectando…" : "Confirmar desconexión"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de Estadísticas ──────────────────────────────── */}
      {activeModal?.type === "stats" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="modal-stats-titulo">
          <div className="panel w-full max-w-2xl max-h-[85vh] overflow-y-auto p-6 sm:p-7 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4 sticky top-0 bg-superficie pb-3 border-b border-humo">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ background: activeModal.platform.colorBg, color: activeModal.platform.colorText }}>
                  <PlatformIcon platform={activeModal.platform.id} className="h-5 w-5" />
                </div>
                <h3 id="modal-stats-titulo" className="font-display text-xl font-bold text-tinta">
                  Estadísticas — {activeModal.platform.name}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs flex items-center gap-1.5"
                  onClick={() => cargarStats(activeModal.platform.id)} disabled={statsLoading}>
                  {statsLoading ? <SpinnerIcon className="h-3.5 w-3.5" /> : "🔄"} Actualizar
                </button>
                <button type="button" onClick={cerrarModal} className="text-tinta-suave hover:text-tinta p-1 rounded-lg" aria-label="Cerrar">
                  <CloseIcon />
                </button>
              </div>
            </div>

            {statsLoading && <Cargando texto="Consultando estadísticas" />}
            {statsError && <Aviso tono="error">{statsError}</Aviso>}

            {/* Stats de Facebook */}
            {!statsLoading && !statsError && statsData && activeModal.platform.id === "facebook" && (
              <StatsViewFacebook data={statsData} />
            )}

            {/* Stats de Instagram */}
            {!statsLoading && !statsError && statsData && activeModal.platform.id === "instagram" && (
              <StatsViewInstagram data={statsData} />
            )}
          </div>
        </div>
      )}

      {/* ── Modal de Publicación ───────────────────────────────── */}
      {activeModal?.type === "post" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="modal-post-titulo">
          <div className="panel w-full max-w-lg p-6 sm:p-7 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ background: activeModal.platform.colorBg, color: activeModal.platform.colorText }}>
                  <PlatformIcon platform={activeModal.platform.id} className="h-5 w-5" />
                </div>
                <h3 id="modal-post-titulo" className="font-display text-xl font-bold text-tinta">
                  Publicar en {activeModal.platform.name}
                </h3>
              </div>
              <button type="button" onClick={cerrarModal} className="text-tinta-suave hover:text-tinta p-1 rounded-lg" aria-label="Cerrar">
                <CloseIcon />
              </button>
            </div>

            {postResult && (
              <Aviso tono={postResult.startsWith("✅") ? "ok" : "error"}>{postResult}</Aviso>
            )}

            <form onSubmit={handlePublicar} className="space-y-4">
              {activeModal.platform.id === "facebook" && (
                <>
                  <div>
                    <label className="etiqueta-campo" htmlFor="post-message">Mensaje *</label>
                    <textarea id="post-message" rows={4} className="campo resize-none"
                      value={postForm.message}
                      onChange={(e) => setPostForm((p) => ({ ...p, message: e.target.value }))}
                      placeholder="Escribe el mensaje para tu publicación de Facebook…" />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="post-link">URL de enlace (opcional)</label>
                    <input id="post-link" type="url" className="campo" value={postForm.link}
                      onChange={(e) => setPostForm((p) => ({ ...p, link: e.target.value }))}
                      placeholder="https://alpacachino.com/producto/..." />
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="post-img">URL de imagen (opcional)</label>
                    <input id="post-img" type="url" className="campo" value={postForm.image_url}
                      onChange={(e) => setPostForm((p) => ({ ...p, image_url: e.target.value }))}
                      placeholder="https://cdn.ejemplo.com/foto.jpg" />
                  </div>
                </>
              )}

              {activeModal.platform.id === "instagram" && (
                <>
                  <div>
                    <label className="etiqueta-campo" htmlFor="ig-img">URL de imagen pública *</label>
                    <input id="ig-img" type="url" className="campo" value={postForm.image_url}
                      onChange={(e) => setPostForm((p) => ({ ...p, image_url: e.target.value }))}
                      placeholder="https://cdn.ejemplo.com/foto.jpg" />
                    <p className="mt-1 text-xs text-tinta-suave">Debe ser una URL pública accesible (no localhost).</p>
                  </div>
                  <div>
                    <label className="etiqueta-campo" htmlFor="ig-caption">Caption *</label>
                    <textarea id="ig-caption" rows={4} className="campo resize-none"
                      value={postForm.caption}
                      onChange={(e) => setPostForm((p) => ({ ...p, caption: e.target.value }))}
                      placeholder="Describe tu publicación de Instagram… #alpacachino" />
                  </div>
                </>
              )}

              <div className="pt-2 flex items-center justify-end gap-3">
                <button type="button" className="btn btn-secundario" onClick={cerrarModal}>Cancelar</button>
                <button type="submit" className="btn btn-primario">
                  Publicar ahora
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Vistas de estadísticas ──────────────────────────────────── */

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="panel p-4 text-center">
      <p className="text-xs text-tinta-suave mb-1">{label}</p>
      <p className="text-2xl font-bold font-display text-tinta">{value}</p>
      {sub && <p className="text-xs text-tinta-suave/70 mt-0.5">{sub}</p>}
    </div>
  );
}

function StatsViewFacebook({ data }: { data: Record<string, unknown> }) {
  const page = data.page as Record<string, unknown> | undefined;
  const insights = data.insights as Array<{ name: string; values?: Array<{ value: number }> }> | undefined;
  const posts = data.recent_posts as Array<Record<string, unknown>> | undefined;

  const getMetric = (name: string) => {
    const item = insights?.find((i) => i.name === name);
    const vals = item?.values ?? [];
    return vals.reduce((s, v) => s + (v.value ?? 0), 0);
  };

  return (
    <div className="space-y-6">
      {/* Info página */}
      {page && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Página</h4>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <StatCard label="Fans" value={(page.fan_count as number)?.toLocaleString("es-CL") ?? "—"} />
            <StatCard label="Seguidores" value={(page.followers_count as number)?.toLocaleString("es-CL") ?? "—"} />
            <StatCard label="Categoría" value={String(page.category ?? "—")} />
          </div>
        </div>
      )}

      {/* Insights */}
      {insights && insights.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Métricas (últimos días)</h4>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <StatCard label="Impresiones" value={getMetric("page_impressions").toLocaleString("es-CL")} />
            <StatCard label="Alcance" value={getMetric("page_reach").toLocaleString("es-CL")} />
            <StatCard label="Usuarios activos" value={getMetric("page_engaged_users").toLocaleString("es-CL")} />
          </div>
        </div>
      )}

      {/* Posts recientes */}
      {posts && posts.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Publicaciones recientes</h4>
          <div className="space-y-2">
            {posts.map((post) => (
              <div key={String(post.id)} className="rounded-xl border border-humo p-3 flex gap-3 items-start">
                {Boolean(post.full_picture) && (
                  <img src={String(post.full_picture)} alt="" className="h-14 w-14 rounded-lg object-cover shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-xs text-tinta line-clamp-2">{String(post.message ?? "(Sin texto)")}</p>
                  <p className="text-[11px] text-tinta-suave mt-1">
                    {new Date(String(post.created_time)).toLocaleString("es-CL")}
                  </p>
                  {Boolean(post.permalink_url) && (
                    <a href={String(post.permalink_url)} target="_blank" rel="noopener noreferrer"
                      className="text-[11px] text-morado-texto hover:underline mt-0.5 inline-block">
                      Ver en Facebook →
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function StatsViewInstagram({ data }: { data: Record<string, unknown> }) {
  const profile = data.profile as Record<string, unknown> | undefined;
  const insights = data.insights as Record<string, number> | undefined;
  const media = data.recent_media as Array<Record<string, unknown>> | undefined;

  return (
    <div className="space-y-6">
      {/* Perfil */}
      {profile && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Perfil</h4>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <StatCard label="Seguidores" value={(profile.followers_count as number)?.toLocaleString("es-CL") ?? "—"} />
            <StatCard label="Publicaciones" value={(profile.media_count as number)?.toLocaleString("es-CL") ?? "—"} />
            <StatCard label="Usuario" value={profile.username ? `@${profile.username}` : "—"} />
          </div>
          {Boolean(profile.biography) && (
            <p className="mt-3 text-sm text-tinta-suave bg-nube/60 rounded-xl px-3 py-2 leading-relaxed">
              {String(profile.biography)}
            </p>
          )}
        </div>
      )}

      {/* Insights 28 días */}
      {insights && Object.keys(insights).length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Métricas (28 días)</h4>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {insights.reach != null && <StatCard label="Alcance" value={insights.reach.toLocaleString("es-CL")} />}
            {insights.impressions != null && <StatCard label="Impresiones" value={insights.impressions.toLocaleString("es-CL")} />}
            {insights.profile_views != null && <StatCard label="Visitas al perfil" value={insights.profile_views.toLocaleString("es-CL")} />}
            {insights.accounts_engaged != null && <StatCard label="Cuentas activas" value={insights.accounts_engaged.toLocaleString("es-CL")} />}
          </div>
        </div>
      )}

      {/* Posts recientes */}
      {media && media.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-tinta-suave mb-3 uppercase tracking-wide">Publicaciones recientes</h4>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {media.map((m) => (
              <a key={String(m.id)} href={String(m.permalink ?? "#")} target="_blank" rel="noopener noreferrer"
                className="group rounded-xl overflow-hidden border border-humo hover:shadow-levanta transition-shadow">
                {Boolean(m.media_url || m.thumbnail_url) && (
                  <img src={String(m.media_url ?? m.thumbnail_url)} alt={String(m.caption ?? "")}
                    className="w-full aspect-square object-cover" />
                )}
                <div className="p-2">
                  <p className="text-[11px] text-tinta line-clamp-2">{String(m.caption ?? "(Sin caption)")}</p>
                  <div className="mt-1 flex gap-3 text-[11px] text-tinta-suave">
                    <span>❤️ {String(m.like_count ?? 0)}</span>
                    <span>💬 {String(m.comments_count ?? 0)}</span>
                  </div>
                </div>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Sincronizador Masivo de Catálogo, Portadas WebP y Marketplace ───────── */

interface SyncProductItem {
  id: string;
  sku: string;
  title: string;
  publisher: string | null;
  author: string | null;
  price: number;
  cover_url: string | null;
  stock: number;
}

interface CatalogSyncSummary {
  total_active: number;
  with_cover: number;
  without_cover: number;
  new_batch_count: number;
  storage_configured: boolean;
  recent_products: SyncProductItem[];
}

function buildMarketplaceSnippet(p: SyncProductItem): string {
  const sep = "‐---------------------------------";
  return [
    "[Santiago]",
    "Tengo este manga a la venta",
    `Valor a ${p.price}`,
    "También acepto permutas, abajo dejo lista",
    "Entrego en estación de metro a convenir",
    "Hago envíos con previo deposito.",
    "Todos los mangas van con bolsitas",
    "Puedo hacer link de mercado pago! Asi puedes pagar en cuotas pedir envio etc (19% extra) :D",
    "Info:",
    sep,
    `${p.title.replace(/,/g, " ")},${p.publisher ?? "Editorial"},1,Buen estado,${p.price}`,
    sep,
    "REGALOS Y MAS!",
    "Pagina de instagram:",
    "Alpacachino_store",
    "https://www.instagram.com/alpacachino_store?igsh=MXBiY2hodjl3bWRubA==",
    sep,
    "Tienda Web Oficial:",
    `${window.location.origin}/producto/${p.sku}`,
    sep,
    "Marketplace ",
    "https://www.facebook.com/marketplace/profile/1146411844/?ref=permalink&mibextid=dXMIcH",
    sep,
    "WhatsApp community ",
    "https://chat.whatsapp.com/FNyxEV3qlxrJ4jiUUHlmbn",
    sep,
    "Permuta:",
    "https://docs.google.com/document/d/17ZQZh1RYpFP8quO-3CG_R3krA5nUmtX2btYYxa21vpw/edit?usp=drivesdk",
    sep,
    "Medios de Pago:",
    "Efectivo",
    "Deposito",
    "Mercado pago",
    "Crypto",
    "Paypal",
    "Permuta, Permuta + otro medio",
  ].join("\n");
}

function CatalogSyncHub({ onNotify }: { onNotify: (tono: "ok" | "error", texto: string) => void }) {
  const qc = useQueryClient();
  const [searchQ, setSearchQ] = useState("");
  const [importingFile, setImportingFile] = useState(false);
  const [uploadingCovers, setUploadingCovers] = useState(false);
  const [publishingKey, setPublishingKey] = useState<string | null>(null);

  const { data: syncData, isLoading: loadingSync } = useQuery({
    queryKey: ["admin-catalog-sync-summary", searchQ],
    queryFn: async () => {
      const res = await api.get("/admin/integrations/catalog-sync/summary", {
        params: { limit: 10, ...(searchQ.trim() ? { q: searchQ.trim() } : {}) },
      });
      return res.data as CatalogSyncSummary;
    },
  });

  const refrescarTodo = () => {
    qc.invalidateQueries({ queryKey: ["admin-catalog-sync-summary"] });
    qc.invalidateQueries({ queryKey: ["admin-productos"] });
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingFile(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api.post("/admin/integrations/catalog-sync/import-file", fd);
      const d = res.data as { created: number; updated: number; skipped: number };
      onNotify("ok", `Catálogo sincronizado: ${d.created} nuevos, ${d.updated} actualizados (${d.skipped} omitidos).`);
      refrescarTodo();
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo importar el archivo de catálogo."));
    } finally {
      setImportingFile(false);
      e.target.value = "";
    }
  };

  const handleCoversUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadingCovers(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await api.post("/admin/integrations/catalog-sync/upload-covers", fd);
      const d = res.data as { matched: number; unmatched: number };
      onNotify("ok", `Portadas WebP sincronizadas en Supabase: ${d.matched} vinculadas (${d.unmatched} sin coincidencia de SKU/ID).`);
      refrescarTodo();
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudieron subir las portadas."));
    } finally {
      setUploadingCovers(false);
      e.target.value = "";
    }
  };

  const handleCrossPublish = async (p: SyncProductItem, platform: "facebook" | "instagram") => {
    const key = `${p.id}:${platform}`;
    setPublishingKey(key);
    try {
      await api.post(`/admin/integrations/catalog-sync/publish-product/${p.id}`, {
        platforms: [platform],
        site_url: window.location.origin,
      });
      onNotify("ok", `«${p.title}» publicado en ${platform === "facebook" ? "Facebook Page" : "Instagram"} correctamente.`);
    } catch (err) {
      onNotify("error", mensajeError(err, `No se pudo publicar en ${platform}.`));
    } finally {
      setPublishingKey(null);
    }
  };

  const handleCopyMarketplace = (p: SyncProductItem) => {
    navigator.clipboard.writeText(buildMarketplaceSnippet(p));
    onNotify("ok", `Ficha de Facebook Marketplace copiada para «${p.title}» (${p.sku}).`);
  };

  return (
    <div className="panel p-6 space-y-5 border-2 border-morado/30">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="insignia bg-morado-tenue text-morado-texto mb-2 inline-block">
            Sincronización Omnicanal · Tienda Oficial + Marketplace
          </span>
          <h3 className="font-display text-lg font-extrabold text-tinta sm:text-xl">
            Importador Masivo de Catálogo, Portadas WebP y Difusión en Redes
          </h3>
          <p className="text-xs sm:text-sm text-tinta-suave mt-1 max-w-3xl">
            Sube directamente tus planillas generadas (<code className="font-mono">Catalogo_Nuevas_Imagenes.xlsx</code>,{" "}
            <code className="font-mono">Publicaciones_FB_Marketplace.xlsx</code> o <code className="font-mono">catalog_data.json</code>)
            y lotes de portadas (<code className="font-mono">.zip</code> o imágenes con SKU/ID) para publicarlas en la tienda web y compartirlas en Facebook/Instagram.
          </p>
        </div>

        {syncData && (
          <div className="grid grid-cols-3 gap-2.5 text-center shrink-0">
            <div className="rounded-xl border border-humo bg-nube/60 px-3.5 py-2">
              <p className="text-[11px] text-tinta-suave">Activos Web</p>
              <p className="font-display text-lg font-extrabold text-morado-texto">{syncData.total_active}</p>
            </div>
            <div className="rounded-xl border border-humo bg-nube/60 px-3.5 py-2">
              <p className="text-[11px] text-tinta-suave">Con Portada</p>
              <p className="font-display text-lg font-extrabold text-exito">{syncData.with_cover}</p>
            </div>
            <div className="rounded-xl border border-humo bg-nube/60 px-3.5 py-2">
              <p className="text-[11px] text-tinta-suave">Lote Nuevo</p>
              <p className="font-display text-lg font-extrabold text-tinta">{syncData.new_batch_count}</p>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="rounded-xl border border-dashed border-morado/50 bg-nube/40 p-4 flex flex-col justify-between gap-2 cursor-pointer hover:bg-nube transition-colors">
          <div>
            <p className="text-sm font-bold text-tinta">1. Subir Planilla de Catálogo / Marketplace</p>
            <p className="text-xs text-tinta-suave mt-0.5">
              Acepta <b>.xlsx</b>, <b>.csv</b> o <b>.json</b>. Crea o actualiza productos, categorías y stock sin duplicar SKUs.
            </p>
          </div>
          <div className="mt-2">
            <span className="btn btn-primario !py-1.5 !px-4 text-xs inline-flex items-center gap-2">
              {importingFile ? <SpinnerIcon className="h-3.5 w-3.5" /> : "📥"}
              {importingFile ? "Importando catálogo…" : "Seleccionar Excel / JSON"}
            </span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.json"
              className="hidden"
              disabled={importingFile}
              onChange={handleFileImport}
            />
          </div>
        </label>

        <label className="rounded-xl border border-dashed border-morado/50 bg-nube/40 p-4 flex flex-col justify-between gap-2 cursor-pointer hover:bg-nube transition-colors">
          <div>
            <p className="text-sm font-bold text-tinta">2. Subir Lote de Portadas (.ZIP o Imágenes)</p>
            <p className="text-xs text-tinta-suave mt-0.5">
              Convierte a WebP en Supabase Storage y vincula automáticamente por carpeta (<code className="font-mono">200_.../foto_principal.jpg</code>) o SKU (<code className="font-mono">ALP-0200.jpg</code>).
            </p>
          </div>
          <div className="mt-2">
            <span className="btn btn-secundario !py-1.5 !px-4 text-xs inline-flex items-center gap-2">
              {uploadingCovers ? <SpinnerIcon className="h-3.5 w-3.5" /> : "🖼️"}
              {uploadingCovers ? "Subiendo portadas WebP…" : "Subir ZIP / Portadas"}
            </span>
            <input
              type="file"
              accept=".zip,image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              disabled={uploadingCovers}
              onChange={handleCoversUpload}
            />
          </div>
        </label>
      </div>

      <div className="pt-2 border-t border-humo/60 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-tinta-suave">
            Publicar productos del catálogo web en redes o copiar ficha Marketplace
          </p>
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Filtrar por SKU (ALP-0200), título o editorial…"
            className="campo !py-1.5 !text-xs max-w-xs"
          />
        </div>

        {loadingSync && <p className="text-xs text-tinta-suave">Cargando productos sincronizados…</p>}

        {syncData && syncData.recent_products.length > 0 && (
          <div className="max-h-72 overflow-y-auto divide-y divide-humo rounded-xl border border-humo bg-superficie">
            {syncData.recent_products.map((p) => (
              <div key={p.id} className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  {p.cover_url ? (
                    <img src={p.cover_url} alt="" className="h-12 w-9 rounded object-cover border border-humo shrink-0" />
                  ) : (
                    <div className="h-12 w-9 rounded bg-nube-hondo shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold text-tinta truncate max-w-md">{p.title}</p>
                    <p className="text-[11px] text-tinta-suave">
                      {p.sku} · {p.publisher ?? "Sin editorial"} · ${p.price.toLocaleString("es-CL")} CLP · Stock: {p.stock}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 shrink-0">
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    onClick={() => handleCopyMarketplace(p)}
                  >
                    📋 Ficha Marketplace
                  </button>
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    disabled={publishingKey === `${p.id}:facebook`}
                    onClick={() => handleCrossPublish(p, "facebook")}
                  >
                    {publishingKey === `${p.id}:facebook` ? "Publicando…" : "📘 FB Page"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    disabled={publishingKey === `${p.id}:instagram`}
                    onClick={() => handleCrossPublish(p, "instagram")}
                  >
                    {publishingKey === `${p.id}:instagram` ? "Publicando…" : "📸 Instagram"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
