import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { api } from "../api/client";
import Alpaca from "../components/Alpaca";
import { Aviso } from "../components/ui";
import { clp } from "../lib/format";
import {
  mensajeError,
  type CanalEstadoProducto,
  type Categoria,
  type Pagina,
  type ProductoAdmin,
  type SaleMode,
  type TomoLote,
} from "./admin/comun";
import EditorTomosLote from "./admin/EditorTomosLote";
import MensajesTab from "./admin/MensajesTab";
import MonitoreoTab from "./admin/MonitoreoTab";
import WhatsAppTab from "./admin/WhatsAppTab";
import TelegramTab from "./admin/TelegramTab";

/* ── Tipos ─────────────────────────────────────────────────── */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type MobileTab = "productos" | "nuevo" | "mensajes" | "monitor";
type FiltroFB = "all" | "on_fb" | "not_on_fb" | "on_ig" | "not_on_ig";

interface BorradorMovil {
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

const BORRADOR_VACIO: BorradorMovil = {
  sku: "",
  title: "",
  author: "",
  publisher: "",
  isbn: "",
  description: "",
  price: "",
  category_id: "",
  stock: "1",
  cover_url: "",
};

const MAX_MB = 2;
const COMPRESS_THRESHOLD_BYTES = Math.round(1.7 * 1024 * 1024);

function aBorrador(p: ProductoAdmin): BorradorMovil {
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

/**
 * Comprime fotos grandes tomadas con la cámara del celular Android
 * para respetar siempre el límite de 2 MB del backend.
 */
async function compressImageForMobile(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size <= COMPRESS_THRESHOLD_BYTES) {
    return file;
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 1600;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          return resolve(file);
        }
        ctx.drawImage(img, 0, 0, width, height);

        const toBlobAt = (quality: number) =>
          new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", quality));

        void (async () => {
          let blob = await toBlobAt(0.85);
          if (blob && blob.size > COMPRESS_THRESHOLD_BYTES) {
            blob = await toBlobAt(0.72);
          }
          if (blob && blob.size > COMPRESS_THRESHOLD_BYTES) {
            blob = await toBlobAt(0.58);
          }
          URL.revokeObjectURL(objectUrl);
          if (!blob) return resolve(file);
          const baseName = file.name.replace(/\.[^.]+$/, "") || "foto";
          resolve(new File([blob], `${baseName}.jpg`, { type: "image/jpeg" }));
        })();
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/* ── Badges compactos de canales ───────────────────────────── */

function MobileChannelBadges({ channels }: { channels?: Record<string, CanalEstadoProducto> }) {
  const mp = channels?.marketplace;
  const fp = channels?.facebook_page;
  const ig = channels?.instagram;

  const fbUrl =
    mp?.status === "published" && mp.url
      ? mp.url
      : fp?.status === "published" && fp.url
        ? fp.url
        : null;
  const fbPublished = mp?.status === "published" || fp?.status === "published";
  const fbQueued = mp?.status === "queued" || mp?.status === "edit_queued";

  return (
    <div className="flex flex-wrap items-center gap-1 mt-1.5">
      {mp?.status === "sold" ? (
        <span className="rounded-full bg-emerald-500/15 text-emerald-700 px-2 py-0.5 text-[10px] font-bold">
          🏷️ Vendido FB
        </span>
      ) : mp?.status === "sold_queued" ? (
        <span className="rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[10px] font-bold">
          ⏳ Vendiendo FB
        </span>
      ) : fbPublished ? (
        <a
          href={fbUrl || "https://www.facebook.com/marketplace/profile/1146411844/"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#1877F2]/15 text-[#1877F2] px-2 py-0.5 text-[10px] font-bold"
        >
          FB ↗
        </a>
      ) : fbQueued ? (
        <span className="rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[10px] font-bold">
          ⏳ FB
        </span>
      ) : (
        <span className="rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[10px] font-medium">
          Sin FB
        </span>
      )}

      {fp?.status === "published" ? (
        <span className="rounded-full bg-indigo-500/15 text-indigo-700 px-2 py-0.5 text-[10px] font-bold">
          Pág. FB
        </span>
      ) : fp?.status === "queued" || fp?.status === "edit_queued" ? (
        <span className="rounded-full bg-indigo-500/10 text-indigo-700 px-2 py-0.5 text-[10px] font-bold">
          ⏳ Pág. FB
        </span>
      ) : null}

      {ig?.status === "published" ? (
        <a
          href={ig.url || "https://www.instagram.com/alpacachino_store/"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-pink-500/15 text-pink-600 px-2 py-0.5 text-[10px] font-bold"
        >
          IG ↗
        </a>
      ) : ig?.status === "queued" || ig?.status === "edit_queued" ? (
        <span className="rounded-full bg-pink-500/10 text-pink-600 px-2 py-0.5 text-[10px] font-bold">
          ⏳ IG
        </span>
      ) : (
        <span className="rounded-full bg-nube-hondo text-tinta-suave px-2 py-0.5 text-[10px] font-medium">
          Sin IG
        </span>
      )}

      {channels?.yapo?.status === "published" ? (
        <a
          href={channels.yapo.url || "https://www.yapo.cl/my-ads"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#FF6600]/15 text-[#FF6600] px-2 py-0.5 text-[10px] font-bold"
        >
          Yapo ↗
        </a>
      ) : channels?.yapo?.status === "queued" || channels?.yapo?.status === "edit_queued" ? (
        <span className="rounded-full bg-[#FF6600]/10 text-[#FF6600] px-2 py-0.5 text-[10px] font-bold">
          ⏳ Yapo
        </span>
      ) : null}

      {channels?.pulga?.status === "published" ? (
        <a
          href={channels.pulga.url || "https://pulga.cl/"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#00A884]/15 text-[#00A884] px-2 py-0.5 text-[10px] font-bold"
        >
          Pulga ↗
        </a>
      ) : channels?.pulga?.status === "queued" || channels?.pulga?.status === "edit_queued" ? (
        <span className="rounded-full bg-[#00A884]/10 text-[#00A884] px-2 py-0.5 text-[10px] font-bold">
          ⏳ Pulga
        </span>
      ) : null}

      {channels?.amazon?.status === "published" ? (
        <a
          href={channels.amazon.url || "https://sellercentral.amazon.com/"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#232F3E] text-[#FF9900] px-2 py-0.5 text-[10px] font-bold"
        >
          AMZ ↗
        </a>
      ) : channels?.amazon?.status === "sold_manual" || channels?.amazon?.status === "delete_manual" ? (
        <span className="rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 text-[10px] font-bold">
          ⚠️ AMZ
        </span>
      ) : null}

      {channels?.tiktok?.status === "published" ? (
        <a
          href={channels.tiktok.url || "https://www.tiktok.com/@alpacachino_store"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-black/10 text-tinta px-2 py-0.5 text-[10px] font-bold"
        >
          TT ↗
        </a>
      ) : channels?.tiktok?.status === "queued" ? (
        <span className="rounded-full bg-black/5 text-tinta-suave px-2 py-0.5 text-[10px] font-bold">
          ⏳ TT
        </span>
      ) : null}
    </div>
  );
}

/* ── Editor / Creador móvil full-screen ────────────────────── */

function MobileProductEditor({
  producto,
  pcOnline,
  onClose,
  onSaved,
}: {
  producto: ProductoAdmin | null;
  pcOnline: boolean;
  onClose: () => void;
  onSaved: (msg: string, tono?: "ok" | "atencion" | "error") => void;
}) {
  const editando = producto !== null;
  const [b, setB] = useState<BorradorMovil>(producto ? aBorrador(producto) : BORRADOR_VACIO);
  const [extraImages, setExtraImages] = useState<string[]>(producto?.extra_images ?? []);
  const [lotItems, setLotItems] = useState<TomoLote[]>(producto?.lot_items ?? []);
  const [saleMode, setSaleMode] = useState<SaleMode>(
    producto?.sale_mode ?? (producto?.sell_separately === false ? "lot_only" : "separable")
  );
  const sellSeparately = saleMode !== "lot_only";
  const [syncFacebook, setSyncFacebook] = useState(true);
  const [syncInstagram, setSyncInstagram] = useState(true);
  const [syncYapo, setSyncYapo] = useState(true);
  const [syncPulga, setSyncPulga] = useState(true);
  const [syncAmazon, setSyncAmazon] = useState(true);
  const [publishFacebook, setPublishFacebook] = useState(false);
  const [publishInstagram, setPublishInstagram] = useState(false);
  const [publishYapo, setPublishYapo] = useState(false);
  const [publishPulga, setPublishPulga] = useState(false);
  const [showTomos, setShowTomos] = useState(false);
  const [showSeriesInfo, setShowSeriesInfo] = useState(false);
  const [buscandoInfo, setBuscandoInfo] = useState(false);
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

  const [archivo, setArchivo] = useState<File | null>(null);
  const [comprimiendo, setComprimiendo] = useState(false);
  const [subiendoExtra, setSubiendoExtra] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputCamara = useRef<HTMLInputElement>(null);
  const inputGaleria = useRef<HTMLInputElement>(null);
  const inputExtra = useRef<HTMLInputElement>(null);

  const vistaPrevia = useMemo(() => (archivo ? URL.createObjectURL(archivo) : null), [archivo]);
  useEffect(() => {
    return () => {
      if (vistaPrevia) URL.revokeObjectURL(vistaPrevia);
    };
  }, [vistaPrevia]);

  const { data: categorias } = useQuery({
    queryKey: ["admin-categorias-activas"],
    queryFn: async () => (await api.get("/products/categories")).data as Categoria[],
  });

  const campo = (k: keyof BorradorMovil) => ({
    value: b[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setB((prev) => ({ ...prev, [k]: e.target.value })),
  });

  const ajustarPrecio = (delta: number) => {
    setB((prev) => {
      const cur = Math.max(0, Math.round(Number(prev.price) || 0));
      return { ...prev, price: String(Math.max(0, cur + delta)) };
    });
  };

  const elegirPortada = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setComprimiendo(true);
    try {
      const optimizado = await compressImageForMobile(file);
      if (optimizado.size > MAX_MB * 1024 * 1024) {
        setError(`Incluso comprimida, la foto supera ${MAX_MB} MB. Prueba otra foto.`);
        return;
      }
      setArchivo(optimizado);
    } catch {
      setError("No se pudo procesar la foto seleccionada.");
    } finally {
      setComprimiendo(false);
      if (inputCamara.current) inputCamara.current.value = "";
      if (inputGaleria.current) inputGaleria.current.value = "";
    }
  };

  const subirFotosExtra = async (filesList: FileList | null) => {
    if (!filesList || filesList.length === 0) return;
    setError(null);
    setSubiendoExtra(true);
    try {
      const rawArr = Array.from(filesList).slice(0, 9);
      const optimizados: File[] = [];
      for (const f of rawArr) {
        const comp = await compressImageForMobile(f);
        if (comp.size > MAX_MB * 1024 * 1024) {
          setError(`La foto «${f.name}» sigue superando ${MAX_MB} MB tras comprimirla.`);
          return;
        }
        optimizados.push(comp);
      }

      const fd = new FormData();
      optimizados.forEach((f) => fd.append("files", f));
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

  const hacerPrincipal = (idx: number) => {
    const chosen = extraImages[idx];
    if (!chosen) return;
    const prevCover = b.cover_url.trim();
    setB((prev) => ({ ...prev, cover_url: chosen }));
    setExtraImages((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (prevCover && prevCover !== chosen && !next.includes(prevCover)) {
        return [prevCover, ...next].slice(0, 9);
      }
      return next;
    });
  };

  const buscarInfoAuto = async () => {
    if (!b.title.trim()) {
      setError("Escribe primero el título para buscar info de la serie.");
      return;
    }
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
  };

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const precio = Number(b.price);
    if (!b.title.trim()) return setError("Falta el título del producto.");
    if (!editando && !b.sku.trim()) return setError("Falta el SKU.");
    if (!Number.isFinite(precio) || precio < 0 || b.price === "") {
      return setError("Ingresa un precio válido.");
    }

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
      total_volumes: seriesInfo.total_volumes
        ? Math.max(1, Number(seriesInfo.total_volumes) || 1)
        : null,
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
        });
        id = res.data.id;
      }
    } catch (err) {
      setGuardando(false);
      return setError(mensajeError(err, "No se pudo guardar el producto."));
    }

    if (archivo) {
      try {
        const datos = new FormData();
        datos.append("file", archivo);
        await api.post(`/products/admin/${id}/cover`, datos);
      } catch (err) {
        setGuardando(false);
        return onSaved(
          `Guardado, pero la portada no se subió: ${mensajeError(err, "error desconocido")}`,
          "atencion",
        );
      }
    }

    setGuardando(false);
    if (editando) {
      const destinos = ["Web + Drive"];
      if (syncFacebook) destinos.push("Facebook");
      if (syncInstagram) destinos.push("Instagram");
      if (syncYapo) destinos.push("Yapo.cl");
      if (syncPulga) destinos.push("Pulga.cl");
      const notaPc =
        (syncFacebook || syncInstagram || syncYapo || syncPulga) && !pcOnline
          ? " (en cola hasta que el PC de casa esté online)"
          : "";
      onSaved(
        `✅ «${b.title.trim()}» actualizado en: ${destinos.join(", ")}${notaPc}.`,
        (syncFacebook || syncInstagram || syncYapo || syncPulga) && !pcOnline ? "atencion" : "ok",
      );
    } else {
      const colas = [
        publishFacebook ? "Facebook Marketplace" : "",
        publishInstagram ? "Instagram" : "",
        publishYapo ? "Yapo.cl" : "",
        publishPulga ? "Pulga.cl" : "",
      ].filter(Boolean);
      onSaved(
        `✅ «${b.title.trim()}» creado en Web + Drive${colas.length ? ` y encolado en ${colas.join(" + ")}` : ""}.`,
        "ok",
      );
    }
  };

  const portadaSrc = vistaPrevia ?? (b.cover_url || null);

  return (
    <form onSubmit={guardar} className="space-y-4 pb-28">
      {/* Encabezado del editor */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-extrabold truncate">
            {editando ? `Editar ${producto?.sku}` : "Nuevo producto"}
          </h2>
          {editando && (
            <p className="text-xs text-tinta-suave truncate">{producto?.title}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-humo bg-superficie px-3 py-2 text-xs font-semibold shrink-0"
        >
          ← Volver
        </button>
      </div>

      {error && <Aviso tono="error">{error}</Aviso>}

      {/* Bloque Portada + Cámara Android */}
      <section className="panel p-4 space-y-3">
        <p className="text-xs font-bold uppercase tracking-wide text-tinta-suave">
          Portada y fotos ({extraImages.length + (portadaSrc ? 1 : 0)}/10)
        </p>
        <div className="flex items-center gap-4">
          {portadaSrc ? (
            <img
              src={portadaSrc}
              alt="Portada"
              className="h-28 w-20 rounded-xl border border-humo object-cover shrink-0 bg-papel-hondo"
            />
          ) : (
            <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-xl border border-dashed border-humo bg-papel-hondo">
              <Alpaca className="h-8 w-8 text-humo" />
            </div>
          )}

          <div className="flex-1 grid gap-2">
            <label className="btn btn-primario !py-2.5 !px-3 text-sm justify-center cursor-pointer">
              {comprimiendo ? "Optimizando…" : "📷 Tomar foto"}
              <input
                ref={inputCamara}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                disabled={comprimiendo}
                onChange={(e) => void elegirPortada(e.target.files?.[0] ?? null)}
              />
            </label>

            <label className="btn btn-secundario !py-2.5 !px-3 text-sm justify-center cursor-pointer">
              🖼️ Elegir de galería
              <input
                ref={inputGaleria}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                disabled={comprimiendo}
                onChange={(e) => void elegirPortada(e.target.files?.[0] ?? null)}
              />
            </label>

            <label className="btn btn-secundario !py-2 !px-3 text-xs justify-center cursor-pointer">
              {subiendoExtra ? "Subiendo…" : "➕ Fotos extra (pack / lomo)"}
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
          </div>
        </div>

        <p className="text-[11px] text-tinta-suave">
          Las fotos grandes de la cámara se comprimen automáticamente para subir rápido.
        </p>

        {extraImages.length > 0 && (
          <div className="grid grid-cols-3 gap-2 pt-2 border-t border-humo">
            {extraImages.map((url, idx) => (
              <div key={`${url}-${idx}`} className="rounded-lg border border-humo bg-nube/60 p-1 space-y-1">
                <img src={url} alt="" className="h-20 w-full rounded object-cover" />
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="flex-1 rounded bg-superficie border border-humo py-1 text-[10px] font-bold"
                    onClick={() => hacerPrincipal(idx)}
                  >
                    ★ Portada
                  </button>
                  <button
                    type="button"
                    className="rounded bg-alerta-tenue px-2 py-1 text-[10px] font-bold text-alerta"
                    onClick={() => setExtraImages((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Campos principales táctiles */}
      <section className="panel p-4 space-y-3.5">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="etiqueta-campo" htmlFor="m-sku">SKU</label>
            <input
              id="m-sku"
              className="campo !py-3 !text-base"
              maxLength={40}
              disabled={editando}
              placeholder="ALP-0350"
              {...campo("sku")}
            />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="m-stock">
              {editando ? "Stock actual" : "Stock inicial"}
            </label>
            <input
              id="m-stock"
              type="number"
              inputMode="numeric"
              min={0}
              className="campo !py-3 !text-base"
              disabled={editando}
              {...campo("stock")}
            />
          </div>
        </div>

        <div>
          <label className="etiqueta-campo" htmlFor="m-titulo">Título</label>
          <input
            id="m-titulo"
            className="campo !py-3 !text-base"
            maxLength={200}
            placeholder="Ej: Berserk — Tomos 1 al 3"
            {...campo("title")}
          />
        </div>

        <div>
          <label className="etiqueta-campo" htmlFor="m-precio">Precio total (CLP)</label>
          <input
            id="m-precio"
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            className="campo !py-3 !text-lg font-bold"
            placeholder="15000"
            {...campo("price")}
          />
          <div className="mt-2 grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => ajustarPrecio(-1000)}
              className="rounded-xl border border-humo bg-nube py-2 text-xs font-bold active:scale-95"
            >
              -$1.000
            </button>
            <button
              type="button"
              onClick={() => ajustarPrecio(500)}
              className="rounded-xl border border-humo bg-nube py-2 text-xs font-bold active:scale-95"
            >
              +$500
            </button>
            <button
              type="button"
              onClick={() => ajustarPrecio(1000)}
              className="rounded-xl border border-humo bg-nube py-2 text-xs font-bold active:scale-95"
            >
              +$1.000
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="etiqueta-campo" htmlFor="m-editorial">Editorial</label>
            <input
              id="m-editorial"
              className="campo !py-3 !text-sm"
              maxLength={120}
              placeholder="Ivrea / Panini"
              {...campo("publisher")}
            />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="m-autor">Autor</label>
            <input
              id="m-autor"
              className="campo !py-3 !text-sm"
              maxLength={120}
              {...campo("author")}
            />
          </div>
        </div>

        <div>
          <label className="etiqueta-campo" htmlFor="m-cat">Categoría</label>
          <select id="m-cat" className="campo !py-3 !text-base" {...campo("category_id")}>
            <option value="">Sin categoría</option>
            {categorias?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="etiqueta-campo" htmlFor="m-desc">Descripción</label>
          <textarea
            id="m-desc"
            className="campo min-h-28 !text-sm"
            placeholder="Estado de los tomos, detalles, entrega o envíos…"
            {...campo("description")}
          />
        </div>
      </section>

      {/* Acordeón 1: Editor de tomos del lote y X rojas */}
      <section className="panel overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTomos((v) => !v)}
          className="w-full flex items-center justify-between px-4 py-3.5 text-left font-bold text-sm"
        >
          <span>📚 Tomos del lote y X de vendidos ({lotItems.length})</span>
          <span className="text-tinta-suave">{showTomos ? "▲" : "▼"}</span>
        </button>
        {showTomos && (
          <div className="px-3 pb-4 border-t border-humo pt-3 overflow-x-hidden">
            <EditorTomosLote
              tituloProducto={b.title}
              descripcionProducto={b.description}
              editorialProducto={b.publisher}
              precioLote={Number(b.price) || 0}
              coverUrl={vistaPrevia ?? producto?.original_cover_url ?? (b.cover_url || null)}
              items={lotItems}
              onChange={setLotItems}
              sellSeparately={sellSeparately}
              saleMode={saleMode}
              onChangeSaleMode={setSaleMode}
              onAplicarPrecioLote={(nuevoPrecio) =>
                setB((prev) => ({ ...prev, price: String(Math.round(nuevoPrecio)) }))
              }
              onAplicarEditorialLote={(nuevaEd) =>
                setB((prev) => ({ ...prev, publisher: nuevaEd }))
              }
              onAplicarTituloLote={(nuevoTitulo) =>
                setB((prev) => ({ ...prev, title: nuevoTitulo }))
              }
              onActualizarDescripcionCompleta={(nuevaDesc) =>
                setB((prev) => ({ ...prev, description: nuevaDesc }))
              }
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
          </div>
        )}
      </section>

      {/* Acordeón 2: Referencia Buscalibre e Info de la serie */}
      <section className="panel overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSeriesInfo((v) => !v)}
          className="w-full flex items-center justify-between px-4 py-3.5 text-left font-bold text-sm"
        >
          <span>📖 Info de la serie y Referencia Buscalibre</span>
          <span className="text-tinta-suave">{showSeriesInfo ? "▲" : "▼"}</span>
        </button>
        {showSeriesInfo && (
          <div className="px-4 pb-4 border-t border-humo pt-3 space-y-3">
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() =>
                  setSeriesInfo((s) => ({
                    ...s,
                    include_ref_price_in_desc: !s.include_ref_price_in_desc,
                  }))
                }
                className={`w-full rounded-xl py-3 px-4 text-sm font-bold transition-colors ${
                  seriesInfo.include_ref_price_in_desc
                    ? "bg-exito text-white"
                    : "bg-nube-hondo text-tinta-suave"
                }`}
              >
                💰 Referencia Buscalibre: {seriesInfo.include_ref_price_in_desc ? "SÍ" : "NO"}
              </button>

              <button
                type="button"
                onClick={() =>
                  setSeriesInfo((s) => ({
                    ...s,
                    include_series_info_in_desc: !s.include_series_info_in_desc,
                  }))
                }
                className={`w-full rounded-xl py-3 px-4 text-sm font-bold transition-colors ${
                  seriesInfo.include_series_info_in_desc
                    ? "bg-morado text-white"
                    : "bg-nube-hondo text-tinta-suave"
                }`}
              >
                📖 Info de la serie / tomo: {seriesInfo.include_series_info_in_desc ? "SÍ" : "NO"}
              </button>

              <button
                type="button"
                disabled={buscandoInfo || !b.title.trim()}
                onClick={() => void buscarInfoAuto()}
                className="btn btn-secundario !py-2.5 text-sm justify-center"
              >
                {buscandoInfo ? "Buscando…" : "🔍 Buscar info automática"}
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase text-tinta-suave mb-1">
                Sinopsis breve
              </label>
              <textarea
                rows={3}
                className="campo !text-xs"
                value={seriesInfo.synopsis}
                onChange={(e) => setSeriesInfo((s) => ({ ...s, synopsis: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-tinta-suave mb-1">
                  Géneros
                </label>
                <input
                  className="campo !py-2 !text-xs"
                  value={seriesInfo.genres}
                  onChange={(e) => setSeriesInfo((s) => ({ ...s, genres: e.target.value }))}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-tinta-suave mb-1">
                  Región
                </label>
                <input
                  className="campo !py-2 !text-xs"
                  value={seriesInfo.edition_region}
                  onChange={(e) => setSeriesInfo((s) => ({ ...s, edition_region: e.target.value }))}
                  placeholder="Arg / Mex / Esp"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-tinta-suave mb-1">
                  Tomos totales
                </label>
                <input
                  type="number"
                  min={1}
                  className="campo !py-2 !text-xs"
                  value={seriesInfo.total_volumes}
                  onChange={(e) => setSeriesInfo((s) => ({ ...s, total_volumes: e.target.value }))}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-tinta-suave mb-1">
                  Estado
                </label>
                <input
                  className="campo !py-2 !text-xs"
                  value={seriesInfo.series_status}
                  onChange={(e) => setSeriesInfo((s) => ({ ...s, series_status: e.target.value }))}
                />
              </div>
            </div>

            <div className="space-y-2">
              <input
                type="url"
                className="campo !py-2 !text-xs font-mono"
                placeholder="Link Whakoom (https://...)"
                value={seriesInfo.whakoom_url}
                onChange={(e) => setSeriesInfo((s) => ({ ...s, whakoom_url: e.target.value }))}
              />
              <input
                type="url"
                className="campo !py-2 !text-xs font-mono"
                placeholder="Link Listado Manga (https://...)"
                value={seriesInfo.listadomanga_url}
                onChange={(e) => setSeriesInfo((s) => ({ ...s, listadomanga_url: e.target.value }))}
              />
              <input
                type="url"
                className="campo !py-2 !text-xs font-mono"
                placeholder="Link Cómics DB (https://...)"
                value={seriesInfo.comics_db_url}
                onChange={(e) => setSeriesInfo((s) => ({ ...s, comics_db_url: e.target.value }))}
              />
            </div>
          </div>
        )}
      </section>

      {/* Selector destacado de plataformas a sincronizar */}
      <section className="panel p-4 space-y-2.5 border-2 border-morado/30">
        <p className="text-xs font-bold uppercase tracking-wide text-morado-texto">
          {editando ? "Plataformas a sincronizar al guardar" : "Publicar automáticamente al crear"}
        </p>

        {editando ? (
          <>
            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#1877F2]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#1877F2]"
                checked={syncFacebook}
                onChange={(e) => setSyncFacebook(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">📘 Facebook (Marketplace + Página FB)</b>
                <span className="text-xs text-tinta-suave">
                  Sincroniza título, precio, descripción y fotos (incluidas X de vendidos).
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-pink-500/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-pink-600"
                checked={syncInstagram}
                onChange={(e) => setSyncInstagram(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">📸 Instagram (@alpacachino_store)</b>
                <span className="text-xs text-tinta-suave">
                  Actualiza caption o republica si cambiaste la portada o fotos extra.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#FF6600]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#FF6600]"
                checked={syncYapo}
                onChange={(e) => setSyncYapo(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">🟠 Yapo.cl</b>
                <span className="text-xs text-tinta-suave">
                  Actualiza título, precio, descripción y fotos del aviso publicado.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#00A884]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#00A884]"
                checked={syncPulga}
                onChange={(e) => setSyncPulga(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">🟢 Pulga.cl</b>
                <span className="text-xs text-tinta-suave">
                  Actualiza título, precio, descripción y fotos en Pulga.cl.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#FF9900]/10 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#FF9900]"
                checked={syncAmazon}
                onChange={(e) => setSyncAmazon(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">📦 Amazon Seller Central</b>
                <span className="text-xs text-tinta-suave">
                  Actualiza precio USD y stock vía SP-API (si está conectada).
                </span>
              </span>
            </label>
          </>
        ) : (
          <>
            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#1877F2]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#1877F2]"
                checked={publishFacebook}
                onChange={(e) => setPublishFacebook(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">📘 Encolar en Facebook Marketplace</b>
                <span className="text-xs text-tinta-suave">
                  Publicará portada + fotos extra (hasta 10).
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-pink-500/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-pink-600"
                checked={publishInstagram}
                onChange={(e) => setPublishInstagram(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">📸 Encolar en Instagram (@alpacachino_store)</b>
                <span className="text-xs text-tinta-suave">
                  Publicará foto o carrusel con formato de la tienda.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#FF6600]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#FF6600]"
                checked={publishYapo}
                onChange={(e) => setPublishYapo(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">🟠 Encolar en Yapo.cl</b>
                <span className="text-xs text-tinta-suave">
                  Deja el aviso en cola para publicarse en tu próxima corrida de Yapo.cl.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-xl border border-humo bg-[#00A884]/5 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 accent-[#00A884]"
                checked={publishPulga}
                onChange={(e) => setPublishPulga(e.target.checked)}
              />
              <span className="text-sm leading-snug">
                <b className="block text-tinta">🟢 Encolar en Pulga.cl</b>
                <span className="text-xs text-tinta-suave">
                  Deja la publicación en cola para tu próxima corrida de Pulga.cl.
                </span>
              </span>
            </label>
          </>
        )}

        <p className="text-[11px] text-tinta-suave pt-1">
          ☁️ Tienda Web y Google Drive se actualizan al instante. Facebook e Instagram se aplican vía tu PC de casa ({pcOnline ? "🟢 Online" : "⚪ En cola hasta que prenda"}).
        </p>
      </section>

      {/* Barra sticky inferior de acciones */}
      <div
        className="fixed bottom-0 inset-x-0 z-40 border-t border-humo bg-superficie/95 backdrop-blur px-4 pt-3 flex gap-2.5"
        style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}
      >
        <button
          type="button"
          onClick={onClose}
          disabled={guardando}
          className="btn btn-secundario !py-3.5 !px-4 text-sm font-bold"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={guardando || comprimiendo}
          className="btn btn-primario flex-1 !py-3.5 text-sm font-extrabold justify-center"
        >
          {guardando
            ? "Guardando…"
            : editando
              ? "💾 Guardar y Sincronizar"
              : "✨ Crear producto"}
        </button>
      </div>
    </form>
  );
}

/* ── App principal móvil (/app) ────────────────────────────── */

export default function MobileAdminApp() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<MobileTab>("productos");
  const [msgSource, setMsgSource] = useState<"redes" | "whatsapp" | "telegram">("redes");
  const [editando, setEditando] = useState<ProductoAdmin | null>(null);
  const [q, setQ] = useState("");
  const [fbFilter, setFbFilter] = useState<FiltroFB>("all");
  const [pagina, setPagina] = useState(1);
  const [vendiendoId, setVendiendoId] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(
    null,
  );
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [installed, setInstalled] = useState<boolean>(() => isStandaloneMode());

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
      setShowInstallHelp(false);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const { data: botState } = useQuery({
    queryKey: ["mobile-pc-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/marketplace-bot/state")).data as {
        pc_online?: boolean;
      },
    refetchInterval: 15000,
  });
  const pcOnline = Boolean(botState?.pc_online);

  const { data: inboxSummary } = useQuery({
    queryKey: ["admin-inbox-summary"],
    queryFn: async () => (await api.get("/inbox/admin/summary")).data as { total_badge?: number },
    refetchInterval: 15000,
  });
  const inboxBadge = inboxSummary?.total_badge ?? 0;

  const {
    data: productosData,
    isLoading: cargandoProductos,
    isFetching: actualizandoProductos,
    error: errorProductos,
    refetch: refetchProductos,
  } = useQuery({
    queryKey: ["admin-productos", q, fbFilter, pagina],
    queryFn: async () => {
      const res = await api.get("/products/admin", {
        params: {
          page: pagina,
          size: 20,
          ...(fbFilter !== "all" ? { fb_status: fbFilter } : {}),
          ...(q.trim() ? { q: q.trim() } : {}),
        },
      });
      return res.data as Pagina<ProductoAdmin>;
    },
    enabled: tab === "productos" && editando === null,
  });

  const invalidarTodo = () => {
    qc.invalidateQueries({ queryKey: ["admin-productos"] });
    qc.invalidateQueries({ queryKey: ["admin-channels-matrix"] });
    qc.invalidateQueries({ queryKey: ["admin-catalog-sync-summary"] });
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["home-novedades"] });
    qc.invalidateQueries({ queryKey: ["product"] });
    qc.invalidateQueries({ queryKey: ["admin-dashboard"] });
  };

  const marcarVendido = useMutation({
    mutationFn: async (p: ProductoAdmin) => {
      setVendiendoId(p.id);
      const res = await api.post(`/products/admin/${p.id}/mark-sold`, {
        rate_buyer: true,
        rating_stars: 5,
      });
      return res.data as {
        sku: string;
        title: string;
        channels?: { pc_online?: boolean };
      };
    },
    onSuccess: (res) => {
      setVendiendoId(null);
      invalidarTodo();
      setAviso({
        tono: res.channels?.pc_online ? "ok" : "atencion",
        texto: `🏷️ «${res.title}» (${res.sku}) marcado como vendido en Web y Drive${
          res.channels?.pc_online
            ? " y enviado a FB + IG."
            : ". FB/IG quedarán listos apenas prenda el PC."
        }`,
      });
    },
    onError: (e) => {
      setVendiendoId(null);
      setAviso({
        tono: "error",
        texto: mensajeError(e, "No se pudo marcar como vendido."),
      });
    },
  });

  const confirmarVendido = (p: ProductoAdmin) => {
    const ok = window.confirm(
      `¿Marcar «${p.title}» (${p.sku}) como VENDIDO?\n\n` +
        "• Web: stock 0 y desactivado\n" +
        "• FB Marketplace: marcar vendido y calificar 5★ al comprador\n" +
        "• IG y Pág. FB: eliminar publicación\n" +
        "• Drive: mover a Vendidos",
    );
    if (ok) marcarVendido.mutate(p);
  };

  const manejarInstalar = async () => {
    if (installEvent) {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice.outcome === "accepted") {
        setInstalled(true);
      }
      setInstallEvent(null);
      return;
    }
    setShowInstallHelp((v) => !v);
  };

  const totalPaginas = productosData
    ? Math.max(1, Math.ceil(productosData.total / productosData.size))
    : 1;
  const summary = productosData?.summary;
  const enEditor = editando !== null || tab === "nuevo";

  const filtros: Array<{ id: FiltroFB; label: string; count?: number }> = [
    { id: "all", label: "Todos", count: summary?.total_active },
    { id: "on_fb", label: "En FB", count: summary?.on_facebook },
    { id: "not_on_fb", label: "Faltan FB", count: summary?.not_on_facebook },
    { id: "on_ig", label: "En IG", count: summary?.on_instagram },
    {
      id: "not_on_ig",
      label: "Faltan IG",
      count:
        summary != null
          ? Math.max(0, summary.total_active - summary.on_instagram)
          : undefined,
    },
  ];

  return (
    <div className="min-h-dvh bg-papel text-tinta flex flex-col">
      {/* Header sticky Android */}
      <header
        className="sticky top-0 z-30 bg-[#5b2ba6] text-white shadow-sm px-3 pb-2.5 flex items-center justify-between gap-2"
        style={{ paddingTop: "calc(0.6rem + env(safe-area-inset-top))" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/icon-192.png"
            alt="Alpacachino"
            className="h-8 w-8 rounded-lg object-cover shrink-0 border border-white/25"
          />
          <div className="min-w-0 leading-tight">
            <p className="font-display text-sm font-extrabold truncate">Alpacachino Admin</p>
            <button
              type="button"
              onClick={() => {
                setEditando(null);
                setTab("monitor");
              }}
              className="text-[11px] font-semibold text-white/90 flex items-center gap-1"
            >
              <span>{pcOnline ? "🟢 PC Casa Online" : "⚪ PC Offline"}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!installed && (
            <button
              type="button"
              onClick={() => void manejarInstalar()}
              className="rounded-lg bg-white text-[#5b2ba6] px-2.5 py-1.5 text-[11px] font-extrabold active:scale-95"
            >
              📲 Instalar
            </button>
          )}
          <Link
            to="/admin"
            title="Ir al panel de escritorio"
            className="rounded-lg bg-white/15 px-2.5 py-1.5 text-sm font-bold hover:bg-white/25"
          >
            🖥️
          </Link>
        </div>
      </header>

      {/* Guía rápida de instalación Android cuando no disparó beforeinstallprompt */}
      {showInstallHelp && !installed && (
        <div className="mx-3 mt-3 rounded-xl border border-morado/30 bg-superficie p-3 text-xs space-y-1.5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <b className="text-morado-texto">Cómo instalar en tu Android (Chrome):</b>
            <button
              type="button"
              onClick={() => setShowInstallHelp(false)}
              className="font-bold text-tinta-suave px-1"
            >
              ✕
            </button>
          </div>
          <ol className="list-decimal list-inside space-y-0.5 text-tinta-suave">
            <li>Toca el menú <b>⋮</b> (arriba a la derecha en Chrome).</li>
            <li>Elige <b>“Instalar aplicación”</b> o <b>“Agregar a pantalla principal”</b>.</li>
            <li>Abre <b>Alpacachino</b> desde tu inicio a pantalla completa.</li>
          </ol>
        </div>
      )}

      {/* Contenido principal */}
      <main
        className={`flex-1 w-full max-w-2xl mx-auto px-3 pt-3 ${
          enEditor ? "pb-6" : "pb-24"
        } space-y-3 overflow-x-hidden`}
      >
        {aviso && (
          <div className="relative">
            <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => setAviso(null)}
              className="absolute right-2 top-2 rounded-md px-1.5 py-0.5 text-xs font-bold opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {/* Editor / Nuevo */}
        {editando !== null ? (
          <MobileProductEditor
            key={editando.id}
            producto={editando}
            pcOnline={pcOnline}
            onClose={() => setEditando(null)}
            onSaved={(msg, tono = "ok") => {
              setEditando(null);
              invalidarTodo();
              setAviso({ tono, texto: msg });
            }}
          />
        ) : tab === "nuevo" ? (
          <MobileProductEditor
            key="nuevo"
            producto={null}
            pcOnline={pcOnline}
            onClose={() => setTab("productos")}
            onSaved={(msg, tono = "ok") => {
              invalidarTodo();
              setTab("productos");
              setPagina(1);
              setAviso({ tono, texto: msg });
            }}
          />
        ) : tab === "productos" ? (
          <div className="space-y-3">
            {/* Buscador */}
            <div className="flex gap-2">
              <input
                type="search"
                className="campo !py-3 !text-base flex-1"
                placeholder="Buscar título, SKU o editorial…"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPagina(1);
                }}
              />
              <button
                type="button"
                onClick={() => void refetchProductos()}
                className="rounded-xl border border-humo bg-superficie px-3.5 text-base font-bold active:scale-95"
                title="Actualizar lista"
              >
                {actualizandoProductos ? "…" : "↻"}
              </button>
            </div>

            {/* Chips de filtro */}
            <div className="flex gap-2 overflow-x-auto pb-1 -mx-3 px-3">
              {filtros.map((f) => {
                const activo = fbFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFbFilter(f.id);
                      setPagina(1);
                    }}
                    className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-bold border transition-colors ${
                      activo
                        ? "bg-[#5b2ba6] text-white border-[#5b2ba6]"
                        : "bg-superficie text-tinta border-humo"
                    }`}
                  >
                    {f.label}
                    {f.count !== undefined ? ` (${f.count})` : ""}
                  </button>
                );
              })}
            </div>

            {/* Lista de productos */}
            {cargandoProductos ? (
              <div className="panel p-8 text-center text-sm text-tinta-suave">
                Cargando productos…
              </div>
            ) : errorProductos ? (
              <Aviso tono="error">No pudimos cargar el catálogo. Revisa tu conexión.</Aviso>
            ) : (productosData?.items.length ?? 0) === 0 ? (
              <div className="panel p-8 text-center text-sm text-tinta-suave">
                No hay productos que coincidan con la búsqueda.
              </div>
            ) : (
              <div className="space-y-2.5">
                {productosData?.items.map((p) => {
                  const precio = clp(Math.round(Number(p.price)));
                  const vendiendo = vendiendoId === p.id;
                  return (
                    <article key={p.id} className="panel p-3 space-y-2.5">
                      <div className="flex gap-3 items-start">
                        {p.cover_url ? (
                          <img
                            src={p.cover_url}
                            alt=""
                            className="h-22 w-16 rounded-lg border border-humo object-cover shrink-0 bg-papel-hondo"
                          />
                        ) : (
                          <div className="flex h-22 w-16 shrink-0 items-center justify-center rounded-lg border border-humo bg-papel-hondo">
                            <Alpaca className="h-6 w-6 text-humo" />
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          <h3 className="font-bold text-sm leading-snug line-clamp-2 text-tinta">
                            {p.title}
                          </h3>
                          <p className="text-[11px] text-tinta-suave truncate mt-0.5">
                            {p.sku}
                            {p.publisher ? ` · ${p.publisher}` : ""}
                          </p>
                          <div className="flex items-center justify-between gap-2 mt-1">
                            <span className="font-display text-base font-extrabold text-morado-texto">
                              {precio}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                p.is_active
                                  ? "bg-exito-tenue text-exito"
                                  : "bg-nube-hondo text-tinta-suave"
                              }`}
                            >
                              {p.is_active ? `Stock: ${p.inventory_quantity}` : "Inactivo"}
                            </span>
                          </div>
                          <MobileChannelBadges channels={p.channels} />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setEditando(p)}
                          className="btn btn-primario !min-h-[42px] !py-2 text-xs font-extrabold justify-center"
                        >
                          ✏️ Editar
                        </button>
                        <button
                          type="button"
                          disabled={vendiendo || !p.is_active}
                          onClick={() => confirmarVendido(p)}
                          className="btn btn-secundario !min-h-[42px] !py-2 text-xs font-bold justify-center disabled:opacity-50"
                        >
                          {vendiendo ? "Marcando…" : "🏷️ Vendido"}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Paginación móvil */}
            {totalPaginas > 1 && (
              <div className="flex items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  disabled={pagina <= 1}
                  onClick={() => {
                    setPagina((n) => Math.max(1, n - 1));
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="btn btn-secundario !py-2.5 !px-4 text-xs font-bold disabled:opacity-40"
                >
                  ← Anterior
                </button>
                <span className="text-xs font-semibold text-tinta-suave">
                  Página {pagina} de {totalPaginas}
                </span>
                <button
                  type="button"
                  disabled={pagina >= totalPaginas}
                  onClick={() => {
                    setPagina((n) => Math.min(totalPaginas, n + 1));
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="btn btn-secundario !py-2.5 !px-4 text-xs font-bold disabled:opacity-40"
                >
                  Siguiente →
                </button>
              </div>
            )}
          </div>
        ) : tab === "mensajes" ? (
          <div className="space-y-3 overflow-x-hidden">
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setMsgSource("redes")}
                className={`rounded-xl py-2.5 text-[11px] font-bold border transition-colors ${
                  msgSource === "redes"
                    ? "bg-[#5b2ba6] text-white border-[#5b2ba6]"
                    : "bg-superficie text-tinta border-humo"
                }`}
              >
                🌐 Redes
              </button>
              <button
                type="button"
                onClick={() => setMsgSource("whatsapp")}
                className={`rounded-xl py-2.5 text-[11px] font-bold border transition-colors ${
                  msgSource === "whatsapp"
                    ? "bg-[#128C7E] text-white border-[#128C7E]"
                    : "bg-superficie text-tinta border-humo"
                }`}
              >
                💚 WhatsApp
              </button>
              <button
                type="button"
                onClick={() => setMsgSource("telegram")}
                className={`rounded-xl py-2.5 text-[11px] font-bold border transition-colors ${
                  msgSource === "telegram"
                    ? "bg-[#0088cc] text-white border-[#0088cc]"
                    : "bg-superficie text-tinta border-humo"
                }`}
              >
                ✈️ Telegram
              </button>
            </div>
            {msgSource === "redes" ? (
              <MensajesTab />
            ) : msgSource === "whatsapp" ? (
              <WhatsAppTab compact />
            ) : (
              <TelegramTab compact />
            )}
          </div>
        ) : (
          <div className="overflow-x-hidden">
            <MonitoreoTab />
          </div>
        )}
      </main>

      {/* Barra de navegación inferior fija estilo Android */}
      {!enEditor && (
        <nav
          className="fixed bottom-0 inset-x-0 z-30 border-t border-humo bg-superficie/95 backdrop-blur grid grid-cols-4"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          {(
            [
              { id: "productos" as MobileTab, icon: "📦", label: "Productos" },
              { id: "nuevo" as MobileTab, icon: "➕", label: "Nuevo" },
              { id: "mensajes" as MobileTab, icon: "💬", label: "Mensajes", badge: inboxBadge },
              { id: "monitor" as MobileTab, icon: "📊", label: "Monitor" },
            ] as const
          ).map((item) => {
            const activo = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setEditando(null);
                  setTab(item.id);
                  window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
                }}
                className={`relative flex flex-col items-center justify-center py-2.5 text-[11px] font-bold transition-colors ${
                  activo ? "text-[#5b2ba6]" : "text-tinta-suave"
                }`}
              >
                <span className="text-lg leading-none">{item.icon}</span>
                <span className="mt-1">{item.label}</span>
                {"badge" in item && (item.badge ?? 0) > 0 && (
                  <span className="absolute top-1.5 right-5 rounded-full bg-alerta px-1.5 py-0.5 text-[9px] font-extrabold text-white leading-none">
                    {item.badge}
                  </span>
                )}
                {activo && (
                  <span className="absolute top-0 inset-x-5 h-0.5 rounded-full bg-[#5b2ba6]" />
                )}
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
