import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import Alpaca from "../../components/Alpaca";
import { Aviso, Cargando, ErrorCarga, Paginacion } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError, type CanalEstadoProducto, type Categoria, type Pagina, type ProductoAdmin, type SaleMode, type TomoLote } from "./comun";
import EditorTomosLote, {
  actualizarDescripcionConTomos,
  actualizarTituloConTomosDisponibles,
  combinarEditoriales,
  construirTextoDescripcion,
  detectarTomosDesdeTitulo,
  fusionarTomosDePack,
} from "./EditorTomosLote";

interface Borrador {
  sku: string;
  title: string;
  author: string;
  publisher: string;
  isbn: string;
  description: string;
  price: string;
  category_id: string;
  stock: string;
  cover_url: string;
}

const VACIO: Borrador = {
  sku: "",
  title: "",
  author: "",
  publisher: "",
  isbn: "",
  description: "",
  price: "",
  category_id: "",
  stock: "0",
  cover_url: "",
};

const MAX_MB = 2;

function aBorrador(p: ProductoAdmin): Borrador {
  return {
    sku: p.sku,
    title: p.title,
    author: p.author ?? "",
    publisher: p.publisher ?? "",
    isbn: p.isbn ?? "",
    description: p.description ?? "",
    price: String(Math.round(Number(p.price))),
    category_id: p.category_id ?? "",
    stock: String(p.inventory_quantity),
    cover_url: p.cover_url ?? "",
  };
}

type FiltroFB = "all" | "on_fb" | "not_on_fb" | "on_ig" | "not_on_ig";

function BadgeFacebookProducto({ channels }: { channels?: Record<string, CanalEstadoProducto> }) {
  const mp = channels?.marketplace;
  const fp = channels?.facebook_page;
  const ig = channels?.instagram;
  const tt = channels?.tiktok;
  const yp = channels?.yapo;
  const pg = channels?.pulga;
  const amz = channels?.amazon;

  const directMpUrl = mp?.status === "published" && mp.url ? mp.url : null;
  const fbPublished = mp?.status === "published";
  const fbQueued = mp?.status === "queued" || mp?.status === "edit_queued";

  const fbIcon = (
    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
    </svg>
  );

  const igQueued = ig?.status === "queued" || ig?.status === "edit_queued";
  const igDeleting = ig?.status === "delete_queued";
  const igDeleted = ig?.status === "deleted";
  const fbSold = mp?.status === "sold";
  const fbSoldQueued = mp?.status === "sold_queued";
  const fbSoldFailed = mp?.status === "sold_failed";

  const igBadge = (() => {
    if (ig?.status === "published") {
      return (
        <a
          href={ig.url || "https://www.instagram.com/alpacachino_store/"}
          target="_blank"
          rel="noopener noreferrer"
          title={ig.url ? "Abrir publicación directa en Instagram" : "Abrir perfil @alpacachino_store"}
          className="inline-flex items-center gap-1 rounded-full bg-pink-500/15 text-pink-600 px-2 py-0.5 text-[11px] font-bold hover:bg-pink-500/25 transition-colors"
        >
          IG ↗
          {ig.url && <span className="h-1.5 w-1.5 rounded-full bg-exito" />}
        </a>
      );
    }
    if (igQueued) {
      return (
        <span
          title="En cola para publicarse o editarse en Instagram"
          className="inline-flex items-center gap-1 rounded-full bg-pink-500/10 text-pink-600 px-2 py-0.5 text-[11px] font-bold"
        >
          ⏳ IG
        </span>
      );
    }
    if (igDeleting) {
      return (
        <span
          title="Eliminándose de Instagram"
          className="inline-flex items-center gap-1 rounded-full bg-alerta-tenue text-alerta px-2 py-0.5 text-[11px] font-bold"
        >
          🗑 IG…
        </span>
      );
    }
    if (igDeleted) {
      return (
        <span
          title="Publicación eliminada de Instagram"
          className="inline-flex items-center gap-1 rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[11px] font-semibold"
        >
          🗑 Borrado IG
        </span>
      );
    }
    return (
      <span
        title="Aún no publicado en Instagram"
        className="inline-flex items-center gap-1 rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[11px] font-medium"
      >
        Sin IG
      </span>
    );
  })();

  const fpQueued = fp?.status === "queued" || fp?.status === "edit_queued";
  const fpDeleting = fp?.status === "delete_queued";
  const fpDeleted = fp?.status === "deleted";

  const fpBadge = (() => {
    if (fp?.status === "published") {
      const isDirectFp = Boolean(fp.url && !/profile\.php\?id=\d+\/?$/i.test(fp.url));
      return (
        <a
          href={fp.url || "https://www.facebook.com/profile.php?id=61595944425685"}
          target="_blank"
          rel="noopener noreferrer"
          title={
            isDirectFp
              ? "Abrir publicación directa en Página de Facebook"
              : "Abrir Página de Facebook Alpacachino Store (sin enlace directo al post aún)"
          }
          className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 text-indigo-700 px-2 py-0.5 text-[11px] font-bold hover:bg-indigo-500/25 transition-colors"
        >
          Pág. FB ↗
          {isDirectFp && <span className="h-1.5 w-1.5 rounded-full bg-exito" />}
        </a>
      );
    }
    if (fpQueued) {
      return (
        <span
          title="En cola para publicarse en Página de Facebook"
          className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 text-indigo-700 px-2 py-0.5 text-[11px] font-bold"
        >
          ⏳ Pág. FB
        </span>
      );
    }
    if (fpDeleting) {
      return (
        <span
          title="Eliminándose de Página de Facebook"
          className="inline-flex items-center gap-1 rounded-full bg-alerta-tenue text-alerta px-2 py-0.5 text-[11px] font-bold"
        >
          🗑 Pág. FB…
        </span>
      );
    }
    if (fpDeleted) {
      return (
        <span
          title="Eliminado de Página de Facebook"
          className="inline-flex items-center gap-1 rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[11px] font-semibold"
        >
          🗑 Borrado Pág. FB
        </span>
      );
    }
    return null;
  })();

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {fbSold ? (
        <a
          href={directMpUrl || mp?.url || "https://www.facebook.com/marketplace/profile/1146411844/"}
          target="_blank"
          rel="noopener noreferrer"
          title="Marcado como vendido en Facebook Marketplace"
          className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 px-2 py-0.5 text-[11px] font-bold hover:bg-emerald-500/25 transition-colors"
        >
          🏷️ Vendido FB
        </a>
      ) : fbSoldQueued ? (
        <span
          title="Marcándose como vendido en Facebook Marketplace (bot PC)"
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[11px] font-bold"
        >
          ⏳ Vendiendo FB
        </span>
      ) : fbSoldFailed ? (
        <span
          title={mp?.note || "No se pudo marcar como vendido automáticamente en Marketplace"}
          className="inline-flex items-center gap-1 rounded-full bg-alerta-tenue text-alerta px-2 py-0.5 text-[11px] font-bold"
        >
          ⚠️ Venta FB
        </span>
      ) : fbPublished ? (
        <a
          href={directMpUrl || "https://www.facebook.com/marketplace/profile/1146411844/"}
          target="_blank"
          rel="noopener noreferrer"
          title={
            directMpUrl
              ? `Abrir publicación directa en Facebook Marketplace${mp?.note ? ` (${mp.note})` : ""}`
              : "Abrir perfil en Marketplace (sincronizando enlace directo...)"
          }
          className="inline-flex items-center gap-1 rounded-full bg-[#1877F2]/15 text-[#1877F2] px-2 py-0.5 text-[11px] font-bold hover:bg-[#1877F2]/25 transition-colors"
        >
          {fbIcon} Market ↗
          {directMpUrl && <span className="h-1.5 w-1.5 rounded-full bg-exito" />}
        </a>
      ) : fbQueued ? (
        <span
          title="En cola para publicarse o editarse en Facebook"
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[11px] font-bold"
        >
          ⏳ FB
        </span>
      ) : (
        <span
          title="Solo en tienda web, aún no subido a Facebook"
          className="inline-flex items-center gap-1 rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[11px] font-medium"
        >
          Sin FB
        </span>
      )}

      {fpBadge}
      {igBadge}
      {tt?.status === "published" ? (
        <a
          href={tt.url || "https://www.tiktok.com/@alpacachino_store"}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-full bg-black/10 text-tinta px-2 py-0.5 text-[11px] font-bold hover:bg-black/20 transition-colors"
        >
          TT ↗
        </a>
      ) : tt?.status === "queued" ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-black/5 text-tinta-suave px-2 py-0.5 text-[11px] font-bold">
          ⏳ TT
        </span>
      ) : null}
      {yp?.status === "published" ? (
        <a
          href={yp.url || "https://www.yapo.cl/my-ads"}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-full bg-[#FF6600]/15 text-[#FF6600] px-2 py-0.5 text-[11px] font-bold hover:bg-[#FF6600]/25 transition-colors"
        >
          Yapo ↗
        </a>
      ) : yp?.status === "queued" || yp?.status === "edit_queued" ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-[#FF6600]/10 text-[#FF6600] px-2 py-0.5 text-[11px] font-bold">
          ⏳ Yapo
        </span>
      ) : null}
      {pg?.status === "published" ? (
        <a
          href={pg.url || "https://pulga.cl/"}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-full bg-[#00A884]/15 text-[#00A884] px-2 py-0.5 text-[11px] font-bold hover:bg-[#00A884]/25 transition-colors"
        >
          Pulga ↗
        </a>
      ) : pg?.status === "queued" || pg?.status === "edit_queued" ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-[#00A884]/10 text-[#00A884] px-2 py-0.5 text-[11px] font-bold">
          ⏳ Pulga
        </span>
      ) : null}
      {amz?.status === "published" ? (
        <a
          href={amz.url || "https://sellercentral.amazon.com/"}
          target="_blank"
          rel="noopener noreferrer"
          title="Publicado en Amazon Seller Central"
          className="inline-flex items-center gap-1 rounded-full bg-[#232F3E] text-[#FF9900] px-2 py-0.5 text-[11px] font-bold hover:opacity-90 transition-opacity"
        >
          AMZ ↗
        </a>
      ) : amz?.status === "queued" ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-[#FF9900]/15 text-[#B45309] px-2 py-0.5 text-[11px] font-bold">
          ⏳ AMZ
        </span>
      ) : amz?.status === "sold_manual" || amz?.status === "delete_manual" ? (
        <span
          title={amz.note || "Requiere ajuste manual en Seller Central"}
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[11px] font-bold"
        >
          ⚠️ AMZ
        </span>
      ) : null}
    </span>
  );
}

