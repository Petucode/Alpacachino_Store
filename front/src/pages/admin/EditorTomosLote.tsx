import { useRef, useState } from "react";
import { api } from "../../api/client";
import { clp } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { mensajeError, type SaleMode, type TomoLote } from "./comun";

interface GeminiTraceEvent {
  ts?: string;
  stage: string;
  status: "running" | "ok" | "warn" | "error" | "info";
  message: string;
  progress?: number;
  model?: string;
}

const ESTADOS_TOMO = ["Nuevo", "Como nuevo", "Buen estado", "Con detalles"];
const IDIOMAS_TOMO = ["Español", "Inglés", "Japonés"];

const EDITORIALES_MANGA = [
  "Ivrea Arg",
  "Ivrea Esp",
  "Panini Mex",
  "Panini Arg",
  "Panini Esp",
  "Norma",
  "Planeta",
  "ECC",
  "Milky Way",
  "Ovni Press",
  "VIZ Media",
  "Seven Seas",
  "Kodansha",
  "Yen Press",
  "Glenat",
  "Kamite",
  "Distrito Manga",
  "Arechi",
  "Kemuri",
  "Tomodomo",
];

const EDITORIALES_COMIC = [
  "Image Comics",
  "DC Comics",
  "Marvel",
  "Vertigo",
  "Dark Horse",
  "IDW",
  "BOOM! Studios",
  "Valiant",
  "Unlimited",
  "Salvat",
  "DeBolsillo",
  "Astiberri",
  "La Cúpula",
  "Yermo",
  "Sins Entido",
  "Gadir",
  "Nadir",
  "Ominiky",
  "Deux",
];

const TODAS_EDITORIALES = [...EDITORIALES_MANGA, ...EDITORIALES_COMIC];
const EDITORIALES_INGLES = new Set([
  "viz media",
  "seven seas",
  "image comics",
  "kodansha",
  "yen press",
  "dark horse",
  "idw",
  "boom! studios",
]);

const OTRA_EDITORIAL_KEY = "__OTRA__";
const BUSCALIBRE_AFILIADO = "eca8fc2a1ffd96a20372";

function asegurarAfiliadoBuscalibre(rawUrl: string): string {
  const s = (rawUrl || "").trim();
  if (!s || !s.toLowerCase().includes("buscalibre")) return s;
  try {
    const u = new URL(s);
    u.searchParams.set("afiliado", BUSCALIBRE_AFILIADO);
    return u.toString();
  } catch {
    const sep = s.includes("?") ? "&" : "?";
    return s.includes("afiliado=") ? s : `${s}${sep}afiliado=${BUSCALIBRE_AFILIADO}`;
  }
}

function urlBusquedaBuscalibre(
  titulo: string,
  volumeLabel: string,
  publisher: string | null | undefined,
  language?: string | null
): string {
  const base = (titulo || "").split("—")[0].split(" - ")[0].replace(/\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*\d+.*$/i, "").trim();
  const numMatch = (volumeLabel || "").match(/(\d{1,3})/);
  const numRaw = numMatch ? numMatch[1] : "";
  const pubFirst = (publisher || "").split(" y ")[0].split(",")[0].trim();
  const pubClean = pubFirst.replace(/\b(?:arg|esp|mex|comics|manga|editorial)\b/gi, "").trim();
  const langHint = (language || "").toLowerCase().includes("ingl") ? "ingles" : "";
  const q = [base, numRaw, pubClean, langHint]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return `https://www.buscalibre.cl/libros/search?q=${encodeURIComponent(q)}&afiliado=${BUSCALIBRE_AFILIADO}`;
}

function sugerirPrecioUnitario(total: number, cantidad: number): number {
  if (!Number.isFinite(total) || total <= 0 || cantidad <= 0) return 0;
  return Math.max(500, Math.round(total / cantidad / 500) * 500);
}

function editorialesUnicas(items: TomoLote[]): string[] {
  const pool = items.filter((i) => !i.is_sold);
  const src = pool.length > 0 ? pool : items;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of src) {
    const raw = (it.publisher ?? "").trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(raw);
    }
  }
  return out;
}

export function combinarEditoriales(items: TomoLote[]): string {
  const pubs = editorialesUnicas(items);
  if (pubs.length === 0) return "";
  if (pubs.length === 1) return pubs[0];
  if (pubs.length === 2) return `${pubs[0]} y ${pubs[1]}`;
  return `${pubs.slice(0, -1).join(", ")} y ${pubs[pubs.length - 1]}`;
}

export function numeroDeTomo(label: string): number {
  const m = (label || "").match(/(\d{1,4})/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function fusionarTomosDePack(actuales: TomoLote[], nuevos: TomoLote[]): TomoLote[] {
  const seen = new Set<string>();
  const keyOf = (it: TomoLote) =>
    `${(it.volume_label || "").trim().toLowerCase()}|${(it.publisher || "").trim().toLowerCase()}`;

  const merged: TomoLote[] = [];
  for (const it of actuales) {
    const k = keyOf(it);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push({ ...it, photo_index: it.photo_index ?? 0 });
    }
  }
  for (const it of nuevos) {
    const k = keyOf(it);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push({ ...it, photo_index: it.photo_index ?? 0 });
    }
  }

  return merged
    .map((it, idx) => ({ it, idx, num: numeroDeTomo(it.volume_label) }))
    .sort((a, b) => (a.num !== b.num ? a.num - b.num : a.idx - b.idx))
    .map(({ it }, position) => ({ ...it, position }));
}

function extraerNumerosDeSegmento(seg: string): { pref: string; nums: string[] } | null {
  const pref = /\bvols?\.?\b/i.test(seg) ? "Vol" : "Tomo";
  const mRango = seg.match(/(\d{1,3})\s+(?:al|a|hasta)\s+(\d{1,3})/i);
  if (mRango) {
    const a = Number(mRango[1]);
    const b = Number(mRango[2]);
    if (a > 0 && b >= a && b - a <= 40) {
      const nums: string[] = [];
      for (let i = a; i <= b; i++) nums.push(String(i));
      return { pref, nums };
    }
  }
  const nums = Array.from(new Set(seg.match(/\d{1,3}/g) ?? []))
    .filter((n) => Number(n) > 0 && Number(n) < 300)
    .slice(0, 40);
  if (nums.length > 0) return { pref, nums };
  return null;
}

function normalizarNombreEditorial(raw: string): string {
  const low = raw.trim().toLowerCase();
  const match = TODAS_EDITORIALES.find((e) => e.toLowerCase() === low);
  if (match) return match;
  if (low === "ivrea") return "Ivrea Arg";
  if (low === "viz") return "VIZ Media";
  if (low === "image") return "Image Comics";
  if (low === "dc") return "DC Comics";
  if (low === "boom" || low === "boom studios") return "BOOM! Studios";
  if (low === "ovni") return "Ovni Press";
  if (low === "planeta comic" || low === "planeta cómic") return "Planeta";
  if (low === "panini") return "Panini";
  return raw.trim();
}

function detectarIdioma(titulo: string, publisher: string | null): string {
  const tLow = (titulo || "").toLowerCase();
  if (/\b(?:en\s+japon[eé]s|japon[eé]s|japanese)\b/.test(tLow)) return "Japonés";
  if (/\b(?:en\s+ingl[eé]s|ingl[eé]s|english)\b/.test(tLow)) return "Inglés";
  if (publisher && EDITORIALES_INGLES.has(publisher.trim().toLowerCase())) return "Inglés";
  return "Español";
}

