import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import Alpaca from "../components/Alpaca";
import { Aviso, Cargando, Estrellas, Vacio } from "../components/ui";
import { api } from "../api/client";
import { useConfig } from "../api/config";
import { useAuth } from "../store/auth";
import { useCart } from "../store/cart";
import { clp, duracionReserva, fecha } from "../lib/format";

interface Product {
  id: string;
  sku: string;
  title: string;
  author: string | null;
  publisher: string | null;
  isbn: string | null;
  description: string | null;
  price: number;
  cover_url: string | null;
  extra_images?: string[];
  sell_separately?: boolean;
  sale_mode?: "separable" | "lot_only" | "single_volume";
  lot_items?: {
    id?: number;
    volume_label: string;
    publisher?: string | null;
    language?: string | null;
    unit_price: number;
    condition: string;
    details?: string | null;
    is_sold: boolean;
    ref_price?: number | null;
    ref_url?: string | null;
    ref_source?: string | null;
  }[];
  ref_total_price?: number | null;
  savings_amount?: number | null;
  savings_percent?: number | null;
  ref_url?: string | null;
  ref_volumes_count?: number;
  series_info?: {
    synopsis?: string | null;
    genres?: string | null;
    total_volumes?: number | null;
    series_status?: string | null;
    edition_region?: string | null;
    whakoom_url?: string | null;
    listadomanga_url?: string | null;
    comics_db_url?: string | null;
    anilist_url?: string | null;
    custom_info_url?: string | null;
    include_ref_price_in_desc?: boolean;
    include_series_info_in_desc?: boolean;
  } | null;
  category: { name: string } | null;
  inventory_quantity: number;
  inventory_reserved: number;
  available_stock?: number | null;
  rating_avg: number | null;
  reviews_count: number;
}

interface Resena {
  id: number;
  author_username: string;
  title: string;
  body: string;
  rating: number | null;
  created_at: string;
}

function detalle(err: unknown, porDefecto: string): string {
  const d = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof d === "string") return d;
  return porDefecto;
}

function trackBuscalibreClick(payload: {
  sku: string;
  product_title: string;
  volume_label?: string;
  source: string;
  is_sold_item?: boolean;
  target_url: string;
}) {
  void api.post("/buscalibre/track-click", payload).catch(() => {});
}

