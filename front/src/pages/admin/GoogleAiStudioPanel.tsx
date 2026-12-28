import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface AiStudioProject {
  project_id: string;
  name: string;
}

interface AiStudioLinks {
  aistudio_keys: string;
  aistudio_usage: string;
  gcloud_enable_apikeys: string;
  gcloud_enable_gemini: string;
  gcloud_service_accounts: string;
  gcloud_iam: string;
  gcloud_apikeys_console: string;
}

interface AiStudioStatus {
  auth_mode: "service_account" | "oauth_token";
  has_service_account: boolean;
  service_account_email: string | null;
  service_account_project_id: string | null;
  has_oauth_token: boolean;
  oauth_token_masked: string | null;
  has_credentials: boolean;
  default_project_id: string;
  projects: AiStudioProject[];
  is_connected: boolean;
  last_test_ok: boolean | null;
  last_test_detail: string | null;
  gemini_profiles_with_key: number;
  updated_at: string | null;
  links: AiStudioLinks;
}

interface AiStudioKeyItem {
  uid: string;
  name: string;
  display_name: string;
  create_time: string | null;
  update_time: string | null;
  api_targets: string[];
  restricted_to_gemini: boolean;
  has_any_restriction: boolean;
}

function AiStudioIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.65 10A5.99 5.99 0 0 0 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6a5.99 5.99 0 0 0 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z" />
    </svg>
  );
}