export function detectarTomosDesdeTitulo(
  titulo: string,
  precioLote: number,
  editorialProducto: string,
  photoIndex = 0
): TomoLote[] {
  const t = titulo || "";
  const defaultPub = (editorialProducto || "").trim() || null;
  const detectados: { label: string; publisher: string | null }[] = [];

  // 1. Patrón "1 al 17 (Norma) y 18 al 20 (Panini Mex)"
  const pubParenRx = /((?:tomos?|vols?\.?\s*)?\d{1,3}(?:\s*(?:al|a|hasta|-|,|y)\s*\d{1,3})*)\s*\(([^)]{2,30})\)/gi;
  for (const m of t.matchAll(pubParenRx)) {
    const parsed = extraerNumerosDeSegmento(m[1]);
    const pub = normalizarNombreEditorial(m[2]);
    if (parsed && pub) {
      for (const n of parsed.nums) {
        detectados.push({ label: `${parsed.pref} ${n}`, publisher: pub });
      }
    }
  }

  // 2. Patrón "Ivrea Tomos 15-16 y VIZ Vol 1" / "ECC Tomos 1-2-3-5 e Ivrea Tomo 11" / "Image Comics Vol 1"
  if (detectados.length === 0) {
    const pubBeforeRx =
      /\b(Ivrea(?:\s+(?:Arg|Esp))?|Panini(?:\s+(?:Mex|Arg|Esp))?|Norma|Planeta(?:\s+C[oó]mic)?|ECC|Milky\s+Way|Ovni\s+Press|VIZ(?:\s+Media)?|Seven\s+Seas|Kodansha|Yen\s+Press|Image(?:\s+Comics)?|DC(?:\s+Comics)?|Marvel|Vertigo|Dark\s+Horse|IDW|BOOM!?\s+Studios?|Valiant|Unlimited|Salvat|DeBolsillo|Glenat|Kamite|Astiberri|Yermo|Deux)\s+(?:tomos?|vols?\.?|n[uú]meros?)\s*(\d{1,3}(?:\s*(?:al|a|hasta|-|,)\s*\d{1,3})*)/gi;
    for (const m of t.matchAll(pubBeforeRx)) {
      const pub = normalizarNombreEditorial(m[1]);
      const parsed = extraerNumerosDeSegmento(m[2]);
      if (parsed && pub) {
        const pref = /\bvols?\.?\b/i.test(m[0]) ? "Vol" : "Tomo";
        for (const n of parsed.nums) {
          detectados.push({ label: `${pref} ${n}`, publisher: pub });
        }
      }
    }
  }

  // 3. Rangos simples: "Tomos 1 al 10"
  if (detectados.length === 0) {
    const mRango = t.match(/\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*(\d{1,3})\s+(?:al|a|hasta)\s+(\d{1,3})\b/i);
    if (mRango) {
      const a = Number(mRango[1]);
      const b = Number(mRango[2]);
      if (a > 0 && b >= a && b - a <= 40) {
        for (let i = a; i <= b; i++) detectados.push({ label: `Tomo ${i}`, publisher: defaultPub });
      }
    }
  }

  // 4. Lista simple: "Tomos 1-2-3-4" o "Tomos 1, 2, 5"
  if (detectados.length === 0) {
    const mLista = t.match(/\b(?:tomos?|vols?\.?|n[uú]meros?)\s*([\d]+(?:\s*(?:[-,]|y)\s*\d+)+)\b/i);
    if (mLista) {
      const nums = Array.from(new Set(mLista[1].match(/\d+/g) ?? [])).slice(0, 40);
      for (const n of nums) detectados.push({ label: `Tomo ${n}`, publisher: defaultPub });
    }
  }

  // 5. Tomo / Vol individual
  if (detectados.length === 0) {
    const mUno = t.match(/\b(tomo|vol\.?)\s*(\d{1,3})\b/i);
    if (mUno) {
      const pref = mUno[1].toLowerCase().startsWith("vol") ? "Vol" : "Tomo";
      detectados.push({ label: `${pref} ${mUno[2]}`, publisher: defaultPub });
    }
  }

  if (detectados.length === 0) {
    detectados.push({ label: "Tomo único", publisher: defaultPub });
  }

  const unit = sugerirPrecioUnitario(precioLote, detectados.length);
  return detectados.map((d, position) => ({
    volume_label: d.label,
    publisher: d.publisher,
    language: detectarIdioma(titulo, d.publisher),
    unit_price: unit,
    condition: "Buen estado",
    details: null,
    is_sold: false,
    mark_x: null,
    mark_y: null,
    mark_size: 0.14,
    photo_index: photoIndex,
    position,
  }));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unirListaEs(partes: string[]): string {
  if (partes.length === 0) return "";
  if (partes.length === 1) return partes[0];
  if (partes.length === 2) return `${partes[0]} y ${partes[1]}`;
  return `${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}`;
}

export function formatearNumerosDisponibles(nums: number[]): string {
  const uniq = Array.from(new Set(nums.filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b);
  if (uniq.length === 0) return "";
  const segs: string[] = [];
  let i = 0;
  while (i < uniq.length) {
    const start = uniq[i];
    let end = start;
    while (i + 1 < uniq.length && uniq[i + 1] === end + 1) {
      i++;
      end = uniq[i];
    }
    const len = end - start + 1;
    if (len >= 3) {
      segs.push(`${start} al ${end}`);
    } else if (len === 2) {
      segs.push(String(start));
      segs.push(String(end));
    } else {
      segs.push(String(start));
    }
    i++;
  }
  return unirListaEs(segs);
}

function formatearGrupoTomos(grupo: TomoLote[], usarVol: boolean): string {
  const nums: number[] = [];
  const extras: string[] = [];
  for (const it of grupo) {
    const lbl = (it.volume_label || "").trim();
    const m = lbl.match(/(\d{1,3})/);
    if (m && /^\s*(?:tomos?|vols?\.?|n[uú]meros?|#)?\s*\d{1,3}\s*$/i.test(lbl)) {
      nums.push(Number(m[1]));
    } else if (lbl) {
      extras.push(lbl);
    }
  }
  const parts: string[] = [];
  if (nums.length > 0) {
    const uniqLen = new Set(nums).size;
    const pref = usarVol ? (uniqLen === 1 ? "Vol" : "Vols") : uniqLen === 1 ? "Tomo" : "Tomos";
    parts.push(`${pref} ${formatearNumerosDisponibles(nums)}`);
  }
  if (extras.length > 0) {
    parts.push(unirListaEs(extras));
  }
  return parts.join(" y ");
}

function formatearClausulaTomos(disponibles: TomoLote[], usarVol: boolean): string {
  if (disponibles.length === 0) return "";
  const pubs = editorialesUnicas(disponibles);
  const todosConPub = disponibles.every((it) => Boolean((it.publisher ?? "").trim()));
  if (pubs.length >= 2 && todosConPub) {
    const byPub = new Map<string, { label: string; items: TomoLote[] }>();
    for (const it of disponibles) {
      const pub = (it.publisher ?? "").trim();
      const key = pub.toLowerCase();
      if (!byPub.has(key)) byPub.set(key, { label: pub, items: [] });
      byPub.get(key)!.items.push(it);
    }
    const grupos = Array.from(byPub.values()).map(
      (g) => `${formatearGrupoTomos(g.items, usarVol)} (${g.label})`
    );
    return unirListaEs(grupos);
  }
  return formatearGrupoTomos(disponibles, usarVol);
}

const MULTI_PUB_CLAUSE_RX =
  /\b(?:tomos?|vols?\.?)\s+\d{1,3}(?:\s*(?:al|a|hasta|-|,|y)\s*\d{1,3})*\s*\([^)]{2,30}\)(?:\s*(?:,|y|e)\s*(?:(?:tomos?|vols?\.?)\s+)?\d{1,3}(?:\s*(?:al|a|hasta|-|,|y)\s*\d{1,3})*\s*\([^)]{2,30}\))+/i;
const STD_VOL_CLAUSE_RX =
  /\b(?:tomos?|vols?\.?|vol[uú]menes?|n[uú]meros?)\s*\d{1,3}(?:\s*(?:al|a|hasta|-|,|y)\s*\d{1,3})*\b/i;