export default function ProductDetail() {
  const { sku } = useParams<{ sku: string }>();
  const { add } = useCart();
  const { isAuthenticated } = useAuth();
  const { data: config } = useConfig();
  const queryClient = useQueryClient();

  const [cantidad, setCantidad] = useState(1);
  const [agregado, setAgregado] = useState(false);
  const [fotoActivaIdx, setFotoActivaIdx] = useState(0);

  useEffect(() => {
    setFotoActivaIdx(0);
  }, [sku]);

  const { data: producto, isLoading, error } = useQuery({
    queryKey: ["product", sku],
    queryFn: async () => {
      const res = await api.get(`/products/${sku}`);
      return res.data as Product;
    },
    enabled: !!sku,
  });

  const { data: resenas } = useQuery({
    queryKey: ["product-resenas", producto?.id],
    queryFn: async () => {
      const res = await api.get("/forum/posts", {
        params: { product_id: producto!.id, kind: "review", size: 20 },
      });
      return res.data.items as Resena[];
    },
    enabled: !!producto?.id,
  });

  const { data: recomendaciones } = useQuery({
    queryKey: ["product-recs", sku],
    queryFn: async () => {
      const res = await api.get(`/products/${sku}/recommendations`, { params: { limit: 4 } });
      return (res.data?.items ?? []) as Array<{
        sku: string;
        title: string;
        publisher: string | null;
        price: number;
        cover_url: string | null;
        score_pct: number;
        reason: string;
      }>;
    },
    enabled: !!sku,
  });

  if (isLoading) return <Cargando texto="Cargando el título" />;
  if (error || !producto)
    return (
      <div className="contenedor py-16">
        <Vacio
          titulo="No encontramos este título"
          texto="Puede que ya no esté publicado."
          accion={{ a: "/catalogo", texto: "Volver al catálogo" }}
        />
      </div>
    );

  const stock =
    typeof producto.available_stock === "number"
      ? producto.available_stock
      : producto.inventory_quantity;
  const agotado = stock <= 0;

  const agregar = () => {
    for (let i = 0; i < cantidad; i++) {
      add({
        productId: producto.id,
        sku: producto.sku,
        title: producto.title,
        price: Number(producto.price),
        coverUrl: producto.cover_url || undefined,
      });
    }
    setAgregado(true);
    window.setTimeout(() => setAgregado(false), 4000);
  };

  const fotos = [producto.cover_url, ...(producto.extra_images ?? [])].filter((u): u is string => Boolean(u));
  const fotoPrincipal = fotos[fotoActivaIdx] ?? fotos[0] ?? null;

  return (
    <div className="contenedor py-8">
      <nav className="mb-6 text-sm text-tinta-suave">
        <Link to="/catalogo" className="hover:text-morado-texto">
          Catálogo
        </Link>
        <span className="px-2 text-humo">/</span>
        <span>{producto.title}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[22rem_1fr]">
        <div className="lg:sticky lg:top-24 lg:self-start space-y-3">
          <div className="relative aspect-[3/4] overflow-hidden rounded-panel border border-humo bg-papel">
            {fotoPrincipal ? (
              <img
                src={fotoPrincipal}
                alt={`Portada de ${producto.title}`}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-papel-hondo px-6 text-center">
                <Alpaca className="h-16 w-16 text-humo" />
                <span className="font-display text-lg font-extrabold leading-tight text-tinta-suave">
                  {producto.title}
                </span>
              </div>
            )}
          </div>
          {fotos.length > 1 && (
            <div className="grid grid-cols-5 gap-2">
              {fotos.map((url, idx) => (
                <button
                  key={`${url}-${idx}`}
                  type="button"
                  onClick={() => setFotoActivaIdx(idx)}
                  className={`aspect-[3/4] overflow-hidden rounded-lg border-2 transition-all ${
                    idx === fotoActivaIdx ? "border-morado ring-2 ring-morado/30" : "border-humo opacity-80 hover:opacity-100"
                  }`}
                >
                  <img src={url} alt={`Foto ${idx + 1} de ${producto.title}`} className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          {producto.category?.name && (
            <p className="text-sm font-medium text-tinta-suave">{producto.category.name}</p>
          )}
          <h1 className="mt-1 font-display text-3xl font-extrabold leading-tight sm:text-4xl">
            {producto.title}
          </h1>

          {producto.rating_avg != null && (
            <a href="#resenas" className="mt-3 inline-block">
              <Estrellas valor={producto.rating_avg} cantidad={producto.reviews_count} />
            </a>
          )}

          <p className="mt-5 font-display text-4xl font-extrabold text-morado-texto">
            {clp(producto.price)}
          </p>

          {producto.series_info?.include_ref_price_in_desc !== false &&
            typeof producto.ref_total_price === "number" &&
            producto.ref_total_price > Number(producto.price) && (
              <div className="mt-3 rounded-xl border border-exito/30 bg-exito-tenue/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 text-sm">
                  <p className="text-tinta-suave">
                    Precio ref. Buscalibre{" "}
                    {(producto.ref_volumes_count ?? 0) > 1
                      ? `(${producto.ref_volumes_count} tomos)`
                      : ""}
                    :{" "}
                    <span className="line-through font-semibold text-tinta">
                      {clp(producto.ref_total_price)}
                    </span>
                  </p>
                  <p className="font-bold text-exito">
                    🎉 Ahorras {clp(producto.savings_amount ?? producto.ref_total_price - Number(producto.price))}
                    {producto.savings_percent ? ` (${producto.savings_percent}% menos)` : ""}
                  </p>
                </div>
                {producto.ref_url && (
                  <a
                    href={producto.ref_url}
                    target="_blank"
                    rel="noopener noreferrer sponsored"
                    onClick={() =>
                      trackBuscalibreClick({
                        sku: producto.sku,
                        product_title: producto.title,
                        source: "product_banner",
                        target_url: producto.ref_url!,
                      })
                    }
                    className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold shrink-0"
                  >
                    Comparar en Buscalibre ↗
                  </a>
                )}
              </div>
            )}

          <p className="mt-2 text-sm">
            {agotado ? (
              <span className="font-semibold text-alerta">Sin stock por ahora</span>
            ) : stock <= 3 ? (
              <span className="font-semibold text-durazno-hondo">
                Quedan {stock} {stock === 1 ? "copia" : "copias"}
              </span>
            ) : (
              <span className="text-exito">Disponible para despacho</span>
            )}
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-full border border-humo bg-superficie">
              <button
                onClick={() => setCantidad((c) => Math.max(1, c - 1))}
                className="px-4 py-2.5 text-lg leading-none hover:text-morado-texto"
                aria-label="Quitar una unidad"
              >
                −
              </button>
              <span className="w-8 text-center font-semibold">{cantidad}</span>
              <button
                onClick={() => setCantidad((c) => Math.min(Math.max(1, stock), c + 1))}
                className="px-4 py-2.5 text-lg leading-none hover:text-morado-texto"
                aria-label="Agregar una unidad"
              >
                +
              </button>
            </div>
            <button
              onClick={agregar}
              disabled={agotado}
              className="btn btn-primario btn-grande flex-1 sm:flex-none"
            >
              {agotado ? "Sin stock" : "Agregar al carrito"}
            </button>
          </div>

          {agregado && (
            <div className="mt-4">
              <Aviso tono="ok">
                Agregado al carrito.{" "}
                <Link to="/carrito" className="font-semibold underline underline-offset-4">
                  Ir al carrito
                </Link>
              </Aviso>
            </div>
          )}

          <dl className="mt-8 grid gap-x-8 gap-y-3 border-t border-humo pt-6 text-sm sm:grid-cols-2">
            {producto.author && <Dato termino="Autoría" valor={producto.author} />}
            {producto.publisher && <Dato termino="Editorial" valor={producto.publisher} />}
            {producto.isbn && <Dato termino="ISBN" valor={producto.isbn} />}
            <Dato termino="SKU" valor={producto.sku} />
          </dl>

          {producto.sale_mode === "single_volume" && (!producto.lot_items || producto.lot_items.length === 0) && (
            <div className="mt-5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-2.5 text-sm font-bold text-indigo-800">
              📘 Tomo único — Historia completa (venta individual).
            </div>
          )}

          {producto.lot_items && producto.lot_items.length > 0 && (
            <div className="panel-papel mt-6 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-extrabold">Tomos incluidos en esta publicación</h2>
                <span className="text-xs font-semibold text-tinta-suave">
                  {producto.lot_items.filter((t) => !t.is_sold).length} de {producto.lot_items.length} disponibles
                </span>
              </div>
              {producto.sale_mode === "single_volume" ? (
                <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-3.5 py-2 text-xs font-bold text-indigo-800">
                  📘 Tomo único — Historia completa (venta individual).
                </div>
              ) : producto.sale_mode === "lot_only" || producto.sell_separately === false ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-800">
                  📦 Solo se vende el lote completo — No se venden tomos por separado.
                </div>
              ) : producto.lot_items.length > 1 ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-800">
                  🧩 Disponibles juntos en pack o por separado.
                </div>
              ) : null}
              <ul className="divide-y divide-humo text-sm">
                {producto.lot_items.map((t, idx) => (
                  <li key={`${t.volume_label}-${t.id ?? idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className={`font-semibold ${t.is_sold ? "line-through text-tinta-suave" : "text-tinta"}`}>
                          {t.volume_label}
                        </p>
                        {t.publisher?.trim() && (
                          <span className="rounded bg-nube-hondo px-1.5 py-0.5 text-[10px] font-semibold text-tinta-suave">
                            {t.publisher.trim()}
                          </span>
                        )}
                        {t.language?.trim() && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              t.language === "Español"
                                ? "bg-nube-hondo text-tinta-suave"
                                : "bg-morado-tenue text-morado-texto"
                            }`}
                          >
                            {t.language.trim()}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-tinta-suave">
                        {t.details?.trim() ? `${t.condition}: ${t.details.trim()}` : t.condition}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {Number(t.unit_price) > 0 && producto.sell_separately !== false && (
                        <span className={`font-semibold ${t.is_sold ? "line-through text-tinta-suave" : "text-morado-texto"}`}>
                          {clp(Number(t.unit_price))}
                        </span>
                      )}
                      {producto.series_info?.include_ref_price_in_desc !== false &&
                        typeof t.ref_price === "number" &&
                        t.ref_price > 0 && (
                        <span className="text-[11px] text-tinta-suave whitespace-nowrap">
                          Ref. <span className="line-through">{clp(t.ref_price)}</span>
                          {!t.is_sold && Number(t.unit_price) > 0 && t.ref_price > Number(t.unit_price) && (
                            <span className="ml-1 rounded bg-exito-tenue px-1.5 py-0.5 font-bold text-exito">
                              -{Math.round(((t.ref_price - Number(t.unit_price)) / t.ref_price) * 100)}%
                            </span>
                          )}
                        </span>
                      )}
                      {producto.series_info?.include_ref_price_in_desc !== false && t.ref_url && (
                        <a
                          href={t.ref_url}
                          target="_blank"
                          rel="noopener noreferrer sponsored"
                          onClick={() =>
                            trackBuscalibreClick({
                              sku: producto.sku,
                              product_title: producto.title,
                              volume_label: t.volume_label,
                              source: t.is_sold ? "sold_tomo" : "lot_item",
                              is_sold_item: Boolean(t.is_sold),
                              target_url: t.ref_url!,
                            })
                          }
                          className="rounded-full border border-humo bg-superficie px-2.5 py-0.5 text-[11px] font-semibold text-tinta-suave hover:border-morado hover:text-morado-texto whitespace-nowrap"
                        >
                          {t.is_sold ? "Buscar en Buscalibre ↗" : "Buscalibre ↗"}
                        </a>
                      )}
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          t.is_sold ? "bg-alerta-tenue text-alerta" : "bg-exito-tenue text-exito"
                        }`}
                      >
                        {t.is_sold ? "Vendido" : "Disponible"}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {producto.series_info &&
            producto.series_info.include_series_info_in_desc !== false &&
            (producto.series_info.synopsis ||
              producto.series_info.whakoom_url ||
              producto.series_info.listadomanga_url ||
              producto.series_info.comics_db_url ||
              producto.series_info.custom_info_url) && (
              <div className="panel mt-6 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-lg font-extrabold">📖 Sobre la serie y ficha editorial</h2>
                  <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
                    {producto.series_info.edition_region && (
                      <span className="rounded-full bg-morado-tenue px-2.5 py-0.5 text-morado-texto">
                        Edición {producto.series_info.edition_region}
                      </span>
                    )}
                    {producto.series_info.total_volumes && (
                      <span className="rounded-full bg-nube-hondo px-2.5 py-0.5 text-tinta">
                        {producto.series_info.total_volumes} tomos
                      </span>
                    )}
                    {producto.series_info.series_status && (
                      <span className="rounded-full bg-exito-tenue px-2.5 py-0.5 text-exito">
                        {producto.series_info.series_status}
                      </span>
                    )}
                  </div>
                </div>

                {producto.series_info.synopsis && (
                  <p className="text-sm leading-relaxed text-tinta-suave">
                    {producto.series_info.synopsis}
                  </p>
                )}

                {producto.series_info.genres && (
                  <div className="flex flex-wrap gap-1.5">
                    {producto.series_info.genres.split(",").map((g) => (
                      <span key={g.trim()} className="rounded-full border border-humo bg-nube/60 px-2.5 py-0.5 text-[11px] text-tinta-suave">
                        {g.trim()}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  {producto.series_info.custom_info_url && (
                    <a href={producto.series_info.custom_info_url} target="_blank" rel="noopener noreferrer" className="btn btn-primario !py-1.5 !px-3 text-xs">
                      Ficha de la serie ↗
                    </a>
                  )}
                  {producto.series_info.whakoom_url && (
                    <a href={producto.series_info.whakoom_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs">
                      Whakoom (Arg/Mex/Esp/Cómics) ↗
                    </a>
                  )}
                  {producto.series_info.listadomanga_url && (
                    <a href={producto.series_info.listadomanga_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs">
                      Listado Manga (Esp) ↗
                    </a>
                  )}
                  {producto.series_info.comics_db_url && (
                    <a href={producto.series_info.comics_db_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs">
                      League of Comic Geeks ↗
                    </a>
                  )}
                  {producto.series_info.anilist_url && (
                    <a href={producto.series_info.anilist_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs">
                      AniList ↗
                    </a>
                  )}
                </div>
              </div>
            )}

          {producto.description && (
            <div className="mt-8">
              <h2 className="font-display text-xl font-extrabold">Sobre este tomo</h2>
              <p className="mt-2 max-w-prose whitespace-pre-line leading-relaxed text-tinta-suave">
                {producto.description}
              </p>
            </div>
          )}

          {config && (
            <div className="panel-papel mt-8 p-5 text-sm leading-relaxed text-tinta-suave">
              Despacho {clp(config.shipping_cost)} a todo Chile, gratis sobre{" "}
              {clp(config.free_shipping_from)}. Al confirmar el pedido reservamos el stock
              por {duracionReserva(config.reservation_minutes)} mientras haces la
              transferencia.
            </div>
          )}
        </div>
      </div>

      {recomendaciones && recomendaciones.length > 0 && (
        <section className="mt-14">
          <h2 className="titulo-seccion mb-4">También te puede interesar</h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {recomendaciones.map((rec) => (
              <Link
                key={rec.sku}
                to={`/producto/${rec.sku}`}
                className="panel overflow-hidden border border-humo hover:border-morado transition-colors flex flex-col"
              >
                <div className="aspect-[3/4] bg-nube overflow-hidden">
                  {rec.cover_url ? (
                    <img src={rec.cover_url} alt={rec.title} className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <div className="h-full w-full flex items-center justify-center text-xs text-tinta-suave">Sin portada</div>
                  )}
                </div>
                <div className="p-3 space-y-1 flex-1 flex flex-col justify-between">
                  <div>
                    <p className="font-bold text-xs text-tinta line-clamp-2">{rec.title}</p>
                    <p className="text-[10px] text-tinta-suave mt-0.5 truncate">{rec.reason}</p>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <span className="font-extrabold text-sm text-morado-texto">{clp(rec.price)}</span>
                    <span className="rounded-full bg-morado-tenue text-morado-texto px-1.5 py-0.5 text-[9px] font-bold">
                      {rec.score_pct}% afín
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section id="resenas" className="mt-16 scroll-mt-24">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <h2 className="titulo-seccion">Reseñas de la comunidad</h2>
          <Link to={`/foro?producto=${producto.id}`} className="enlace text-sm">
            Ver conversaciones de este título
          </Link>
        </div>

        <FormularioResena
          productoId={producto.id}
          productoTitulo={producto.title}
          autenticado={isAuthenticated()}
          onPublicada={() => {
            queryClient.invalidateQueries({ queryKey: ["product-resenas", producto.id] });
            queryClient.invalidateQueries({ queryKey: ["product", sku] });
          }}
        />

        <div className="mt-6 space-y-4">
          {resenas && resenas.length > 0 ? (
            resenas.map((r) => (
              <article key={r.id} className="panel p-5">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-morado-tenue font-bold text-morado-texto">
                    {r.author_username[0]?.toUpperCase() ?? "?"}
                  </span>
                  <div>
                    <p className="font-semibold">{r.author_username}</p>
                    <p className="text-xs text-tinta-suave">{fecha(r.created_at)}</p>
                  </div>
                  {r.rating != null && (
                    <span className="insignia ml-auto bg-exito-tenue text-exito">
                      Compra verificada
                    </span>
                  )}
                </div>
                {r.rating != null && (
                  <p className="mt-3 text-durazno">
                    {"★".repeat(r.rating)}
                    <span className="text-humo">{"★".repeat(5 - r.rating)}</span>
                  </p>
                )}
                <h3 className="mt-2 font-display text-lg font-extrabold">
                  <Link to={`/foro/${r.id}`} className="hover:text-morado-texto">
                    {r.title}
                  </Link>
                </h3>
                <p className="mt-1 whitespace-pre-line leading-relaxed text-tinta-suave">
                  {r.body}
                </p>
              </article>
            ))
          ) : (
            <p className="text-tinta-suave">
              Todavía nadie reseña este título. Si lo compraste, parte tú.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function Dato({ termino, valor }: { termino: string; valor: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-humo/60 pb-2">
      <dt className="text-tinta-suave">{termino}</dt>
      <dd className="text-right font-medium">{valor}</dd>
    </div>
  );
}

function FormularioResena({
  productoId,
  productoTitulo,
  autenticado,
  onPublicada,
}: {
  productoId: string;
  productoTitulo: string;
  autenticado: boolean;
  onPublicada: () => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [titulo, setTitulo] = useState("");
  const [cuerpo, setCuerpo] = useState("");
  const [estrellas, setEstrellas] = useState(5);

  const publicar = useMutation({
    mutationFn: async () => {
      const res = await api.post("/forum/posts", {
        title: titulo,
        body: cuerpo,
        product_id: productoId,
        rating: estrellas,
      });
      return res.data;
    },
    onSuccess: () => {
      setAbierto(false);
      setTitulo("");
      setCuerpo("");
      onPublicada();
    },
  });

  if (!autenticado) {
    return (
      <Aviso>
        <Link to="/login" className="font-semibold underline underline-offset-4">
          Inicia sesión
        </Link>{" "}
        para reseñar los títulos que compraste.
      </Aviso>
    );
  }

  if (!abierto) {
    return (
      <button onClick={() => setAbierto(true)} className="btn btn-secundario">
        Escribir reseña
      </button>
    );
  }

  return (
    <form
      className="panel space-y-4 p-6"
      onSubmit={(e) => {
        e.preventDefault();
        publicar.mutate();
      }}
    >
      <h3 className="font-display text-lg font-extrabold">Tu reseña de {productoTitulo}</h3>

      <fieldset>
        <legend className="etiqueta-campo">Puntuación</legend>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setEstrellas(n)}
              aria-label={`${n} de 5`}
              aria-pressed={estrellas === n}
              className={`text-2xl leading-none transition-colors ${
                n <= estrellas ? "text-durazno" : "text-humo hover:text-durazno/60"
              }`}
            >
              ★
            </button>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor="resena-titulo" className="etiqueta-campo">
          Título
        </label>
        <input
          id="resena-titulo"
          value={titulo}
          onChange={(e) => setTitulo(e.target.value)}
          minLength={3}
          maxLength={160}
          required
          className="campo"
          placeholder="Un arranque lento que vale la pena"
        />
      </div>

      <div>
        <label htmlFor="resena-cuerpo" className="etiqueta-campo">
          Tu opinión
        </label>
        <textarea
          id="resena-cuerpo"
          value={cuerpo}
          onChange={(e) => setCuerpo(e.target.value)}
          minLength={10}
          rows={5}
          required
          className="campo"
          placeholder="¿Qué te pareció la edición, la traducción, la historia?"
        />
      </div>

      {publicar.isError && (
        <Aviso tono="error">
          {detalle(
            publicar.error,
            "Para reseñar necesitas una compra confirmada de este título.",
          )}
        </Aviso>
      )}

      <div className="flex gap-2">
        <button type="submit" disabled={publicar.isPending} className="btn btn-primario">
          {publicar.isPending ? "Publicando…" : "Publicar reseña"}
        </button>
        <button type="button" onClick={() => setAbierto(false)} className="btn btn-secundario">
          Cancelar
        </button>
      </div>
    </form>
  );
}