export function GoogleAiStudioManager({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [newProjectId, setNewProjectId] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [showAddProject, setShowAddProject] = useState(false);

  const [newKeyName, setNewKeyName] = useState("Alpacachino Store Gemini");
  const [restrictToGemini, setRestrictToGemini] = useState(true);
  const [autoConnectGemini, setAutoConnectGemini] = useState(true);
  const [createdKeyReveal, setCreatedKeyReveal] = useState<{ name: string; key: string } | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, string>>({});

  const [authMode, setAuthMode] = useState<"service_account" | "oauth_token">("service_account");
  const [saJsonDraft, setSaJsonDraft] = useState("");
  const [oauthDraft, setOauthDraft] = useState("");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const { data: status, isLoading } = useQuery({
    queryKey: ["admin-aistudio-status"],
    queryFn: async () => {
      const res = (await api.get("/admin/integrations/aistudio/status")).data as AiStudioStatus;
      setAuthMode(res.auth_mode);
      return res;
    },
  });

  const activePid = selectedProjectId || status?.default_project_id || "gen-lang-client-0378258854";
  const projects = status?.projects ?? [
    { project_id: "gen-lang-client-0378258854", name: "Default Gemini Project" },
    { project_id: "radiant-mercury-412619", name: "My First Project" },
  ];

  const {
    data: keysData,
    isFetching: loadingKeys,
    error: keysError,
    refetch: refetchKeys,
  } = useQuery({
    queryKey: ["admin-aistudio-keys", activePid],
    queryFn: async () =>
      (await api.get("/admin/integrations/aistudio/keys", { params: { project_id: activePid } })).data as {
        ok: boolean;
        project_id: string;
        gemini_api_enabled: boolean | null;
        keys: AiStudioKeyItem[];
        links: AiStudioLinks;
      },
    enabled: Boolean(status?.has_credentials),
    retry: false,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["admin-aistudio-status"] });
    qc.invalidateQueries({ queryKey: ["admin-aistudio-keys"] });
    qc.invalidateQueries({ queryKey: ["admin-gemini-status"] });
  };

  const saveConfigMut = useMutation({
    mutationFn: async (extra?: { projects?: AiStudioProject[]; clear?: boolean }) => {
      const payload: Record<string, unknown> = {
        auth_mode: authMode,
        default_project_id: activePid,
      };
      if (extra?.clear) {
        payload.clear_credentials = true;
      } else {
        if (saJsonDraft.trim()) payload.service_account_json = saJsonDraft.trim();
        if (oauthDraft.trim()) payload.oauth_access_token = oauthDraft.trim();
      }
      if (extra?.projects) payload.projects = extra.projects;
      return (await api.put("/admin/integrations/aistudio/config", payload)).data;
    },
    onSuccess: (_, vars) => {
      setSaJsonDraft("");
      setOauthDraft("");
      setAviso({
        tono: "ok",
        texto: vars?.clear
          ? "Credenciales de Google AI Studio desconectadas."
          : "Configuración guardada en Supabase.",
      });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo guardar la configuración.") }),
  });

  const testMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/aistudio/test", { project_id: activePid })).data as {
        ok: boolean;
        detail: string;
        keys_count?: number;
        enable_url?: string;
      },
    onSuccess: (res) => {
      setAviso({ tono: res.ok ? "ok" : "atencion", texto: res.detail });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo probar la conexión.") }),
  });

  const discoverProjectsMut = useMutation({
    mutationFn: async () =>
      (await api.get("/admin/integrations/aistudio/projects")).data as {
        ok: boolean;
        projects: AiStudioProject[];
        source: string;
      },
    onSuccess: (res) => {
      setAviso({
        tono: "ok",
        texto:
          res.source === "google_cloud"
            ? `${res.projects.length} proyecto(s) sincronizados desde Google Cloud.`
            : "Mostrando tus proyectos guardados (activa Resource Manager API para autodetección).",
      });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudieron listar proyectos.") }),
  });

  const enableGeminiMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/aistudio/enable-gemini-api", { project_id: activePid })).data as {
        ok: boolean;
        detail: string;
      },
    onSuccess: (res) => {
      setAviso({ tono: "ok", texto: res.detail });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo activar Gemini API.") }),
  });

  const createKeyMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/aistudio/keys", {
          project_id: activePid,
          display_name: newKeyName.trim() || "Alpacachino Store Gemini",
          restrict_to_gemini: restrictToGemini,
          connect_to_gemini_profile: autoConnectGemini,
        })
      ).data as {
        ok: boolean;
        key: AiStudioKeyItem;
        key_string: string;
        connected_gemini?: { profile_id: number; api_key_masked: string; models_count: number; detail: string } | null;
      },
    onSuccess: (res) => {
      setCreatedKeyReveal({ name: res.key.display_name, key: res.key_string });
      const connTxt = res.connected_gemini
        ? ` y conectada automáticamente a Gemini IA (${res.connected_gemini.models_count} modelos OK).`
        : ".";
      setAviso({ tono: "ok", texto: `Clave «${res.key.display_name}» creada en ${activePid}${connTxt}` });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo crear la clave en Google.") }),
  });

  const connectKeyMut = useMutation({
    mutationFn: async (uid: string) =>
      (await api.post(`/admin/integrations/aistudio/keys/${uid}/connect`, { project_id: activePid })).data as {
        ok: boolean;
        api_key_masked: string;
        models_count: number;
        detail: string;
      },
    onSuccess: (res) => {
      setAviso({ tono: "ok", texto: `Clave ${res.api_key_masked} conectada a Gemini IA (${res.models_count} modelos disponibles).` });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo conectar la clave a Gemini IA.") }),
  });

  const revealKeyMut = useMutation({
    mutationFn: async (uid: string) =>
      (await api.post(`/admin/integrations/aistudio/keys/${uid}/reveal`, { project_id: activePid })).data as {
        ok: boolean;
        uid: string;
        key_string: string;
      },
    onSuccess: (res) => {
      setRevealedKeys((prev) => ({ ...prev, [res.uid]: res.key_string }));
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo revelar la clave.") }),
  });

  const toggleRestrictMut = useMutation({
    mutationFn: async ({ uid, restrict }: { uid: string; restrict: boolean }) =>
      (await api.patch(`/admin/integrations/aistudio/keys/${uid}`, { project_id: activePid, restrict_to_gemini: restrict })).data,
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Restricción de la clave actualizada." });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo actualizar la restricción.") }),
  });

  const deleteKeyMut = useMutation({
    mutationFn: async (uid: string) =>
      (await api.delete(`/admin/integrations/aistudio/keys/${uid}`, { params: { project_id: activePid } })).data,
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Clave revocada en Google AI Studio." });
      invalidateAll();
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo revocar la clave.") }),
  });

  const handleLoadJsonFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const txt = String(reader.result || "");
      setSaJsonDraft(txt);
      setAviso({ tono: "ok", texto: `Archivo «${file.name}» cargado. Pulsa «Guardar configuración» para conectarlo.` });
    };
    reader.readAsText(file);
  };

  const handleCopy = (val: string, label: string) => {
    navigator.clipboard?.writeText(val).then(
      () => setAviso({ tono: "ok", texto: `${label} copiada al portapapeles.` }),
      () => setAviso({ tono: "atencion", texto: "No se pudo copiar automáticamente; selecciona el texto manualmente." })
    );
  };

  if (isLoading) return <p className="text-sm text-tinta-suave">Cargando Google AI Studio…</p>;

  const links = status?.links ?? {
    aistudio_keys: "https://aistudio.google.com/api-keys",
    aistudio_usage: "https://aistudio.google.com/usage",
    gcloud_enable_apikeys: `https://console.cloud.google.com/apis/library/apikeys.googleapis.com?project=${activePid}`,
    gcloud_enable_gemini: `https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com?project=${activePid}`,
    gcloud_service_accounts: `https://console.cloud.google.com/iam-admin/serviceaccounts?project=${activePid}`,
    gcloud_iam: `https://console.cloud.google.com/iam-admin/iam?project=${activePid}`,
    gcloud_apikeys_console: `https://console.cloud.google.com/apis/credentials?project=${activePid}`,
  };

  return (
    <div className="space-y-4">
      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      {/* Explicación rápida de lo que viste en tu captura */}
      {!status?.has_credentials && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs space-y-2">
          <p className="font-bold text-tinta">
            💡 ¿Por qué tu pantalla de Google AI Studio aparecía vacía?
          </p>
          <p className="text-tinta-suave leading-relaxed">
            No hay ningún error: en tus proyectos (<b>Default Gemini Project</b> <code className="font-mono">gen-lang-client-0378258854</code> y <b>My First Project</b> <code className="font-mono">radiant-mercury-412619</code>) todavía no hay ninguna clave creada.
            Tienes 2 opciones:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-tinta-suave">
            <li>
              <b>Rápida (10 segundos):</b> en{" "}
              <a href={links.aistudio_keys} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                aistudio.google.com/api-keys ↗
              </a>{" "}
              pulsa <b>Crear clave de API</b> (arriba a la derecha), cópiala y pégala en <b>API Keys y Cuotas</b>.
            </li>
            <li>
              <b>Control total remoto (esta pestaña):</b> conecta una <b>Service Account JSON</b> abajo y podrás ver, crear, restringir, revelar, revocar y conectar claves en 1 clic sin volver a entrar a Google Cloud.
            </li>
          </ul>
        </div>
      )}

      {/* Selector de Proyecto Google Cloud */}
      <div className="panel p-4 border border-humo space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-semibold text-tinta-suave">Proyecto:</label>
            <select
              className="campo !py-1.5 !text-xs min-w-[260px]"
              value={activePid}
              onChange={(e) => setSelectedProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.name} ({p.project_id})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
              onClick={() => setShowAddProject((v) => !v)}
            >
              + Proyecto
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {status?.has_credentials && (
              <>
                <button
                  type="button"
                  disabled={loadingKeys}
                  onClick={() => void refetchKeys()}
                  className="btn btn-secundario !py-1.5 !px-3 text-xs"
                >
                  {loadingKeys ? "Cargando…" : "🔄 Actualizar claves"}
                </button>
                <button
                  type="button"
                  disabled={discoverProjectsMut.isPending}
                  onClick={() => discoverProjectsMut.mutate()}
                  className="btn btn-secundario !py-1.5 !px-3 text-xs"
                >
                  🔍 Descubrir proyectos
                </button>
                <button
                  type="button"
                  disabled={enableGeminiMut.isPending}
                  onClick={() => enableGeminiMut.mutate()}
                  className="btn btn-secundario !py-1.5 !px-3 text-xs"
                >
                  ⚡ Habilitar Gemini API
                </button>
              </>
            )}
            <a
              href={links.aistudio_keys}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
            >
              Abrir AI Studio ↗
            </a>
          </div>
        </div>

        {showAddProject && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-humo">
            <input
              type="text"
              className="campo !py-1.5 !text-xs w-56 font-mono"
              placeholder="ID proyecto (ej: mi-proyecto-123)"
              value={newProjectId}
              onChange={(e) => setNewProjectId(e.target.value)}
            />
            <input
              type="text"
              className="campo !py-1.5 !text-xs w-52"
              placeholder="Nombre visible (opcional)"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primario !py-1.5 !px-3 text-xs"
              onClick={() => {
                const pid = newProjectId.trim();
                if (!pid) return;
                const next = [
                  ...projects.filter((p) => p.project_id !== pid),
                  { project_id: pid, name: newProjectName.trim() || pid },
                ];
                setSelectedProjectId(pid);
                setNewProjectId("");
                setNewProjectName("");
                setShowAddProject(false);
                saveConfigMut.mutate({ projects: next });
              }}
            >
              Guardar proyecto
            </button>
          </div>
        )}
      </div>

      {/* Gestión en vivo de API Keys (cuando hay credenciales conectadas) */}
      {status?.has_credentials && (
        <div className="panel p-4 border border-humo space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-tinta">🔑 Claves de API en {activePid}</h4>
              <p className="text-[11px] text-tinta-suave">
                {keysData?.gemini_api_enabled === true && <span className="text-exito font-semibold">● Gemini API habilitada · </span>}
                {keysData?.gemini_api_enabled === false && <span className="text-alerta font-semibold">● Gemini API desactivada (pulsa ⚡ Habilitar Gemini API) · </span>}
                {(keysData?.keys ?? []).length} clave(s) activa(s)
              </p>
            </div>
          </div>

          {keysError && (
            <Aviso tono="error">
              {mensajeError(keysError, "No se pudieron obtener las claves del proyecto.")}
            </Aviso>
          )}

          {/* Crear nueva clave */}
          <div className="rounded-xl border border-morado/30 bg-morado-tenue/20 p-3.5 space-y-2.5">
            <p className="text-xs font-bold text-tinta">Crear nueva API Key directamente en Google Cloud / AI Studio</p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                className="campo !py-1.5 !text-xs flex-1 min-w-[220px]"
                maxLength={63}
                placeholder="Nombre de la clave (ej: Alpacachino Store Gemini)"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
              />
              <button
                type="button"
                disabled={createKeyMut.isPending}
                onClick={() => createKeyMut.mutate()}
                className="btn btn-primario !py-1.5 !px-4 text-xs font-bold"
              >
                {createKeyMut.isPending ? "Creando en Google…" : "🔑 Crear clave en Google AI Studio"}
              </button>
            </div>
            <div className="flex flex-wrap gap-4 text-[11px] text-tinta-suave">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={restrictToGemini} onChange={(e) => setRestrictToGemini(e.target.checked)} />
                🔒 Restringir solo a Gemini API (<code className="font-mono">generativelanguage.googleapis.com</code>)
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={autoConnectGemini} onChange={(e) => setAutoConnectGemini(e.target.checked)} />
                ⚡ Conectar automáticamente a Gemini IA al crear
              </label>
            </div>
            {createdKeyReveal && (
              <div className="rounded-lg border border-exito/40 bg-exito-tenue p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-tinta break-all">
                  <b>{createdKeyReveal.name}:</b> {createdKeyReveal.key}
                </span>
                <button
                  type="button"
                  className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                  onClick={() => handleCopy(createdKeyReveal.key, "Clave API")}
                >
                  📋 Copiar
                </button>
              </div>
            )}
          </div>

          {/* Lista de claves existentes */}
          {(keysData?.keys ?? []).length === 0 ? (
            <p className="rounded-lg bg-nube/60 px-4 py-3 text-xs text-tinta-suave text-center">
              No hay claves de API creadas en <code className="font-mono">{activePid}</code> todavía. Usa el botón de arriba para crear la primera en 1 clic.
            </p>
          ) : (
            <div className="space-y-2">
              {(keysData?.keys ?? []).map((k) => {
                const rev = revealedKeys[k.uid];
                return (
                  <div key={k.uid} className="rounded-xl border border-humo bg-superficie p-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-tinta flex flex-wrap items-center gap-2">
                          {k.display_name}
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              k.restricted_to_gemini
                                ? "bg-exito-tenue text-exito"
                                : "bg-amber-500/15 text-amber-700"
                            }`}
                          >
                            {k.restricted_to_gemini
                              ? "🔒 Solo Gemini"
                              : k.has_any_restriction
                                ? "🛡️ Restringida"
                                : "🌐 Sin restricción"}
                          </span>
                        </p>
                        <p className="text-[11px] text-tinta-suave font-mono truncate">
                          UID: {k.uid}
                          {k.create_time ? ` · Creada: ${new Date(k.create_time).toLocaleDateString("es-CL")}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={connectKeyMut.isPending}
                          onClick={() => connectKeyMut.mutate(k.uid)}
                          className="rounded-full bg-morado px-2.5 py-1 text-[11px] font-bold text-white hover:opacity-90"
                        >
                          ⚡ Conectar a Gemini IA
                        </button>
                        <button
                          type="button"
                          disabled={revealKeyMut.isPending}
                          onClick={() => (rev ? handleCopy(rev, "Clave API") : revealKeyMut.mutate(k.uid))}
                          className="btn btn-secundario !py-1 !px-2 text-[11px]"
                        >
                          {rev ? "📋 Copiar" : "👁️ Revelar"}
                        </button>
                        <button
                          type="button"
                          disabled={toggleRestrictMut.isPending}
                          onClick={() => toggleRestrictMut.mutate({ uid: k.uid, restrict: !k.restricted_to_gemini })}
                          className="btn btn-secundario !py-1 !px-2 text-[11px]"
                        >
                          {k.restricted_to_gemini ? "Quitar restricción" : "🔒 Restringir a Gemini"}
                        </button>
                        <button
                          type="button"
                          disabled={deleteKeyMut.isPending}
                          onClick={() => {
                            if (confirm(`¿Revocar la clave «${k.display_name}» en Google AI Studio?`)) {
                              deleteKeyMut.mutate(k.uid);
                            }
                          }}
                          className="rounded bg-alerta-tenue px-2 py-1 text-[11px] font-bold text-alerta hover:opacity-80"
                        >
                          🗑️ Revocar
                        </button>
                      </div>
                    </div>
                    {rev && (
                      <div className="rounded-lg bg-nube/80 border border-humo px-2.5 py-1.5 font-mono text-[11px] text-tinta break-all">
                        {rev}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Configuración de Credenciales Google Cloud (Service Account / OAuth) */}
      <div className="panel p-4 border border-humo space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-tinta">⚙️ Conexión con Google Cloud / AI Studio API Keys v2</h4>
            <p className="text-[11px] text-tinta-suave">
              {status?.has_service_account
                ? `Service Account conectada: ${status.service_account_email}`
                : status?.has_oauth_token
                  ? `OAuth Token activo: ${status.oauth_token_masked}`
                  : "Conecta una Service Account JSON para administrar tus API Keys desde aquí sin volver a Google Cloud."}
            </p>
          </div>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
              status?.is_connected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            {status?.is_connected ? "● Conectado" : "● Sin conectar"}
          </span>
        </div>

        {!compact && (
          <div className="rounded-lg bg-nube/60 border border-humo p-3 text-[11px] text-tinta-suave space-y-1">
            <p className="font-bold text-tinta">Configuración única (3 clics en Google Cloud):</p>
            <ol className="list-decimal pl-4 space-y-1">
              <li>
                Activa{" "}
                <a href={links.gcloud_enable_apikeys} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                  API Keys API en {activePid} ↗
                </a>{" "}
                y{" "}
                <a href={links.gcloud_enable_gemini} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                  Generative Language API (Gemini) ↗
                </a>.
              </li>
              <li>
                Ve a{" "}
                <a href={links.gcloud_service_accounts} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
                  Service Accounts en {activePid} ↗
                </a>{" "}
                → Crea una cuenta con rol <b>Administrador de claves de API</b> (y opcionalmente <b>Consumidor de Service Usage</b>).
              </li>
              <li>
                En la pestaña <b>Claves</b> de esa cuenta → <b>Agregar clave → Crear clave nueva (JSON)</b> y cárgala aquí abajo.
              </li>
            </ol>
          </div>
        )}

        <div className="flex flex-wrap gap-3 text-xs">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              checked={authMode === "service_account"}
              onChange={() => setAuthMode("service_account")}
            />
            Service Account JSON (Recomendado · permanente)
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              checked={authMode === "oauth_token"}
              onChange={() => setAuthMode("oauth_token")}
            />
            OAuth Access Token (gcloud temporal)
          </label>
        </div>

        {authMode === "service_account" ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs"
                onClick={() => fileRef.current?.click()}
              >
                📁 Cargar archivo .json
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => handleLoadJsonFile(e.target.files?.[0] ?? null)}
              />
              {status?.has_service_account && (
                <span className="text-[11px] text-exito font-semibold">
                  ✓ Ya hay una Service Account guardada (deja vacío para conservarla o pega una nueva para reemplazarla).
                </span>
              )}
            </div>
            <textarea
              rows={4}
              className="campo font-mono !text-[11px]"
              placeholder='{"type": "service_account", "project_id": "gen-lang-client-0378258854", "client_email": "...", "private_key": "-----BEGIN PRIVATE KEY-----..."}'
              value={saJsonDraft}
              onChange={(e) => setSaJsonDraft(e.target.value)}
            />
          </div>
        ) : (
          <input
            type="password"
            className="campo font-mono text-xs"
            placeholder="Pega aquí el token obtenido con: gcloud auth print-access-token"
            value={oauthDraft}
            onChange={(e) => setOauthDraft(e.target.value)}
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saveConfigMut.isPending}
            onClick={() => saveConfigMut.mutate(undefined)}
            className="btn btn-primario !py-1.5 !px-4 text-xs font-bold"
          >
            {saveConfigMut.isPending ? "Guardando…" : "💾 Guardar configuración"}
          </button>
          <button
            type="button"
            disabled={testMut.isPending || !status?.has_credentials}
            onClick={() => testMut.mutate()}
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
          >
            {testMut.isPending ? "Probando…" : "🔌 Probar conexión"}
          </button>
          {status?.has_credentials && (
            <button
              type="button"
              onClick={() => {
                if (confirm("¿Desconectar las credenciales de Google AI Studio?")) {
                  saveConfigMut.mutate({ clear: true });
                }
              }}
              className="btn btn-secundario !py-1.5 !px-3 text-xs text-alerta ml-auto"
            >
              Desconectar
            </button>
          )}
        </div>
        {status?.last_test_detail && (
          <p className={`text-[11px] font-medium ${status.last_test_ok ? "text-exito" : "text-tinta-suave"}`}>
            Último chequeo: {status.last_test_detail}
          </p>
        )}
      </div>
    </div>
  );
}

export function GoogleAiStudioIntegrationCard({ onOpenTab }: { onOpenTab?: () => void }) {
  const [modalOpen, setModalOpen] = useState(false);
  const { data: status } = useQuery({
    queryKey: ["admin-aistudio-status"],
    queryFn: async () => (await api.get("/admin/integrations/aistudio/status")).data as AiStudioStatus,
    refetchInterval: 30000,
  });

  const connected = Boolean(status?.is_connected);
  return (
    <>
      <div className="panel p-5 flex flex-col justify-between gap-4 border border-humo">
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 rounded-2xl bg-sky-500/15 text-sky-600 flex items-center justify-center shrink-0">
                <AiStudioIcon className="h-6 w-6" />
              </div>
              <div>
                <h3 className="font-display font-bold text-tinta text-base leading-tight">Google AI Studio</h3>
                <p className="text-[11px] text-tinta-suave">Control de API Keys y proyectos</p>
              </div>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold shrink-0 ${
                connected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              {connected ? "● Conectado" : "● Desconectado"}
            </span>
          </div>

          <p className="text-xs text-tinta-suave leading-relaxed">
            Crea, inspecciona, restringe a Gemini, revoca y conecta en 1 clic tus API Keys de Google AI Studio y Cloud.
          </p>

          <div className="rounded-xl bg-nube/60 border border-humo/70 p-2.5 text-[11px] space-y-1 text-tinta-suave">
            <p>
              Proyecto activo: <b className="font-mono text-tinta">{status?.default_project_id ?? "gen-lang-client-0378258854"}</b>
            </p>
            <p>
              Proyectos guardados: <b className="text-tinta">{status?.projects?.length ?? 2}</b> · Claves en Gemini IA:{" "}
              <b className="text-tinta">{status?.gemini_profiles_with_key ?? 0}</b>
            </p>
            {status?.service_account_email && (
              <p className="truncate">
                SA: <b className="font-mono text-tinta">{status.service_account_email}</b>
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-humo/60">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-1.5 !px-3.5 text-xs font-bold"
          >
            🔑 Administrar API Keys
          </button>
          {onOpenTab && (
            <button
              type="button"
              onClick={onOpenTab}
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
            >
              Abrir Gemini IA
            </button>
          )}
          <a
            href={status?.links?.aistudio_keys ?? "https://aistudio.google.com/api-keys"}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secundario !py-1.5 !px-3 text-xs ml-auto"
          >
            AI Studio ↗
          </a>
        </div>
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="panel w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-humo pb-3">
              <div className="flex items-center gap-2">
                <AiStudioIcon className="h-5 w-5 text-sky-600" />
                <h3 className="font-display text-lg font-extrabold text-tinta">
                  Google AI Studio — Control de API Keys
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="btn btn-fantasma !py-1 !px-2.5 text-sm"
              >
                ✕ Cerrar
              </button>
            </div>
            <GoogleAiStudioManager compact />
          </div>
        </div>
      )}
    </>
  );
}