function extraerClausulaVolumen(titulo: string): string | null {
  const m1 = titulo.match(MULTI_PUB_CLAUSE_RX);
  if (m1) return m1[0];
  const m2 = titulo.match(STD_VOL_CLAUSE_RX);
  if (m2) return m2[0];
  return null;
}

export function actualizarTituloConTomosDisponibles(tituloActual: string, items: TomoLote[]): string {
  const disponibles = items.filter((i) => !i.is_sold);
  if (items.length === 0 || disponibles.length === 0) return tituloActual;

  const usarVol = /\bvols?\.?\b/i.test(tituloActual) && !/\btomos?\b/i.test(tituloActual);
  const nuevaClausula = formatearClausulaTomos(disponibles, usarVol);
  if (!nuevaClausula) return tituloActual;

  const matchMulti = tituloActual.match(MULTI_PUB_CLAUSE_RX);
  if (matchMulti && matchMulti.index !== undefined) {
    const start = matchMulti.index;
    const end = start + matchMulti[0].length;
    const pubsDisp = editorialesUnicas(disponibles);
    const clausulaConPub =
      pubsDisp.length === 1 && !nuevaClausula.includes(`(${pubsDisp[0]})`)
        ? `${nuevaClausula} (${pubsDisp[0]})`
        : nuevaClausula;
    const replaced = `${tituloActual.slice(0, start)}${clausulaConPub}${tituloActual.slice(end)}`;
    return replaced.replace(/\s{2,}/g, " ").trim();
  }

  const matchStd = tituloActual.match(STD_VOL_CLAUSE_RX);
  if (matchStd && matchStd.index !== undefined) {
    const start = matchStd.index;
    const end = start + matchStd[0].length;
    const replaced = `${tituloActual.slice(0, start)}${nuevaClausula}${tituloActual.slice(end)}`;
    return replaced.replace(/\s{2,}/g, " ").trim();
  }

  return tituloActual;
}

export function construirTextoDescripcion(
  items: TomoLote[],
  precioLote: number,
  sellSeparately = true,
  saleMode?: SaleMode
): string {
  const disponibles = items.filter((i) => !i.is_sold);
  if (disponibles.length === 0) return "";
  const mode: SaleMode = saleMode ?? (sellSeparately ? "separable" : "lot_only");
  const pubs = editorialesUnicas(disponibles);
  const showUnitPrice = mode !== "lot_only" || disponibles.length <= 1;
  const lineas: string[] = ["Detalle por tomo:"];
  for (const it of disponibles) {
    const nombre = it.volume_label.trim() || "Tomo";
    const pub = (it.publisher ?? "").trim();
    const lang = (it.language ?? "Español").trim();
    const meta = [pub, lang && lang !== "Español" ? lang : ""].filter(Boolean);
    const metaStr = meta.length > 0 ? ` (${meta.join(" · ")})` : "";
    const precio = showUnitPrice && it.unit_price > 0 ? ` — ${clp(it.unit_price)}` : "";
    const estado = it.details?.trim()
      ? ` (${it.condition}: ${it.details.trim()})`
      : it.condition && it.condition !== "Buen estado"
        ? ` (${it.condition})`
        : "";
    lineas.push(`• ${nombre}${metaStr}${precio}${estado}`);
  }
  if (pubs.length >= 2) {
    lineas.push(`Editoriales: ${combinarEditoriales(disponibles)}`);
  }
  if (precioLote > 0 && disponibles.length > 1) {
    lineas.push(`Valor lote (${disponibles.length} disponibles): ${clp(precioLote)}`);
  }
  if (mode === "single_volume") {
    lineas.push("📘 Tomo único — Historia completa (venta individual).");
  } else if (disponibles.length > 1) {
    lineas.push(
      mode !== "lot_only"
        ? "✅ Disponibles juntos o por separado."
        : "⚠️ Solo se vende el lote completo (no se venden tomos por separado)."
    );
  }
  return lineas.join("\n");
}

function reemplazarBloqueDetallePorTomo(desc: string, nuevoBloque: string): string {
  const marker = "Detalle por tomo:";
  const idx = desc.indexOf(marker);
  if (idx === -1) {
    if (!nuevoBloque) return desc.trim();
    return desc.trim() ? `${desc.trim()}\n\n${nuevoBloque}` : nuevoBloque;
  }

  const before = desc.slice(0, idx).trimEnd();
  const afterAll = desc.slice(idx);
  const restMatch = afterAll.match(/\n\s*\n(?=(?:Referencia Buscalibre:|Sobre la serie:|[-‐—]{4,}|REGALOS Y MAS!))/i);
  const trailing = restMatch && restMatch.index !== undefined ? afterAll.slice(restMatch.index).trimStart() : "";

  const parts = [before, nuevoBloque, trailing].filter((p) => p && p.trim().length > 0);
  return parts.join("\n\n").trim();
}

export function actualizarDescripcionConTomos(
  descripcionActual: string,
  tituloAnterior: string,
  tituloNuevo: string,
  items: TomoLote[],
  precioLote: number,
  sellSeparately = true,
  saleMode?: SaleMode
): string {
  const vendidos = items.filter((i) => i.is_sold);
  const nuevoBloque = construirTextoDescripcion(items, precioLote, sellSeparately, saleMode);

  // Parte A: reemplazar/limpiar bloque "Detalle por tomo:" preservando secciones posteriores
  let out = descripcionActual || "";
  if (out.includes("Detalle por tomo:")) {
    out = reemplazarBloqueDetallePorTomo(out, nuevoBloque);
  }

  // Parte B: limpiar referencias al título anterior y a tomos vendidos en el resto del texto
  const marker = "Detalle por tomo:";
  const mIdx = out.indexOf(marker);
  let head = out;
  let mid = "";
  let tail = "";
  if (mIdx !== -1) {
    head = out.slice(0, mIdx);
    const rest = out.slice(mIdx);
    const restMatch = rest.match(/\n\s*\n(?=(?:Referencia Buscalibre:|Sobre la serie:|[-‐—]{4,}|REGALOS Y MAS!))/i);
    if (restMatch && restMatch.index !== undefined) {
      mid = rest.slice(0, restMatch.index);
      tail = rest.slice(restMatch.index);
    } else {
      mid = rest;
    }
  }

  const cleanTextSegment = (seg: string): string => {
    let s = seg;
    if (tituloAnterior && tituloNuevo && tituloAnterior !== tituloNuevo) {
      if (s.includes(tituloAnterior)) {
        s = s.split(tituloAnterior).join(tituloNuevo);
      }
      const oldClause = extraerClausulaVolumen(tituloAnterior);
      const newClause = extraerClausulaVolumen(tituloNuevo);
      if (oldClause && newClause && oldClause !== newClause) {
        const oldRx = new RegExp(escapeRegExp(oldClause), "gi");
        s = s.replace(oldRx, newClause);
      }
    }

    if (vendidos.length > 0) {
      const lines = s.split(/\r?\n/);
      const kept = lines.filter((line) => {
        for (const v of vendidos) {
          const lbl = (v.volume_label || "").trim();
          if (!lbl) continue;
          const esc = escapeRegExp(lbl);
          const bulletRx = new RegExp(`^\\s*[•\\-*]\\s*${esc}\\b`, "i");
          const namedRx = new RegExp(`^\\s*${esc}\\s*(?:—|-|:|\\()`, "i");
          if (bulletRx.test(line) || namedRx.test(line)) {
            return false;
          }
        }
        return true;
      });
      s = kept.join("\n");
    }
    return s;
  };

  const result = `${cleanTextSegment(head)}${mid}${tail}`
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return result;
}

function esEditorialConocida(val: string | null | undefined): boolean {
  if (!val || !val.trim()) return true;
  return TODAS_EDITORIALES.includes(val.trim());
}

