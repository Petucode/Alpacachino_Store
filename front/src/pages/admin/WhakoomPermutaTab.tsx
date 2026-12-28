import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface CategoryMeta {
  id: string;
  label: string;
  emoji: string;
  is_book: boolean;
}

interface WhakoomStatus {
  config: {
    username: string | null;
    profile_url: string | null;
    wishlist_url: string | null;
    google_doc_url: string;
    accept_trade_offers: boolean;
    trade_rules_text: string;
    last_sync_at: string | null;
    last_sync_note: string | null;
  };
  categories: CategoryMeta[];
  summary: {
    total_items: number;
    books_count: number;
    non_books_count: number;
    searching_count: number;
    obtained_count: number;
    pending_offers: number;
  };
}

interface PermutaItem {
  id: number;
  title: string;
  category: string;
  author_or_brand: string | null;
  publisher_preference: string | null;
  volumes_wanted: string | null;
  whakoom_url: string | null;
  is_book: boolean;
  estimated_trade_value_clp: number | null;
  priority: "alta" | "normal" | "baja";
  status: "buscando" | "en_negociacion" | "conseguido" | "pausado";
  notes: string | null;
}

interface TradeOffer {
  id: number;
  code: string;
  customer_name: string;
  customer_contact: string;
  offered_summary: string;
  offered_estimated_clp: number;
  cash_difference_clp: number;
  target_product_sku: string | null;
  target_product_title: string | null;
  target_product_price: number;
  notes: string | null;
  status: string;
  admin_reply: string | null;
  created_at: string | null;
}