export default function ProductosTab() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [fbFilter, setFbFilter] = useState<FiltroFB>("all");
  const [pagina, setPagina] = useState(1);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [vendiendoId, setVendiendoId] = useState<string | null>(null);
  const [ventaModal, setVentaModal] = useState<ProductoAdmin | null>(null);
  const [ventaRateBuyer, setVentaRateBuyer] = useState(true);
  const [ventaBuyerName, setVentaBuyerName] = useState("");
  const [sincronizandoVendidos, setSincronizandoVendidos] = useState(false);
  // null = formulario cerrado; "nuevo" = crear; si no, el id del producto en edición.
  const [formulario, setFormulario] = useState<null | "nuevo" | ProductoAdmin>(null);

  const notificar = (tono: "ok" | "error" | "atencion", texto: string) => {
    setAviso({ tono, texto });
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-productos", q, fbFilter, pagina],
    queryFn: async () => {
      const res = await api.get("/products/admin", {
        params: {
          page: pagina,
          size: 20,
          ...(fbFilter !== "all" ? { fb_status: fbFilter } : {}),
          ...(q ? { q } : {}),
        },
      });
      return res.data as Pagina<ProductoAdmin>;
    },
  });

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-productos"] });
    qc.invalidateQueries({ queryKey: ["admin-channels-matrix"] });
    qc.invalidateQueries({ queryKey: ["admin-catalog-sync-summary"] });
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["home-novedades"] });
    qc.invalidateQueries({ queryKey: ["product"] });
    qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
  };

  const cambiarActivo = useMutation({
    mutationFn: (p: ProductoAdmin) =>
      p.is_active
        ? api.delete(`/products/admin/${p.id}`)
        : api.patch(`/products/admin/${p.id}`, { is_active: true }),
    onSuccess: refrescar,
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo cambiar el estado.") }),
  });

  const marcarVendido = useMutation({
    mutationFn: async (args: { p: ProductoAdmin; rate_buyer: boolean; buyer_name: string | null }) => {
      setVendiendoId(args.p.id);
      const res = await api.post(`/products/admin/${args.p.id}/mark-sold`, {
        rate_buyer: args.rate_buyer,
        buyer_name: args.buyer_name,
        rating_stars: 5,
      });
      return res.data as {
        ok: boolean;
        sku: string;
        title: string;
        rate_buyer?: boolean;
        buyer_name?: string | null;
        rating_stars?: number;
        channels?: {
          marketplace?: Array<{ sku: string; status: string }>;
          instagram?: Array<{ sku: string; status: string }>;
          facebook_page?: Array<{ sku: string; status: string }>;
          pc_online?: boolean;
        };
      };
    },
    onSuccess: (res) => {
      setVendiendoId(null);
      setVentaModal(null);
      setVentaBuyerName("");
      setVentaRateBuyer(true);
      refrescar();
      const partes = ["desactivado en la tienda web (stock 0)"];
      if ((res.channels?.marketplace?.length ?? 0) > 0) {
        partes.push(
          res.rate_buyer !== false
            ? `en cola para marcar como VENDIDO y calificar ${res.rating_stars ?? 5}★ al comprador en Facebook Marketplace${res.buyer_name ? ` (${res.buyer_name})` : ""}`
            : "en cola para marcar como VENDIDO en Facebook Marketplace"
        );
      }
      if ((res.channels?.instagram?.length ?? 0) > 0) {
        partes.push("en cola para ELIMINARSE de Instagram");
      }
      if ((res.channels?.facebook_page?.length ?? 0) > 0) {
        partes.push("en cola para ELIMINARSE de Página FB");
      }
      const estadoPc = res.channels?.pc_online ? "" : " (se ejecutará apenas se conecte el puente del PC)";
      notificar(
        res.channels?.pc_online ? "ok" : "atencion",
        `🏷️ «${res.title}» (${res.sku}): ${partes.join(", ")}${estadoPc}.`
      );
    },
    onError: (e) => {
      setVendiendoId(null);
      notificar("error", mensajeError(e, "No se pudo marcar el producto como vendido."));
    },
  });

  const sincronizarVendidosDesdeFB = async () => {
    setSincronizandoVendidos(true);
    try {
      await api.post("/admin/integrations/marketplace-bot/command", { type: "SYNC_SOLD_FROM_FB", payload: {} });
      notificar(
        "ok",
        "Escaneo de productos vendidos en Facebook Marketplace iniciado en el PC. Los que estén vendidos se desactivarán en la web y se eliminarán de Instagram y Página FB."
      );
      setTimeout(() => refrescar(), 8000);
    } catch (err) {
      notificar("error", mensajeError(err, "No se pudo iniciar la sincronización de vendidos desde Facebook."));
    } finally {
      setSincronizandoVendidos(false);
    }
  };

  const totalPaginas = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;
  const summary = data?.summary;
  const [sincronizandoMetricas, setSincronizandoMetricas] = useState(false);

  const pedirCosechaMetricas = async () => {
    setSincronizandoMetricas(true);
    try {
      await api.post("/admin/integrations/marketplace-bot/command", { type: "HARVEST_INSIGHTS", payload: {} });
      setAviso({
        tono: "ok",
        texto: "Sincronización de enlaces directos y métricas de Facebook (clics, guardados y compartidos) enviada al PC de casa.",
      });
      setTimeout(() => refrescar(), 4000);
    } catch (err) {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo solicitar la sincronización al bot.") });
    } finally {
      setSincronizandoMetricas(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Resumen superior Tienda vs Facebook / Instagram (clicable para filtrar) */}
      {summary && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              {
                key: "all" as FiltroFB,
                label: "🛍️ En Tienda (Activos)",
                val: summary.total_active,
                sub: "Ver todo el inventario",
                cls: "text-tinta",
              },
              {
                key: "on_fb" as FiltroFB,
                label: "📘 Subidos a Facebook",
                val: summary.on_facebook,
                sub: summary.queued_facebook > 0 ? `+ ${summary.queued_facebook} en cola` : "Activos en FB",
                cls: "text-[#1877F2]",
              },
              {
                key: "not_on_fb" as FiltroFB,
                label: "⏳ Faltan en Facebook",
                val: summary.not_on_facebook,
                sub: "Solo están en la tienda web",
                cls: "text-amber-600",
              },
              {
                key: "on_ig" as FiltroFB,
                label: "📸 En Instagram",
                val: summary.on_instagram,
                sub: "Publicaciones vinculadas",
                cls: "text-pink-600",
              },
              {
                key: "not_on_ig" as FiltroFB,
                label: "📸 Faltan en Instagram",
                val: Math.max(0, summary.total_active - summary.on_instagram),
                sub: "Pendientes de subir a IG",
                cls: "text-tinta-suave",
              },
            ].map((card) => {
              const activo = fbFilter === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => {
                    setFbFilter(card.key);
                    setPagina(1);
                  }}
                  className={`panel p-3.5 text-left transition-all border-2 ${
                    activo ? "border-morado bg-morado-tenue/25" : "border-transparent hover:border-humo"
                  }`}
                >
                  <p className="text-xs font-semibold text-tinta-suave">{card.label}</p>
                  <p className={`font-display text-2xl font-extrabold mt-0.5 ${card.cls}`}>{card.val}</p>
                  <p className="text-[11px] text-tinta-suave mt-0.5">{card.sub}</p>
                </button>
              );
            })}
          </div>

          {/* Monto total publicado por canal (mostrados por separado, sin sumar entre sí) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="panel p-3.5 border border-morado/25 bg-morado-tenue/15">
              <p className="text-xs font-semibold text-tinta-suave">🛍️ Monto publicado · Página Web</p>
              <p className="font-display text-2xl font-extrabold text-morado-texto mt-0.5">
                {clp(summary.store_total_amount ?? 0)}
              </p>
              <p className="text-[11px] text-tinta-suave mt-0.5">
                {summary.total_active} productos activos
              </p>
            </div>
            <div className="panel p-3.5 border border-[#1877F2]/25 bg-[#1877F2]/5">
              <p className="text-xs font-semibold text-tinta-suave">📘 Monto publicado · FB Marketplace</p>
              <p className="font-display text-2xl font-extrabold text-[#1877F2] mt-0.5">
                {clp(summary.marketplace_total_amount ?? 0)}
              </p>
              <p className="text-[11px] text-tinta-suave mt-0.5">
                {summary.on_facebook} publicados en Marketplace
              </p>
            </div>
            <div className="panel p-3.5 border border-pink-500/25 bg-pink-500/5">
              <p className="text-xs font-semibold text-tinta-suave">📸 Monto publicado · Instagram</p>
              <p className="font-display text-2xl font-extrabold text-pink-600 mt-0.5">
                {clp(summary.instagram_total_amount ?? 0)}
              </p>
              <p className="text-[11px] text-tinta-suave mt-0.5">
                {summary.on_instagram} publicados en Instagram
              </p>
            </div>
          </div>

          {/* Barra de rendimiento acumulado en Facebook Marketplace */}
          <div className="panel p-3.5 flex flex-wrap items-center justify-between gap-3 border border-[#1877F2]/25 bg-[#1877F2]/5">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <span className="font-bold text-tinta">📊 Rendimiento General en Facebook Marketplace:</span>
              <span className="font-semibold text-[#1877F2]">
                🖱️ {(summary.total_fb_clicks ?? 0).toLocaleString("es-CL")} clics totales
              </span>
              <span className="font-semibold text-tinta">
                🔖 {(summary.total_fb_saves ?? 0).toLocaleString("es-CL")} guardados
              </span>
              <span className="font-semibold text-tinta">
                ↗️ {(summary.total_fb_shares ?? 0).toLocaleString("es-CL")} compartidos
              </span>
              <span className="text-tinta-suave">
                🔗 {summary.fb_urls_linked ?? 0} / {summary.on_facebook} enlaces directos
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                disabled={sincronizandoMetricas}
                onClick={() => void pedirCosechaMetricas()}
              >
                {sincronizandoMetricas ? "Solicitando…" : "🔄 Sincronizar enlaces y métricas FB"}
              </button>
              <button
                type="button"
                className="btn !border !border-emerald-600/35 !bg-emerald-500/10 !py-1.5 !px-3 text-xs font-semibold !text-emerald-800 hover:!bg-emerald-500/20"
                disabled={sincronizandoVendidos}
                onClick={() => void sincronizarVendidosDesdeFB()}
              >
                {sincronizandoVendidos ? "Enviando…" : "🔄 Sincronizar vendidos desde FB"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-56 flex-1">
          <label className="etiqueta-campo" htmlFor="prod-q">Buscar por título o SKU</label>
          <input
            id="prod-q"
            className="campo"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPagina(1);
            }}
          />
        </div>
        <button className="btn btn-primario" onClick={() => setFormulario("nuevo")}>
          Nuevo producto
        </button>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      {formulario && (
        <FormularioProducto
          key={formulario === "nuevo" ? "nuevo" : formulario.id}
          producto={formulario === "nuevo" ? null : formulario}
          onCerrar={() => setFormulario(null)}
          onGuardado={(texto, conAdvertencia) => {
            setAviso({ tono: conAdvertencia ? "atencion" : "ok", texto });
            setFormulario(null);
            refrescar();
          }}
        />
      )}

      {isLoading && <Cargando texto="Cargando productos" />}
      {error && <ErrorCarga />}

      {data && data.items.length === 0 && (
        <p className="panel px-6 py-10 text-center text-tinta-suave">No hay productos con ese filtro.</p>
      )}

      {data && data.items.length > 0 && (
        <div className="panel overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-papel text-tinta-suave">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Producto</th>
                <th className="px-4 py-3 text-left font-medium">Categoría</th>
                <th className="px-4 py-3 text-right font-medium">Precio</th>
                <th className="px-4 py-3 text-right font-medium">Disponible</th>
                <th className="px-4 py-3 text-left font-medium">Estado</th>
                <th className="px-4 py-3 text-left font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-humo">
              {data.items.map((p) => (
                <tr key={p.id} className={p.is_active ? "" : "opacity-60"}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Miniatura url={p.cover_url} />
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{p.title}</p>
                          <BadgeFacebookProducto channels={p.channels} />
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-tinta-suave">
                          <span>{p.sku}</span>
                          {(p.extra_images?.length ?? 0) > 0 && (
                            <span className="rounded bg-nube-hondo px-1.5 py-0.5 text-[11px] font-semibold text-tinta">
                              🖼️ {1 + (p.extra_images?.length ?? 0)} fotos
                            </span>
                          )}
                          {(p.lot_items?.length ?? 0) > 0 && (
                            <span className="rounded bg-morado-tenue px-1.5 py-0.5 text-[11px] font-semibold text-morado-texto">
                              📚 {(p.lot_items ?? []).filter((t) => !t.is_sold).length}/{(p.lot_items ?? []).length} tomos disp.
                            </span>
                          )}
                          {p.sale_mode === "single_volume" ? (
                            <span
                              title="Tomo único — Historia completa (venta individual)"
                              className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[11px] font-bold text-indigo-700"
                            >
                              📘 Tomo único
                            </span>
                          ) : p.sale_mode === "lot_only" || p.sell_separately === false ? (
                            <span
                              title="Solo se vende el lote completo (no se venden tomos por separado)"
                              className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-700"
                            >
                              📦 Solo lote
                            </span>
                          ) : (p.lot_items?.length ?? 0) > 1 ? (
                            <span
                              title="Los tomos se pueden vender juntos o por separado"
                              className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700"
                            >
                              🧩 Separables
                            </span>
                          ) : null}
                          {p.channels?.marketplace?.status === "published" && (
                            <span
                              title="Clics / Guardados / Compartidos en Facebook Marketplace"
                              className="inline-flex items-center gap-1.5 rounded bg-[#1877F2]/10 px-1.5 py-0.5 text-[11px] font-medium text-[#1877F2]"
                            >
                              🖱️ {p.channels.marketplace.clicks ?? 0} · 🔖 {p.channels.marketplace.saves ?? 0} · ↗️{" "}
                              {p.channels.marketplace.shares ?? 0}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-tinta-suave">{p.category?.name ?? "—"}</td>
                  <td className="px-4 py-3 text-right font-medium">{clp(Number(p.price))}</td>
                  <td className={`px-4 py-3 text-right font-semibold ${p.available_stock <= 0 ? "text-alerta" : ""}`}>
                    {p.available_stock}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`insignia ${p.is_active ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
                      {p.is_active ? "Activo" : "Inactivo"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-2">
                      <button className="btn btn-secundario !px-3 !py-1.5" onClick={() => setFormulario(p)}>
                        Editar
                      </button>
                      {p.is_active && (
                        <button
                          className="btn !border !border-emerald-600/30 !bg-emerald-500/10 !px-3 !py-1.5 !text-emerald-700 hover:!bg-emerald-500/20"
                          disabled={marcarVendido.isPending}
                          onClick={() => {
                            setVentaRateBuyer(true);
                            setVentaBuyerName("");
                            setVentaModal(p);
                          }}
                        >
                          {vendiendoId === p.id ? "⏳ Vendiendo…" : "🏷️ Vendido"}
                        </button>
                      )}
                      <button
                        className="btn btn-secundario !px-3 !py-1.5"
                        disabled={cambiarActivo.isPending}
                        onClick={() => cambiarActivo.mutate(p)}
                      >
                        {p.is_active ? "Desactivar" : "Activar"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Paginacion pagina={pagina} totalPaginas={totalPaginas} onCambio={setPagina} />

      {ventaModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => !marcarVendido.isPending && setVentaModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-humo bg-superficie p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-display text-lg font-extrabold text-tinta">
                🏷️ Confirmar producto vendido
              </h3>
              <p className="mt-1 text-sm text-tinta-suave">
                <span className="font-semibold text-tinta">{ventaModal.title}</span> ({ventaModal.sku})
              </p>
            </div>

            <ul className="space-y-1 rounded-xl border border-humo bg-nube/60 p-3 text-xs text-tinta-suave">
              <li>• <strong className="text-tinta">Tienda web:</strong> se desactiva y stock queda en 0.</li>
              <li>• <strong className="text-tinta">Facebook Marketplace:</strong> se marca como vendido.</li>
              <li>• <strong className="text-tinta">Instagram y Página FB:</strong> se elimina la publicación.</li>
              <li>• <strong className="text-tinta">Google Drive:</strong> se mueve a la carpeta Vendidos.</li>
            </ul>

            <label className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={ventaRateBuyer}
                onChange={(e) => setVentaRateBuyer(e.target.checked)}
              />
              <span>
                <strong className="text-tinta block">
                  ⭐ Calificar automáticamente con 5 estrellas al comprador en Facebook Marketplace
                </strong>
                <span className="text-tinta-suave">
                  El bot elegirá «Sí, en Facebook», seleccionará al comprador, marcará 5★ + destacados positivos y enviará la calificación. Si no hay comprador en Messenger, omite este paso sin bloquear la venta.
                </span>
              </span>
            </label>

            {ventaRateBuyer && (
              <div>
                <label htmlFor="venta-buyer-name" className="block text-xs font-bold text-tinta-suave mb-1">
                  Nombre del comprador en Facebook (opcional)
                </label>
                <input
                  id="venta-buyer-name"
                  type="text"
                  maxLength={120}
                  value={ventaBuyerName}
                  onChange={(e) => setVentaBuyerName(e.target.value)}
                  placeholder="Ej: Juan Pérez"
                  className="campo w-full !py-2 !text-sm"
                />
                <p className="mt-1 text-[11px] text-tinta-suave">
                  Si lo dejas vacío, el bot calificará automáticamente al último comprador que escribió por este anuncio en Messenger.
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={marcarVendido.isPending}
                onClick={() => setVentaModal(null)}
                className="btn btn-secundario !px-4 !py-2 text-xs"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={marcarVendido.isPending}
                onClick={() =>
                  marcarVendido.mutate({
                    p: ventaModal,
                    rate_buyer: ventaRateBuyer,
                    buyer_name: ventaBuyerName.trim() || null,
                  })
                }
                className="btn !border !border-emerald-600 !bg-emerald-600 !px-4 !py-2 text-xs font-bold text-white hover:!bg-emerald-700 disabled:opacity-60"
              >
                {marcarVendido.isPending ? "⏳ Procesando…" : "🏷️ Confirmar vendido"}
              </button>
            </div>
          </div>
        </div>
      )}

      {aviso && (
        <div className="fixed bottom-4 right-4 z-50 max-w-md shadow-xl">
          <div className="relative">
            <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => setAviso(null)}
              className="absolute right-2 top-2 rounded px-1.5 py-0.5 text-xs font-bold opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Miniatura({ url }: { url: string | null }) {
  return url ? (
    <img src={url} alt="" className="h-14 w-10 rounded-md border border-humo object-cover" />
  ) : (
    <div className="flex h-14 w-10 items-center justify-center rounded-md bg-papel-hondo">
      <Alpaca className="h-6 w-6 text-humo" />
    </div>
  );
}

/* ── Formulario de alta y edición ─────────────────────────── */

function FormularioProducto({
  producto,
  onCerrar,
  onGuardado,
}: {
  producto: ProductoAdmin | null;
  onCerrar: () => void;
  onGuardado: (texto: string, conAdvertencia?: boolean) => void;
}) {
  const editando = producto !== null;
  const [b, setB] = useState<Borrador>(producto ? aBorrador(producto) : VACIO);
  const [extraImages, setExtraImages] = useState<string[]>(producto?.extra_images ?? []);
  const [lotItems, setLotItems] = useState<TomoLote[]>(producto?.lot_items ?? []);
  const [saleMode, setSaleMode] = useState<SaleMode>(
    producto?.sale_mode ?? (producto?.sell_separately === false ? "lot_only" : "separable")
  );
  const sellSeparately = saleMode !== "lot_only";
  const [absorbedProducts, setAbsorbedProducts] = useState<
    Array<{
      id: string;
      sku: string;
      title: string;
      price: number;
      publisher: string | null;
      cover_url: string | null;
      added_urls: string[];
      lot_count: number;
      photo_index: number;
      lot_items: TomoLote[];
    }>
  >([]);
  const [retireAbsorbedOnSave, setRetireAbsorbedOnSave] = useState(true);
  const [syncFacebook, setSyncFacebook] = useState(true);
  const [syncInstagram, setSyncInstagram] = useState(true);
  const [syncYapo, setSyncYapo] = useState(true);
  const [syncPulga, setSyncPulga] = useState(true);
  const [syncAmazon, setSyncAmazon] = useState(true);
  const [publishFacebook, setPublishFacebook] = useState(false);
  const [publishInstagram, setPublishInstagram] = useState(false);
  const [publishYapo, setPublishYapo] = useState(false);
  const [publishPulga, setPublishPulga] = useState(false);
  const [seriesInfo, setSeriesInfo] = useState({
    synopsis: producto?.series_info?.synopsis ?? "",
    genres: producto?.series_info?.genres ?? "",
    total_volumes: producto?.series_info?.total_volumes ? String(producto.series_info.total_volumes) : "",
    series_status: producto?.series_info?.series_status ?? "",
    edition_region: producto?.series_info?.edition_region ?? "",
    whakoom_url: producto?.series_info?.whakoom_url ?? "",
    listadomanga_url: producto?.series_info?.listadomanga_url ?? "",
    comics_db_url: producto?.series_info?.comics_db_url ?? "",
    anilist_url: producto?.series_info?.anilist_url ?? "",
    custom_info_url: producto?.series_info?.custom_info_url ?? "",
    include_ref_price_in_desc: producto?.series_info?.include_ref_price_in_desc ?? true,
    include_series_info_in_desc: producto?.series_info?.include_series_info_in_desc ?? true,
  });
  const [buscandoInfo, setBuscandoInfo] = useState(false);
  const [buscandoInfoGemini, setBuscandoInfoGemini] = useState(false);
  const [generandoDescGemini, setGenerandoDescGemini] = useState(false);
  const [avisoGeminiForm, setAvisoGeminiForm] = useState<string | null>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [subiendoExtra, setSubiendoExtra] = useState(false);
  const [buscadorPacks, setBuscadorPacks] = useState(false);
  const [qPack, setQPack] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const inputArchivo = useRef<HTMLInputElement>(null);
  const inputExtra = useRef<HTMLInputElement>(null);
  const vistaPrevia = useMemo(() => (archivo ? URL.createObjectURL(archivo) : null), [archivo]);

  const { data: categorias } = useQuery({
    queryKey: ["admin-categorias-activas"],
    queryFn: async () => {
      const res = await api.get("/products/categories");
      return res.data as Categoria[];
    },
  });

  const { data: productosPack, isLoading: cargandoPack } = useQuery({
    queryKey: ["admin-pack-picker", qPack],
    queryFn: async () => {
      const res = await api.get("/products/admin", {
        params: { page: 1, size: 12, include_inactive: false, ...(qPack.trim() ? { q: qPack.trim() } : {}) },
      });
      return res.data as Pagina<ProductoAdmin>;
    },
    enabled: buscadorPacks,
  });

  const subirFotosExtra = async (filesList: FileList | null) => {
    if (!filesList || filesList.length === 0) return;
    setError(null);
    const arr = Array.from(filesList).slice(0, 10);
    for (const f of arr) {
      if (f.size > MAX_MB * 1024 * 1024) {
        setError(`La imagen «${f.name}» pesa más de ${MAX_MB} MB.`);
        if (inputExtra.current) inputExtra.current.value = "";
        return;
      }
    }
    setSubiendoExtra(true);
    try {
      const fd = new FormData();
      arr.forEach((f) => fd.append("files", f));
      const res = await api.post("/products/admin/upload-images", fd);
      const urls = (res.data as { urls: string[] }).urls ?? [];
      if (urls.length > 0) {
        if (!b.cover_url.trim() && !archivo) {
          setB((prev) => ({ ...prev, cover_url: urls[0] }));
          setExtraImages((prev) => [...prev, ...urls.slice(1)].slice(0, 9));
        } else {
          setExtraImages((prev) => {
            const seen = new Set([b.cover_url.trim(), ...prev].filter(Boolean));
            const merged = [...prev];
            for (const u of urls) {
              if (!seen.has(u) && merged.length < 9) {
                seen.add(u);
                merged.push(u);
              }
            }
            return merged;
          });
        }
      }
    } catch (err) {
      setError(mensajeError(err, "No se pudieron subir las fotos adicionales."));
    } finally {
      setSubiendoExtra(false);
      if (inputExtra.current) inputExtra.current.value = "";
    }
  };

  const agregarFotoDeProducto = (cand: ProductoAdmin) => {
    const coverCand = cand.cover_url?.trim() || "";
    const candExtras = (cand.extra_images ?? []).filter((u) => Boolean(u && u.trim()));
    if (!coverCand && candExtras.length === 0) return;

    const alreadyAbsorbed = absorbedProducts.some((x) => x.id === cand.id);
    const hasMainCover = Boolean(b.cover_url.trim() || archivo);
    let assignedPhotoIdx = 0;
    const addedUrls: string[] = [];

    if (!hasMainCover && coverCand) {
      setB((prev) => ({ ...prev, cover_url: coverCand }));
      assignedPhotoIdx = 0;
      const seen = new Set<string>([coverCand, ...extraImages]);
      const toAdd = candExtras.filter((u) => !seen.has(u)).slice(0, 9 - extraImages.length);
      if (toAdd.length > 0) {
        addedUrls.push(...toAdd);
        setExtraImages((prev) => [...prev, ...toAdd].slice(0, 9));
      }
    } else {
      const seen = new Set<string>([b.cover_url.trim(), ...extraImages].filter(Boolean));
      const candidates = [coverCand, ...candExtras].filter(Boolean);
      const uniqueNew = candidates.filter((u) => !seen.has(u));
      if (uniqueNew.length > 0 && extraImages.length >= 9) {
        setError("Máximo 10 fotos en total por producto (portada + 9 adicionales).");
        return;
      }
      if (uniqueNew.length > 0) {
        assignedPhotoIdx = 1 + extraImages.length;
        const room = 9 - extraImages.length;
        const slice = uniqueNew.slice(0, room);
        addedUrls.push(...slice);
        setExtraImages((prev) => [...prev, ...slice].slice(0, 9));
      } else {
        const existingIdx = extraImages.indexOf(coverCand);
        assignedPhotoIdx = existingIdx >= 0 ? existingIdx + 1 : 0;
      }
    }

    // Detectar y fusionar automáticamente los tomos de ambos productos (foto principal + foto sumada)
    const curPrice = Number(b.price) || 0;
    const candPrice = Math.round(Number(cand.price) || 0);
    const baseTomos: TomoLote[] =
      lotItems.length > 0
        ? lotItems.map((it) => ({ ...it, photo_index: it.photo_index ?? 0 }))
        : detectarTomosDesdeTitulo(b.title, curPrice, b.publisher, 0);

    const candSourceTomos: TomoLote[] =
      cand.lot_items && cand.lot_items.length > 0
        ? cand.lot_items.map((it, idx) => ({
            ...it,
            id: undefined,
            mark_x: null,
            mark_y: null,
            photo_index: assignedPhotoIdx,
            position: idx,
          }))
        : detectarTomosDesdeTitulo(cand.title, candPrice, cand.publisher ?? b.publisher, assignedPhotoIdx);

    const mergedTomos = fusionarTomosDePack(baseTomos, candSourceTomos);
    setLotItems(mergedTomos);

    if (!alreadyAbsorbed) {
      setAbsorbedProducts((prev) => [
        ...prev,
        {
          id: cand.id,
          sku: cand.sku,
          title: cand.title,
          price: candPrice,
          publisher: cand.publisher ?? null,
          cover_url: coverCand || null,
          added_urls: addedUrls,
          lot_count: candSourceTomos.length,
          photo_index: assignedPhotoIdx,
          lot_items: candSourceTomos,
        },
      ]);

      const newPrice = curPrice + candPrice;
      const newTitle = actualizarTituloConTomosDisponibles(b.title, mergedTomos);
      const newPub = combinarEditoriales(mergedTomos) || b.publisher;
      let newDesc = actualizarDescripcionConTomos(b.description, b.title, newTitle, mergedTomos, newPrice);
      if (!newDesc.includes("Detalle por tomo:")) {
        const blk = construirTextoDescripcion(mergedTomos, newPrice);
        newDesc = [newDesc.trim(), blk].filter(Boolean).join("\n\n");
      }
      setB((prev) => ({
        ...prev,
        title: newTitle,
        price: String(Math.round(newPrice)),
        publisher: newPub,
        description: newDesc,
      }));
    }
  };

  const quitarProductoAbsorbido = (candId: string) => {
    const target = absorbedProducts.find((x) => x.id === candId);
    if (!target) return;
    const urlsToRemove = new Set(target.added_urls);
    const removedIndices = new Set<number>();
    extraImages.forEach((u, i) => {
      if (urlsToRemove.has(u)) removedIndices.add(i + 1);
    });
    if (urlsToRemove.size > 0) {
      setExtraImages((prev) => prev.filter((u) => !urlsToRemove.has(u)));
    }
    setLotItems((prev) =>
      prev
        .filter((it) => !removedIndices.has(it.photo_index ?? 0))
        .map((it) => {
          const pIdx = it.photo_index ?? 0;
          const shift = Array.from(removedIndices).filter((ri) => ri < pIdx).length;
          return { ...it, photo_index: Math.max(0, pIdx - shift) };
        })
    );
    setAbsorbedProducts((prev) =>
      prev
        .filter((x) => x.id !== candId)
        .map((x) => {
          const shift = Array.from(removedIndices).filter((ri) => ri < x.photo_index).length;
          return { ...x, photo_index: Math.max(0, x.photo_index - shift) };
        })
    );
  };

  const detectarTodosLosTomos = () => {
    const base = detectarTomosDesdeTitulo(b.title, Number(b.price) || 0, b.publisher, 0);
    let merged = base;
    for (const ab of absorbedProducts) {
      const fromAb =
        ab.lot_items.length > 0
          ? ab.lot_items.map((it) => ({ ...it, photo_index: ab.photo_index }))
          : detectarTomosDesdeTitulo(ab.title, ab.price, ab.publisher ?? b.publisher, ab.photo_index);
      merged = fusionarTomosDePack(merged, fromAb);
    }
    setLotItems(merged);
    const combPub = combinarEditoriales(merged);
    if (combPub) setB((prev) => ({ ...prev, publisher: combPub }));
  };

  const hacerPrincipal = (idx: number) => {
    const chosen = extraImages[idx];
    if (!chosen) return;
    const slotSwapped = idx + 1;
    const prevCover = b.cover_url.trim();
    setB((prev) => ({ ...prev, cover_url: chosen }));
    setExtraImages((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (prevCover && prevCover !== chosen && !next.includes(prevCover)) {
        return [prevCover, ...next].slice(0, 9);
      }
      return next;
    });
    // Mantener photo_index sincronizado al cambiar foto principal
    setLotItems((prev) =>
      prev.map((it) => {
        const p = it.photo_index ?? 0;
        if (p === 0) return { ...it, photo_index: 1 };
        if (p === slotSwapped) return { ...it, photo_index: 0 };
        if (p < slotSwapped) return { ...it, photo_index: p + 1 };
        return it;
      })
    );
    setAbsorbedProducts((prev) =>
      prev.map((ab) => {
        const p = ab.photo_index;
        if (p === 0) return { ...ab, photo_index: 1 };
        if (p === slotSwapped) return { ...ab, photo_index: 0 };
        if (p < slotSwapped) return { ...ab, photo_index: p + 1 };
        return ab;
      })
    );
  };

  const campo = (k: keyof Borrador) => ({
    value: b[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setB((prev) => ({ ...prev, [k]: e.target.value })),
  });

  const elegirArchivo = (f: File | null) => {
    setError(null);
    if (f && f.size > MAX_MB * 1024 * 1024) {
      setError(`La imagen pesa más de ${MAX_MB} MB.`);
      if (inputArchivo.current) inputArchivo.current.value = "";
      return;
    }
    setArchivo(f);
  };

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const precio = Number(b.price);
    if (!b.title.trim()) return setError("Falta el título.");
    if (!editando && !b.sku.trim()) return setError("Falta el SKU.");
    if (!Number.isFinite(precio) || precio < 0 || b.price === "") return setError("El precio no es válido.");

    const comunes = {
      title: b.title.trim(),
      author: b.author.trim() || null,
      publisher: b.publisher.trim() || null,
      isbn: b.isbn.trim() || null,
      description: b.description.trim() || null,
      price: precio,
      category_id: b.category_id || null,
      cover_url: b.cover_url.trim() || null,
      sell_separately: sellSeparately,
      sale_mode: saleMode,
    };

    const seriesInfoPayload = {
      synopsis: seriesInfo.synopsis.trim() || null,
      genres: seriesInfo.genres.trim() || null,
      total_volumes: seriesInfo.total_volumes ? Math.max(1, Number(seriesInfo.total_volumes) || 1) : null,
      series_status: seriesInfo.series_status.trim() || null,
      edition_region: seriesInfo.edition_region.trim() || null,
      whakoom_url: seriesInfo.whakoom_url.trim() || null,
      listadomanga_url: seriesInfo.listadomanga_url.trim() || null,
      comics_db_url: seriesInfo.comics_db_url.trim() || null,
      anilist_url: seriesInfo.anilist_url.trim() || null,
      custom_info_url: seriesInfo.custom_info_url.trim() || null,
      source: "manual",
      include_ref_price_in_desc: seriesInfo.include_ref_price_in_desc,
      include_series_info_in_desc: seriesInfo.include_series_info_in_desc,
    };

    setGuardando(true);
    let id = producto?.id ?? "";
    const absorbIds = retireAbsorbedOnSave ? absorbedProducts.map((x) => x.id) : [];
    try {
      if (editando) {
        await api.patch(`/products/admin/${id}`, {
          ...comunes,
          extra_images: extraImages,
          lot_items: lotItems,
          series_info: seriesInfoPayload,
          render_sold_marks: true,
          sync_facebook: syncFacebook,
          sync_instagram: syncInstagram,
          sync_yapo: syncYapo,
          sync_pulga: syncPulga,
          sync_amazon: syncAmazon,
          absorb_product_ids: absorbIds,
        });
      } else {
        const res = await api.post("/products/admin", {
          ...comunes,
          sku: b.sku.trim(),
          stock: Math.max(0, Math.floor(Number(b.stock) || 0)),
          extra_images: extraImages,
          lot_items: lotItems,
          series_info: seriesInfoPayload,
          publish_facebook: publishFacebook,
          publish_instagram: publishInstagram,
          publish_yapo: publishYapo,
          publish_pulga: publishPulga,
          absorb_product_ids: absorbIds,
        });
        id = res.data.id;
      }
    } catch (err) {
      setGuardando(false);
      return setError(mensajeError(err, "No se pudo guardar el producto."));
    }

    // La portada va aparte: el producto ya existe aunque la subida falle.
    if (archivo) {
      try {
        const datos = new FormData();
        datos.append("file", archivo);
        await api.post(`/products/admin/${id}/cover`, datos);
      } catch (err) {
        setGuardando(false);
        return onGuardado(
          `Producto guardado, pero la portada no se subió: ${mensajeError(err, "error desconocido")}`,
          true,
        );
      }
    }

    setGuardando(false);
    const retiredNote =
      absorbIds.length > 0
        ? ` Se retiró/marcó como vendido en todos los canales ${absorbIds.length} producto(s) fusionado(s) en el pack.`
        : "";
    onGuardado(
      (editando
        ? syncFacebook
          ? "Producto actualizado en la tienda y sincronizado con Facebook (Marketplace / Página FB)."
          : "Producto actualizado solo en la tienda web."
        : `Producto «${b.title.trim()}» creado.`) + retiredNote
    );
  };

  return (
    <form onSubmit={guardar} className="panel space-y-5 p-6">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-extrabold">
          {editando ? `Editar «${producto?.title}»` : "Nuevo producto"}
        </h2>
        <button type="button" className="btn btn-fantasma" onClick={onCerrar}>
          Cerrar
        </button>
      </div>

      {error && <Aviso tono="error">{error}</Aviso>}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="etiqueta-campo" htmlFor="p-sku">SKU</label>
          <input id="p-sku" className="campo" maxLength={40} disabled={editando} {...campo("sku")} />
          {editando && <p className="mt-1 text-xs text-tinta-suave">El SKU no se puede cambiar.</p>}
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-titulo">Título</label>
          <input id="p-titulo" className="campo" maxLength={200} {...campo("title")} />
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-autor">Autor</label>
          <input id="p-autor" className="campo" maxLength={120} {...campo("author")} />
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-editorial">Editorial</label>
          <input id="p-editorial" className="campo" maxLength={120} {...campo("publisher")} />
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-isbn">ISBN</label>
          <input id="p-isbn" className="campo" maxLength={20} {...campo("isbn")} />
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-cat">Categoría</label>
          <select id="p-cat" className="campo" {...campo("category_id")}>
            <option value="">Sin categoría</option>
            {categorias?.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-precio">Valor del lote / precio total (CLP)</label>
          <input id="p-precio" className="campo" type="number" min={0} step={1} {...campo("price")} />
        </div>
        <div>
          <label className="etiqueta-campo" htmlFor="p-stock">Stock inicial</label>
          <input id="p-stock" className="campo" type="number" min={0} disabled={editando} {...campo("stock")} />
          {editando && (
            <p className="mt-1 text-xs text-tinta-suave">
              El stock se ajusta en la pestaña Inventario (queda registro de cada cambio).
            </p>
          )}
        </div>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
          <label className="etiqueta-campo !mb-0" htmlFor="p-desc">Descripción</label>
          <button
            type="button"
            disabled={generandoDescGemini || !b.title.trim()}
            onClick={async () => {
              setGenerandoDescGemini(true);
              setError(null);
              setAvisoGeminiForm(null);
              try {
                const res = await api.post("/admin/integrations/gemini/generate-description", {
                  title: b.title.trim(),
                  sku: b.sku.trim() || producto?.sku || null,
                  author: b.author.trim() || null,
                  publisher: b.publisher.trim() || null,
                  price: Number(b.price) || 0,
                  lot_items: lotItems,
                  sell_separately: sellSeparately,
                  sale_mode: saleMode,
                  series_info: seriesInfo,
                  ref_total_price: producto?.ref_total_price ?? null,
                  savings_percent: producto?.savings_percent ?? null,
                  current_description: b.description.trim() || null,
                });
                const textOut = String(res.data?.description ?? "").trim();
                if (textOut) {
                  setB((prev) => ({ ...prev, description: textOut }));
                  const lat = res.data?.usage?.latency_ms ? ` en ${(res.data.usage.latency_ms / 1000).toFixed(1)}s` : "";
                  setAvisoGeminiForm(`Descripción redactada con ${res.data?.model ?? "Gemini"}${lat} (0 créditos Antigravity).`);
                }
              } catch (err) {
                setError(mensajeError(err, "No se pudo generar la descripción con Gemini."));
              } finally {
                setGenerandoDescGemini(false);
              }
            }}
            className="rounded-full bg-morado px-3 py-1 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-60 transition-opacity"
            title="Usa tu API Key de Gemini para redactar la descripción lista para Web, Marketplace, IG y Página FB (0 créditos Antigravity)"
          >
            {generandoDescGemini ? "✨ Redactando…" : "✨ Mejorar descripción (Gemini)"}
          </button>
        </div>
        {avisoGeminiForm && (
          <p className="mb-1.5 text-[11px] font-medium text-exito">{avisoGeminiForm}</p>
        )}
        <textarea id="p-desc" className="campo min-h-24" {...campo("description")} />
      </div>

      {/* Referencia Buscalibre e Info editorial de la serie / tomo */}
      <fieldset className="rounded-xl border border-humo p-4 space-y-3 bg-nube/30">
        <legend className="px-2 text-sm font-medium text-tinta-suave">
          Referencia Buscalibre e Info de la serie (Web + Marketplace + IG + Página FB)
        </legend>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSeriesInfo((s) => ({ ...s, include_ref_price_in_desc: !s.include_ref_price_in_desc }))}
            className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
              seriesInfo.include_ref_price_in_desc
                ? "bg-exito text-white"
                : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            💰 Referencia Buscalibre: {seriesInfo.include_ref_price_in_desc ? "SÍ" : "NO"}
          </button>

          <button
            type="button"
            onClick={() => setSeriesInfo((s) => ({ ...s, include_series_info_in_desc: !s.include_series_info_in_desc }))}
            className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
              seriesInfo.include_series_info_in_desc
                ? "bg-morado text-white"
                : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            📖 Info de la serie / tomo: {seriesInfo.include_series_info_in_desc ? "SÍ" : "NO"}
          </button>

          <button
            type="button"
            disabled={buscandoInfoGemini || !b.title.trim()}
            onClick={async () => {
              setBuscandoInfoGemini(true);
              setError(null);
              setAvisoGeminiForm(null);
              try {
                const catName = categorias?.find((c) => c.id === b.category_id)?.name ?? null;
                const availVols = lotItems.filter((it) => !it.is_sold).map((it) => it.volume_label);
                const res = await api.post("/admin/integrations/gemini/enrich-series", {
                  title: b.title.trim(),
                  publisher: b.publisher.trim() || null,
                  category_name: catName,
                  volume_labels: availVols,
                });
                const d = (res.data?.series_info ?? {}) as Record<string, unknown>;
                const foundAuthor = String(res.data?.author ?? "").trim();
                setSeriesInfo((prev) => ({
                  ...prev,
                  synopsis: String(d.synopsis ?? prev.synopsis ?? ""),
                  genres: String(d.genres ?? prev.genres ?? ""),
                  total_volumes: d.total_volumes ? String(d.total_volumes) : prev.total_volumes,
                  series_status: String(d.series_status ?? prev.series_status ?? ""),
                  edition_region: String(d.edition_region ?? prev.edition_region ?? ""),
                  whakoom_url: String(d.whakoom_url ?? prev.whakoom_url ?? ""),
                  listadomanga_url: String(d.listadomanga_url ?? prev.listadomanga_url ?? ""),
                  comics_db_url: String(d.comics_db_url ?? prev.comics_db_url ?? ""),
                  anilist_url: String(d.anilist_url ?? prev.anilist_url ?? ""),
                }));
                if (foundAuthor) {
                  setB((prev) => ({ ...prev, author: prev.author.trim() ? prev.author : foundAuthor }));
                }
                const lat = res.data?.usage?.latency_ms ? ` en ${(res.data.usage.latency_ms / 1000).toFixed(1)}s` : "";
                setAvisoGeminiForm(`Sinopsis y ficha completadas con ${res.data?.model ?? "Gemini"}${lat} (0 créditos Antigravity).`);
              } catch (err) {
                setError(mensajeError(err, "No se pudo consultar Gemini para la ficha de la serie."));
              } finally {
                setBuscandoInfoGemini(false);
              }
            }}
            className="rounded-full bg-morado px-3 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60 transition-opacity ml-auto"
            title="Completa sinopsis en español, autor, géneros, tomos totales y enlaces usando Gemini + Google Search (0 créditos Antigravity)"
          >
            {buscandoInfoGemini ? "✨ Buscando…" : "✨ Sinopsis + Ficha (Gemini)"}
          </button>

          <button
            type="button"
            disabled={buscandoInfo || !b.title.trim()}
            onClick={async () => {
              setBuscandoInfo(true);
              setError(null);
              try {
                const catName = categorias?.find((c) => c.id === b.category_id)?.name ?? null;
                const res = await api.post("/admin/series-info/lookup", {
                  title: b.title.trim(),
                  publisher: b.publisher.trim() || null,
                  category_name: catName,
                });
                const d = res.data.series_info as Record<string, unknown>;
                setSeriesInfo((prev) => ({
                  ...prev,
                  synopsis: String(d.synopsis ?? prev.synopsis ?? ""),
                  genres: String(d.genres ?? prev.genres ?? ""),
                  total_volumes: d.total_volumes ? String(d.total_volumes) : prev.total_volumes,
                  series_status: String(d.series_status ?? prev.series_status ?? ""),
                  edition_region: String(d.edition_region ?? prev.edition_region ?? ""),
                  whakoom_url: String(d.whakoom_url ?? prev.whakoom_url ?? ""),
                  listadomanga_url: String(d.listadomanga_url ?? ""),
                  comics_db_url: String(d.comics_db_url ?? ""),
                  anilist_url: String(d.anilist_url ?? ""),
                }));
              } catch (err) {
                setError(mensajeError(err, "No se pudo consultar la info de la serie."));
              } finally {
                setBuscandoInfo(false);
              }
            }}
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
          >
            {buscandoInfo ? "Buscando…" : "🔍 Buscar info automática"}
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Región edición</label>
            <input className="campo !py-1 !text-xs" value={seriesInfo.edition_region} onChange={(e) => setSeriesInfo((s) => ({ ...s, edition_region: e.target.value }))} placeholder="Argentina / México / España" />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Tomos totales serie</label>
            <input type="number" min={1} className="campo !py-1 !text-xs" value={seriesInfo.total_volumes} onChange={(e) => setSeriesInfo((s) => ({ ...s, total_volumes: e.target.value }))} placeholder="Ej: 10" />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Estado</label>
            <input className="campo !py-1 !text-xs" value={seriesInfo.series_status} onChange={(e) => setSeriesInfo((s) => ({ ...s, series_status: e.target.value }))} placeholder="Finalizada / En publicación" />
          </div>
        </div>

        <div>
          <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Sinopsis / reseña breve</label>
          <textarea rows={2} className="campo !py-1.5 !text-xs" value={seriesInfo.synopsis} onChange={(e) => setSeriesInfo((s) => ({ ...s, synopsis: e.target.value }))} placeholder="Breve descripción para el comprador…" />
        </div>

        <div className="grid gap-2 sm:grid-cols-2 text-xs">
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Géneros</label>
            <input className="campo !py-1 !text-xs" value={seriesInfo.genres} onChange={(e) => setSeriesInfo((s) => ({ ...s, genres: e.target.value }))} placeholder="Acción, Aventura, Fantasía" />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Link Whakoom (Arg/Mex/Esp/Cómics)</label>
            <input type="url" className="campo !py-1 !text-xs font-mono" value={seriesInfo.whakoom_url} onChange={(e) => setSeriesInfo((s) => ({ ...s, whakoom_url: e.target.value }))} placeholder="https://www.whakoom.com/..." />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Link Listado Manga (Ed. España)</label>
            <input type="url" className="campo !py-1 !text-xs font-mono" value={seriesInfo.listadomanga_url} onChange={(e) => setSeriesInfo((s) => ({ ...s, listadomanga_url: e.target.value }))} placeholder="https://www.listadomanga.es/..." />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-tinta-suave">Link Cómics (League of Comic Geeks)</label>
            <input type="url" className="campo !py-1 !text-xs font-mono" value={seriesInfo.comics_db_url} onChange={(e) => setSeriesInfo((s) => ({ ...s, comics_db_url: e.target.value }))} placeholder="https://leagueofcomicgeeks.com/..." />
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
            onClick={() => {
              const parts: string[] = [];
              if (seriesInfo.include_series_info_in_desc) {
                if (seriesInfo.synopsis.trim()) parts.push(`📖 Sobre la serie:\n${seriesInfo.synopsis.trim()}`);
                const meta = [
                  seriesInfo.genres.trim() ? `Géneros: ${seriesInfo.genres.trim()}` : "",
                  seriesInfo.total_volumes ? `Tomos totales: ${seriesInfo.total_volumes}${seriesInfo.series_status ? ` (${seriesInfo.series_status})` : ""}` : "",
                  seriesInfo.edition_region.trim() ? `Edición: ${seriesInfo.edition_region.trim()}` : "",
                ].filter(Boolean);
                if (meta.length) parts.push(meta.join(" · "));
                const link = seriesInfo.custom_info_url.trim() || seriesInfo.whakoom_url.trim() || seriesInfo.listadomanga_url.trim() || seriesInfo.comics_db_url.trim();
                if (link) parts.push(`Más info del tomo y serie: ${link}`);
              }
              if (seriesInfo.include_ref_price_in_desc && producto?.ref_total_price && producto.ref_total_price > (Number(b.price) || 0)) {
                const sav = producto.savings_amount ?? producto.ref_total_price - (Number(b.price) || 0);
                parts.push(
                  `💰 Referencia Buscalibre: $${producto.ref_total_price.toLocaleString("es-CL")} — ¡Ahorras $${sav.toLocaleString("es-CL")} (${producto.savings_percent ?? 0}% menos)!` +
                    (producto.ref_url ? `\nComparar: ${producto.ref_url}` : ""),
                );
              }
              if (parts.length === 0) return;
              const block = parts.join("\n");
              setB((prev) => {
                const cur = prev.description.trim();
                const cleaned = cur
                  .replace(/\n*📖 Sobre la serie:[\s\S]*?(?=\n\n|$)/g, "")
                  .replace(/\n*💰 Referencia Buscalibre:[\s\S]*?(?=\n\n|$)/g, "")
                  .trim();
                return { ...prev, description: cleaned ? `${cleaned}\n\n${block}` : block };
              });
            }}
          >
            + Pegar bloques activos en la descripción
          </button>
        </div>
      </fieldset>

      <EditorTomosLote
        tituloProducto={b.title}
        descripcionProducto={b.description}
        editorialProducto={b.publisher}
        precioLote={Number(b.price) || 0}
        coverUrl={vistaPrevia ?? producto?.original_cover_url ?? (b.cover_url || null)}
        photoUrls={[
          vistaPrevia ?? producto?.original_cover_url ?? (b.cover_url || ""),
          ...(producto?.original_extra_images && producto.original_extra_images.length === extraImages.length
            ? producto.original_extra_images
            : extraImages),
        ].filter(Boolean)}
        items={lotItems}
        onChange={setLotItems}
        sellSeparately={sellSeparately}
        saleMode={saleMode}
        onChangeSaleMode={setSaleMode}
        onDetectarTodosLosTomos={absorbedProducts.length > 0 ? detectarTodosLosTomos : undefined}
        onAplicarPrecioLote={(nuevoPrecio) => setB((prev) => ({ ...prev, price: String(Math.round(nuevoPrecio)) }))}
        onAplicarEditorialLote={(nuevaEd) => setB((prev) => ({ ...prev, publisher: nuevaEd }))}
        onAplicarTituloLote={(nuevoTitulo) => setB((prev) => ({ ...prev, title: nuevoTitulo }))}
        onAplicarAutor={(nuevoAutor) => setB((prev) => ({ ...prev, author: prev.author.trim() ? prev.author : nuevoAutor }))}
        onActualizarDescripcionCompleta={(nuevaDesc) => setB((prev) => ({ ...prev, description: nuevaDesc }))}
        onCopiarADescripcion={(texto) => {
          setB((prev) => {
            const actual = prev.description.trim();
            const marker = "Detalle por tomo:";
            const idx = actual.indexOf(marker);
            if (idx === -1) {
              return { ...prev, description: [actual, texto].filter(Boolean).join("\n\n") };
            }
            const before = actual.slice(0, idx).trimEnd();
            const rest = actual.slice(idx);
            const restMatch = rest.match(/\n\s*\n(?=(?:Referencia Buscalibre:|Sobre la serie:|[-‐—]{4,}|REGALOS Y MAS!))/i);
            const trailing = restMatch && restMatch.index !== undefined ? rest.slice(restMatch.index).trimStart() : "";
            return { ...prev, description: [before, texto, trailing].filter((p) => p && p.trim()).join("\n\n") };
          });
        }}
      />

      <fieldset className="rounded-xl border border-humo p-4 space-y-4">
        <legend className="px-2 text-sm font-medium text-tinta-suave">
          Portada y galería multi-foto / Packs (hasta 10 fotos)
        </legend>
        <div className="flex flex-wrap items-start gap-5">
          <Miniatura url={vistaPrevia ?? (b.cover_url || null)} />
          <div className="min-w-64 flex-1 space-y-3">
            <div>
              <label className="etiqueta-campo" htmlFor="p-archivo">
                Portada principal (JPG, PNG o WebP, hasta {MAX_MB} MB)
              </label>
              <input
                id="p-archivo"
                ref={inputArchivo}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="block w-full text-sm file:mr-3 file:rounded-full file:border-0 file:bg-morado-tenue file:px-4 file:py-2 file:font-semibold file:text-morado-texto"
                onChange={(e) => elegirArchivo(e.target.files?.[0] ?? null)}
              />
            </div>
            <div>
              <label className="etiqueta-campo" htmlFor="p-url">…o pega la URL de la portada principal</label>
              <input
                id="p-url"
                className="campo"
                maxLength={500}
                placeholder="https://…"
                {...campo("cover_url")}
              />
            </div>
          </div>
        </div>

        {/* Galería extra + selector de otros productos para packs */}
        <div className="pt-3 border-t border-humo space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-tinta">
              Fotos adicionales en Facebook y en la tienda ({extraImages.length} extra · máximo 9 extra)
            </p>
            <div className="flex flex-wrap gap-2">
              <label className="btn btn-secundario !py-1.5 !px-3 text-xs cursor-pointer">
                {subiendoExtra ? "Subiendo…" : "📤 Subir varias fotos"}
                <input
                  ref={inputExtra}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  disabled={subiendoExtra}
                  onChange={(e) => void subirFotosExtra(e.target.files)}
                />
              </label>
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs"
                onClick={() => setBuscadorPacks((v) => !v)}
              >
                {buscadorPacks ? "Cerrar buscador de packs" : "📚 Agregar fotos de otros productos (Armar Pack)"}
              </button>
            </div>
          </div>

          {extraImages.length > 0 && (
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2.5">
              {extraImages.map((url, idx) => (
                <div key={`${url}-${idx}`} className="rounded-lg border border-humo bg-nube/60 p-1.5 space-y-1.5">
                  <img src={url} alt="" className="h-24 w-full rounded object-cover bg-superficie" />
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <button
                      type="button"
                      className="rounded bg-superficie border border-humo px-1.5 py-0.5 font-semibold text-tinta hover:border-morado"
                      onClick={() => hacerPrincipal(idx)}
                      title="Usar esta foto como portada principal"
                    >
                      ★ Principal
                    </button>
                    <button
                      type="button"
                      className="rounded bg-alerta-tenue px-1.5 py-0.5 font-bold text-alerta"
                      onClick={() => {
                        const removedSlot = idx + 1;
                        setExtraImages((prev) => prev.filter((_, i) => i !== idx));
                        setLotItems((prev) =>
                          prev.map((it) => {
                            const p = it.photo_index ?? 0;
                            if (p === removedSlot) return { ...it, photo_index: 0, mark_x: null, mark_y: null };
                            if (p > removedSlot) return { ...it, photo_index: p - 1 };
                            return it;
                          })
                        );
                        setAbsorbedProducts((prev) =>
                          prev.map((ab) => ({
                            ...ab,
                            photo_index: ab.photo_index > removedSlot ? ab.photo_index - 1 : ab.photo_index,
                          }))
                        );
                      }}
                      title="Quitar foto"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {absorbedProducts.length > 0 && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-tinta">
                  📦 Productos fusionados en este pack ({absorbedProducts.length})
                </p>
                <span className="text-[11px] text-tinta-suave">
                  Se detectaron y sumaron sus tomos automáticamente arriba.
                </span>
              </div>
              <div className="space-y-1.5">
                {absorbedProducts.map((ab) => (
                  <div
                    key={ab.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-humo bg-superficie px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {ab.cover_url && (
                        <img src={ab.cover_url} alt="" className="h-9 w-7 rounded object-cover border border-humo shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-tinta truncate">{ab.title}</p>
                        <p className="text-[11px] text-tinta-suave">
                          {ab.sku} · {clp(ab.price)} · {ab.lot_count} tomo(s) · Foto {ab.photo_index + 1}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="rounded bg-alerta-tenue px-2 py-0.5 text-[11px] font-bold text-alerta hover:opacity-80"
                      onClick={() => quitarProductoAbsorbido(ab.id)}
                    >
                      Quitar
                    </button>
                  </div>
                ))}
              </div>
              <label className="flex items-start gap-2 pt-1 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={retireAbsorbedOnSave}
                  onChange={(e) => setRetireAbsorbedOnSave(e.target.checked)}
                />
                <span>
                  <b className="text-tinta">
                    🏷️ Al guardar, marcar como vendido en FB Marketplace, eliminar en Instagram y Pág. FB, mover a Vendidos en Drive y desactivar en la tienda los productos fusionados
                  </b>
                  <span className="block text-[11px] text-tinta-suave">
                    Evita publicaciones duplicadas y mantiene el stock totalmente sincronizado.
                  </span>
                </span>
              </label>
            </div>
          )}

          {buscadorPacks && (
            <div className="rounded-xl border border-morado/40 bg-nube/50 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-tinta">
                  Elige otro producto para fusionarlo en este pack (suma fotos, tomos, precio y lo retira automáticamente al guardar):
                </p>
                <input
                  type="search"
                  className="campo !py-1 !text-xs max-w-xs"
                  placeholder="Buscar por título o SKU…"
                  value={qPack}
                  onChange={(e) => setQPack(e.target.value)}
                />
              </div>
              {cargandoPack && <p className="text-xs text-tinta-suave">Buscando productos…</p>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                {(productosPack?.items ?? [])
                  .filter((cand) => cand.id !== producto?.id && Boolean(cand.cover_url))
                  .map((cand) => {
                    const alreadyAbsorbed = absorbedProducts.some((x) => x.id === cand.id);
                    const photoAlreadyIn =
                      cand.cover_url === b.cover_url.trim() || extraImages.includes(cand.cover_url ?? "");
                    return (
                      <div key={cand.id} className="rounded-lg border border-humo bg-superficie p-2 flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <img src={cand.cover_url!} alt="" className="h-11 w-8 rounded object-cover shrink-0 border border-humo" />
                          <div className="min-w-0">
                            <p className="font-semibold text-tinta truncate">{cand.title}</p>
                            <p className="text-[11px] text-tinta-suave">
                              {cand.sku} · {clp(Number(cand.price) || 0)}
                              {cand.lot_items?.length ? ` · ${cand.lot_items.length} tomos` : ""}
                              {photoAlreadyIn && !alreadyAbsorbed ? " · Foto ya agregada" : ""}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={alreadyAbsorbed || (!photoAlreadyIn && extraImages.length >= 9)}
                          className="btn btn-secundario !py-1 !px-2 text-[11px] shrink-0"
                          onClick={() => agregarFotoDeProducto(cand)}
                        >
                          {alreadyAbsorbed
                            ? "✓ Sumado"
                            : photoAlreadyIn
                              ? "+ Fusionar tomos"
                              : "+ Sumar al Pack"}
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      </fieldset>

      {editando ? (
        <div className="space-y-2">
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-nube/60 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={syncFacebook}
              onChange={(e) => setSyncFacebook(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Sincronizar cambios también en Facebook (Marketplace y Página FB)</b>
              <span className="text-tinta-suave">
                Actualiza título, precio, descripción o todas las fotos (incluyendo X en tomos vendidos) en la publicación de Marketplace y en la Página FB si existe.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-pink-500/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={syncInstagram}
              onChange={(e) => setSyncInstagram(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Sincronizar cambios también en Instagram (@alpacachino_store)</b>
              <span className="text-tinta-suave">
                Si solo cambió texto/precio/tomos, edita el caption en el mismo post; si cambió la portada (X o fotos extra), republica con las fotos actualizadas.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-[#FF6600]/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={syncYapo}
              onChange={(e) => setSyncYapo(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Sincronizar cambios también en Yapo.cl</b>
              <span className="text-tinta-suave">
                Actualiza título, precio, descripción y fotos del aviso publicado en Yapo.cl vía tu PC.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-[#00A884]/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={syncPulga}
              onChange={(e) => setSyncPulga(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Sincronizar cambios también en Pulga.cl</b>
              <span className="text-tinta-suave">
                Actualiza título, precio, descripción y fotos de la publicación en Pulga.cl vía tu PC.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-[#FF9900]/10 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={syncAmazon}
              onChange={(e) => setSyncAmazon(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Sincronizar cambios también en Amazon (precio USD y stock)</b>
              <span className="text-tinta-suave">
                Si SP-API está conectada y el producto está publicado en Amazon, actualiza precio convertido y stock.
              </span>
            </span>
          </label>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-nube/60 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={publishFacebook}
              onChange={(e) => setPublishFacebook(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Encolar este producto / pack para publicarse en Facebook Marketplace</b>
              <span className="text-tinta-suave">
                Subirá todas las fotos elegidas arriba (portada + adicionales, hasta 10 fotos).
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-pink-500/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={publishInstagram}
              onChange={(e) => setPublishInstagram(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Encolar este producto / pack para publicarse en Instagram (@alpacachino_store)</b>
              <span className="text-tinta-suave">
                Publica 1 foto o carrusel (hasta 10 fotos) con el desglose por tomo en formato de la tienda.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-[#FF6600]/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={publishYapo}
              onChange={(e) => setPublishYapo(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Encolar este producto / pack para publicarse en Yapo.cl</b>
              <span className="text-tinta-suave">
                Deja el aviso en cola para subirlo en tu próxima corrida del bot de Yapo.cl.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 rounded-xl border border-humo bg-[#00A884]/5 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={publishPulga}
              onChange={(e) => setPublishPulga(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Encolar este producto / pack para publicarse en Pulga.cl</b>
              <span className="text-tinta-suave">
                Deja la publicación en cola para subirla en tu próxima corrida del bot de Pulga.cl.
              </span>
            </span>
          </label>
        </div>
      )}

      <div className="flex justify-end gap-3">
        <button type="button" className="btn btn-secundario" onClick={onCerrar}>
          Cancelar
        </button>
        <button className="btn btn-primario" disabled={guardando}>
          {guardando ? "Guardando…" : editando ? "Guardar cambios" : "Crear producto"}
        </button>
      </div>
    </form>
  );
}
