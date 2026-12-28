import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface SupabaseStatus {
  project_ref: string | null;
  project_name: string;
  dashboard_url: string;
  table_editor_url: string;
  sql_editor_url: string;
  storage_url: string;
  storage_bucket: string;
  notes: string | null;
  env_status: {
    database_url_configured: boolean;
    supabase_url_configured: boolean;
    supabase_secret_configured: boolean;
    keepalive_seconds: number;
  };
  health: {
    db_ok: boolean;
    latency_ms: number;
    pg_version: string;
    db_size_mb: number;
    active_connections: number | null;
    total_tables: number;
    rls_enabled_count: number;
    rls_missing_count: number;
    total_rows_estimate: number;
    last_health_ok: boolean | null;
    last_health_latency_ms: number | null;
    last_health_at: string | null;
  };
}

interface TableInfo {
  table_name: string;
  group: string;
  rls_enabled: boolean;
  row_estimate: number;
  total_size_kb: number;
  index_size_kb: number;
}

interface TablePreview {
  table_name: string;
  columns: string[];
  masked_columns: string[];
  rows: Array<Record<string, string | null>>;
}

interface StorageData {
  configured: boolean;
  active_bucket?: string;
  buckets: Array<{ id: string; name: string; public: boolean }>;
  files: Array<{
    name: string;
    is_folder: boolean;
    size_kb: number | null;
    mimetype: string | null;
    updated_at: string | null;
    public_url: string | null;
  }>;
  error: string | null;
}

export function SupabaseIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-supabase-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/supabase/status")).data as SupabaseStatus,
    refetchInterval: 30000,
  });

  const h = data?.health;
  const rlsAllOk = (h?.rls_missing_count ?? 0) === 0;

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#1C1C1C] text-[#3ECF8E] shadow-xs text-2xl font-black">
                ⚡
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">Supabase</h3>
                <p className="text-xs text-tinta-suave truncate">
                  {data?.project_ref || "PostgreSQL"} · PG {h?.pg_version || "—"}
                </p>
              </div>
            </div>

            <span className="insignia bg-exito-tenue text-exito">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-exito" />
              {h ? `Online (${h.latency_ms} ms)` : "Conectado"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Supervisa tu base <b>PostgreSQL</b>, audita seguridad <b>RLS</b> en un clic, explora tablas de forma segura y revisa tu bucket de imágenes <b>Storage</b>.
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">{h?.total_tables ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Tablas</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className={`font-bold text-base ${rlsAllOk ? "text-exito" : "text-amber-600"}`}>
                {h ? `${h.rls_enabled_count}/${h.total_tables}` : "—"}
              </p>
              <p className="text-[11px] text-tinta-suave">RLS Activo</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-[#059669] text-base">
                {h ? `${h.db_size_mb} MB` : "—"}
              </p>
              <p className="text-[11px] text-tinta-suave">Tamaño</p>
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap justify-between items-center gap-2">
          <a
            href={data?.dashboard_url || "https://supabase.com/dashboard"}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-semibold text-morado-texto hover:underline"
          >
            Dashboard ↗
          </a>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            ⚡ Abrir Panel Supabase
          </button>
        </div>
      </div>

      {modalOpen && (
        <SupabaseModal onClose={() => setModalOpen(false)} onNotify={onNotify} />
      )}
    </>
  );
}

type ModalTab = "resumen" | "tablas" | "storage" | "config";

