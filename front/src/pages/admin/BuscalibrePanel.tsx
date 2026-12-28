import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface BuscalibreStatus {
  config: {
    affiliate_id: string;
    show_on_catalog: boolean;
    show_affiliate_links: boolean;
    editorial_defaults: Record<string, number>;
  };
  summary: {
    total_active: number;
    with_lot_items: number;
    with_ref_price: number;
    exact_verified_count: number;
    total_store_value: number;
    total_ref_value: number;
    total_savings: number;
    avg_savings_percent: number;
  };
  affiliate_home_url: string;
}

export function BuscalibreIntegrationCard({
  onNotify,
}: {
  onNotify: (tono: "ok" | "error", texto: string) => void;
}) {
  const queryClient = useQueryClient();
  const [configOpen, setConfigOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [affiliateId, setAffiliateId] = useState("");
  const [showOnCatalog, setShowOnCatalog] = useState(true);
  const [showLinks, setShowLinks] = useState(true);
  const [defaultsMap, setDefaultsMap] = useState<Record<string, number>>({});

  const { data } = useQuery({
    queryKey: ["admin-buscalibre-status"],
    queryFn: async () => (await api.get("/admin/integrations/buscalibre/status")).data as BuscalibreStatus,
    refetchInterval: 45000,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-buscalibre-status"] });
    queryClient.invalidateQueries({ queryKey: ["admin-products"] });
    queryClient.invalidateQueries({ queryKey: ["products"] });
  };

  const openConfig = () => {
    if (data) {
      setAffiliateId(data.config.affiliate_id);
      setShowOnCatalog(data.config.show_on_catalog);
      setShowLinks(data.config.show_affiliate_links);
      setDefaultsMap({ ...data.config.editorial_defaults });
    }
    setConfigOpen(true);
  };

  const handleAutoPopulate = async (overwrite: boolean) => {
    setBusy("populate");
    try {
      const res = await api.post("/admin/integrations/buscalibre/auto-populate", { overwrite_editorial: overwrite });
      const d = res.data as { processed: number; created_lots: number; updated_lots: number; volumes_total: number };
      refresh();
      onNotify(
        "ok",
        `Buscalibre actualizado: ${d.processed} productos · ${d.created_lots} lotes creados · ${d.updated_lots} completados (${d.volumes_total} tomos).`,
      );
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudieron calcular las referencias de Buscalibre."));
    } finally {
      setBusy(null);
    }
  };

  const handleEnrichSeries = async () => {
    setBusy("enrich");
    try {
      await api.post("/admin/series-info/enrich-all", { only_missing: true });
      onNotify("ok", "Enriquecimiento de info de series iniciado (Wikipedia ES + AniList + Whakoom + ListadoManga + Cómics).");
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo iniciar el enriquecimiento de series."));
    } finally {
      setBusy(null);
    }
  };

  const handleExportExcel = async () => {
    setBusy("export");
    try {
      const res = await api.get("/admin/integrations/buscalibre/export-excel", { responseType: "blob" });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement("a");
      a.href = url;
      a.download = "Referencias_Buscalibre_Alpacachino.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      onNotify("ok", "Excel de referencias Buscalibre descargado.");
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo exportar el Excel."));
    } finally {
      setBusy(null);
    }
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy("import");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api.post("/admin/integrations/buscalibre/import-excel", fd);
      const d = res.data as { updated: number; skipped: number };
      refresh();
      onNotify("ok", `Referencias exactas importadas: ${d.updated} tomos actualizados (${d.skipped} omitidos).`);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo importar el Excel."));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("save");
    try {
      await api.put("/admin/integrations/buscalibre/config", {
        affiliate_id: affiliateId.trim(),
        show_on_catalog: showOnCatalog,
        show_affiliate_links: showLinks,
        editorial_defaults: defaultsMap,
      });
      refresh();
      setConfigOpen(false);
      onNotify("ok", "Configuración y precios de referencia de Buscalibre guardados.");
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo guardar la configuración."));
    } finally {
      setBusy(null);
    }
  };

  const s = data?.summary;
  const editableKeys = [
    "ivrea arg",
    "ivrea esp",
    "panini mex",
    "panini arg",
    "panini esp",
    "norma",
    "planeta",
    "ecc",
    "milky way",
    "ovni press",
    "viz media",
    "seven seas",
    "image comics",
    "dc comics",
    "marvel",
    "kanzenban_deluxe",
    "integral_omnibus",
    "artbook_fanbook",
    "novela_grafica",
    "default_manga",
  ];

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-xs text-xl"
                style={{ background: "rgba(249, 115, 22, 0.14)", color: "#EA580C" }}
              >
                📚
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Buscalibre · Afiliado y Referencia</h3>
                <p className="text-xs text-tinta-suave">
                  Afiliado: <span className="font-mono font-semibold text-tinta">{data?.config.affiliate_id ?? "eca8fc2a1ffd96a20372"}</span>
                </p>
              </div>
            </div>

            <span className="insignia bg-exito-tenue text-exito">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-exito" />
              Activo
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Muestra precios retail por tomo en Buscalibre para destacar el ahorro de tus lotes e inyecta tu código de afiliado en cada enlace saliente.
          </p>

          <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-3 grid grid-cols-3 gap-2 text-center text-xs">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Con ref.</span>
              <span className="font-display text-lg font-extrabold text-tinta">
                {s ? `${s.with_ref_price}/${s.total_active}` : "…"}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Ahorro prom.</span>
              <span className="font-display text-lg font-extrabold text-exito">
                {s ? `${s.avg_savings_percent}%` : "…"}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-tinta-suave block">Exactos</span>
              <span className="font-display text-lg font-extrabold text-morado-texto">
                {s ? s.exact_verified_count : "…"}
              </span>
            </div>
          </div>

          {s && s.total_savings > 0 && (
            <p className="mt-2 text-[11px] text-tinta-suave">
              Valor catálogo: <b className="text-tinta">{clp(s.total_store_value)}</b> vs ref. Buscalibre{" "}
              <b className="text-tinta">{clp(s.total_ref_value)}</b> (ahorro total{" "}
              <b className="text-exito">{clp(s.total_savings)}</b>)
            </p>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primario !py-1.5 !px-3 text-xs font-semibold"
              disabled={busy !== null}
              onClick={() => void handleAutoPopulate(false)}
            >
              {busy === "populate" ? "Calculando…" : "⚡ Completar faltantes"}
            </button>
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
              disabled={busy !== null}
              onClick={() => void handleEnrichSeries()}
            >
              {busy === "enrich" ? "Enriqueciendo…" : "📖 Info series"}
            </button>
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
              disabled={busy !== null}
              onClick={() => void handleExportExcel()}
            >
              {busy === "export" ? "Exportando…" : "📥 Exportar Excel"}
            </button>
            <label className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold cursor-pointer">
              {busy === "import" ? "Importando…" : "📤 Importar Excel"}
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImportExcel} />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2">
            <a
              href={data?.affiliate_home_url || "https://www.buscalibre.cl?afiliado=eca8fc2a1ffd96a20372"}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-morado-texto hover:underline"
            >
              Abrir Buscalibre afiliado ↗
            </a>
            <button type="button" className="btn btn-secundario !py-1.5 !px-3.5 text-xs font-semibold" onClick={openConfig}>
              ⚙️ Configurar precios
            </button>
          </div>
        </div>
      </div>

      {configOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveConfig} className="panel w-full max-w-2xl max-h-[88vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-humo pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-tinta">Configurar Buscalibre (Afiliado y Precios por Editorial)</h3>
                <p className="text-xs text-tinta-suave">Al guardar tu código de afiliado, se actualiza en todos los enlaces automáticamente.</p>
              </div>
              <button type="button" onClick={() => setConfigOpen(false)} className="text-tinta-suave hover:text-tinta px-2 py-1">✕</button>
            </div>

            <div>
              <label className="etiqueta-campo" htmlFor="bl-aff">Código de afiliado Buscalibre</label>
              <input
                id="bl-aff"
                className="campo font-mono text-xs"
                value={affiliateId}
                onChange={(e) => setAffiliateId(e.target.value)}
                placeholder="eca8fc2a1ffd96a20372"
              />
            </div>

            <div className="flex flex-wrap gap-4 text-xs text-tinta">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={showOnCatalog} onChange={(e) => setShowOnCatalog(e.target.checked)} />
                Mostrar ahorro en catálogo y ficha
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={showLinks} onChange={(e) => setShowLinks(e.target.checked)} />
                Mostrar enlaces con afiliado a Buscalibre
              </label>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-tinta-suave mb-2">
                Precios retail de referencia por tomo (CLP)
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {editableKeys.map((k) => (
                  <div key={k}>
                    <label className="block text-[10px] font-semibold uppercase text-tinta-suave truncate">{k}</label>
                    <input
                      type="number"
                      min={0}
                      step={100}
                      className="campo !py-1 !text-xs"
                      value={defaultsMap[k] ?? 0}
                      onChange={(e) =>
                        setDefaultsMap((prev) => ({ ...prev, [k]: Math.max(0, Number(e.target.value) || 0) }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap justify-between gap-2 pt-3 border-t border-humo">
              <button
                type="button"
                className="btn btn-secundario text-xs"
                disabled={busy !== null}
                onClick={() => void handleAutoPopulate(true)}
              >
                🔄 Recalcular estimados (no pisa exactos)
              </button>
              <div className="flex gap-2">
                <button type="button" className="btn btn-secundario text-xs" onClick={() => setConfigOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primario text-xs" disabled={busy === "save"}>
                  {busy === "save" ? "Guardando…" : "Guardar"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
