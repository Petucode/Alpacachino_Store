import { useEffect, useRef, useState } from "react";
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

      {/* Control Remoto en Nube y Pantalla en Vivo del Bot Facebook Marketplace (PC Casa -> Web) */}
      <MarketplaceBotCloudPanel onNotify={(tono, texto) => setAviso({ tono, texto })} />

      {/* Estado por canal: Marketplace / Instagram / Página FB, publicar faltantes y retirar */}
      <ChannelsMatrixPanel onNotify={(tono, texto) => setAviso({ tono, texto })} />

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

/* ── Control Remoto en Nube + Pantalla Chrome en Vivo (Facebook Marketplace) ── */

interface RemoteBotLiveInfo {
  pid?: number | null;
  daemon_state?: string;
  paused?: boolean;
  tanda_num?: number;
  tanda_index?: number;
  tanda_total?: number;
  current_id?: number | string | null;
  current_title?: string;
  current_price?: number;
  detail?: string;
  wait_reason?: string;
  wait_remaining_sec?: number;
  wait_total_sec?: number;
  live_frame_url?: string;
  live_frame_caption?: string;
  live_frame_at?: string;
  updated_at?: string;
}

interface RemoteBotStats {
  total_posts?: number;
  published_total?: number;
  skipped_total?: number;
  pending_total?: number;
  published_24h?: number;
  val_published?: number;
  val_total?: number;
}

interface RemoteBotConfig {
  perfil_activo?: string;
  limites_seguridad?: {
    max_por_tanda?: number;
    max_por_dia_24h?: number;
    descanso_entre_tandas_min_minutos?: number;
    descanso_entre_tandas_max_minutos?: number;
    espera_entre_publicaciones_min?: number;
    espera_entre_publicaciones_max?: number;
  };
  grupos_facebook?: {
    activar_publicacion_en_grupos?: boolean;
    max_grupos_por_publicacion_min?: number;
    max_grupos_por_publicacion_max?: number;
  };
}

interface RemoteBotTelemetry {
  alive?: boolean;
  live?: RemoteBotLiveInfo;
  config?: RemoteBotConfig;
  stats?: RemoteBotStats;
  recent_published?: Array<{ id: number; title: string; price: number; published_at: string; groups: number }>;
  next_pending?: Array<{ id: number; sku?: string; title: string; price: number }>;
  top_groups?: Array<[string, number]>;
  log_tail?: string[];
}

interface RemoteBotStateResponse {
  pc_online: boolean;
  heartbeat_at: string | null;
  live_frame_url: string | null;
  telemetry: RemoteBotTelemetry;
}

const REMOTE_PRESETS: Record<
  "conservador" | "equilibrado" | "rapido",
  {
    label: string;
    desc: string;
    limites_seguridad: NonNullable<RemoteBotConfig["limites_seguridad"]>;
    grupos_facebook: NonNullable<RemoteBotConfig["grupos_facebook"]>;
  }
> = {
  conservador: {
    label: "🐢 Conservador",
    desc: "12/tanda · máx 24/día · espera 70-120s",
    limites_seguridad: {
      max_por_tanda: 12,
      max_por_dia_24h: 24,
      descanso_entre_tandas_min_minutos: 120,
      descanso_entre_tandas_max_minutos: 180,
      espera_entre_publicaciones_min: 70,
      espera_entre_publicaciones_max: 120,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 8, max_grupos_por_publicacion_max: 12 },
  },
  equilibrado: {
    label: "⚖️ Equilibrado (Recomendado)",
    desc: "18/tanda · máx 55/día · espera 42-75s",
    limites_seguridad: {
      max_por_tanda: 18,
      max_por_dia_24h: 55,
      descanso_entre_tandas_min_minutos: 25,
      descanso_entre_tandas_max_minutos: 40,
      espera_entre_publicaciones_min: 42,
      espera_entre_publicaciones_max: 75,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 6, max_grupos_por_publicacion_max: 10 },
  },
  rapido: {
    label: "⚡ Rápido / Demo",
    desc: "25/tanda · máx 85/día · espera 28-48s",
    limites_seguridad: {
      max_por_tanda: 25,
      max_por_dia_24h: 85,
      descanso_entre_tandas_min_minutos: 10,
      descanso_entre_tandas_max_minutos: 18,
      espera_entre_publicaciones_min: 28,
      espera_entre_publicaciones_max: 48,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 4, max_grupos_por_publicacion_max: 7 },
  },
};

