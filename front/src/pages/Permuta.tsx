import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { api } from "../api/client";
import { Aviso, Cargando } from "../components/ui";
import { clp } from "../lib/format";

interface PermutaCategory {
  id: string;
  label: string;
  emoji: string;
  is_book: boolean;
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
  status: string;
  notes: string | null;
}

interface StoreProdLite {
  sku: string;
  title: string;
  price: number;
  cover_url: string | null;
}

interface PublicPermutaData {
  config: {
    username: string | null;
    profile_url: string | null;
    wishlist_url: string | null;
    accept_trade_offers: boolean;
    trade_rules_text: string;
  };
  categories: PermutaCategory[];
  items: PermutaItem[];
  store_products: StoreProdLite[];
}

export default function Permuta() {
  const { data, isLoading } = useQuery({
    queryKey: ["permuta-public"],
    queryFn: async () => (await api.get("/permuta/public")).data as PublicPermutaData,
  });

  const [catFilter, setCatFilter] = useState("all");
  const [q, setQ] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Formulario de propuesta
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [targetSku, setTargetSku] = useState("");
  const [prodQ, setProdQ] = useState("");
  const [extraOffer, setExtraOffer] = useState("");
  const [estClp, setEstClp] = useState("");
  const [cashDiff, setCashDiff] = useState("");
  const [notes, setNotes] = useState("");
  const [result, setResult] = useState<{ code: string; summary: string } | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const catMap = useMemo(() => {
    const m = new Map<string, PermutaCategory>();
    for (const c of data?.categories ?? []) m.set(c.id, c);
    return m;
  }, [data?.categories]);

  const filteredItems = useMemo(() => {
    const list = data?.items ?? [];
    const ql = q.trim().toLowerCase();
    return list.filter((it) => {
      if (catFilter !== "all" && it.category !== catFilter) return false;
      if (!ql) return true;
      return (
        it.title.toLowerCase().includes(ql) ||
        (it.author_or_brand ?? "").toLowerCase().includes(ql) ||
        (it.publisher_preference ?? "").toLowerCase().includes(ql) ||
        (it.volumes_wanted ?? "").toLowerCase().includes(ql)
      );
    });
  }, [data?.items, catFilter, q]);

  const selectedItems = useMemo(
    () => (data?.items ?? []).filter((it) => selectedIds.has(it.id)),
    [data?.items, selectedIds],
  );

  const filteredProds = useMemo(() => {
    const list = data?.store_products ?? [];
    const ql = prodQ.trim().toLowerCase();
    if (!ql) return list.slice(0, 60);
    return list.filter((p) => p.title.toLowerCase().includes(ql) || p.sku.toLowerCase().includes(ql)).slice(0, 60);
  }, [data?.store_products, prodQ]);

  const targetProd = (data?.store_products ?? []).find((p) => p.sku === targetSku);

  const toggleItem = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const enviar = useMutation({
    mutationFn: async () => {
      const summaryParts = [
        ...selectedItems.map((it) => `${it.title}${it.volumes_wanted ? ` (${it.volumes_wanted})` : ""}`),
        ...(extraOffer.trim() ? [extraOffer.trim()] : []),
      ];
      const summary = summaryParts.join(" · ");
      if (summary.length < 3) {
        throw new Error("Selecciona al menos un artículo de la lista o describe qué ofreces.");
      }
      const res = await api.post("/permuta/offers", {
        customer_name: name.trim(),
        customer_contact: contact.trim(),
        offered_wishlist_ids: Array.from(selectedIds),
        offered_summary: summary,
        offered_estimated_clp: Math.max(0, Number(estClp) || 0),
        cash_difference_clp: Math.max(0, Number(cashDiff) || 0),
        target_product_sku: targetSku || null,
        notes: notes.trim() || null,
      });
      return { code: (res.data as { code: string }).code, summary };
    },
    onSuccess: (res) => {
      setErrMsg(null);
      setResult(res);
      setSelectedIds(new Set());
      setExtraOffer("");
      setNotes("");
    },
    onError: (e: unknown) => {
      const msg = (e as { response?: { data?: { detail?: string } }; message?: string })?.response?.data?.detail
        ?? (e as { message?: string }).message
        ?? "No se pudo enviar la propuesta.";
      setErrMsg(msg);
    },
  });

  if (isLoading) return <Cargando texto="Cargando lista de permuta" />;

  const waUrl = result
    ? `https://wa.me/?text=${encodeURIComponent(
        `Hola Alpacachino Store! Envié propuesta de permuta ${result.code}:\n` +
          `Ofrezco: ${result.summary}\n` +
          (targetProd ? `Me interesa: ${targetProd.title} (${clp(targetProd.price)})\n` : "") +
          `Contacto: ${name} (${contact})`,
      )}`
    : "";

  return (
    <div className="contenedor py-10 space-y-8">
      {/* Cabecera */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2 max-w-3xl">
          <p className="text-sm font-bold uppercase tracking-wide text-morado-texto">
            🔄 Permuta y parte de pago · Whakoom
          </p>
          <h1 className="font-display text-3xl font-extrabold sm:text-4xl">
            Qué buscamos para permuta
          </h1>
          <p className="text-sm sm:text-base text-tinta-suave leading-relaxed">
            {data?.config.trade_rules_text}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {data?.config.profile_url && (
            <a
              href={data.config.profile_url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secundario !py-2 !px-4 text-xs font-bold"
            >
              📚 Ver Whakoom ↗
            </a>
          )}
          <a href="#proponer-permuta" className="btn btn-primario !py-2 !px-4 text-xs font-bold">
            🤝 Proponer permuta ({selectedIds.size})
          </a>
        </div>
      </div>

      {/* Filtros */}
      <div className="space-y-3">
        <input
          className="campo max-w-md"
          placeholder="Buscar manga, autor, cómic o artículo…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCatFilter("all")}
            className={`rounded-full px-3 py-1.5 text-xs font-bold border transition-colors ${
              catFilter === "all"
                ? "bg-morado text-white border-morado"
                : "bg-superficie text-tinta-suave border-humo hover:border-morado"
            }`}
          >
            Todos ({data?.items.length ?? 0})
          </button>
          {(data?.categories ?? []).map((c) => {
            const count = (data?.items ?? []).filter((i) => i.category === c.id).length;
            if (count === 0) return null;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setCatFilter(c.id)}
                className={`rounded-full px-3 py-1.5 text-xs font-bold border transition-colors ${
                  catFilter === c.id
                    ? "bg-morado text-white border-morado"
                    : "bg-superficie text-tinta-suave border-humo hover:border-morado"
                }`}
              >
                {c.emoji} {c.label} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Grid de artículos buscados */}
      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {filteredItems.map((it) => {
          const cat = catMap.get(it.category);
          const isSel = selectedIds.has(it.id);
          return (
            <article
              key={it.id}
              className={`panel p-4 flex flex-col justify-between gap-3 border-2 transition-all ${
                isSel ? "border-morado bg-morado-tenue/15" : "border-transparent hover:border-humo"
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="rounded-full bg-nube-hondo px-2 py-0.5 text-[10px] font-bold text-tinta-suave">
                    {cat ? `${cat.emoji} ${cat.label}` : it.category}
                  </span>
                  {it.priority === "alta" && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                      ⭐ Prioridad
                    </span>
                  )}
                </div>

                <h3 className="font-display font-bold text-base text-tinta leading-snug">
                  {it.title}
                </h3>

                <div className="text-xs text-tinta-suave space-y-0.5">
                  {it.author_or_brand && <p>Autor / Marca: <b>{it.author_or_brand}</b></p>}
                  {it.volumes_wanted && <p>Busco: <b>{it.volumes_wanted}</b></p>}
                  {it.publisher_preference && <p>Editorial: {it.publisher_preference}</p>}
                  {it.estimated_trade_value_clp && (
                    <p className="text-exito font-semibold">
                      Valor toma ref.: {clp(it.estimated_trade_value_clp)}
                    </p>
                  )}
                  {it.notes && <p className="italic">{it.notes}</p>}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-humo/60">
                {it.is_book && it.whakoom_url ? (
                  <a
                    href={it.whakoom_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-bold text-morado-texto hover:underline"
                  >
                    Whakoom ↗
                  </a>
                ) : (
                  <span className="text-[11px] text-tinta-suave">Artículo no-libro</span>
                )}
                <button
                  type="button"
                  onClick={() => toggleItem(it.id)}
                  className={`btn !py-1.5 !px-3 text-xs font-bold ${
                    isSel ? "btn-primario" : "btn-secundario"
                  }`}
                >
                  {isSel ? "✓ Seleccionado" : "+ Ofrecer"}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Formulario de propuesta */}
      {data?.config.accept_trade_offers && (
        <section id="proponer-permuta" className="panel p-6 space-y-4 border-2 border-morado/30">
          <div className="space-y-1">
            <h2 className="font-display text-2xl font-extrabold text-tinta">
              🤝 Proponer permuta o pagar con artículos de esta lista
            </h2>
            <p className="text-xs text-tinta-suave">
              Puedes usar artículos que tengas de la lista como parte de pago o permuta total por productos de Alpacachino Store.
            </p>
          </div>

          {result && (
            <div className="space-y-2">
              <Aviso tono="ok">
                ¡Propuesta enviada! Tu código es <b>{result.code}</b>. La revisaremos y te contactaremos pronto.
              </Aviso>
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secundario !py-2 !px-4 text-xs font-bold inline-flex"
              >
                💬 Avisar por WhatsApp
              </a>
            </div>
          )}

          {errMsg && <Aviso tono="error">{errMsg}</Aviso>}

          {selectedItems.length > 0 && (
            <div className="rounded-xl bg-morado-tenue/25 border border-morado/25 p-3 text-xs space-y-1">
              <p className="font-bold text-morado-texto">Seleccionados ({selectedItems.length}):</p>
              <div className="flex flex-wrap gap-1.5">
                {selectedItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => toggleItem(it.id)}
                    className="rounded-full bg-superficie border border-morado/30 px-2.5 py-0.5 font-semibold hover:bg-alerta-tenue"
                  >
                    {it.title} ✕
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <div>
              <label className="etiqueta-campo">Tu nombre</label>
              <input className="campo" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre o apodo" />
            </div>
            <div>
              <label className="etiqueta-campo">WhatsApp / Instagram / Correo</label>
              <input className="campo" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="+56 9... o @usuario" />
            </div>

            <div className="sm:col-span-2">
              <label className="etiqueta-campo">¿Qué artículo(s) y estado ofreces? (complementa tu selección)</label>
              <textarea
                className="campo"
                rows={2}
                value={extraOffer}
                onChange={(e) => setExtraOffer(e.target.value)}
                placeholder="Ej: Tengo Gantz 2 y 3 Ivrea en excelente estado, o control PS5 casi nuevo..."
              />
            </div>

            <div className="sm:col-span-2">
              <label className="etiqueta-campo">¿Qué producto de Alpacachino Store quieres llevar? (opcional)</label>
              <input
                className="campo mb-2"
                placeholder="Filtrar catálogo por título o SKU…"
                value={prodQ}
                onChange={(e) => setProdQ(e.target.value)}
              />
              <select className="campo" value={targetSku} onChange={(e) => setTargetSku(e.target.value)}>
                <option value="">Por definir / varios productos</option>
                {filteredProds.map((p) => (
                  <option key={p.sku} value={p.sku}>
                    {p.title} — {clp(p.price)} ({p.sku})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="etiqueta-campo">Valor estimado que ofreces (CLP, opc.)</label>
              <input className="campo" type="number" min="0" value={estClp} onChange={(e) => setEstClp(e.target.value)} placeholder="Ej: 20000" />
            </div>
            <div>
              <label className="etiqueta-campo">Diferencia en efectivo a tu favor / pago (CLP, opc.)</label>
              <input className="campo" type="number" min="0" value={cashDiff} onChange={(e) => setCashDiff(e.target.value)} placeholder="Ej: 5000" />
            </div>

            <div className="sm:col-span-2">
              <label className="etiqueta-campo">Comentarios extra (comuna / entrega)</label>
              <input className="campo" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej: Entrego en Metro Providencia / puedo enviar fotos" />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={!name.trim() || !contact.trim() || enviar.isPending}
              onClick={() => enviar.mutate()}
              className="btn btn-primario !px-6 font-bold disabled:opacity-50"
            >
              {enviar.isPending ? "Enviando…" : "🤝 Enviar propuesta de permuta"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
