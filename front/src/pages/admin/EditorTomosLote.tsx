import { useRef, useState } from "react";
import { clp } from "../../lib/format";
import type { TomoLote } from "./comun";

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

function urlBusquedaBuscalibre(titulo: string, volumeLabel: string, publisher: string | null | undefined): string {
  const base = (titulo || "").split("—")[0].split(" - ")[0].replace(/\b(?:tomos?|vols?\.?|vol[uú]menes?)\s*\d+.*$/i, "").trim();
  const numMatch = (volumeLabel || "").match(/(\d{1,3})/);
  const pubClean = (publisher || "").split(" y ")[0].split(",")[0].replace(/\b(?:arg|esp|mex|comics)\b/gi, "").trim();
  const q = [base, numMatch ? numMatch[1] : "", pubClean && pubClean.toLowerCase() !== "editorial" ? pubClean : ""]
    .filter(Boolean)
    .join(" ")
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

function combinarEditoriales(items: TomoLote[]): string {
  const pubs = editorialesUnicas(items);
  if (pubs.length === 0) return "";
  if (pubs.length === 1) return pubs[0];
  if (pubs.length === 2) return `${pubs[0]} y ${pubs[1]}`;
  return `${pubs.slice(0, -1).join(", ")} y ${pubs[pubs.length - 1]}`;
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

function detectarTomosDesdeTitulo(titulo: string, precioLote: number, editorialProducto: string): TomoLote[] {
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
    position,
  }));
}

function construirTextoDescripcion(items: TomoLote[], precioLote: number): string {
  const pubs = editorialesUnicas(items);
  const lineas: string[] = ["Detalle por tomo:"];
  for (const it of items) {
    const nombre = it.volume_label.trim() || "Tomo";
    const pub = (it.publisher ?? "").trim();
    const lang = (it.language ?? "Español").trim();
    const meta = [pub, lang && lang !== "Español" ? lang : ""].filter(Boolean);
    const metaStr = meta.length > 0 ? ` (${meta.join(" · ")})` : "";
    const precio = it.unit_price > 0 ? ` — ${clp(it.unit_price)}` : "";
    const estado = it.is_sold
      ? " (VENDIDO)"
      : it.details?.trim()
        ? ` (${it.condition}: ${it.details.trim()})`
        : it.condition && it.condition !== "Buen estado"
          ? ` (${it.condition})`
          : "";
    lineas.push(`• ${nombre}${metaStr}${precio}${estado}`);
  }
  if (pubs.length >= 2) {
    lineas.push(`Editoriales: ${combinarEditoriales(items)}`);
  }
  const disp = items.filter((i) => !i.is_sold).length;
  if (precioLote > 0 && disp > 1) {
    lineas.push(`Valor lote (${disp} disponibles): ${clp(precioLote)}`);
  }
  return lineas.join("\n");
}

function esEditorialConocida(val: string | null | undefined): boolean {
  if (!val || !val.trim()) return true;
  return TODAS_EDITORIALES.includes(val.trim());
}