export function WhakoomIntegrationCard({
  onOpenTab,
}: {
  onOpenTab?: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const { data } = useQuery({
    queryKey: ["admin-whakoom-status"],
    queryFn: async () => (await api.get("/admin/integrations/whakoom/status")).data as WhakoomStatus,
    refetchInterval: 30000,
  });

  const s = data?.summary;
  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#111827] text-[#F59E0B] text-xl font-black shadow-xs">
              W
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">Whakoom · Permuta</h3>
              <p className="text-xs text-tinta-suave">
                {data?.config.username ? `@${data.config.username}` : "Lista pública /permuta"}
              </p>
            </div>
          </div>

          <span className="insignia bg-exito-tenue text-exito">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-exito" />
            Activo
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Gestiona tu lista de permuta (<b>libros/mangas con Whakoom</b> y artículos no-libro como juegos, controles, PC, outdoor o airsoft) y recibe propuestas en <b>/permuta</b>.
        </p>

        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{s?.books_count ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Libros/Cómics</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-morado-texto text-base">{s?.non_books_count ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">No-libros</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-amber-600 text-base">{s?.pending_offers ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Propuestas</p>
          </div>
        </div>
      </div>

      <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap justify-between items-center gap-2">
        <a
          href="/permuta"
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-semibold text-morado-texto hover:underline"
        >
          Ver /permuta ↗
        </a>
        {onOpenTab && (
          <button
            type="button"
            onClick={onOpenTab}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            🔄 Gestionar Permuta y Whakoom
          </button>
        )}
      </div>
    </div>
  );
}

type SubTab = "lista" | "propuestas" | "config";

export default function WhakoomPermutaTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<SubTab>("lista");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  // Filtros
  const [catFilter, setCatFilter] = useState("all");
  const [stFilter, setStFilter] = useState("all");
  const [q, setQ] = useState("");

  // Modal item
  const [editing, setEditing] = useState<PermutaItem | "nuevo" | null>(null);
  const [form, setForm] = useState({
    title: "",
    category: "manga",
    author_or_brand: "",
    publisher_preference: "",
    volumes_wanted: "",
    whakoom_url: "",
    is_book: true,
    estimated_trade_value_clp: "",
    priority: "normal" as "alta" | "normal" | "baja",
    status: "buscando" as "buscando" | "en_negociacion" | "conseguido" | "pausado",
    notes: "",
  });

  // Importador texto
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importCat, setImportCat] = useState("manga");
  const [importIsBook, setImportIsBook] = useState(true);

  // Config
  const [wkUser, setWkUser] = useState("");
  const [wkProfile, setWkProfile] = useState("");
  const [wkWishlist, setWkWishlist] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [acceptOffers, setAcceptOffers] = useState(true);
  const [rules, setRules] = useState("");
  const [cfgLoaded, setCfgLoaded] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-whakoom-status"],
    queryFn: async () => {
      const d = (await api.get("/admin/integrations/whakoom/status")).data as WhakoomStatus;
      if (!cfgLoaded) {
        setWkUser(d.config.username ?? "");
        setWkProfile(d.config.profile_url ?? "");
        setWkWishlist(d.config.wishlist_url ?? "");
        setDocUrl(d.config.google_doc_url ?? "");
        setAcceptOffers(d.config.accept_trade_offers);
        setRules(d.config.trade_rules_text ?? "");
        setCfgLoaded(true);
      }
      return d;
    },
  });

  const { data: itemsData, isLoading } = useQuery({
    queryKey: ["admin-permuta-items", catFilter, stFilter, q],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/whakoom/items", {
          params: {
            ...(catFilter !== "all" ? { category: catFilter } : {}),
            ...(stFilter !== "all" ? { status: stFilter } : {}),
            ...(q.trim() ? { q: q.trim() } : {}),
          },
        })
      ).data as { items: PermutaItem[] },
    enabled: subTab === "lista",
  });

  const { data: offersData } = useQuery({
    queryKey: ["admin-permuta-offers"],
    queryFn: async () =>
      (await api.get("/admin/integrations/whakoom/offers")).data as { items: TradeOffer[] },
    enabled: subTab === "propuestas",
  });

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-whakoom-status"] });
    qc.invalidateQueries({ queryKey: ["admin-permuta-items"] });
    qc.invalidateQueries({ queryKey: ["admin-permuta-offers"] });
    qc.invalidateQueries({ queryKey: ["permuta-public"] });
  };

  const abrirNuevo = () => {
    setForm({
      title: "",
      category: "manga",
      author_or_brand: "",
      publisher_preference: "",
      volumes_wanted: "",
      whakoom_url: "",
      is_book: true,
      estimated_trade_value_clp: "",
      priority: "normal",
      status: "buscando",
      notes: "",
    });
    setEditing("nuevo");
  };

  const abrirEditar = (it: PermutaItem) => {
    setForm({
      title: it.title,
      category: it.category,
      author_or_brand: it.author_or_brand ?? "",
      publisher_preference: it.publisher_preference ?? "",
      volumes_wanted: it.volumes_wanted ?? "",
      whakoom_url: it.whakoom_url ?? "",
      is_book: it.is_book,
      estimated_trade_value_clp: it.estimated_trade_value_clp ? String(it.estimated_trade_value_clp) : "",
      priority: it.priority,
      status: it.status,
      notes: it.notes ?? "",
    });
    setEditing(it);
  };

  const guardarItem = useMutation({
    mutationFn: async () => {
      const payload = {
        ...form,
        title: form.title.trim(),
        estimated_trade_value_clp: form.estimated_trade_value_clp
          ? Math.max(0, Number(form.estimated_trade_value_clp) || 0)
          : null,
      };
      if (editing === "nuevo") {
        await api.post("/admin/integrations/whakoom/items", payload);
      } else if (editing) {
        await api.patch(`/admin/integrations/whakoom/items/${editing.id}`, payload);
      }
    },
    onSuccess: () => {
      setEditing(null);
      refrescar();
      setMsg({ tono: "ok", texto: "Lista de permuta actualizada." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const cambiarEstado = async (id: number, statusVal: string) => {
    await api.patch(`/admin/integrations/whakoom/items/${id}`, { status: statusVal });
    refrescar();
  };

  const eliminarItem = async (id: number) => {
    if (!window.confirm("¿Quitar este ítem de la lista de permuta?")) return;
    await api.delete(`/admin/integrations/whakoom/items/${id}`);
    refrescar();
  };

  const importarTexto = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/whakoom/items/import-text", {
          raw_text: importText,
          default_category: importCat,
          is_book: importIsBook,
        })
      ).data as { added: number; skipped: number },
    onSuccess: (res) => {
      setImportOpen(false);
      setImportText("");
      refrescar();
      setMsg({ tono: "ok", texto: `Importados ${res.added} ítems (${res.skipped} duplicados omitidos).` });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo importar.") }),
  });

  const guardarConfig = useMutation({
    mutationFn: async () =>
      (
        await api.put("/admin/integrations/whakoom/config", {
          username: wkUser.trim(),
          profile_url: wkProfile.trim(),
          wishlist_url: wkWishlist.trim(),
          google_doc_url: docUrl.trim(),
          accept_trade_offers: acceptOffers,
          trade_rules_text: rules.trim(),
        })
      ).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Configuración de Whakoom y reglas de permuta guardadas." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const verificarPerfil = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/whakoom/sync-profile")).data as { ok: boolean; note: string },
    onSuccess: (res) => {
      refrescar();
      setMsg({ tono: res.ok ? "ok" : "atencion", texto: res.note });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error verificando Whakoom.") }),
  });

  const actualizarOferta = async (id: number, statusVal: string, markObtained = false) => {
    await api.patch(`/admin/integrations/whakoom/offers/${id}`, {
      status: statusVal,
      mark_items_obtained: markObtained,
    });
    refrescar();
  };

  const eliminarOferta = async (id: number) => {
    await api.delete(`/admin/integrations/whakoom/offers/${id}`);
    refrescar();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-extrabold text-tinta">
            🔄 Permuta y Whakoom
          </h2>
          <p className="text-xs text-tinta-suave">
            {status?.summary.total_items ?? 0} ítems ({status?.summary.books_count ?? 0} libros/cómics ·{" "}
            {status?.summary.non_books_count ?? 0} no-libros) ·{" "}
            <a href="/permuta" target="_blank" rel="noopener noreferrer" className="text-morado-texto font-semibold hover:underline">
              Abrir página pública /permuta ↗
            </a>
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-humo bg-superficie p-1 gap-1">
          {(
            [
              ["lista", "📋 Lista y Whakoom"],
              ["propuestas", `🤝 Propuestas (${status?.summary.pending_offers ?? 0})`],
              ["config", "⚙️ Whakoom y Reglas"],
            ] as Array<[SubTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setSubTab(k);
                setMsg(null);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                subTab === k ? "bg-morado text-white" : "text-tinta-suave hover:text-tinta"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

      {subTab === "lista" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="campo !py-2 text-xs flex-1 min-w-52"
              placeholder="Buscar título, autor o editorial…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select className="campo !py-2 text-xs w-44" value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="all">Todas las categorías</option>
              {(status?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.emoji} {c.label}</option>
              ))}
            </select>
            <select className="campo !py-2 text-xs w-36" value={stFilter} onChange={(e) => setStFilter(e.target.value)}>
              <option value="all">Todos los estados</option>
              <option value="buscando">Buscando</option>
              <option value="en_negociacion">En negociación</option>
              <option value="conseguido">Conseguido</option>
              <option value="pausado">Pausado</option>
            </select>
            <button type="button" onClick={() => setImportOpen((v) => !v)} className="btn btn-secundario !py-2 !px-3 text-xs font-bold">
              📥 Importar texto
            </button>
            <button type="button" onClick={abrirNuevo} className="btn btn-primario !py-2 !px-4 text-xs font-bold">
              + Agregar ítem
            </button>
          </div>

          {importOpen && (
            <div className="panel p-4 space-y-3 border border-morado/30 text-xs">
              <p className="font-bold text-tinta">Pegar lista de texto (1 título por línea, ignora duplicados)</p>
              <textarea
                className="campo"
                rows={4}
                placeholder={"Monster\n20th Century Boys\nCatan Navegantes"}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <select className="campo !py-1.5 text-xs w-44" value={importCat} onChange={(e) => setImportCat(e.target.value)}>
                    {(status?.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{c.emoji} {c.label}</option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={importIsBook} onChange={(e) => setImportIsBook(e.target.checked)} />
                    <span>Es libro/manga/cómic (link Whakoom)</span>
                  </label>
                </div>
                <button
                  type="button"
                  disabled={importText.trim().length < 2 || importarTexto.isPending}
                  onClick={() => importarTexto.mutate()}
                  className="btn btn-primario !py-1.5 !px-4 text-xs font-bold"
                >
                  Importar líneas
                </button>
              </div>
            </div>
          )}

          {isLoading ? (
            <p className="text-sm text-tinta-suave">Cargando lista…</p>
          ) : (
            <div className="panel overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="bg-papel text-tinta-suave">
                  <tr>
                    <th className="p-3 text-left">Artículo / Título</th>
                    <th className="p-3 text-left">Categoría</th>
                    <th className="p-3 text-left">Whakoom</th>
                    <th className="p-3 text-center">Estado</th>
                    <th className="p-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-humo">
                  {(itemsData?.items ?? []).map((it) => (
                    <tr key={it.id} className="hover:bg-nube/40">
                      <td className="p-3">
                        <p className="font-semibold text-tinta">
                          {it.priority === "alta" ? "⭐ " : ""}{it.title}
                        </p>
                        <p className="text-[11px] text-tinta-suave">
                          {[it.author_or_brand, it.volumes_wanted, it.publisher_preference]
                            .filter(Boolean)
                            .join(" · ") || it.notes || "—"}
                        </p>
                      </td>
                      <td className="p-3">{it.category}</td>
                      <td className="p-3">
                        {it.is_book && it.whakoom_url ? (
                          <a href={it.whakoom_url} target="_blank" rel="noopener noreferrer" className="font-bold text-morado-texto hover:underline">
                            Whakoom ↗
                          </a>
                        ) : (
                          <span className="text-tinta-suave">No-libro</span>
                        )}
                      </td>
                      <td className="p-3 text-center">
                        <select
                          className="rounded-full border border-humo bg-nube px-2 py-0.5 text-[11px] font-bold"
                          value={it.status}
                          onChange={(e) => void cambiarEstado(it.id, e.target.value)}
                        >
                          <option value="buscando">Buscando</option>
                          <option value="en_negociacion">Negociando</option>
                          <option value="conseguido">Conseguido</option>
                          <option value="pausado">Pausado</option>
                        </select>
                      </td>
                      <td className="p-3 text-right whitespace-nowrap space-x-2">
                        <button type="button" onClick={() => abrirEditar(it)} className="font-bold text-morado-texto hover:underline">
                          Editar
                        </button>
                        <button type="button" onClick={() => void eliminarItem(it.id)} className="font-semibold text-alerta hover:underline">
                          Quitar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === "propuestas" && (
        <div className="space-y-3 text-xs">
          {(offersData?.items ?? []).length === 0 ? (
            <p className="panel p-8 text-center text-tinta-suave">Aún no hay propuestas de clientes desde /permuta.</p>
          ) : (
            (offersData?.items ?? []).map((of) => (
              <div key={of.id} className="panel p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-morado-texto">{of.code}</span>{" "}
                    <b className="text-tinta">{of.customer_name}</b> · {of.customer_contact}
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      className="rounded-full border border-humo bg-nube px-2 py-0.5 font-bold"
                      value={of.status}
                      onChange={(e) => void actualizarOferta(of.id, e.target.value, e.target.value === "completada")}
                    >
                      <option value="pendiente">Pendiente</option>
                      <option value="en_revision">En revisión</option>
                      <option value="aceptada">Aceptada</option>
                      <option value="completada">Completada</option>
                      <option value="rechazada">Rechazada</option>
                    </select>
                    <button type="button" onClick={() => void eliminarOferta(of.id)} className="text-alerta font-semibold hover:underline">
                      Borrar
                    </button>
                  </div>
                </div>
                <p><b>Ofrece:</b> {of.offered_summary}</p>
                {of.target_product_title && (
                  <p><b>Quiere llevar:</b> {of.target_product_title} ({clp(of.target_product_price)})</p>
                )}
                {(of.offered_estimated_clp > 0 || of.cash_difference_clp > 0) && (
                  <p className="text-tinta-suave">
                    Est. ofrecido: {clp(of.offered_estimated_clp)} · Diferencia: {clp(of.cash_difference_clp)}
                  </p>
                )}
                {of.notes && <p className="italic text-tinta-suave">{of.notes}</p>}
              </div>
            ))
          )}
        </div>
      )}

      {subTab === "config" && (
        <div className="panel p-6 space-y-4 text-xs">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="etiqueta-campo">Usuario de Whakoom</label>
              <input className="campo" placeholder="tu_usuario" value={wkUser} onChange={(e) => setWkUser(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">URL perfil Whakoom</label>
              <input className="campo" placeholder="https://www.whakoom.com/tu_usuario" value={wkProfile} onChange={(e) => setWkProfile(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">URL lista de deseados Whakoom (opc.)</label>
              <input className="campo" placeholder="https://www.whakoom.com/tu_usuario/wanted" value={wkWishlist} onChange={(e) => setWkWishlist(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Google Doc Permuta de respaldo</label>
              <input className="campo" value={docUrl} onChange={(e) => setDocUrl(e.target.value)} />
            </div>
            <div className="sm:col-span-2">
              <label className="etiqueta-campo">Reglas visibles en /permuta</label>
              <textarea className="campo" rows={3} value={rules} onChange={(e) => setRules(e.target.value)} />
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={acceptOffers} onChange={(e) => setAcceptOffers(e.target.checked)} />
            <span>Aceptar propuestas de permuta / parte de pago en /permuta</span>
          </label>

          {status?.config.last_sync_note && (
            <p className="text-tinta-suave bg-nube/60 rounded-lg p-2.5">
              Última verificación: {status.config.last_sync_note}
            </p>
          )}

          <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-humo">
            <button
              type="button"
              disabled={verificarPerfil.isPending}
              onClick={() => verificarPerfil.mutate()}
              className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold"
            >
              {verificarPerfil.isPending ? "Verificando…" : "🔄 Verificar perfil Whakoom"}
            </button>
            <button
              type="button"
              disabled={guardarConfig.isPending}
              onClick={() => guardarConfig.mutate()}
              className="btn btn-primario !py-2 !px-5 text-xs font-bold"
            >
              Guardar configuración
            </button>
          </div>
        </div>
      )}

      {/* Modal agregar / editar */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="panel w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-humo pb-2">
              <h3 className="font-display text-lg font-bold">
                {editing === "nuevo" ? "Agregar ítem a Permuta" : "Editar ítem y Whakoom"}
              </h3>
              <button type="button" onClick={() => setEditing(null)} className="font-bold text-lg">✕</button>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">Título / Artículo</label>
                <input className="campo" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div>
                <label className="etiqueta-campo">Categoría</label>
                <select
                  className="campo"
                  value={form.category}
                  onChange={(e) => {
                    const cat = e.target.value;
                    const meta = status?.categories.find((c) => c.id === cat);
                    setForm({ ...form, category: cat, is_book: meta ? meta.is_book : form.is_book });
                  }}
                >
                  {(status?.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.emoji} {c.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="etiqueta-campo">Prioridad</label>
                <select className="campo" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as "alta" | "normal" | "baja" })}>
                  <option value="alta">⭐ Alta</option>
                  <option value="normal">Normal</option>
                  <option value="baja">Baja</option>
                </select>
              </div>
              <div>
                <label className="etiqueta-campo">Autor / Marca</label>
                <input className="campo" value={form.author_or_brand} onChange={(e) => setForm({ ...form, author_or_brand: e.target.value })} />
              </div>
              <div>
                <label className="etiqueta-campo">Editorial preferida</label>
                <input className="campo" value={form.publisher_preference} onChange={(e) => setForm({ ...form, publisher_preference: e.target.value })} />
              </div>
              <div>
                <label className="etiqueta-campo">Tomos / versión buscada</label>
                <input className="campo" value={form.volumes_wanted} onChange={(e) => setForm({ ...form, volumes_wanted: e.target.value })} />
              </div>
              <div>
                <label className="etiqueta-campo">Valor toma ref. (CLP, opc.)</label>
                <input className="campo" type="number" min="0" value={form.estimated_trade_value_clp} onChange={(e) => setForm({ ...form, estimated_trade_value_clp: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">URL exacta de Whakoom (si es libro/manga/cómic)</label>
                <input className="campo" placeholder="https://www.whakoom.com/ediciones/..." value={form.whakoom_url} onChange={(e) => setForm({ ...form, whakoom_url: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">Notas</label>
                <input className="campo" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.is_book} onChange={(e) => setForm({ ...form, is_book: e.target.checked })} />
              <span>Es libro / manga / cómic (mostrar enlace Whakoom)</span>
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-humo">
              <button type="button" onClick={() => setEditing(null)} className="btn btn-secundario !py-2 !px-4 text-xs">Cancelar</button>
              <button type="button" disabled={!form.title.trim() || guardarItem.isPending} onClick={() => guardarItem.mutate()} className="btn btn-primario !py-2 !px-5 text-xs font-bold">
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
