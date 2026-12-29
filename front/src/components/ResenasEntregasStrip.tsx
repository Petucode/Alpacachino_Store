import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../api/client";
import { useAuth } from "../store/auth";

export interface StoreReview {
  id: number;
  source: "facebook_marketplace" | "web" | string;
  author_name: string;
  author_avatar_url: string | null;
  rating: number;
  review_date_label: string | null;
  review_date: string | null;
  highlights: string[];
  comment: string | null;
  likes_count: number;
  verified_delivery: boolean;
}

interface StoreReviewsResponse {
  items: StoreReview[];
  total: number;
  has_more: boolean;
  summary: {
    total_count: number;
    positive_count: number;
    avg_rating: number;
    fb_count: number;
    web_count: number;
    last_fb_sync_at: string | null;
  };
  allowed_highlights?: string[];
}

const DEFAULT_HIGHLIGHTS = [
  "Puntualidad",
  "Comunicación",
  "Precio",
  "Descripción del artículo",
  "Empaque / Bolsitas",
  "Envío rápido",
];

const RATING_LABELS: Record<number, string> = {
  1: "Mejorable",
  2: "Regular",
  3: "Buena",
  4: "Muy buena",
  5: "Excelente",
};

const AVATAR_COLORS = [
  "bg-indigo-600",
  "bg-emerald-600",
  "bg-violet-600",
  "bg-rose-600",
  "bg-amber-600",
  "bg-sky-600",
];

function colorForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function AvatarResena({ name, url }: { name: string; url: string | null }) {
  const [broken, setBroken] = useState(false);
  const initial = (name.trim()[0] || "C").toUpperCase();

  if (url && !broken) {
    return (
      <img
        src={url}
        alt={name}
        onError={() => setBroken(true)}
        className="h-11 w-11 shrink-0 rounded-full object-cover border border-humo bg-nube"
        loading="lazy"
      />
    );
  }
  return (
    <div
      aria-hidden
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-extrabold text-white ${colorForName(name)}`}
    >
      {initial}
    </div>
  );
}

function EstrellasVisual({ valor, size = "text-lg" }: { valor: number; size?: string }) {
  const clamped = Math.max(1, Math.min(5, Math.round(valor)));
  return (
    <div className={`inline-flex items-center gap-0.5 leading-none ${size}`} aria-label={`${clamped} de 5 estrellas`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span key={n} className={n <= clamped ? "text-amber-500" : "text-humo"}>
          ★
        </span>
      ))}
    </div>
  );
}

const LIKED_STORAGE_KEY = "alpacachino_liked_store_reviews_v1";

function loadLikedIds(): Set<number> {
  try {
    const raw = localStorage.getItem(LIKED_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : []);
  } catch {
    return new Set();
  }
}

export default function ResenasEntregasStrip() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const scrollerRef = useRef<HTMLDivElement>(null);

  const [sourceFilter, setSourceFilter] = useState<"all" | "facebook_marketplace" | "web">("all");
  const [extraItems, setExtraItems] = useState<StoreReview[]>([]);
  const [hasMoreExtra, setHasMoreExtra] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [shuffleTick, setShuffleTick] = useState(0);
  const [likedIds, setLikedIds] = useState<Set<number>>(() => loadLikedIds());
  const [likeOverrides, setLikeOverrides] = useState<Record<number, number>>({});
  const [syncingFb, setSyncingFb] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  // Estado formulario de nueva calificación web
  const [formOpen, setFormOpen] = useState(false);
  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [authorName, setAuthorName] = useState(user?.username ?? "");
  const [selectedHighlights, setSelectedHighlights] = useState<string[]>([
    "Puntualidad",
    "Comunicación",
  ]);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  useEffect(() => {
    if (user?.username && !authorName) setAuthorName(user.username);
  }, [user?.username, authorName]);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["store-reviews", sourceFilter, shuffleTick],
    queryFn: async () => {
      const res = await api.get("/store-reviews", {
        params: {
          limit: 12,
          offset: 0,
          min_rating: 4,
          source: sourceFilter === "all" ? undefined : sourceFilter,
          shuffle: shuffleTick > 0,
        },
      });
      return res.data as StoreReviewsResponse;
    },
    staleTime: 60_000,
  });

  useEffect(() => {
    setExtraItems([]);
    setHasMoreExtra(null);
  }, [sourceFilter, shuffleTick]);

  const baseItems = data?.items ?? [];
  const mergedItems = (() => {
    const seen = new Set<number>();
    const out: StoreReview[] = [];
    for (const item of [...baseItems, ...extraItems]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  })();

  const hasMore = hasMoreExtra !== null ? hasMoreExtra : Boolean(data?.has_more);
  const summary = data?.summary;
  const highlightsOptions = data?.allowed_highlights ?? DEFAULT_HIGHLIGHTS;

  const scrollByCards = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 340, behavior: "smooth" });
  };

  const handleRefresh = async () => {
    setSyncMsg(null);
    if (mergedItems.length > 0 && (data?.total ?? 0) > baseItems.length) {
      setShuffleTick((n) => n + 1);
    } else {
      await refetch();
    }
    scrollerRef.current?.scrollTo({ left: 0, behavior: "smooth" });
  };

  const handleLoadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await api.get("/store-reviews", {
        params: {
          limit: 12,
          offset: mergedItems.length,
          min_rating: 4,
          source: sourceFilter === "all" ? undefined : sourceFilter,
        },
      });
      const payload = res.data as StoreReviewsResponse;
      setExtraItems((prev) => [...prev, ...(payload.items ?? [])]);
      setHasMoreExtra(Boolean(payload.has_more));
      window.setTimeout(() => scrollByCards(1), 120);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleLike = async (review: StoreReview) => {
    if (likedIds.has(review.id)) return;
    const nextLiked = new Set(likedIds);
    nextLiked.add(review.id);
    setLikedIds(nextLiked);
    setLikeOverrides((prev) => ({
      ...prev,
      [review.id]: (prev[review.id] ?? review.likes_count) + 1,
    }));
    try {
      localStorage.setItem(LIKED_STORAGE_KEY, JSON.stringify(Array.from(nextLiked)));
      const res = await api.post(`/store-reviews/${review.id}/like`);
      if (typeof res.data?.likes_count === "number") {
        setLikeOverrides((prev) => ({ ...prev, [review.id]: res.data.likes_count }));
      }
    } catch {
      // Revertir si falló
      nextLiked.delete(review.id);
      setLikedIds(new Set(nextLiked));
    }
  };

  const handleSyncFacebook = async () => {
    setSyncingFb(true);
    setSyncMsg(null);
    try {
      const res = await api.post("/admin/store-reviews/sync-facebook");
      const online = Boolean(res.data?.pc_online);
      setSyncMsg({
        tono: "ok",
        texto: online
          ? "Sincronización enviada a tu PC. Actualizando reseñas de Marketplace en unos segundos…"
          : "Orden encolada. Se ejecutará apenas tu puente del PC esté activo.",
      });
      if (online) {
        window.setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: ["store-reviews"] });
        }, 12_000);
      }
    } catch (err) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setSyncMsg({ tono: "error", texto: detail || "No se pudo encolar la sincronización." });
    } finally {
      setSyncingFb(false);
    }
  };

  const toggleHighlight = (h: string) => {
    setSelectedHighlights((prev) =>
      prev.includes(h) ? prev.filter((x) => x !== h) : prev.length < 6 ? [...prev, h] : prev
    );
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormFeedback(null);
    if (authorName.trim().length < 2) {
      setFormFeedback({ tono: "error", texto: "Ingresa tu nombre (al menos 2 caracteres)." });
      return;
    }
    setSubmitting(true);
    try {
      await api.post("/store-reviews", {
        author_name: authorName.trim(),
        rating,
        highlights: selectedHighlights,
        comment: comment.trim() || null,
      });
      setFormFeedback({ tono: "ok", texto: "¡Muchas gracias por tu calificación! Ya aparece abajo." });
      setComment("");
      setRating(5);
      setShuffleTick(0);
      await queryClient.invalidateQueries({ queryKey: ["store-reviews"] });
      window.setTimeout(() => setFormOpen(false), 1800);
    } catch (err) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setFormFeedback({ tono: "error", texto: detail || "No pudimos guardar tu calificación." });
    } finally {
      setSubmitting(false);
    }
  };

  const activeStars = hoverRating ?? rating;

  return (
    <section
      aria-labelledby="titulo-resenas-entregas"
      className="mt-16 border-t border-humo bg-papel py-10"
    >
      <div className="contenedor space-y-5">
        {/* Encabezado y controles */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="titulo-resenas-entregas" className="font-display text-2xl font-extrabold text-tinta">
                Calificaciones y entregas reales
              </h2>
              {summary && summary.positive_count > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-700">
                  <span className="text-amber-500">★</span>
                  {summary.avg_rating.toFixed(1)} · {summary.positive_count} calificaciones positivas
                </span>
              )}
            </div>
            <p className="text-sm text-tinta-suave">
              Opiniones verificadas de compradores en Facebook Marketplace y clientes de nuestra tienda web.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isFetching}
              className="rounded-full border border-humo bg-superficie px-3.5 py-2 text-xs font-bold text-tinta transition-colors hover:border-morado hover:text-morado-texto disabled:opacity-60"
              title="Refrescar y mostrar más opiniones"
            >
              {isFetching ? "⟳ Actualizando…" : "↻ Refrescar"}
            </button>

            {user?.role === "admin" && (
              <button
                type="button"
                onClick={handleSyncFacebook}
                disabled={syncingFb}
                className="rounded-full border border-blue-500/40 bg-blue-500/10 px-3.5 py-2 text-xs font-bold text-blue-700 transition-colors hover:bg-blue-500/20 disabled:opacity-60"
                title="Trae las últimas calificaciones de tu perfil de Facebook Marketplace"
              >
                {syncingFb ? "Sincronizando…" : "🔄 Sincronizar FB"}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setFormFeedback(null);
                setFormOpen((v) => !v);
              }}
              className="btn btn-primario !py-2 !px-4 text-xs"
            >
              {formOpen ? "Cerrar formulario" : "⭐ Calificar tienda"}
            </button>
          </div>
        </div>

        {/* Filtros por origen (solo si hay ambos tipos o > 0) */}
        {summary && (summary.fb_count > 0 || summary.web_count > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {[
              { id: "all" as const, label: `Todas (${summary.positive_count})` },
              { id: "facebook_marketplace" as const, label: `Marketplace (${summary.fb_count})` },
              { id: "web" as const, label: `Tienda Web (${summary.web_count})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSourceFilter(tab.id)}
                className={`rounded-full px-3 py-1 font-semibold transition-colors border ${
                  sourceFilter === tab.id
                    ? "border-morado bg-morado text-white"
                    : "border-humo bg-superficie text-tinta-suave hover:border-morado/50"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {syncMsg && (
          <div
            className={`rounded-xl border px-3.5 py-2 text-xs font-medium ${
              syncMsg.tono === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800"
                : "border-red-500/40 bg-red-500/10 text-red-700"
            }`}
          >
            {syncMsg.texto}
          </div>
        )}

        {/* Formulario plegable para que cualquier usuario califique la tienda */}
        {formOpen && (
          <form
            onSubmit={handleSubmitReview}
            className="rounded-2xl border border-morado/30 bg-superficie p-5 shadow-sm space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-lg font-extrabold text-tinta">
                ¿Cómo fue tu entrega en Alpacachino Store?
              </h3>
              <span className="text-xs font-semibold text-tinta-suave">
                Tu opinión se publica con la fecha de hoy
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-tinta-suave mb-1.5">
                  Tu calificación
                </label>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onMouseEnter={() => setHoverRating(n)}
                      onMouseLeave={() => setHoverRating(null)}
                      onClick={() => setRating(n)}
                      aria-label={`${n} ${n === 1 ? "estrella" : "estrellas"}`}
                      className={`text-3xl leading-none transition-transform hover:scale-110 ${
                        n <= activeStars ? "text-amber-500" : "text-humo"
                      }`}
                    >
                      ★
                    </button>
                  ))}
                  <span className="ml-2 text-xs font-bold text-tinta">
                    {RATING_LABELS[activeStars]}
                  </span>
                </div>
              </div>

              <div>
                <label htmlFor="store-review-name" className="block text-xs font-bold text-tinta-suave mb-1.5">
                  Tu nombre o apodo
                </label>
                <input
                  id="store-review-name"
                  type="text"
                  maxLength={80}
                  required
                  value={authorName}
                  onChange={(e) => setAuthorName(e.target.value)}
                  placeholder="Ej: Camila R."
                  className="campo w-full !py-2 !text-sm"
                />
              </div>
            </div>

            <div>
              <p className="text-xs font-bold text-tinta-suave mb-1.5">
                ¿Qué destacarías? (opcional)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {highlightsOptions.map((h) => {
                  const active = selectedHighlights.includes(h);
                  return (
                    <button
                      key={h}
                      type="button"
                      onClick={() => toggleHighlight(h)}
                      className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                        active
                          ? "border-morado bg-morado text-white"
                          : "border-humo bg-nube/60 text-tinta-suave hover:border-morado/50"
                      }`}
                    >
                      {active ? "✓ " : ""}
                      {h}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="store-review-comment" className="block text-xs font-bold text-tinta-suave mb-1.5">
                Comentario sobre tu compra o entrega (opcional)
              </label>
              <textarea
                id="store-review-comment"
                rows={2}
                maxLength={600}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Ej: Muy puntual en la estación de metro, mangas impecables con bolsitas."
                className="campo w-full !text-sm"
              />
            </div>

            {formFeedback && (
              <p
                className={`text-xs font-bold ${
                  formFeedback.tono === "ok" ? "text-emerald-700" : "text-red-600"
                }`}
              >
                {formFeedback.texto}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="btn btn-secundario !py-2 !px-4 text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="btn btn-primario !py-2 !px-5 text-xs"
              >
                {submitting ? "Publicando…" : "Publicar calificación"}
              </button>
            </div>
          </form>
        )}

        {/* Carrusel horizontal de tarjetas estilo Facebook Marketplace */}
        {isLoading ? (
          <div className="flex gap-4 overflow-hidden">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-44 min-w-[300px] animate-pulse rounded-2xl border border-humo bg-superficie/70 p-4"
              />
            ))}
          </div>
        ) : mergedItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-humo bg-superficie/70 px-6 py-8 text-center space-y-2">
            <p className="font-display text-base font-extrabold text-tinta">
              Aún no hay calificaciones cargadas aquí.
            </p>
            <p className="text-sm text-tinta-suave">
              Sé el primero en dejar tu calificación o sincroniza tus reseñas de Facebook Marketplace desde administración.
            </p>
          </div>
        ) : (
          <div className="relative">
            <button
              type="button"
              onClick={() => scrollByCards(-1)}
              aria-label="Ver reseñas anteriores"
              className="hidden sm:flex absolute left-1 top-1/2 -translate-y-1/2 z-10 h-10 w-10 items-center justify-center rounded-full border border-humo bg-superficie text-tinta shadow-md transition hover:scale-105 hover:border-morado"
            >
              ‹
            </button>

            <div
              ref={scrollerRef}
              className="flex gap-4 overflow-x-auto pb-2 snap-x snap-mandatory scroll-smooth px-0.5 sm:px-6"
              style={{ scrollbarWidth: "thin" }}
            >
              {mergedItems.map((rev) => {
                const likes = likeOverrides[rev.id] ?? rev.likes_count;
                const liked = likedIds.has(rev.id);
                const isFb = rev.source === "facebook_marketplace";
                return (
                  <article
                    key={rev.id}
                    className="snap-start flex min-w-[285px] max-w-[330px] sm:min-w-[320px] shrink-0 flex-col justify-between rounded-2xl border border-humo bg-superficie p-4 shadow-sm"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <AvatarResena name={rev.author_name} url={rev.author_avatar_url} />
                          <div className="min-w-0">
                            <p className="truncate text-[15px] font-bold text-tinta leading-tight">
                              {rev.author_name}
                            </p>
                            {rev.review_date_label && (
                              <p className="text-xs text-tinta-suave mt-0.5">
                                {rev.review_date_label}
                              </p>
                            )}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isFb
                              ? "bg-blue-500/10 text-blue-700"
                              : "bg-morado-tenue text-morado-texto"
                          }`}
                          title={isFb ? "Calificación sincronizada desde Facebook Marketplace" : "Calificación dejada en la tienda web"}
                        >
                          {isFb ? "Marketplace" : "Web"}
                        </span>
                      </div>

                      <EstrellasVisual valor={rev.rating} />

                      {rev.highlights && rev.highlights.length > 0 && (
                        <p className="text-[13px] leading-snug text-tinta-suave">
                          <span className="font-semibold text-tinta">Destacados:</span>{" "}
                          {rev.highlights.join(" · ")}
                        </p>
                      )}

                      {rev.comment && (
                        <p className="text-sm leading-relaxed text-tinta">
                          “{rev.comment}”
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-humo/60 pt-2.5 text-xs">
                      <button
                        type="button"
                        onClick={() => handleLike(rev)}
                        disabled={liked}
                        className={`font-semibold transition-colors ${
                          liked
                            ? "text-blue-600 cursor-default"
                            : "text-tinta-suave hover:text-blue-600"
                        }`}
                      >
                        {liked ? "Te gustó" : "Me gusta"}
                      </button>
                      <span className="inline-flex items-center gap-1 font-semibold text-tinta-suave">
                        <span
                          aria-hidden
                          className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-[10px] text-white"
                        >
                          👍
                        </span>
                        {likes}
                      </span>
                    </div>
                  </article>
                );
              })}

              {hasMore && (
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="snap-start flex min-w-[200px] shrink-0 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-morado/40 bg-morado-tenue/40 p-5 text-center text-sm font-bold text-morado-texto transition hover:bg-morado-tenue disabled:opacity-60"
                >
                  <span className="text-2xl">{loadingMore ? "⟳" : "➕"}</span>
                  <span>{loadingMore ? "Cargando más…" : "Ver más reseñas"}</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => scrollByCards(1)}
              aria-label="Ver más reseñas"
              className="hidden sm:flex absolute right-1 top-1/2 -translate-y-1/2 z-10 h-10 w-10 items-center justify-center rounded-full border border-humo bg-superficie text-tinta shadow-md transition hover:scale-105 hover:border-morado"
            >
              ›
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