export default function EditorTomosLote({
  tituloProducto,
  descripcionProducto,
  editorialProducto,
  precioLote,
  coverUrl,
  photoUrls,
  items,
  onChange,
  sellSeparately = true,
  onChangeSellSeparately,
  saleMode,
  onChangeSaleMode,
  onAplicarPrecioLote,
  onAplicarEditorialLote,
  onAplicarTituloLote,
  onAplicarAutor,
  onActualizarDescripcionCompleta,
  onCopiarADescripcion,
  onDetectarTodosLosTomos,
}: {
  tituloProducto: string;
  descripcionProducto?: string;
  editorialProducto: string;
  precioLote: number;
  coverUrl: string | null;
  photoUrls?: string[];
  items: TomoLote[];
  onChange: (next: TomoLote[]) => void;
  sellSeparately?: boolean;
  onChangeSellSeparately?: (val: boolean) => void;
  saleMode?: SaleMode;
  onChangeSaleMode?: (val: SaleMode) => void;
  onAplicarPrecioLote: (nuevoPrecio: number) => void;
  onAplicarEditorialLote: (nuevaEditorial: string) => void;
  onAplicarTituloLote?: (nuevoTitulo: string) => void;
  onAplicarAutor?: (nuevoAutor: string) => void;
  onActualizarDescripcionCompleta?: (nuevaDescripcion: string) => void;
  onCopiarADescripcion: (texto: string) => void;
  onDetectarTodosLosTomos?: () => void;
}) {
  const [ubicandoIdx, setUbicandoIdx] = useState<number | null>(null);
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);
  const [tamanoDefault, setTamanoDefault] = useState(0.14);
  const [customPubIdx, setCustomPubIdx] = useState<Set<number>>(new Set());
  const [autoSyncTexto, setAutoSyncTexto] = useState(true);
  const [analizandoFotos, setAnalizandoFotos] = useState(false);
  const [buscandoBuscalibre, setBuscandoBuscalibre] = useState(false);
  const [avisoGemini, setAvisoGemini] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [geminiTrace, setGeminiTrace] = useState<GeminiTraceEvent[]>([]);
  const [geminiProgress, setGeminiProgress] = useState(0);
  const [showTrace, setShowTrace] = useState(false);
  const imgRef = useRef<HTMLDivElement>(null);

  const allPhotos = (photoUrls && photoUrls.length > 0 ? photoUrls : coverUrl ? [coverUrl] : []).filter(
    (u): u is string => Boolean(u && u.trim())
  );
  const safePhotoIdx = allPhotos.length > 0 ? Math.min(activePhotoIdx, allPhotos.length - 1) : 0;
  const currentPhotoUrl = allPhotos[safePhotoIdx] ?? null;

  const disponibles = items.filter((i) => !i.is_sold);
  const vendidos = items.filter((i) => i.is_sold);
  const sumaDisponibles = disponibles.reduce((acc, i) => acc + (Number(i.unit_price) || 0), 0);
  const refTotalDisponibles = disponibles.reduce((acc, i) => acc + (Number(i.ref_price) || 0), 0);
  const ahorroPct =
    refTotalDisponibles > 0 && precioLote > 0 && refTotalDisponibles > precioLote
      ? Math.round(((refTotalDisponibles - precioLote) / refTotalDisponibles) * 100)
      : 0;
  const pubsUnicas = editorialesUnicas(items);
  const editorialCombinada = combinarEditoriales(items);

  const effectiveSaleMode: SaleMode = saleMode ?? (sellSeparately ? "separable" : "lot_only");

  const sincronizarTituloYDescripcion = (
    nextItems: TomoLote[],
    nextSellSep = effectiveSaleMode !== "lot_only",
    nextSaleMode: SaleMode = effectiveSaleMode
  ) => {
    const nuevoTitulo = actualizarTituloConTomosDisponibles(tituloProducto, nextItems);
    if (onAplicarTituloLote && nuevoTitulo !== tituloProducto) {
      onAplicarTituloLote(nuevoTitulo);
    }
    if (onActualizarDescripcionCompleta && descripcionProducto !== undefined) {
      const nuevaDesc = actualizarDescripcionConTomos(
        descripcionProducto,
        tituloProducto,
        nuevoTitulo,
        nextItems,
        precioLote,
        nextSellSep,
        nextSaleMode
      );
      if (nuevaDesc !== descripcionProducto) {
        onActualizarDescripcionCompleta(nuevaDesc);
      }
    } else if (descripcionProducto?.includes("Detalle por tomo:")) {
      onCopiarADescripcion(construirTextoDescripcion(nextItems, precioLote, nextSellSep, nextSaleMode));
    }
  };

  const aplicarModalidad = (nextMode: SaleMode) => {
    onChangeSaleMode?.(nextMode);
    onChangeSellSeparately?.(nextMode !== "lot_only");
    if (autoSyncTexto && items.length > 0) {
      sincronizarTituloYDescripcion(items, nextMode !== "lot_only", nextMode);
    }
  };

  const aplicarCambios = (next: TomoLote[], syncPubSiMultiple = true) => {
    onChange(next);
    if (syncPubSiMultiple) {
      const pubs = editorialesUnicas(next);
      if (pubs.length >= 2) {
        onAplicarEditorialLote(combinarEditoriales(next));
      }
    }
  };

  const actualizar = (idx: number, patch: Partial<TomoLote>, syncTexto = false) => {
    const next = items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    aplicarCambios(next, "publisher" in patch || "is_sold" in patch);
    if (syncTexto && autoSyncTexto) {
      sincronizarTituloYDescripcion(next);
    }
  };

  const agregarTomo = () => {
    const nextNum = items.length + 1;
    const defPub = (editorialProducto || "").trim() || null;
    aplicarCambios(
      [
        ...items,
        {
          volume_label: `Tomo ${nextNum}`,
          publisher: defPub,
          language: detectarIdioma(tituloProducto, defPub),
          unit_price: 0,
          condition: "Buen estado",
          details: null,
          is_sold: false,
          mark_x: null,
          mark_y: null,
          mark_size: tamanoDefault,
          photo_index: safePhotoIdx,
          position: items.length,
        },
      ],
      false
    );
  };

  const eliminarTomo = (idx: number) => {
    const next = items.filter((_, i) => i !== idx);
    aplicarCambios(next, true);
    if (autoSyncTexto) {
      sincronizarTituloYDescripcion(next);
    }
    setCustomPubIdx((prev) => {
      const nextSet = new Set<number>();
      for (const k of prev) {
        if (k < idx) nextSet.add(k);
        else if (k > idx) nextSet.add(k - 1);
      }
      return nextSet;
    });
    if (ubicandoIdx === idx) setUbicandoIdx(null);
    else if (ubicandoIdx !== null && ubicandoIdx > idx) setUbicandoIdx(ubicandoIdx - 1);
  };

  const alternarVendido = (idx: number) => {
    const actual = items[idx];
    if (!actual) return;
    const nuevoEstado = !actual.is_sold;
    actualizar(idx, { is_sold: nuevoEstado }, true);
    if (nuevoEstado && actual.mark_x == null && allPhotos.length > 0) {
      setActivePhotoIdx(Math.min(actual.photo_index ?? 0, Math.max(0, allPhotos.length - 1)));
      setUbicandoIdx(idx);
    } else if (!nuevoEstado && ubicandoIdx === idx) {
      setUbicandoIdx(null);
    }
  };

  const cambiarSelectEditorial = (idx: number, value: string) => {
    if (value === OTRA_EDITORIAL_KEY) {
      setCustomPubIdx((prev) => new Set(prev).add(idx));
      actualizar(idx, { publisher: "" });
      return;
    }
    setCustomPubIdx((prev) => {
      const next = new Set(prev);
      next.delete(idx);
      return next;
    });
    const newPub = value || null;
    const patch: Partial<TomoLote> = { publisher: newPub };
    // Auto-sugerir idioma inglés si elige editorial en inglés y estaba en Español
    if (newPub && EDITORIALES_INGLES.has(newPub.toLowerCase()) && (!items[idx]?.language || items[idx]?.language === "Español")) {
      patch.language = "Inglés";
    }
    actualizar(idx, patch);
  };

  const clickEnImagen = (e: React.MouseEvent<HTMLDivElement>) => {
    if (ubicandoIdx === null || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const mx = Math.min(0.98, Math.max(0.02, (e.clientX - rect.left) / rect.width));
    const my = Math.min(0.98, Math.max(0.02, (e.clientY - rect.top) / rect.height));
    const eraVendido = Boolean(items[ubicandoIdx]?.is_sold);
    actualizar(
      ubicandoIdx,
      {
        is_sold: true,
        mark_x: Number(mx.toFixed(4)),
        mark_y: Number(my.toFixed(4)),
        mark_size: items[ubicandoIdx]?.mark_size || tamanoDefault,
        photo_index: safePhotoIdx,
      },
      !eraVendido
    );
    setUbicandoIdx(null);
  };

  const cambiarTamanoMarcas = (nuevo: number) => {
    setTamanoDefault(nuevo);
    if (ubicandoIdx !== null && items[ubicandoIdx]) {
      actualizar(ubicandoIdx, { mark_size: nuevo });
    } else {
      onChange(items.map((it) => ({ ...it, mark_size: nuevo })));
    }
  };

  const analizarFotosConGemini = async () => {
    if (allPhotos.length === 0) return;
    setAvisoGemini(null);
    setAnalizandoFotos(true);
    setGeminiTrace([
      {
        ts: new Date().toLocaleTimeString("es-CL", { hour12: false }),
        stage: "start",
        status: "running",
        message: `Iniciando análisis visual de ${allPhotos.length} foto(s) con tu API de Gemini…`,
        progress: 2,
      },
    ]);
    setGeminiProgress(2);
    setShowTrace(true);

    const aplicarResultadoVision = (data: {
      series_title?: string;
      author?: string | null;
      photos_analyzed?: number;
      model?: string;
      fallback_used?: boolean;
      items?: TomoLote[];
      trace?: GeminiTraceEvent[];
      usage?: { latency_ms?: number; total_tokens?: number };
    }) => {
      const detected = data.items ?? [];
      if (detected.length === 0) {
        setAvisoGemini({ tono: "error", texto: "Gemini no pudo identificar tomos visibles en las fotos." });
        return;
      }

      // Preservar estado vendido / precio individual / ref Buscalibre de tomos ya existentes
      const existingByNum = new Map<string, TomoLote>();
      for (const ex of items) {
        existingByNum.set((ex.volume_label || "").trim().toLowerCase(), ex);
      }
      const merged = detected.map((d, position) => {
        const match = existingByNum.get((d.volume_label || "").trim().toLowerCase());
        return {
          ...d,
          is_sold: match?.is_sold ?? false,
          unit_price: match && match.unit_price > 0 ? match.unit_price : d.unit_price,
          ref_price: match?.ref_price ?? d.ref_price ?? null,
          ref_url: match?.ref_url ?? d.ref_url ?? null,
          ref_source: match?.ref_source ?? d.ref_source ?? "buscalibre",
          position,
        };
      });

      setCustomPubIdx(new Set());
      aplicarCambios(merged, true);
      setUbicandoIdx(null);

      if (onAplicarTituloLote) {
        const nextTitle = actualizarTituloConTomosDisponibles(tituloProducto, merged);
        if (nextTitle !== tituloProducto) {
          onAplicarTituloLote(nextTitle);
        } else if (data.series_title) {
          const clausula = formatearClausulaTomos(merged.filter((i) => !i.is_sold), false);
          if (clausula) onAplicarTituloLote(`${data.series_title} — ${clausula}`);
        }
      }
      if (onAplicarAutor && data.author) {
        onAplicarAutor(data.author);
      }
      if (onActualizarDescripcionCompleta && descripcionProducto !== undefined) {
        const nuevoTitulo = onAplicarTituloLote
          ? actualizarTituloConTomosDisponibles(tituloProducto, merged)
          : tituloProducto;
        onActualizarDescripcionCompleta(
          actualizarDescripcionConTomos(
            descripcionProducto,
            tituloProducto,
            nuevoTitulo,
            merged,
            precioLote,
            effectiveSaleMode !== "lot_only",
            effectiveSaleMode
          )
        );
      }

      setGeminiProgress(100);
      const latTxt = data.usage?.latency_ms ? ` en ${(data.usage.latency_ms / 1000).toFixed(1)}s` : "";
      setAvisoGemini({
        tono: "ok",
        texto: `${data.model ?? "Gemini"}${data.fallback_used ? " (respaldo automático)" : ""} analizó ${data.photos_analyzed ?? allPhotos.length} foto(s)${latTxt} y detectó ${merged.length} tomo(s) con ubicación lista para X (0 créditos Antigravity).`,
      });
    };

    try {
      const token = useAuth.getState().accessToken ?? localStorage.getItem("access_token");
      const baseURL = (api.defaults.baseURL ?? "/api").replace(/\/+$/, "");
      const streamResp = await fetch(`${baseURL}/admin/integrations/gemini/analyze-lot-photos/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          photo_urls: allPhotos,
          title: tituloProducto.trim(),
          publisher: editorialProducto.trim(),
          price: precioLote,
        }),
      });

      if (!streamResp.ok || !streamResp.body) {
        const errBody = await streamResp.text().catch(() => "");
        throw new Error(errBody || `HTTP ${streamResp.status}`);
      }

      const reader = streamResp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let gotResult = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const chunk of chunks) {
          const line = chunk.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const msg = JSON.parse(jsonStr) as {
              type: "event" | "result" | "error";
              event?: GeminiTraceEvent;
              data?: Parameters<typeof aplicarResultadoVision>[0];
              detail?: string;
            };
            if (msg.type === "event" && msg.event) {
              const ev = msg.event;
              setGeminiTrace((prev) => [...prev, ev]);
              if (typeof ev.progress === "number") setGeminiProgress(ev.progress);
            } else if (msg.type === "result" && msg.data) {
              gotResult = true;
              aplicarResultadoVision(msg.data);
            } else if (msg.type === "error") {
              const errMsg = msg.detail || "Error durante el análisis de Gemini.";
              setGeminiTrace((prev) => [
                ...prev,
                { ts: new Date().toLocaleTimeString("es-CL", { hour12: false }), stage: "error", status: "error", message: errMsg },
              ]);
              setAvisoGemini({ tono: "error", texto: errMsg });
              return;
            }
          } catch {
            // ignorar fragmentos malformados
          }
        }
      }
      if (!gotResult) {
        setAvisoGemini({ tono: "error", texto: "La conexión en vivo terminó sin resultado. Revisa el log abajo." });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : mensajeError(err, "No se pudo analizar las fotos con Gemini.");
      setGeminiTrace((prev) => [
        ...prev,
        { ts: new Date().toLocaleTimeString("es-CL", { hour12: false }), stage: "error", status: "error", message: msg },
      ]);
      setAvisoGemini({ tono: "error", texto: msg });
    } finally {
      setAnalizandoFotos(false);
    }
  };

  const buscarBuscalibreConGemini = async () => {
    const baseTitle = tituloProducto.trim();
    if (!baseTitle) {
      setAvisoGemini({ tono: "error", texto: "Escribe primero el título del producto para buscar en Buscalibre." });
      return;
    }
    setAvisoGemini(null);
    setBuscandoBuscalibre(true);
    setGeminiTrace([
      {
        ts: new Date().toLocaleTimeString("es-CL", { hour12: false }),
        stage: "buscalibre_start",
        status: "running",
        message: `Consultando precios y links Buscalibre para «${baseTitle}»…`,
        progress: 25,
      },
    ]);
    setGeminiProgress(25);
    setShowTrace(true);
    try {
      const availItems = items.filter((i) => !i.is_sold);
      const availLabels = availItems.map((i) => i.volume_label);
      const res = await api.post("/admin/integrations/gemini/buscalibre-lookup", {
        title: baseTitle,
        publisher: editorialProducto.trim() || null,
        volume_labels: availLabels,
        volumes: availItems.map((i) => ({
          volume_label: i.volume_label,
          publisher: i.publisher || editorialProducto.trim() || null,
          language: i.language || "Español",
        })),
      });
      const tr = (res.data?.trace ?? []) as GeminiTraceEvent[];
      if (tr.length > 0) setGeminiTrace(tr);
      setGeminiProgress(100);
      const found = (res.data?.items ?? []) as Array<{
        volume_label: string;
        ref_price: number | null;
        ref_url: string | null;
        is_exact_url?: boolean;
        ref_source?: string;
      }>;
      if (found.length === 0) {
        setAvisoGemini({ tono: "error", texto: "Gemini no encontró resultados en Buscalibre para estos tomos." });
        return;
      }

      let updatedCount = 0;
      let priceCount = 0;
      let directCount = 0;
      const byLbl = new Map<string, (typeof found)[0]>();
      for (const f of found) byLbl.set(f.volume_label.trim().toLowerCase(), f);

      const next = items.map((it) => {
        if (it.is_sold) return it;
        const match = byLbl.get(it.volume_label.trim().toLowerCase());
        if (!match) return it;
        const keepExact =
          it.ref_source === "buscalibre_exact" &&
          Boolean(it.ref_price) &&
          Boolean(it.ref_url && it.ref_url.includes("/p/"));
        if (keepExact) return it;
        const nextPrice = match.ref_price ?? it.ref_price ?? null;
        const nextUrl = match.ref_url ?? it.ref_url ?? null;
        if (match.ref_price) priceCount++;
        if (match.is_exact_url) directCount++;
        if (nextPrice !== it.ref_price || nextUrl !== it.ref_url) updatedCount++;
        return {
          ...it,
          ref_price: nextPrice,
          ref_url: nextUrl,
          ref_source: match.is_exact_url ? "buscalibre_exact" : "gemini_buscalibre",
        };
      });

      onChange(next);
      const searchModeTxt = res.data?.used_google_search ? "búsqueda en vivo" : "optimizado por Gemini por editorial/idioma";
      setAvisoGemini({
        tono: "ok",
        texto: `Buscalibre (${res.data?.model ?? "Gemini"} · ${searchModeTxt}): ${updatedCount} tomo(s) actualizados · ${directCount} link(s) directo /p/ · ${priceCount} con precio CLP (0 créditos Antigravity).`,
      });
    } catch (err) {
      const msg = mensajeError(err, "No se pudo consultar Buscalibre con Gemini.");
      setGeminiTrace((prev) => [
        ...prev,
        { ts: new Date().toLocaleTimeString("es-CL", { hour12: false }), stage: "error", status: "error", message: msg },
      ]);
      setAvisoGemini({ tono: "error", texto: msg });
    } finally {
      setBuscandoBuscalibre(false);
    }
  };

  return (
    <fieldset className="rounded-xl border border-humo p-4 space-y-4">
      <legend className="px-2 text-sm font-medium text-tinta-suave">
        Tomos individuales / Editorial (Manga y Cómics) / Idioma / Tachado con X
      </legend>

      {/* Modalidad de venta: por separado, solo lote completo o tomo único */}
      {(onChangeSaleMode || onChangeSellSeparately) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-humo bg-nube/50 px-3 py-2.5">
          <span className="text-xs font-bold text-tinta">Modalidad de venta:</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => aplicarModalidad("separable")}
              className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors border ${
                effectiveSaleMode === "separable"
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-humo bg-superficie text-tinta-suave hover:border-emerald-500/60"
              }`}
            >
              🧩 Se venden separados o juntos
            </button>
            <button
              type="button"
              onClick={() => aplicarModalidad("lot_only")}
              className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors border ${
                effectiveSaleMode === "lot_only"
                  ? "border-amber-600 bg-amber-600 text-white"
                  : "border-humo bg-superficie text-tinta-suave hover:border-amber-500/60"
              }`}
            >
              📦 Solo lote completo (no se separa)
            </button>
            <button
              type="button"
              onClick={() => aplicarModalidad("single_volume")}
              className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors border ${
                effectiveSaleMode === "single_volume"
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-humo bg-superficie text-tinta-suave hover:border-indigo-500/60"
              }`}
            >
              📘 Tomo único (historia completa)
            </button>
          </div>
        </div>
      )}

      {/* Barra superior de acciones y resumen */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={() => {
              if (onDetectarTodosLosTomos) {
                setCustomPubIdx(new Set());
                onDetectarTodosLosTomos();
                setUbicandoIdx(null);
                return;
              }
              const detectados = detectarTomosDesdeTitulo(tituloProducto, precioLote, editorialProducto, 0);
              setCustomPubIdx(new Set());
              aplicarCambios(detectados, true);
              setUbicandoIdx(null);
            }}
          >
            {onDetectarTodosLosTomos ? "✨ Detectar tomos (todas las fotos)" : "✨ Detectar tomos del título"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={agregarTomo}
          >
            + Agregar tomo
          </button>
          {allPhotos.length > 0 && (
            <button
              type="button"
              disabled={analizandoFotos}
              onClick={() => void analizarFotosConGemini()}
              className="rounded-full bg-morado px-3.5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60 transition-opacity"
              title="Lee todas las fotos del producto usando tu API Key propia de Gemini (0 créditos Antigravity)"
            >
              {analizandoFotos ? "👁️ Analizando fotos…" : `👁️ Analizar ${allPhotos.length} foto(s) (Gemini)`}
            </button>
          )}
          {items.length > 0 && (
            <button
              type="button"
              disabled={buscandoBuscalibre}
              onClick={() => void buscarBuscalibreConGemini()}
              className="rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60 transition-opacity"
              title="Busca precios CLP y links reales en buscalibre.cl con tu código de afiliado usando Gemini + Google Search (0 créditos Antigravity)"
            >
              {buscandoBuscalibre ? "💰 Buscando…" : "💰 Precios Buscalibre (Gemini)"}
            </button>
          )}
          {items.length > 0 && (
            <>
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs"
                onClick={() =>
                  onCopiarADescripcion(
                    construirTextoDescripcion(items, precioLote, effectiveSaleMode !== "lot_only", effectiveSaleMode)
                  )
                }
              >
                📋 Insertar lista de tomos en descripción
              </button>
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs"
                onClick={() => sincronizarTituloYDescripcion(items)}
              >
                🔄 Actualizar título y descripción
              </button>
              <label className="flex items-center gap-1.5 text-[11px] text-tinta-suave cursor-pointer select-none px-1">
                <input
                  type="checkbox"
                  checked={autoSyncTexto}
                  onChange={(e) => setAutoSyncTexto(e.target.checked)}
                />
                Quitar vendidos del título y descripción al marcar X
              </label>
            </>
          )}
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-exito-tenue px-2.5 py-1 font-semibold text-exito">
              {disponibles.length} disponibles
            </span>
            {vendidos.length > 0 && (
              <span className="rounded-full bg-alerta-tenue px-2.5 py-1 font-semibold text-alerta">
                {vendidos.length} vendidos
              </span>
            )}
            {pubsUnicas.length >= 2 && (
              <span className="rounded-full bg-morado-tenue px-2.5 py-1 font-semibold text-morado-texto">
                🏢 Editoriales del lote: {editorialCombinada}
              </span>
            )}
            <span className="text-tinta-suave">
              Suma disponibles: <b className="text-tinta">{clp(sumaDisponibles)}</b>
            </span>
            {refTotalDisponibles > 0 && (
              <span className="rounded-full bg-exito-tenue px-2.5 py-1 font-semibold text-exito">
                Ref. Buscalibre: {clp(refTotalDisponibles)}
                {ahorroPct > 0 ? ` · Ahorro ${ahorroPct}%` : ""}
              </span>
            )}
            {sumaDisponibles > 0 && sumaDisponibles !== precioLote && (
              <button
                type="button"
                className="rounded-full border border-morado/40 bg-morado-tenue px-2.5 py-1 text-[11px] font-semibold text-morado-texto hover:opacity-90"
                onClick={() => onAplicarPrecioLote(sumaDisponibles)}
              >
                Usar suma como valor del lote
              </button>
            )}
            {editorialCombinada && editorialCombinada !== editorialProducto.trim() && (
              <button
                type="button"
                className="rounded-full border border-humo bg-nube px-2.5 py-1 text-[11px] font-semibold text-tinta hover:border-morado"
                onClick={() => onAplicarEditorialLote(editorialCombinada)}
              >
                Usar «{editorialCombinada}» en el lote
              </button>
            )}
          </div>
        )}
      </div>

      {geminiTrace.length > 0 && (
        <div className="rounded-xl border border-humo bg-slate-950 text-slate-100 p-3 space-y-2 text-[11px] font-mono">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-200 flex items-center gap-2">
              {analizandoFotos || buscandoBuscalibre ? (
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-morado animate-ping" />
              ) : (
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
              )}
              Consola en vivo Gemini ({geminiProgress}%)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTrace((v) => !v)}
                className="text-slate-300 hover:text-white underline"
              >
                {showTrace ? "Ocultar log" : "Ver log"}
              </button>
              {!analizandoFotos && !buscandoBuscalibre && (
                <button
                  type="button"
                  onClick={() => {
                    setGeminiTrace([]);
                    setGeminiProgress(0);
                  }}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-morado to-emerald-400 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(2, geminiProgress))}%` }}
            />
          </div>
          {showTrace && (
            <div className="max-h-40 overflow-y-auto space-y-1 pt-1 leading-snug">
              {geminiTrace.map((ev, i) => {
                const icon =
                  ev.status === "ok"
                    ? "✅"
                    : ev.status === "warn"
                      ? "⚠️"
                      : ev.status === "error"
                        ? "❌"
                        : ev.status === "info"
                          ? "ℹ️"
                          : "⏳";
                const color =
                  ev.status === "ok"
                    ? "text-emerald-300"
                    : ev.status === "warn"
                      ? "text-amber-300"
                      : ev.status === "error"
                        ? "text-rose-300"
                        : ev.status === "info"
                          ? "text-sky-300"
                          : "text-slate-200";
                return (
                  <div key={`${i}-${ev.stage}`} className={`flex gap-2 ${color}`}>
                    <span className="text-slate-500 shrink-0">[{ev.ts ?? "--:--:--"}]</span>
                    <span className="shrink-0">{icon}</span>
                    <span className="break-words">{ev.message}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {avisoGemini && (
        <div
          className={`rounded-lg px-3 py-2 text-xs font-medium ${
            avisoGemini.tono === "ok"
              ? "bg-exito-tenue text-exito"
              : "bg-alerta-tenue text-alerta"
          }`}
        >
          {avisoGemini.texto}
        </div>
      )}

      {items.length === 0 ? (
        <p className="rounded-lg bg-nube/60 px-4 py-3 text-xs text-tinta-suave">
          Aquí puedes desglosar cada tomo (número, <b>editorial de manga o cómic u otra personalizada</b>, <b>idioma Español/Inglés/Japonés</b>, precio individual, estado o detalles) y marcar los vendidos con una <b>X roja</b> directamente sobre la imagen.
        </p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[17rem_1fr]">
          {/* Vista previa interactiva de las fotos limpias */}
          <div className="space-y-2">
            {allPhotos.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {allPhotos.map((_, pIdx) => {
                  const countOnPhoto = items.filter((it) => (it.photo_index ?? 0) === pIdx).length;
                  const soldOnPhoto = items.filter(
                    (it) => (it.photo_index ?? 0) === pIdx && it.is_sold && it.mark_x != null && it.mark_y != null
                  ).length;
                  return (
                    <button
                      key={`photo-tab-${pIdx}`}
                      type="button"
                      onClick={() => setActivePhotoIdx(pIdx)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors border ${
                        safePhotoIdx === pIdx
                          ? "border-morado bg-morado text-white"
                          : "border-humo bg-superficie text-tinta hover:border-morado/60"
                      }`}
                    >
                      {pIdx === 0 ? "Foto 1 (Portada)" : `Foto ${pIdx + 1}`}
                      {countOnPhoto > 0 ? ` · ${countOnPhoto}` : ""}
                      {soldOnPhoto > 0 ? ` (${soldOnPhoto}✕)` : ""}
                    </button>
                  );
                })}
              </div>
            )}
            {currentPhotoUrl ? (
              <>
                <div
                  ref={imgRef}
                  onClick={clickEnImagen}
                  className={`relative overflow-hidden rounded-xl border-2 bg-papel select-none ${
                    ubicandoIdx !== null
                      ? "cursor-crosshair border-alerta ring-2 ring-alerta/30"
                      : "border-humo"
                  }`}
                >
                  <img
                    src={currentPhotoUrl}
                    alt={`Foto ${safePhotoIdx + 1} limpia para ubicar X`}
                    className="block w-full h-auto"
                    draggable={false}
                  />
                  <svg
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
                    {items.map((it, idx) => {
                      if ((it.photo_index ?? 0) !== safePhotoIdx) return null;
                      if (!it.is_sold || it.mark_x == null || it.mark_y == null) return null;
                      const cx = it.mark_x * 100;
                      const cy = it.mark_y * 100;
                      const half = Math.max(3, (it.mark_size || 0.14) * 50);
                      return (
                        <g key={`${it.volume_label}-${idx}`}>
                          <line x1={cx - half} y1={cy - half} x2={cx + half} y2={cy + half} stroke="rgba(0,0,0,0.8)" strokeWidth="3.6" strokeLinecap="round" />
                          <line x1={cx - half} y1={cy + half} x2={cx + half} y2={cy - half} stroke="rgba(0,0,0,0.8)" strokeWidth="3.6" strokeLinecap="round" />
                          <line x1={cx - half} y1={cy - half} x2={cx + half} y2={cy + half} stroke="#e11d48" strokeWidth="2.3" strokeLinecap="round" />
                          <line x1={cx - half} y1={cy + half} x2={cx + half} y2={cy - half} stroke="#e11d48" strokeWidth="2.3" strokeLinecap="round" />
                        </g>
                      );
                    })}
                  </svg>
                  {items.map((it, idx) => {
                    if ((it.photo_index ?? 0) !== safePhotoIdx) return null;
                    if (!it.is_sold || it.mark_x == null || it.mark_y == null) return null;
                    return (
                      <span
                        key={`lbl-${idx}`}
                        style={{ left: `${it.mark_x * 100}%`, top: `${it.mark_y * 100}%` }}
                        className="pointer-events-none absolute -translate-x-1/2 translate-y-4 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white whitespace-nowrap"
                      >
                        {it.volume_label}
                      </span>
                    );
                  })}
                </div>

                {ubicandoIdx !== null && items[ubicandoIdx] ? (
                  <p className="rounded-lg bg-alerta-tenue px-2.5 py-1.5 text-xs font-semibold text-alerta">
                    Haz clic sobre «{items[ubicandoIdx].volume_label}» en Foto {safePhotoIdx + 1} para ubicar la X.
                  </p>
                ) : (
                  <p className="text-[11px] text-tinta-suave">
                    Se muestra la foto limpia original ({allPhotos.length > 1 ? `Foto ${safePhotoIdx + 1}/${allPhotos.length}` : "Portada"}). Marca un tomo como <b>Vendido</b> y haz clic sobre él para tacharlo con una <b>X</b>.
                  </p>
                )}

                <label className="block space-y-1 text-[11px] text-tinta-suave">
                  <span>Tamaño de la X: {Math.round(tamanoDefault * 100)}%</span>
                  <input
                    type="range"
                    min={0.06}
                    max={0.35}
                    step={0.01}
                    value={tamanoDefault}
                    onChange={(e) => cambiarTamanoMarcas(Number(e.target.value))}
                    className="w-full accent-alerta"
                  />
                </label>
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-humo bg-papel p-6 text-center text-xs text-tinta-suave">
                Sube una portada para poder ubicar las X sobre los tomos vendidos.
              </div>
            )}
          </div>

          {/* Lista editable de tomos */}
          <div className="space-y-2.5">
            {items.map((it, idx) => {
              const modoOtra = customPubIdx.has(idx) || !esEditorialConocida(it.publisher);
              const selectValue = modoOtra ? OTRA_EDITORIAL_KEY : (it.publisher ?? "");
              return (
                <div
                  key={`tomo-${idx}`}
                  className={`rounded-xl border p-3 space-y-2 transition-colors ${
                    ubicandoIdx === idx
                      ? "border-alerta bg-alerta-tenue/40"
                      : it.is_sold
                        ? "border-alerta/40 bg-alerta-tenue/20"
                        : "border-humo bg-superficie"
                  }`}
                >
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1fr_11rem_7rem_6.5rem_8rem]">
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        N° / Tomo
                      </label>
                      <input
                        className="campo !py-1.5 !text-xs"
                        maxLength={80}
                        value={it.volume_label}
                        onChange={(e) => actualizar(idx, { volume_label: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        Editorial
                      </label>
                      <select
                        className="campo !py-1.5 !text-xs"
                        value={selectValue}
                        onChange={(e) => cambiarSelectEditorial(idx, e.target.value)}
                      >
                        <option value="">Sin especificar</option>
                        <optgroup label="Manga">
                          {EDITORIALES_MANGA.map((ed) => (
                            <option key={ed} value={ed}>
                              {ed}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Cómics / Novela Gráfica">
                          {EDITORIALES_COMIC.map((ed) => (
                            <option key={ed} value={ed}>
                              {ed}
                            </option>
                          ))}
                        </optgroup>
                        <option value={OTRA_EDITORIAL_KEY}>✏️ Otra (escribir…)</option>
                      </select>
                      {modoOtra && (
                        <input
                          className="campo !py-1 !text-xs"
                          maxLength={120}
                          placeholder="Escribe la editorial…"
                          value={it.publisher ?? ""}
                          onChange={(e) => actualizar(idx, { publisher: e.target.value })}
                        />
                      )}
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        Idioma
                      </label>
                      <select
                        className="campo !py-1.5 !text-xs"
                        value={it.language ?? "Español"}
                        onChange={(e) => actualizar(idx, { language: e.target.value })}
                      >
                        {IDIOMAS_TOMO.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        {effectiveSaleMode !== "lot_only" ? "Precio (CLP)" : "Precio ref. (solo interno)"}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        className="campo !py-1.5 !text-xs"
                        value={it.unit_price}
                        onChange={(e) =>
                          actualizar(idx, { unit_price: Math.max(0, Number(e.target.value) || 0) })
                        }
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        Estado
                      </label>
                      <select
                        className="campo !py-1.5 !text-xs"
                        value={it.condition}
                        onChange={(e) => actualizar(idx, { condition: e.target.value })}
                      >
                        {ESTADOS_TOMO.map((est) => (
                          <option key={est} value={est}>
                            {est}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-[8.5rem_1fr_auto] items-end rounded-lg bg-nube/50 p-2">
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        Ref. Buscalibre (CLP)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        className="campo !py-1 !text-xs"
                        placeholder="Ej: 11990"
                        value={it.ref_price ?? ""}
                        onChange={(e) =>
                          actualizar(idx, {
                            ref_price: e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0),
                            ref_source: "buscalibre_exact",
                          })
                        }
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                          Link Buscalibre (afiliado automático)
                        </label>
                        {it.ref_url?.trim() && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                              it.ref_url.includes("/p/")
                                ? "bg-exito-tenue text-exito"
                                : "bg-nube-hondo text-tinta-suave"
                            }`}
                          >
                            {it.ref_url.includes("/p/") ? "✅ Directo (/p/)" : "🔎 Búsqueda"}
                          </span>
                        )}
                      </div>
                      <input
                        type="url"
                        className="campo !py-1 !text-xs font-mono"
                        placeholder="https://www.buscalibre.cl/libro-.../p/..."
                        value={it.ref_url ?? ""}
                        onChange={(e) =>
                          actualizar(idx, {
                            ref_url: e.target.value || null,
                            ref_source: "buscalibre_exact",
                          })
                        }
                        onBlur={(e) => {
                          const fixed = asegurarAfiliadoBuscalibre(e.target.value);
                          if (fixed && fixed !== e.target.value) {
                            actualizar(idx, { ref_url: fixed, ref_source: "buscalibre_exact" });
                          }
                        }}
                      />
                    </div>
                    <a
                      href={
                        it.ref_url?.trim() ||
                        urlBusquedaBuscalibre(tituloProducto, it.volume_label, it.publisher || editorialProducto, it.language)
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secundario !py-1.5 !px-2.5 text-[11px] font-semibold whitespace-nowrap"
                    >
                      {it.ref_url?.includes("/p/") ? "🔗 Abrir ↗" : "🔎 Buscar ↗"}
                    </a>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      className="campo !py-1.5 !text-xs flex-1 min-w-44"
                      maxLength={300}
                      placeholder="Detalles opcionales (ej. esquina doblada, sobrecubierta con roce)…"
                      value={it.details ?? ""}
                      onChange={(e) => actualizar(idx, { details: e.target.value || null })}
                    />
                    {allPhotos.length > 1 && (
                      <select
                        className="campo !py-1 !px-2 !text-[11px] w-auto"
                        title="Foto donde aparece este tomo"
                        value={Math.min(it.photo_index ?? 0, allPhotos.length - 1)}
                        onChange={(e) => {
                          const nextP = Number(e.target.value) || 0;
                          actualizar(idx, { photo_index: nextP, mark_x: null, mark_y: null });
                          setActivePhotoIdx(nextP);
                        }}
                      >
                        {allPhotos.map((_, pIdx) => (
                          <option key={`sel-p-${pIdx}`} value={pIdx}>
                            {pIdx === 0 ? "Foto 1" : `Foto ${pIdx + 1}`}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => alternarVendido(idx)}
                      className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
                        it.is_sold
                          ? "bg-alerta text-white hover:opacity-90"
                          : "bg-exito-tenue text-exito hover:opacity-90"
                      }`}
                    >
                      {it.is_sold ? "✕ Vendido" : "Disponible"}
                    </button>
                    {it.is_sold && allPhotos.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (ubicandoIdx === idx) {
                            setUbicandoIdx(null);
                          } else {
                            setActivePhotoIdx(Math.min(it.photo_index ?? 0, Math.max(0, allPhotos.length - 1)));
                            setUbicandoIdx(idx);
                          }
                        }}
                        className="btn btn-secundario !py-1 !px-2.5 text-xs"
                      >
                        {ubicandoIdx === idx
                          ? "Cancelar clic"
                          : it.mark_x != null
                            ? `📍 Mover X (F${(it.photo_index ?? 0) + 1})`
                            : "📍 Ubicar X"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => eliminarTomo(idx)}
                      title="Eliminar este tomo"
                      className="rounded-lg bg-nube-hondo px-2 py-1 text-xs font-bold text-tinta-suave hover:bg-alerta-tenue hover:text-alerta"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </fieldset>
  );
}