export default function EditorTomosLote({
  tituloProducto,
  editorialProducto,
  precioLote,
  coverUrl,
  items,
  onChange,
  onAplicarPrecioLote,
  onAplicarEditorialLote,
  onCopiarADescripcion,
}: {
  tituloProducto: string;
  editorialProducto: string;
  precioLote: number;
  coverUrl: string | null;
  items: TomoLote[];
  onChange: (next: TomoLote[]) => void;
  onAplicarPrecioLote: (nuevoPrecio: number) => void;
  onAplicarEditorialLote: (nuevaEditorial: string) => void;
  onCopiarADescripcion: (texto: string) => void;
}) {
  const [ubicandoIdx, setUbicandoIdx] = useState<number | null>(null);
  const [tamanoDefault, setTamanoDefault] = useState(0.14);
  const [customPubIdx, setCustomPubIdx] = useState<Set<number>>(new Set());
  const imgRef = useRef<HTMLDivElement>(null);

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

  const aplicarCambios = (next: TomoLote[], syncPubSiMultiple = true) => {
    onChange(next);
    if (syncPubSiMultiple) {
      const pubs = editorialesUnicas(next);
      if (pubs.length >= 2) {
        onAplicarEditorialLote(combinarEditoriales(next));
      }
    }
  };

  const actualizar = (idx: number, patch: Partial<TomoLote>) => {
    const next = items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    aplicarCambios(next, "publisher" in patch || "is_sold" in patch);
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
          position: items.length,
        },
      ],
      false
    );
  };

  const eliminarTomo = (idx: number) => {
    aplicarCambios(
      items.filter((_, i) => i !== idx),
      true
    );
    setCustomPubIdx((prev) => {
      const next = new Set<number>();
      for (const k of prev) {
        if (k < idx) next.add(k);
        else if (k > idx) next.add(k - 1);
      }
      return next;
    });
    if (ubicandoIdx === idx) setUbicandoIdx(null);
    else if (ubicandoIdx !== null && ubicandoIdx > idx) setUbicandoIdx(ubicandoIdx - 1);
  };

  const alternarVendido = (idx: number) => {
    const actual = items[idx];
    if (!actual) return;
    const nuevoEstado = !actual.is_sold;
    actualizar(idx, { is_sold: nuevoEstado });
    if (nuevoEstado && actual.mark_x == null && coverUrl) {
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
    actualizar(ubicandoIdx, {
      is_sold: true,
      mark_x: Number(mx.toFixed(4)),
      mark_y: Number(my.toFixed(4)),
      mark_size: items[ubicandoIdx]?.mark_size || tamanoDefault,
    });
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

  return (
    <fieldset className="rounded-xl border border-humo p-4 space-y-4">
      <legend className="px-2 text-sm font-medium text-tinta-suave">
        Tomos individuales / Editorial (Manga y Cómics) / Idioma / Tachado con X
      </legend>

      {/* Barra superior de acciones y resumen */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={() => {
              const detectados = detectarTomosDesdeTitulo(tituloProducto, precioLote, editorialProducto);
              setCustomPubIdx(new Set());
              aplicarCambios(detectados, true);
              setUbicandoIdx(null);
            }}
          >
            ✨ Detectar tomos del título
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
            onClick={agregarTomo}
          >
            + Agregar tomo
          </button>
          {items.length > 0 && (
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
              onClick={() => onCopiarADescripcion(construirTextoDescripcion(items, precioLote))}
            >
              📋 Insertar lista de tomos en descripción
            </button>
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

      {items.length === 0 ? (
        <p className="rounded-lg bg-nube/60 px-4 py-3 text-xs text-tinta-suave">
          Aquí puedes desglosar cada tomo (número, <b>editorial de manga o cómic u otra personalizada</b>, <b>idioma Español/Inglés/Japonés</b>, precio individual, estado o detalles) y marcar los vendidos con una <b>X roja</b> directamente sobre la imagen.
        </p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[17rem_1fr]">
          {/* Vista previa interactiva de la portada limpia */}
          <div className="space-y-2">
            {coverUrl ? (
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
                    src={coverUrl}
                    alt="Portada limpia para ubicar X"
                    className="block w-full h-auto"
                    draggable={false}
                  />
                  <svg
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
                    {items.map((it, idx) => {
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
                    Haz clic sobre «{items[ubicandoIdx].volume_label}» en la foto para ubicar la X.
                  </p>
                ) : (
                  <p className="text-[11px] text-tinta-suave">
                    Se muestra la portada limpia original. Marca un tomo como <b>Vendido</b> y haz clic sobre él para tacharlo con una <b>X</b>.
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
                        Precio (CLP)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={100}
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
                        step={100}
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
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-tinta-suave">
                        Link Buscalibre (afiliado automático)
                      </label>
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
                      />
                    </div>
                    <a
                      href={
                        it.ref_url?.trim() ||
                        urlBusquedaBuscalibre(tituloProducto, it.volume_label, it.publisher || editorialProducto)
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secundario !py-1.5 !px-2.5 text-[11px] font-semibold whitespace-nowrap"
                    >
                      🔎 Buscar ↗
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
                    {it.is_sold && coverUrl && (
                      <button
                        type="button"
                        onClick={() => setUbicandoIdx(ubicandoIdx === idx ? null : idx)}
                        className="btn btn-secundario !py-1 !px-2.5 text-xs"
                      >
                        {ubicandoIdx === idx
                          ? "Cancelar clic"
                          : it.mark_x != null
                            ? "📍 Mover X"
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