function formatWaitSeconds(sec?: number): string {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
  return `${String(m).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
}

function MarketplaceBotCloudPanel({ onNotify }: { onNotify: (tono: "ok" | "error", texto: string) => void }) {
  const qc = useQueryClient();
  const [showLiveScreen, setShowLiveScreen] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLDivElement | null>(null);
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [showLogsPanel, setShowLogsPanel] = useState(true);
  const [sendingCmd, setSendingCmd] = useState<string | null>(null);
  const [cfgSyncedOnce, setCfgSyncedOnce] = useState(false);

  const openFullscreenView = () => {
    setIsFullscreen(true);
    setTimeout(() => {
      fullscreenRef.current?.requestFullscreen?.().catch(() => {});
    }, 30);
  };

  const closeFullscreenView = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    setIsFullscreen(false);
  };

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setIsFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const [cfgForm, setCfgForm] = useState({
    perfil_activo: "equilibrado",
    max_por_tanda: 18,
    max_por_dia_24h: 55,
    descanso_min: 25,
    descanso_max: 40,
    espera_min: 42,
    espera_max: 75,
    grupos_activos: true,
    grupos_min: 6,
    grupos_max: 10,
  });

  const { data: botData, isLoading } = useQuery({
    queryKey: ["admin-marketplace-bot-state"],
    queryFn: async () => {
      const res = await api.get("/admin/integrations/marketplace-bot/state");
      return res.data as RemoteBotStateResponse;
    },
    refetchInterval: 3000,
  });

  useEffect(() => {
    const cfg = botData?.telemetry?.config;
    if (!cfgSyncedOnce && cfg && cfg.limites_seguridad) {
      const lim = cfg.limites_seguridad;
      const grp = cfg.grupos_facebook ?? {};
      setCfgForm({
        perfil_activo: cfg.perfil_activo ?? "equilibrado",
        max_por_tanda: lim.max_por_tanda ?? 18,
        max_por_dia_24h: lim.max_por_dia_24h ?? 55,
        descanso_min: lim.descanso_entre_tandas_min_minutos ?? 25,
        descanso_max: lim.descanso_entre_tandas_max_minutos ?? 40,
        espera_min: lim.espera_entre_publicaciones_min ?? 42,
        espera_max: lim.espera_entre_publicaciones_max ?? 75,
        grupos_activos: grp.activar_publicacion_en_grupos !== false,
        grupos_min: grp.max_grupos_por_publicacion_min ?? 6,
        grupos_max: grp.max_grupos_por_publicacion_max ?? 10,
      });
      setCfgSyncedOnce(true);
    }
  }, [botData, cfgSyncedOnce]);

  const sendCommand = async (type: string, payload?: Record<string, unknown>, label?: string) => {
    setSendingCmd(type);
    try {
      await api.post("/admin/integrations/marketplace-bot/command", { type, payload: payload ?? {} });
      onNotify("ok", label ?? `Comando remoto «${type}» enviado al PC de casa (se ejecuta en ~2s).`);
      setTimeout(() => qc.invalidateQueries({ queryKey: ["admin-marketplace-bot-state"] }), 1800);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo enviar el comando remoto al bot."));
    } finally {
      setSendingCmd(null);
    }
  };

  const handlePresetClick = (key: "conservador" | "equilibrado" | "rapido") => {
    const p = REMOTE_PRESETS[key];
    setCfgForm({
      perfil_activo: key,
      max_por_tanda: p.limites_seguridad.max_por_tanda ?? 18,
      max_por_dia_24h: p.limites_seguridad.max_por_dia_24h ?? 55,
      descanso_min: p.limites_seguridad.descanso_entre_tandas_min_minutos ?? 25,
      descanso_max: p.limites_seguridad.descanso_entre_tandas_max_minutos ?? 40,
      espera_min: p.limites_seguridad.espera_entre_publicaciones_min ?? 42,
      espera_max: p.limites_seguridad.espera_entre_publicaciones_max ?? 75,
      grupos_activos: p.grupos_facebook.activar_publicacion_en_grupos !== false,
      grupos_min: p.grupos_facebook.max_grupos_por_publicacion_min ?? 6,
      grupos_max: p.grupos_facebook.max_grupos_por_publicacion_max ?? 10,
    });
    void sendCommand(
      "UPDATE_CONFIG",
      {
        perfil_activo: key,
        limites_seguridad: p.limites_seguridad,
        grupos_facebook: p.grupos_facebook,
      },
      `Perfil remoto «${p.label}» aplicado en caliente en el PC de casa.`
    );
  };

  const handleSaveCustomConfig = () => {
    void sendCommand(
      "UPDATE_CONFIG",
      {
        perfil_activo: "personalizado",
        limites_seguridad: {
          max_por_tanda: Number(cfgForm.max_por_tanda),
          max_por_dia_24h: Number(cfgForm.max_por_dia_24h),
          descanso_entre_tandas_min_minutos: Number(cfgForm.descanso_min),
          descanso_entre_tandas_max_minutos: Number(cfgForm.descanso_max),
          espera_entre_publicaciones_min: Number(cfgForm.espera_min),
          espera_entre_publicaciones_max: Number(cfgForm.espera_max),
        },
        grupos_facebook: {
          activar_publicacion_en_grupos: cfgForm.grupos_activos,
          max_grupos_por_publicacion_min: Number(cfgForm.grupos_min),
          max_grupos_por_publicacion_max: Number(cfgForm.grupos_max),
        },
      },
      "Parámetros de espera y grupos actualizados remotamente en el PC de casa."
    );
  };

  const pcOnline = botData?.pc_online ?? false;
  const tel = botData?.telemetry ?? {};
  const st = tel.stats ?? {};
  const lv = tel.live ?? {};
  const lim = tel.config?.limites_seguridad ?? {};
  const daemonAlive = Boolean(tel.alive);
  const daemonState = daemonAlive ? (lv.daemon_state ?? "ACTIVO") : "DETENIDO";

  const totalPosts = st.total_posts ?? 178;
  const pubTotal = st.published_total ?? 0;
  const pendingTotal = st.pending_total ?? Math.max(0, totalPosts - pubTotal);
  const pct = totalPosts > 0 ? Math.min(100, Number(((pubTotal / totalPosts) * 100).toFixed(1))) : 0;
  const pub24h = st.published_24h ?? 0;
  const max24h = lim.max_por_dia_24h ?? 55;
  const waitRem = lv.wait_remaining_sec ?? 0;
  const waitTot = lv.wait_total_sec ?? 1;
  const waitPct = waitRem > 0 && waitTot > 0 ? Math.min(100, Math.round(((waitTot - waitRem) / waitTot) * 100)) : daemonAlive ? 100 : 0;

  const cacheBust = lv.live_frame_at ?? botData?.heartbeat_at ?? "";
  const frameSrc = botData?.live_frame_url
    ? `${botData.live_frame_url}?t=${encodeURIComponent(cacheBust)}`
    : null;

  return (
    <div className="panel p-6 space-y-5 border-2 border-[#1877F2]/35 shadow-sm">
      {/* Cabecera + Estado en Vivo del PC Remoto */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`insignia ${pcOnline ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
              <span className={`inline-block h-2 w-2 rounded-full ${pcOnline ? "bg-exito animate-pulse" : "bg-alerta"}`} />
              {pcOnline ? "PC Casa en Línea · Anti-Suspensión Activo" : "PC Casa Sin Señal Reciente"}
            </span>
            <span
              className={`insignia ${
                daemonState === "PUBLICANDO" || daemonState === "ACTIVO"
                  ? "bg-exito-tenue text-exito"
                  : daemonState === "ENFRIAMIENTO"
                    ? "bg-amber-500/15 text-amber-700"
                    : daemonState === "PAUSADO"
                      ? "bg-morado-tenue text-morado-texto"
                      : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              Motor Selenium: {daemonState}
              {lv.pid ? ` (PID ${lv.pid})` : ""}
            </span>
          </div>
          <h3 className="font-display text-lg font-extrabold text-tinta sm:text-xl">
            Control Remoto en Vivo · Carga Masiva Facebook Marketplace + Grupos
          </h3>
          <p className="text-xs sm:text-sm text-tinta-suave max-w-3xl">
            Monitorea y controla a distancia el publicador automático que corre en tu PC sin usar AnyDesk ni Escritorio Remoto.
            Puedes saltar esperas para mostrar una publicación en vivo, pausar, cambiar tiempos y ver la pantalla de Chrome en directo.
          </p>
        </div>

        {/* Botonera de Mando Remoto */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primario !py-2 !px-3.5 text-xs font-bold flex items-center gap-1.5"
            disabled={sendingCmd !== null || !pcOnline}
            onClick={() =>
              void sendCommand(
                "SKIP_WAIT",
                {},
                "⚡ Espera saltada remotamente: el PC de casa iniciará la publicación en vivo en segundos."
              )
            }
            title="Salta el enfriamiento actual e inicia una publicación inmediata en Chrome (ideal para demo en vivo)"
          >
            ⚡ Saltar Espera / Publicar Ahora
          </button>

          {daemonAlive && daemonState !== "PAUSADO" ? (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => void sendCommand("PAUSE", {}, "⏸️ Pausa enviada al publicador de Facebook Marketplace.")}
            >
              ⏸️ Pausar
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() =>
                void sendCommand(
                  daemonAlive ? "RESUME" : "START_DAEMON",
                  {},
                  daemonAlive ? "▶️ Reanudando publicador..." : "🚀 Iniciando navegador Chrome y publicador en PC casa..."
                )
              }
            >
              {daemonAlive ? "▶️ Reanudar" : "🚀 Iniciar Bot"}
            </button>
          )}

          {daemonAlive && (
            <button
              type="button"
              className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => {
                if (window.confirm("¿Detener el navegador de publicación en el PC de casa? (El progreso 55+ queda guardado)")) {
                  void sendCommand("STOP_DAEMON", {}, "⏹️ Orden de detención enviada al PC de casa.");
                }
              }}
            >
              ⏹️ Detener
            </button>
          )}
        </div>
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Conectando con el puente en tiempo real…</p>}

      {/* KPIs de Progreso */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Progreso Catálogo FB</p>
          <p className="font-display text-2xl font-extrabold text-tinta mt-1">
            {pubTotal} <span className="text-sm font-semibold text-tinta-suave">/ {totalPosts}</span>
          </p>
          <div className="mt-2 h-2 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-exito transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1.5">
            {pct}% completado · {pendingTotal} pendientes
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Cuota Segura 24 Horas</p>
          <p className="font-display text-2xl font-extrabold text-[#1877F2] mt-1">
            {pub24h} <span className="text-sm font-semibold text-tinta-suave">/ {max24h}</span>
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">
            {lv.tanda_num ? `Tanda #${lv.tanda_num} (ítem ${lv.tanda_index ?? 0}/${lv.tanda_total ?? 0})` : "Protección anti-ban activa"}
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Valor Publicado en FB</p>
          <p className="font-display text-2xl font-extrabold text-exito mt-1">
            ${(st.val_published ?? 0).toLocaleString("es-CL")}
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">
            de ${(st.val_total ?? 0).toLocaleString("es-CL")} CLP en catálogo
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Próxima Acción / Reloj</p>
          <p className="font-display text-xl font-extrabold text-morado-texto mt-1">
            {daemonAlive && waitRem > 0 ? formatWaitSeconds(waitRem) : daemonAlive ? "Publicando en vivo" : "En espera"}
          </p>
          <div className="mt-2 h-1.5 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-morado transition-all duration-500" style={{ width: `${waitPct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1 truncate" title={lv.detail ?? ""}>
            {lv.detail ?? "Listo para operar"}
          </p>
        </div>
      </div>

      {/* Barra de Actividad Actual + Controles de Vista */}
      <div className="rounded-xl border border-humo bg-superficie p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-wider font-semibold text-tinta-suave">
            {lv.current_id ? `Último / Actual Producto en Motor: ID #${lv.current_id}` : "Estado del Navegador Remoto"}
          </p>
          <p className="text-sm font-bold text-tinta truncate">
            {lv.current_title
              ? `${lv.current_title} — $${(lv.current_price ?? 0).toLocaleString("es-CL")} CLP`
              : lv.live_frame_caption ?? "Sesión de Facebook Marketplace lista en Chrome"}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            onClick={() => setShowLiveScreen((v) => !v)}
          >
            {showLiveScreen ? "🙈 Ocultar Pantalla Chrome" : "📺 Ver Pantalla Chrome en Vivo"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
            onClick={() => void sendCommand("CAPTURE_FRAME", {}, "📸 Captura en vivo solicitada a Chrome...")}
          >
            📸 Refrescar Captura
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            onClick={() => setShowConfigPanel((v) => !v)}
          >
            🎛️ {showConfigPanel ? "Ocultar Tiempos" : "Ajustar Tiempos / Ritmo"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            onClick={() => setShowLogsPanel((v) => !v)}
          >
            🖥️ {showLogsPanel ? "Ocultar Consola" : "Ver Consola Debugger"}
          </button>
        </div>
      </div>

      {/* Visor en Vivo de Chrome + Consola Debugger */}
      {(showLiveScreen || showLogsPanel) && (
        <div className={`grid grid-cols-1 ${showLiveScreen && showLogsPanel ? "lg:grid-cols-2" : ""} gap-4`}>
          {showLiveScreen && (
            <div className="rounded-xl border border-humo bg-[#0b1120] text-white overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  📺 Vista en Directo · Chrome Facebook Marketplace (PC Casa)
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">
                    {lv.live_frame_at ? `Frame: ${lv.live_frame_at.split("T")[1] ?? lv.live_frame_at}` : "Auto-stream WebP"}
                  </span>
                  <button
                    type="button"
                    onClick={openFullscreenView}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2.5 py-1 text-[11px] font-bold text-white transition-colors flex items-center gap-1"
                    title="Ver pantalla del PC de casa en pantalla completa"
                  >
                    ⛶ Pantalla completa
                  </button>
                </div>
              </div>
              {frameSrc ? (
                <div
                  onClick={openFullscreenView}
                  title="Haz clic para abrir en pantalla completa"
                  className="group relative bg-black flex items-center justify-center min-h-[250px] max-h-[380px] cursor-zoom-in"
                >
                  <img
                    src={frameSrc}
                    alt="Pantalla en vivo de Chrome en Facebook Marketplace"
                    className="w-full h-full max-h-[380px] object-contain"
                  />
                  <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-2.5 right-2.5 rounded-lg bg-black/75 border border-white/20 px-2.5 py-1 text-[11px] font-semibold text-white">
                    ⛶ Clic para ampliar a pantalla completa
                  </span>
                </div>
              ) : (
                <div className="p-8 text-center text-xs text-slate-400 space-y-2 min-h-[240px] flex flex-col items-center justify-center">
                  <p className="text-sm font-semibold text-slate-200">Esperando primera captura de Chrome…</p>
                  <p>Apenas el bot abra Facebook Marketplace o pulses «📸 Refrescar Captura», verás aquí la ventana real del navegador.</p>
                </div>
              )}
              <div className="px-3.5 py-2 bg-slate-950/90 border-t border-slate-800 text-[11px] text-sky-300 truncate">
                {lv.live_frame_caption ?? lv.detail ?? "Monitoreando sesión de Facebook Marketplace"}
              </div>
            </div>
          )}

          {/* Modal / Modo Nativo de Pantalla Completa para Vista en Directo del PC Casa */}
          {isFullscreen && (
            <div
              ref={fullscreenRef}
              className="fixed inset-0 z-[100] bg-black text-white flex flex-col justify-between select-none"
            >
              <div className="px-4 py-2.5 bg-slate-950/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-bold text-sm flex items-center gap-2">
                    <span className={`h-2.5 w-2.5 rounded-full ${pcOnline ? "bg-emerald-400 animate-pulse" : "bg-rose-500"}`} />
                    📺 Vista en Directo · PC Casa (Chrome Facebook Marketplace)
                  </span>
                  <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px] text-slate-200">
                    Progreso: <b>{pubTotal} / {totalPosts}</b> · Estado: <b>{daemonState}</b>
                    {daemonAlive && waitRem > 0 ? ` (${formatWaitSeconds(waitRem)})` : ""}
                  </span>
                  {lv.live_frame_at && (
                    <span className="text-[11px] text-slate-400">
                      Actualizado: {lv.live_frame_at.split("T")[1] ?? lv.live_frame_at}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={sendingCmd !== null || !pcOnline}
                    onClick={() =>
                      void sendCommand(
                        "SKIP_WAIT",
                        {},
                        "⚡ Espera saltada remotamente: publicando en vivo en el PC de casa..."
                      )
                    }
                    className="rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    ⚡ Saltar Espera / Publicar Ahora
                  </button>
                  <button
                    type="button"
                    disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
                    onClick={() => void sendCommand("CAPTURE_FRAME", {}, "📸 Refrescando captura de Chrome...")}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    📸 Refrescar Captura
                  </button>
                  <button
                    type="button"
                    onClick={closeFullscreenView}
                    className="rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold px-3.5 py-1.5 text-xs"
                  >
                    ✕ Salir Pantalla Completa
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 flex items-center justify-center bg-black p-2 overflow-hidden">
                {frameSrc ? (
                  <img
                    src={frameSrc}
                    alt="Vista en pantalla completa del navegador Chrome en PC Casa"
                    className="max-w-full max-h-full w-auto h-auto object-contain"
                  />
                ) : (
                  <p className="text-sm text-slate-400">Esperando señal de video WebP desde Chrome…</p>
                )}
              </div>

              <div className="px-4 py-2 bg-slate-950/95 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-sky-300 font-medium truncate">
                  {lv.live_frame_caption ?? lv.detail ?? "Sesión activa en Facebook Marketplace"}
                </span>
                <span className="font-mono text-[11px] text-emerald-400 truncate max-w-2xl">
                  {(tel.log_tail ?? []).slice(-1)[0] ?? ""}
                </span>
              </div>
            </div>
          )}

          {showLogsPanel && (
            <div className="rounded-xl border border-humo bg-[#070b14] text-slate-200 overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold">🖥️ Consola Debugger 9 Puntos + Selección de Grupos</span>
                <span className="text-[11px] text-slate-400">
                  {botData?.heartbeat_at ? `Latido: ${new Date(botData.heartbeat_at).toLocaleTimeString("es-CL")}` : "—"}
                </span>
              </div>
              <div className="p-3 font-mono text-[11px] leading-relaxed overflow-y-auto max-h-[380px] min-h-[250px] space-y-0.5">
                {(tel.log_tail ?? []).length === 0 ? (
                  <p className="text-slate-500">Sin registros recientes en el log actual.</p>
                ) : (
                  (tel.log_tail ?? []).slice(-45).map((ln, idx) => {
                    const color = ln.includes("[OK]")
                      ? "text-emerald-400"
                      : ln.includes("[ERR]") || ln.includes("FALTA")
                        ? "text-rose-400"
                        : ln.includes("[WARN]")
                          ? "text-amber-300"
                          : ln.includes("[GRP]")
                            ? "text-sky-300"
                            : ln.includes("[STEP]")
                              ? "text-purple-300 font-bold"
                              : "text-slate-300";
                    return (
                      <div key={idx} className={`${color} break-words`}>
                        {ln}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Panel Desplegable de Tiempos y Perfiles Anti-Baneo */}
      {showConfigPanel && (
        <div className="rounded-xl border border-humo bg-nube/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-tinta">
              🎛️ Perfiles de Velocidad y Seguridad Anti-Ban (aplicación remota en caliente)
            </h4>
            <span className="text-xs text-tinta-suave">
              Perfil actual: <b className="uppercase text-tinta">{tel.config?.perfil_activo ?? cfgForm.perfil_activo}</b>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["conservador", "equilibrado", "rapido"] as const).map((k) => {
              const p = REMOTE_PRESETS[k];
              const active = (tel.config?.perfil_activo ?? cfgForm.perfil_activo) === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => handlePresetClick(k)}
                  disabled={!pcOnline || sendingCmd !== null}
                  className={`text-left rounded-xl border p-3 transition-all ${
                    active ? "border-[#1877F2] bg-[#1877F2]/10" : "border-humo bg-superficie hover:border-morado/50"
                  }`}
                >
                  <p className="text-xs font-bold text-tinta">{p.label}</p>
                  <p className="text-[11px] text-tinta-suave mt-0.5">{p.desc}</p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="etiqueta-campo">Posts por tanda</label>
              <input
                type="number"
                className="campo !py-1.5 !text-xs"
                value={cfgForm.max_por_tanda}
                onChange={(e) => setCfgForm((p) => ({ ...p, max_por_tanda: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Máximo en 24h</label>
              <input
                type="number"
                className="campo !py-1.5 !text-xs"
                value={cfgForm.max_por_dia_24h}
                onChange={(e) => setCfgForm((p) => ({ ...p, max_por_dia_24h: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Espera entre posts Mín/Máx (s)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.espera_min}
                  onChange={(e) => setCfgForm((p) => ({ ...p, espera_min: Number(e.target.value) }))}
                />
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.espera_max}
                  onChange={(e) => setCfgForm((p) => ({ ...p, espera_max: Number(e.target.value) }))}
                />
              </div>
            </div>
            <div>
              <label className="etiqueta-campo">Descanso tandas Mín/Máx (min)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.descanso_min}
                  onChange={(e) => setCfgForm((p) => ({ ...p, descanso_min: Number(e.target.value) }))}
                />
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.descanso_max}
                  onChange={(e) => setCfgForm((p) => ({ ...p, descanso_max: Number(e.target.value) }))}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
              <input
                type="checkbox"
                checked={cfgForm.grupos_activos}
                onChange={(e) => setCfgForm((p) => ({ ...p, grupos_activos: e.target.checked }))}
              />
              Publicar también en Grupos de Manga, Cómics y Compra/Venta ({cfgForm.grupos_min}–{cfgForm.grupos_max} grupos por ítem)
            </label>
            <button
              type="button"
              className="btn btn-primario !py-1.5 !px-4 text-xs font-semibold"
              disabled={!pcOnline || sendingCmd !== null}
              onClick={handleSaveCustomConfig}
            >
              💾 Guardar Parámetros Remotamente
            </button>
          </div>
        </div>
      )}

      {/* Resumen de Últimos Publicados + Próximos en Cola */}
      {((tel.recent_published?.length ?? 0) > 0 || (tel.next_pending?.length ?? 0) > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
            <p className="text-xs font-bold text-tinta flex items-center justify-between">
              <span>✅ Últimos Publicados en Marketplace</span>
              <a
                href="https://www.facebook.com/marketplace/profile/1146411844/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-[#1877F2] hover:underline"
              >
                Ver perfil FB →
              </a>
            </p>
            <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
              {(tel.recent_published ?? []).slice(0, 6).map((item) => (
                <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>#{item.id}</b> · {item.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-exito font-semibold">
                    ${item.price.toLocaleString("es-CL")} · {item.groups} grp
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
            <p className="text-xs font-bold text-tinta">⏳ Próximos en Cola Automática ({pendingTotal} restantes)</p>
            <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
              {(tel.next_pending ?? []).slice(0, 6).map((item) => (
                <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>#{item.id}</b> · {item.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-tinta-suave font-semibold">
                    ${item.price.toLocaleString("es-CL")}
                  </span>
                </div>
              ))}
            </div>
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

/* ── Matriz multicanal: qué producto está publicado dónde ─────────────────── */

type ChannelKey = "marketplace" | "instagram" | "facebook_page";

interface ChannelInfo {
  status: string;
  url: string | null;
  note: string | null;
  published_at: string | null;
  clicks?: number;
  saves?: number;
  shares?: number;
}

interface MatrixItem {
  id: string;
  sku: string;
  title: string;
  publisher: string | null;
  author?: string | null;
  description?: string | null;
  stock?: number;
  price: number;
  cover_url: string | null;
  channels: Record<ChannelKey, ChannelInfo | null>;
}

interface MatrixResponse {
  total: number;
  total_active: number;
  counts: Record<ChannelKey, number>;
  items: MatrixItem[];
}

const CHANNEL_LABEL: Record<ChannelKey, string> = {
  marketplace: "Marketplace",
  instagram: "Instagram",
  facebook_page: "Página FB",
};

function ChannelBadge({ info, fallbackUrl }: { info: ChannelInfo | null; fallbackUrl?: string }) {
  if (!info) return <span className="text-tinta-suave/60">—</span>;
  const href = info.url || fallbackUrl;
  const link = (txt: string, cls: string) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className={`font-semibold hover:underline ${cls}`}>
        {txt} ↗
      </a>
    ) : (
      <span className={`font-semibold ${cls}`} title={info.note ?? ""}>{txt}</span>
    );
  switch (info.status) {
    case "published":
      return link("✓ Publicado", "text-exito");
    case "queued":
      return <span className="text-amber-600 font-semibold" title="En cola del bot del PC">⏳ En cola</span>;
    case "edit_queued":
      return <span className="text-amber-600 font-semibold" title="Actualizando anuncio en Marketplace desde el PC">✏️ Editando…</span>;
    case "edit_failed":
      return <span className="text-alerta font-semibold" title={info.note ?? ""}>⚠ Error edición</span>;
    case "delete_queued":
      return <span className="text-amber-600 font-semibold">🗑 Borrando…</span>;
    case "deleted":
      return <span className="text-tinta-suave font-semibold" title={info.note ?? ""}>🗑 Borrado</span>;
    case "sold_queued":
      return <span className="text-amber-600 font-semibold" title="Marcando como vendido en Marketplace desde el PC">⏳ Marcando vendido</span>;
    case "sold":
      return link("🏷️ Vendido", "text-emerald-700");
    case "sold_failed":
      return <span className="text-alerta font-semibold" title={info.note ?? ""}>⚠️ Error vendido</span>;
    case "manual_delete":
      return link("⚠ Borrar a mano", "text-alerta");
    case "delete_failed":
    case "error":
      return <span className="text-alerta font-semibold" title={info.note ?? ""}>✗ Error</span>;
    default:
      return <span className="text-tinta-suave/60">—</span>;
  }
}

function ChannelsMatrixPanel({ onNotify }: { onNotify: (tono: "ok" | "error", texto: string) => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [targets, setTargets] = useState<Record<ChannelKey, boolean>>({ marketplace: false, instagram: true, facebook_page: false });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<MatrixItem | null>(null);
  const [editForm, setEditForm] = useState({
    title: "",
    publisher: "",
    price: 0,
    stock: 1,
    description: "",
    syncFacebook: true,
    syncInstagram: true,
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const PAGE = 25;

  const { data, isLoading } = useQuery({
    queryKey: ["admin-channels-matrix", q, filter, offset],
    queryFn: async () => {
      const params: Record<string, string | number> = { limit: PAGE, offset };
      if (q.trim()) params.q = q.trim();
      if (filter === "fb_not_ig") {
        params.published = "marketplace";
        params.missing = "instagram";
      } else if (filter === "ig_not_fb") {
        params.published = "instagram";
        params.missing = "marketplace";
      } else if (filter.startsWith("missing_")) {
        params.missing = filter.replace("missing_", "");
      } else if (filter.startsWith("has_")) {
        params.published = filter.replace("has_", "");
      }
      const res = await api.get("/admin/integrations/channels/matrix", { params });
      return res.data as MatrixResponse;
    },
    refetchInterval: 15000,
  });

  const chosen = (Object.keys(targets) as ChannelKey[]).filter((k) => targets[k]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-channels-matrix"] });

  const openEditModal = (it: MatrixItem) => {
    setEditingItem(it);
    setEditForm({
      title: it.title,
      publisher: it.publisher ?? "",
      price: it.price,
      stock: it.stock ?? 1,
      description: it.description ?? "",
      syncFacebook: true,
      syncInstagram: true,
    });
  };

  const handleSaveMatrixEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    if (!editForm.title.trim() || editForm.price <= 0) {
      onNotify("error", "Título y precio mayor a 0 son obligatorios.");
      return;
    }
    setSavingEdit(true);
    try {
      const res = await api.patch(`/admin/integrations/channels/edit/${editingItem.id}`, {
        title: editForm.title.trim(),
        publisher: editForm.publisher.trim() || null,
        price: Math.round(Number(editForm.price)),
        stock: Math.max(0, Math.floor(Number(editForm.stock) || 0)),
        description: editForm.description.trim() || null,
        sync_facebook: editForm.syncFacebook,
        sync_instagram: editForm.syncInstagram,
      });
      const d = res.data as {
        title: string;
        sync?: { marketplace?: string; facebook_page?: string; facebook_page_error?: string | null; pc_online?: boolean } | null;
      };
      if (editForm.syncFacebook && d.sync) {
        const fbNote = d.sync.facebook_page === "updated"
          ? " · Página FB actualizada"
          : d.sync.facebook_page === "error"
            ? ` · Página FB sin actualizar (${d.sync.facebook_page_error ?? "error"})`
            : "";
        const mpNote = d.sync.marketplace === "edit_queued"
          ? (d.sync.pc_online ? "Edición en vivo enviada a Facebook Marketplace" : "Edición encolada (se aplicará al conectar el PC)")
          : "Cola Marketplace actualizada";
        onNotify("ok", `«${d.title}» guardado en Tienda Web · ${mpNote}${fbNote}.`);
      } else {
        onNotify("ok", `«${d.title}» guardado en la Tienda Web.`);
      }
      setEditingItem(null);
      refresh();
      qc.invalidateQueries({ queryKey: ["admin-productos"] });
      qc.invalidateQueries({ queryKey: ["admin-catalog-sync-summary"] });
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo guardar la edición del producto."));
    } finally {
      setSavingEdit(false);
    }
  };

  const toggle = (sku: string) =>
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(sku)) n.delete(sku);
      else n.add(sku);
      return n;
    });

  const runPublish = async (skus: string[] | null, overrideChannels?: ChannelKey[], onlyIfPublishedIn?: ChannelKey) => {
    const destChannels = overrideChannels ?? chosen;
    if (destChannels.length === 0) {
      onNotify("error", "Elige al menos un canal de destino.");
      return;
    }
    setBusy(true);
    let ok = 0;
    let fail = 0;
    let queuedMp = 0;
    let queuedIg = 0;
    try {
      for (let round = 0; round < 80; round++) {
        const res = await api.post(
          "/admin/integrations/channels/publish",
          {
            skus,
            channels: destChannels,
            batch_size: 4,
            ...(onlyIfPublishedIn ? { only_if_published_in: onlyIfPublishedIn } : {}),
          },
          { timeout: 180000 }
        );
        const d = res.data as {
          published: unknown[];
          failed: { error: string }[];
          queued_marketplace: number;
          queued_instagram?: number;
          remaining: number;
        };
        ok += d.published.length;
        fail += d.failed.length;
        queuedMp += d.queued_marketplace ?? 0;
        queuedIg += d.queued_instagram ?? 0;
        setProgress(
          `Publicados ${ok} · con error ${fail}` +
            `${queuedMp ? ` · cola Marketplace ${queuedMp}` : ""}` +
            `${queuedIg ? ` · cola Instagram ${queuedIg}` : ""}` +
            ` · faltan ${d.remaining}`
        );
        refresh();
        if (d.remaining <= 0 || (d.published.length === 0 && d.failed.length === 0)) break;
        if (fail >= 6) {
          onNotify("error", `Se detuvo tras ${fail} errores seguidos (revisa el token o los límites de Meta).`);
          break;
        }
        await new Promise((r) => setTimeout(r, 2500));
      }
      onNotify(
        fail ? "error" : "ok",
        `Listo: ${ok} publicadas, ${fail} con error` +
          `${queuedMp ? `, ${queuedMp} encoladas en Marketplace` : ""}` +
          `${queuedIg ? `, ${queuedIg} encoladas en Instagram` : ""}.`
      );
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo publicar en los canales elegidos."));
    } finally {
      setBusy(false);
      setProgress(null);
      setSelected(new Set());
      refresh();
    }
  };

  const runRetire = async () => {
    if (selected.size === 0 || chosen.length === 0) {
      onNotify("error", "Selecciona productos y canales a retirar.");
      return;
    }
    if (!window.confirm(`¿Retirar ${selected.size} producto(s) de: ${chosen.map((c) => CHANNEL_LABEL[c]).join(", ")}?`)) return;
    setBusy(true);
    try {
      const res = await api.post("/admin/integrations/channels/delete", { skus: Array.from(selected), channels: chosen }, { timeout: 120000 });
      const d = res.data as {
        deleted: unknown[];
        manual: unknown[];
        queued_marketplace: unknown[];
        queued_instagram?: unknown[];
        failed: unknown[];
      };
      onNotify(
        d.failed.length ? "error" : "ok",
        `Retiradas: ${d.deleted.length} · Marketplace en cola: ${d.queued_marketplace.length} · Instagram en cola: ${d.queued_instagram?.length ?? 0} · errores: ${d.failed.length}`
      );
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo retirar."));
    } finally {
      setBusy(false);
      setSelected(new Set());
      refresh();
    }
  };

  const runScan = async (source: "instagram" | "facebook_page") => {
    setBusy(true);
    try {
      const res = await api.post(`/admin/integrations/channels/scan?source=${source}`, null, { timeout: 120000 });
      const d = res.data as { scanned: number; linked: number; unmatched: unknown[]; queued_pc?: boolean; message?: string };
      if (d.queued_pc) {
        onNotify("ok", d.message || "Escaneo de @alpacachino_store enviado al bot local del PC.");
      } else {
        onNotify("ok", `${CHANNEL_LABEL[source]}: ${d.scanned} publicaciones leídas, ${d.linked} vinculadas a productos, ${d.unmatched.length} sin coincidencia.`);
      }
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudieron leer las publicaciones existentes."));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const total = data?.total ?? 0;
  const items = data?.items ?? [];

  return (
    <div className="panel p-6 space-y-4 border-2 border-morado/30">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-extrabold text-tinta sm:text-xl">Publicaciones por canal · Marketplace, Instagram y Página</h3>
          <p className="text-xs sm:text-sm text-tinta-suave max-w-3xl mt-1">
            Mira dónde está publicado cada producto (con enlace a la publicación), sube solo lo que falta en un canal y retíralo de varios a la vez para mantener el stock parejo.
          </p>
        </div>
        {data && (
          <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
            {(Object.keys(CHANNEL_LABEL) as ChannelKey[]).map((k) => (
              <div key={k} className="rounded-xl border border-humo bg-nube/60 px-3 py-1.5">
                <p className="text-tinta-suave">{CHANNEL_LABEL[k]}</p>
                <p className="font-display text-base font-extrabold text-tinta">{data.counts[k]} <span className="text-tinta-suave text-xs">/ {data.total_active}</span></p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className="campo !py-1.5 !text-xs max-w-xs" placeholder="Buscar SKU, título o editorial…" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <select className="campo !py-1.5 !text-xs max-w-[240px]" value={filter} onChange={(e) => { setFilter(e.target.value); setOffset(0); }}>
          <option value="all">Todos los productos</option>
          <option value="fb_not_ig">En Marketplace pero falta en Instagram</option>
          <option value="ig_not_fb">En Instagram pero falta en Marketplace</option>
          <option value="missing_instagram">Falta en Instagram</option>
          <option value="missing_marketplace">Falta en Marketplace</option>
          <option value="missing_facebook_page">Falta en Página FB</option>
          <option value="has_instagram">Ya están en Instagram</option>
          <option value="has_marketplace">Ya están en Marketplace</option>
          <option value="has_facebook_page">Ya están en Página FB</option>
        </select>
        <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs" disabled={busy} onClick={() => void runScan("instagram")}>🔍 Leer mi Instagram</button>
        <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs" disabled={busy} onClick={() => void runScan("facebook_page")}>🔍 Leer mi Página FB</button>
      </div>

      <div className="rounded-xl border border-humo bg-nube/50 p-3 flex flex-wrap items-center gap-3 text-xs">
        <span className="font-semibold text-tinta">Canales de destino:</span>
        {(Object.keys(CHANNEL_LABEL) as ChannelKey[]).map((k) => (
          <label key={k} className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={targets[k]} onChange={(e) => setTargets((p) => ({ ...p, [k]: e.target.checked }))} />
            {CHANNEL_LABEL[k]}
          </label>
        ))}
        <span className="mx-1 text-humo">|</span>
        <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs" disabled={busy || selected.size === 0} onClick={() => void runPublish(Array.from(selected))}>
          🚀 Publicar seleccionados ({selected.size})
        </button>
        <button
          type="button"
          className="btn btn-primario !py-1.5 !px-3 text-xs"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`¿Publicar en ${chosen.map((c) => CHANNEL_LABEL[c]).join(" y ")} TODO lo que aún no esté publicado ahí? Se hace de a pocos para cuidar la cuenta.`)) void runPublish(null);
          }}
        >
          ⚖️ Publicar todo lo que falta
        </button>
        <button
          type="button"
          className="btn btn-secundario !py-1.5 !px-3 text-xs"
          disabled={busy}
          onClick={() => {
            if (window.confirm("¿Encolar en Instagram TODOS los productos que ya están en Marketplace pero faltan en Instagram?")) {
              void runPublish(null, ["instagram"], "marketplace");
            }
          }}
        >
          📸 FB → Instagram (faltantes)
        </button>
        <button
          type="button"
          className="btn btn-secundario !py-1.5 !px-3 text-xs"
          disabled={busy}
          onClick={() => {
            if (window.confirm("¿Encolar en Marketplace TODOS los productos que ya están en Instagram pero faltan en Marketplace?")) {
              void runPublish(null, ["marketplace"], "instagram");
            }
          }}
        >
          🛒 IG → Marketplace (faltantes)
        </button>
        <button type="button" className="btn btn-peligro !py-1.5 !px-3 text-xs" disabled={busy || selected.size === 0} onClick={() => void runRetire()}>
          🗑 Retirar seleccionados
        </button>
        {progress && <span className="text-morado-texto font-semibold">{progress}</span>}
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Cargando estado de publicaciones…</p>}

      <div className="overflow-x-auto rounded-xl border border-humo">
        <table className="w-full text-xs">
          <thead className="bg-nube/70 text-tinta-suave">
            <tr>
              <th className="p-2 w-8">
                <input
                  type="checkbox"
                  checked={items.length > 0 && items.every((i) => selected.has(i.sku))}
                  onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...items.map((i) => i.sku)]) : new Set())}
                />
              </th>
              <th className="p-2 text-left">Producto</th>
              <th className="p-2">Tienda web</th>
              <th className="p-2">Marketplace</th>
              <th className="p-2">Instagram</th>
              <th className="p-2">Página FB</th>
              <th className="p-2">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-humo">
            {items.map((it) => (
              <tr key={it.id} className={selected.has(it.sku) ? "bg-morado-tenue/30" : ""}>
                <td className="p-2 text-center"><input type="checkbox" checked={selected.has(it.sku)} onChange={() => toggle(it.sku)} /></td>
                <td className="p-2">
                  <div className="flex items-center gap-2 min-w-[220px]">
                    {it.cover_url ? <img src={it.cover_url} alt="" className="h-10 w-7 rounded object-cover border border-humo" /> : <div className="h-10 w-7 rounded bg-nube-hondo" />}
                    <div className="min-w-0">
                      <p className="font-semibold text-tinta truncate max-w-xs">{it.title}</p>
                      <p className="text-[11px] text-tinta-suave">{it.sku} · ${it.price.toLocaleString("es-CL")}</p>
                    </div>
                  </div>
                </td>
                <td className="p-2 text-center">
                  <a href={`${window.location.origin}/producto/${it.sku}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-morado-texto hover:underline">Ver ↗</a>
                </td>
                <td className="p-2 text-center">
                  <div className="flex flex-col items-center gap-0.5">
                    <ChannelBadge
                      info={it.channels.marketplace}
                      fallbackUrl="https://www.facebook.com/marketplace/profile/1146411844/"
                    />
                    {it.channels.marketplace?.status === "published" && (
                      <span className="text-[10px] text-tinta-suave">
                        🖱️{it.channels.marketplace.clicks ?? 0} · 🔖{it.channels.marketplace.saves ?? 0} · ↗️
                        {it.channels.marketplace.shares ?? 0}
                      </span>
                    )}
                  </div>
                </td>
                <td className="p-2 text-center"><ChannelBadge info={it.channels.instagram} fallbackUrl="https://www.instagram.com/alpacachino_store/" /></td>
                <td className="p-2 text-center"><ChannelBadge info={it.channels.facebook_page} /></td>
                <td className="p-2 text-center">
                  <button
                    type="button"
                    className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                    onClick={() => openEditModal(it)}
                  >
                    ✏️ Editar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-tinta-suave">
        <span>{total} producto(s) · mostrando {items.length ? offset + 1 : 0}–{offset + items.length}</span>
        <div className="flex gap-2">
          <button type="button" className="btn btn-secundario !py-1 !px-3 text-xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>← Anterior</button>
          <button type="button" className="btn btn-secundario !py-1 !px-3 text-xs" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Siguiente →</button>
        </div>
      </div>
      <p className="text-[11px] text-tinta-suave">
        Nota: Tanto Facebook Marketplace como Instagram (@alpacachino_store) se gestionan mediante los bots locales de tu PC (soporte multi-foto/carrusel hasta 10 fotos, edición por tomo con X, borrado y tiempos seguros anti-baneo).
      </p>

      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveMatrixEdit} className="panel w-full max-w-lg p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="font-display text-lg font-bold text-tinta">Editar {editingItem.sku}</h4>
                <p className="text-xs text-tinta-suave">Los cambios se guardan en la tienda web y se sincronizan con Facebook.</p>
              </div>
              <button type="button" onClick={() => setEditingItem(null)} className="text-tinta-suave hover:text-tinta p-1">
                <CloseIcon />
              </button>
            </div>

            <div>
              <label className="etiqueta-campo">Título *</label>
              <input
                className="campo !py-1.5 text-xs"
                maxLength={200}
                value={editForm.title}
                onChange={(e) => setEditForm((p) => ({ ...p, title: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="etiqueta-campo">Editorial</label>
                <input
                  className="campo !py-1.5 text-xs"
                  maxLength={120}
                  value={editForm.publisher}
                  onChange={(e) => setEditForm((p) => ({ ...p, publisher: e.target.value }))}
                />
              </div>
              <div>
                <label className="etiqueta-campo">Precio (CLP) *</label>
                <input
                  type="number"
                  min={1}
                  className="campo !py-1.5 text-xs"
                  value={editForm.price}
                  onChange={(e) => setEditForm((p) => ({ ...p, price: Number(e.target.value) }))}
                />
              </div>
              <div>
                <label className="etiqueta-campo">Stock</label>
                <input
                  type="number"
                  min={0}
                  className="campo !py-1.5 text-xs"
                  value={editForm.stock}
                  onChange={(e) => setEditForm((p) => ({ ...p, stock: Number(e.target.value) }))}
                />
              </div>
            </div>

            <div>
              <label className="etiqueta-campo">Descripción</label>
              <textarea
                rows={4}
                className="campo !py-1.5 text-xs"
                value={editForm.description}
                onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))}
              />
            </div>

            <label className="flex items-start gap-2 rounded-xl border border-humo bg-nube/60 p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={editForm.syncFacebook}
                onChange={(e) => setEditForm((p) => ({ ...p, syncFacebook: e.target.checked }))}
              />
              <span>
                <b className="text-tinta block">Sincronizar cambios también en Facebook (Marketplace y Página FB)</b>
                <span className="text-tinta-suave">
                  Edita automáticamente la publicación en Facebook Marketplace (vía Chrome) y actualiza la Página FB si existe.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-xl border border-humo bg-pink-500/5 p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={editForm.syncInstagram}
                onChange={(e) => setEditForm((p) => ({ ...p, syncInstagram: e.target.checked }))}
              />
              <span>
                <b className="text-tinta block">Sincronizar cambios también en Instagram (@alpacachino_store)</b>
                <span className="text-tinta-suave">
                  Actualiza el caption y los detalles por tomo en el post de Instagram (o republica si cambió la imagen).
                </span>
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="btn btn-secundario !py-2 !px-4 text-xs" onClick={() => setEditingItem(null)} disabled={savingEdit}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primario !py-2 !px-4 text-xs" disabled={savingEdit}>
                {savingEdit ? "Guardando y sincronizando…" : "Guardar y sincronizar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

interface AutoIngestItem {
  id: string;
  sku: string;
  title: string;
  publisher: string | null;
  price: number;
  cover_url: string | null;
}

interface AutoIngestResult {
  total_images: number;
  products_count: number;
  burst_grouped: number;
  created: number;
  updated: number;
  excel_url: string | null;
  pc_online: boolean;
  items: AutoIngestItem[];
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
  const [autoIngesting, setAutoIngesting] = useState(false);
  const [autoStartBot, setAutoStartBot] = useState(true);
  const [autoResult, setAutoResult] = useState<AutoIngestResult | null>(null);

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

  const handleAutoIngest = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setAutoIngesting(true);
    setAutoResult(null);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await api.post(
        `/admin/integrations/catalog-sync/auto-ingest-covers?auto_start_marketplace=${autoStartBot}`,
        fd,
        { timeout: 300000 }
      );
      const d = res.data as AutoIngestResult;
      setAutoResult(d);
      onNotify(
        "ok",
        `Listo: ${d.products_count} producto(s) creados/actualizados desde ${d.total_images} foto(s). Excel generado y ${
          d.pc_online ? "carga masiva en Marketplace encolada en tu PC." : "PC de casa sin conexión: la carga se iniciará al reconectar."
        }`
      );
      refrescarTodo();
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo procesar el lote de portadas."));
    } finally {
      setAutoIngesting(false);
      e.target.value = "";
    }
  };

  const handleQuickEdit = async (it: AutoIngestItem) => {
    const title = window.prompt("Título del producto:", it.title);
    if (!title) return;
    const priceStr = window.prompt("Precio CLP:", String(it.price));
    const price = Number((priceStr ?? "").replace(/[^\d]/g, ""));
    if (!price) return;
    try {
      await api.patch(`/admin/integrations/catalog-sync/quick-edit/${it.id}`, {
        title,
        publisher: it.publisher,
        price,
      });
      setAutoResult((prev) =>
        prev ? { ...prev, items: prev.items.map((x) => (x.id === it.id ? { ...x, title, price } : x)) } : prev
      );
      onNotify("ok", `«${title}» actualizado en tienda y cola de Marketplace.`);
      refrescarTodo();
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo editar el producto."));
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

      {/* Flujo automático en 1 paso: solo portadas -> análisis + Excel + tienda + Marketplace */}
      <div className="rounded-xl border-2 border-dashed border-morado/60 bg-morado-tenue/30 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <p className="text-sm font-extrabold text-tinta">⚡ Subir solo portadas — todo lo demás es automático</p>
            <p className="text-xs text-tinta-suave mt-0.5">
              Arrastra fotos o un .zip. El sistema agrupa fotos repetidas, lee título/editorial/tomo, sugiere precio, genera el Excel,
              crea los productos en la tienda y deja la carga masiva en Facebook Marketplace lista para partir. No necesitas subir planilla.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
            <input type="checkbox" checked={autoStartBot} onChange={(e) => setAutoStartBot(e.target.checked)} />
            Iniciar carga en Marketplace al terminar
          </label>
        </div>
        <label className="btn btn-primario !py-2 !px-5 text-xs inline-flex items-center gap-2 cursor-pointer">
          {autoIngesting ? <SpinnerIcon className="h-3.5 w-3.5" /> : "🚀"}
          {autoIngesting ? "Analizando portadas y generando Excel…" : "Seleccionar portadas / ZIP"}
          <input
            type="file"
            accept=".zip,image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            disabled={autoIngesting}
            onChange={handleAutoIngest}
          />
        </label>

        {autoResult && (
          <div className="rounded-xl border border-humo bg-superficie p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-tinta">
                {autoResult.products_count} producto(s) · {autoResult.created} nuevos · {autoResult.updated} actualizados ·{" "}
                {autoResult.burst_grouped} foto(s) repetida(s) agrupadas
              </span>
              {autoResult.excel_url && (
                <a href={autoResult.excel_url} className="text-morado-texto font-semibold hover:underline" target="_blank" rel="noopener noreferrer">
                  📥 Descargar Excel generado
                </a>
              )}
            </div>
            <p className="text-[11px] text-tinta-suave">Revisa y corrige título o precio si algo no quedó bien (se actualiza en tienda y en la cola de Facebook).</p>
            <div className="max-h-56 overflow-y-auto divide-y divide-humo text-xs">
              {autoResult.items.map((it) => (
                <div key={it.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>{it.sku}</b> · {it.title} · ${it.price.toLocaleString("es-CL")}
                  </span>
                  <button type="button" className="btn btn-secundario !py-0.5 !px-2 text-[11px]" onClick={() => void handleQuickEdit(it)}>
                    ✏️ Editar
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Opciones manuales (opcional)</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="rounded-xl border border-dashed border-morado/50 bg-nube/40 p-4 flex flex-col justify-between gap-2 cursor-pointer hover:bg-nube transition-colors">
          <div>
            <p className="text-sm font-bold text-tinta">Opcional · Subir Planilla de Catálogo / Marketplace</p>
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
            <p className="text-sm font-bold text-tinta">Opcional · Solo vincular portadas a SKU existentes</p>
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