function SupabaseModal({
  onClose,
  onNotify,
}: {
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<ModalTab>("resumen");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [groupFilter, setGroupFilter] = useState("all");
  const [q, setQ] = useState("");
  const [preview, setPreview] = useState<TablePreview | null>(null);
  const [loadingPrev, setLoadingPrev] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-supabase-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/supabase/status")).data as SupabaseStatus,
  });

  const { data: tablesData, isLoading: loadingTables } = useQuery({
    queryKey: ["admin-supabase-tables"],
    queryFn: async () =>
      (await api.get("/admin/integrations/supabase/tables")).data as { items: TableInfo[] },
    enabled: tab === "tablas",
  });

  const { data: storageData, isLoading: loadingStorage } = useQuery({
    queryKey: ["admin-supabase-storage"],
    queryFn: async () =>
      (await api.get("/admin/integrations/supabase/storage")).data as StorageData,
    enabled: tab === "storage",
  });

  const [projName, setProjName] = useState(status?.project_name ?? "Alpacachino Store DB");
  const [dashUrl, setDashUrl] = useState(status?.dashboard_url ?? "");
  const [notes, setNotes] = useState(status?.notes ?? "");

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-supabase-status"] });
    qc.invalidateQueries({ queryKey: ["admin-supabase-tables"] });
  };

  const probar = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/supabase/test")).data as {
        ok: boolean;
        db_ok: boolean;
        db_latency_ms: number;
        storage_ok: boolean;
        buckets_count: number;
        error?: string | null;
      },
    onSuccess: (res) => {
      refrescar();
      setMsg({
        tono: res.ok ? "ok" : "atencion",
        texto: res.ok
          ? `DB OK (${res.db_latency_ms} ms) · Storage ${res.storage_ok ? `OK (${res.buckets_count} buckets)` : "sin clave API"}.`
          : res.error || "Revisar conexión.",
      });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error probando Supabase.") }),
  });

  const activarRls = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/supabase/enable-rls-all")).data as {
        enabled_count: number;
      },
    onSuccess: (res) => {
      refrescar();
      const text =
        res.enabled_count > 0
          ? `RLS activado en ${res.enabled_count} tabla(s).`
          : "Todas las tablas ya tenían RLS activo.";
      setMsg({ tono: "ok", texto: text });
      onNotify?.("ok", text);
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo activar RLS.") }),
  });

  const guardarCfg = useMutation({
    mutationFn: async () =>
      (
        await api.put("/admin/integrations/supabase/config", {
          project_name: projName.trim(),
          dashboard_url: dashUrl.trim(),
          notes: notes.trim(),
        })
      ).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Notas y preferencias de Supabase guardadas." });
    },
  });

  const verDatos = async (tableName: string) => {
    setLoadingPrev(true);
    try {
      const res = await api.get(`/admin/integrations/supabase/tables/${encodeURIComponent(tableName)}/preview`, {
        params: { limit: 12 },
      });
      setPreview(res.data as TablePreview);
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudo leer la tabla.") });
    } finally {
      setLoadingPrev(false);
    }
  };

  const descargarSnapshot = async () => {
    try {
      const res = await api.get("/admin/integrations/supabase/export-summary", { responseType: "blob" });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "alpacachino_supabase_snapshot.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "Error descargando snapshot.") });
    }
  };

  const h = status?.health;
  const filteredTables = (tablesData?.items ?? []).filter((t) => {
    if (groupFilter === "no_rls" && t.rls_enabled) return false;
    if (groupFilter !== "all" && groupFilter !== "no_rls" && t.group !== groupFilter) return false;
    if (q.trim() && !t.table_name.toLowerCase().includes(q.trim().toLowerCase())) return false;
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="panel w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-humo bg-superficie">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#1C1C1C] text-[#3ECF8E] text-xl">
              ⚡
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-tinta">
                {status?.project_name || "Supabase"} ({status?.project_ref || "PostgreSQL"})
              </h3>
              <p className="text-xs text-tinta-suave">
                Panel visual de base de datos, auditoría RLS y Storage (secretos protegidos en servidor)
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-tinta-suave hover:text-tinta p-1.5 font-bold text-lg">
            ✕
          </button>
        </div>

        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel overflow-x-auto">
          {(
            [
              ["resumen", "📊 Resumen y Salud"],
              ["tablas", "🗄️ Tablas y Vista Previa"],
              ["storage", "🖼️ Storage (Imágenes)"],
              ["config", "⚙️ Configuración"],
            ] as Array<[ModalTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setMsg(null);
              }}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap transition-colors ${
                tab === k
                  ? "border-[#3ECF8E] text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

          {tab === "resumen" && h && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-center">
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Latencia</p>
                  <p className="font-display text-xl font-extrabold text-exito">{h.latency_ms} ms</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Tamaño DB</p>
                  <p className="font-display text-xl font-extrabold">{h.db_size_mb} MB</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Tablas</p>
                  <p className="font-display text-xl font-extrabold">{h.total_tables}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">RLS Activo</p>
                  <p className={`font-display text-xl font-extrabold ${h.rls_missing_count === 0 ? "text-exito" : "text-amber-600"}`}>
                    {h.rls_enabled_count}/{h.total_tables}
                  </p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Filas est.</p>
                  <p className="font-display text-xl font-extrabold">{h.total_rows_estimate.toLocaleString("es-CL")}</p>
                </div>
                <div className="rounded-xl border border-humo bg-nube/50 p-3">
                  <p className="text-[10px] uppercase text-tinta-suave">Conexiones</p>
                  <p className="font-display text-xl font-extrabold">{h.active_connections ?? "—"}</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={probar.isPending} onClick={() => probar.mutate()} className="btn btn-primario !py-2 !px-4 text-xs font-bold">
                  {probar.isPending ? "Probando…" : "🔌 Probar DB + Storage"}
                </button>
                {h.rls_missing_count > 0 && (
                  <button type="button" disabled={activarRls.isPending} onClick={() => activarRls.mutate()} className="btn btn-secundario !py-2 !px-4 text-xs font-bold border-amber-500/40 text-amber-700">
                    🛡️ Activar RLS en {h.rls_missing_count} faltante(s)
                  </button>
                )}
                <button type="button" onClick={() => void descargarSnapshot()} className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold">
                  📥 Descargar snapshot JSON
                </button>
              </div>

              <div className="rounded-xl border border-humo bg-nube/50 p-4 space-y-2">
                <p className="font-bold text-tinta text-sm">Accesos rápidos a Supabase Cloud</p>
                <div className="flex flex-wrap gap-2">
                  <a href={status?.dashboard_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    🏠 Dashboard ↗
                  </a>
                  <a href={status?.table_editor_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    🗄️ Table Editor ↗
                  </a>
                  <a href={status?.sql_editor_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    💻 SQL Editor ↗
                  </a>
                  <a href={status?.storage_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    🖼️ Storage ({status?.storage_bucket}) ↗
                  </a>
                </div>
              </div>
            </div>
          )}

          {tab === "tablas" && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  className="campo !py-1.5 text-xs flex-1 min-w-48"
                  placeholder="Buscar tabla…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
                {["all", "Tienda", "Omnicanal", "Mensajería", "Envíos", "Integraciones", "no_rls"].map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroupFilter(g)}
                    className={`rounded-full px-3 py-1 text-[11px] font-bold border ${
                      groupFilter === g ? "bg-[#1C1C1C] text-[#3ECF8E] border-[#1C1C1C]" : "bg-superficie text-tinta-suave border-humo"
                    }`}
                  >
                    {g === "all" ? "Todas" : g === "no_rls" ? "⚠️ Sin RLS" : g}
                  </button>
                ))}
              </div>

              {loadingTables ? (
                <p className="text-tinta-suave py-6 text-center">Cargando tablas…</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-humo max-h-72 overflow-y-auto">
                  <table className="min-w-full">
                    <thead className="bg-papel text-tinta-suave sticky top-0">
                      <tr>
                        <th className="p-2.5 text-left">Tabla</th>
                        <th className="p-2.5 text-left">Grupo</th>
                        <th className="p-2.5 text-right">Filas est.</th>
                        <th className="p-2.5 text-right">Tamaño</th>
                        <th className="p-2.5 text-center">RLS</th>
                        <th className="p-2.5 text-right">Ver</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-humo">
                      {filteredTables.map((t) => (
                        <tr key={t.table_name} className="hover:bg-nube/40">
                          <td className="p-2.5 font-mono font-semibold text-tinta">{t.table_name}</td>
                          <td className="p-2.5 text-tinta-suave">{t.group}</td>
                          <td className="p-2.5 text-right">{t.row_estimate.toLocaleString("es-CL")}</td>
                          <td className="p-2.5 text-right">{t.total_size_kb} KB</td>
                          <td className="p-2.5 text-center">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${t.rls_enabled ? "bg-exito-tenue text-exito" : "bg-amber-500/15 text-amber-700"}`}>
                              {t.rls_enabled ? "🔒 RLS" : "⚠️ No"}
                            </span>
                          </td>
                          <td className="p-2.5 text-right">
                            <button type="button" onClick={() => void verDatos(t.table_name)} className="font-bold text-morado-texto hover:underline">
                              👁️ Ver
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {loadingPrev && <p className="text-tinta-suave">Cargando vista previa…</p>}
              {preview && !loadingPrev && (
                <div className="rounded-xl border border-morado/30 bg-superficie p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="font-bold text-tinta">
                      Vista previa: <code className="font-mono">{preview.table_name}</code> ({preview.rows.length} filas)
                      {preview.masked_columns.length > 0 && (
                        <span className="ml-2 text-[10px] font-normal text-tinta-suave">
                          (columnas sensibles ocultas: {preview.masked_columns.join(", ")})
                        </span>
                      )}
                    </p>
                    <button type="button" onClick={() => setPreview(null)} className="font-bold text-tinta-suave">✕</button>
                  </div>
                  <div className="overflow-x-auto max-h-60">
                    <table className="min-w-full text-[11px]">
                      <thead className="bg-papel">
                        <tr>
                          {preview.columns.map((c) => (
                            <th key={c} className="p-1.5 text-left font-mono whitespace-nowrap">{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-humo">
                        {preview.rows.map((r, i) => (
                          <tr key={i}>
                            {preview.columns.map((c) => (
                              <td key={c} className="p-1.5 max-w-44 truncate whitespace-nowrap" title={r[c] ?? ""}>
                                {r[c] ?? "—"}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "storage" && (
            <div className="space-y-4">
              {loadingStorage ? (
                <p className="text-tinta-suave py-6 text-center">Consultando Storage…</p>
              ) : !storageData?.configured ? (
                <Aviso tono="atencion">{storageData?.error || "Storage API no configurada."}</Aviso>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {storageData.buckets.map((b) => (
                      <span key={b.id} className="rounded-full bg-nube-hondo px-3 py-1 font-semibold">
                        🪣 {b.name} ({b.public ? "Público" : "Privado"})
                      </span>
                    ))}
                  </div>
                  <div className="grid sm:grid-cols-2 md:grid-cols-4 gap-2.5">
                    {storageData.files.slice(0, 24).map((f) => (
                      <div key={f.name} className="rounded-xl border border-humo p-2 space-y-1 bg-superficie">
                        {!f.is_folder && f.public_url && (f.mimetype ?? "").startsWith("image/") ? (
                          <img src={f.public_url} alt={f.name} className="h-24 w-full object-cover rounded-lg bg-papel" loading="lazy" />
                        ) : (
                          <div className="h-24 w-full rounded-lg bg-papel flex items-center justify-center text-2xl">
                            {f.is_folder ? "📁" : "📄"}
                          </div>
                        )}
                        <p className="truncate font-mono text-[10px]" title={f.name}>{f.name}</p>
                        <div className="flex justify-between text-[10px] text-tinta-suave">
                          <span>{f.is_folder ? "Carpeta" : `${f.size_kb} KB`}</span>
                          {f.public_url && (
                            <a href={f.public_url} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-bold hover:underline">
                              Abrir ↗
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "config" && status && (
            <div className="space-y-4">
              <div className="rounded-xl border border-humo bg-nube/50 p-3.5 space-y-1">
                <p className="font-bold text-tinta">Variables de entorno en el servidor (solo lectura)</p>
                <p>DATABASE_URL: <b>{status.env_status.database_url_configured ? "✓ Configurada" : "✗ Falta"}</b></p>
                <p>SUPABASE_URL: <b>{status.env_status.supabase_url_configured ? "✓ Configurada" : "✗ Falta"}</b></p>
                <p>SUPABASE_SECRET_KEY: <b>{status.env_status.supabase_secret_configured ? "✓ Configurada" : "✗ Falta"}</b></p>
                <p>Keepalive: <b>{status.env_status.keepalive_seconds}s</b></p>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="etiqueta-campo">Nombre visible</label>
                  <input className="campo" value={projName} onChange={(e) => setProjName(e.target.value)} />
                </div>
                <div>
                  <label className="etiqueta-campo">URL Dashboard Supabase</label>
                  <input className="campo" value={dashUrl} onChange={(e) => setDashUrl(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">Notas operativas</label>
                  <textarea className="campo" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </div>
              <div className="flex justify-end">
                <button type="button" disabled={guardarCfg.isPending} onClick={() => guardarCfg.mutate()} className="btn btn-primario !py-2 !px-5 text-xs font-bold">
                  Guardar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
