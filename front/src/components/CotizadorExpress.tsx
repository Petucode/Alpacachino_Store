import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "../api/client";
import { Aviso } from "./ui";
import { clp } from "../lib/format";

interface GeocodeHit {
  display_name: string;
  lat: number;
  lng: number;
  commune: string | null;
}

interface QuoteItem {
  provider: "uber" | "pedidosya" | "rappi";
  name: string;
  short: string;
  color: string;
  badge: string;
  available: boolean;
  unavailable_reason: string | null;
  price_clp: number | null;
  distance_km: number;
  eta_minutes: number;
  eta_range: string;
  pricing_source: "api_live" | "estimated";
  external_quote_id: string | null;
  api_note: string | null;
  max_weight_kg: number;
  max_volume_cm3: number;
  max_km: number;
  quote_validity_min: number;
  portal_url: string;
  requirements: string[];
}

interface QuoteResponse {
  origin: { address: string; lat: number; lng: number };
  destination: { address: string; lat: number; lng: number; geocoded_label: string | null };
  distance_km: number;
  volume_cm3: number;
  weight_kg: number;
  vehicle_type: "moto" | "auto";
  quotes: QuoteItem[];
}

const PRESETS = [
  { label: "1–3 mangas", weight: "0.7", l: "22", w: "16", h: "6" },
  { label: "Lote 4–10 mangas", weight: "2.5", l: "30", w: "22", h: "14" },
  { label: "Caja grande", weight: "6.5", l: "40", w: "30", h: "22" },
  { label: "Caja extra", weight: "12", l: "48", w: "40", h: "35" },
];

export default function CotizadorExpress({
  modo = "cliente",
  onCreated,
}: {
  modo?: "cliente" | "admin";
  onCreated?: () => void;
}) {
  const { data: meta } = useQuery({
    queryKey: ["express-meta"],
    queryFn: async () =>
      (await api.get("/shipping/express/meta")).data as {
        origin: { address: string; lat: number; lng: number; contact_name: string };
      },
  });

  const [originAddr, setOriginAddr] = useState("");
  const [destAddr, setDestAddr] = useState("");
  const [destApt, setDestApt] = useState("");
  const [destCommune, setDestCommune] = useState("");
  const [destLat, setDestLat] = useState<number | null>(null);
  const [destLng, setDestLng] = useState<number | null>(null);
  const [geoHits, setGeoHits] = useState<GeocodeHit[]>([]);
  const [geoLoading, setGeoLoading] = useState(false);

  const [weight, setWeight] = useState("0.7");
  const [lengthCm, setLengthCm] = useState("22");
  const [widthCm, setWidthCm] = useState("16");
  const [heightCm, setHeightCm] = useState("6");
  const [vehicle, setVehicle] = useState<"moto" | "auto">("moto");
  const [declaredVal, setDeclaredVal] = useState("15000");

  const [quoting, setQuoting] = useState(false);
  const [result, setResult] = useState<QuoteResponse | null>(null);
  const [selected, setSelected] = useState<QuoteItem | null>(null);
  const [recName, setRecName] = useState("");
  const [recPhone, setRecPhone] = useState("");
  const [recEmail, setRecEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedCode, setSavedCode] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const volCm3 = Math.round(
    Math.max(0, Number(lengthCm) || 0) *
      Math.max(0, Number(widthCm) || 0) *
      Math.max(0, Number(heightCm) || 0),
  );
  const weightNum = Math.max(0.1, Number(weight) || 0.7);
  const effOrigin = originAddr.trim() || meta?.origin.address || "Santiago Centro, Región Metropolitana, Chile";

  const buscarMapa = async () => {
    const q = [destAddr.trim(), destCommune.trim(), "Chile"].filter(Boolean).join(", ");
    if (q.length < 4) return;
    setGeoLoading(true);
    setMsg(null);
    try {
      const res = await api.get("/shipping/express/geocode", { params: { q } });
      const hits = (res.data as { results: GeocodeHit[] }).results ?? [];
      setGeoHits(hits);
      if (hits.length > 0) {
        setDestLat(hits[0].lat);
        setDestLng(hits[0].lng);
        if (hits[0].commune && !destCommune) setDestCommune(hits[0].commune);
      } else {
        setMsg({ tono: "atencion", texto: "No encontramos esa dirección exacta; prueba agregando la comuna." });
      }
    } catch {
      setMsg({ tono: "error", texto: "No se pudo geocodificar la dirección en este momento." });
    } finally {
      setGeoLoading(false);
    }
  };

  const cotizar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (destAddr.trim().length < 4) {
      setMsg({ tono: "error", texto: "Ingresa la dirección de entrega (calle y número)." });
      return;
    }
    setQuoting(true);
    setMsg(null);
    setSavedCode(null);
    setSelected(null);
    try {
      const res = await api.post("/shipping/express/quote", {
        origin_address: effOrigin,
        origin_lat: meta?.origin.lat,
        origin_lng: meta?.origin.lng,
        dest_address: destAddr.trim(),
        dest_apartment: destApt.trim() || null,
        dest_commune: destCommune.trim() || null,
        dest_lat: destLat,
        dest_lng: destLng,
        weight_kg: weightNum,
        length_cm: Math.max(2, Number(lengthCm) || 22),
        width_cm: Math.max(2, Number(widthCm) || 16),
        height_cm: Math.max(2, Number(heightCm) || 6),
        vehicle_type: vehicle,
        declared_value: Math.max(0, Number(declaredVal) || 0),
      });
      const data = res.data as QuoteResponse;
      setResult(data);
      setDestLat(data.destination.lat);
      setDestLng(data.destination.lng);
      const best = data.quotes.find((q) => q.available) ?? null;
      setSelected(best);
    } catch {
      setMsg({ tono: "error", texto: "No se pudo calcular la cotización express." });
    } finally {
      setQuoting(false);
    }
  };

  const guardar = async () => {
    if (!selected || !selected.available || selected.price_clp == null || !result) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await api.post("/shipping/express/shipments", {
        provider: selected.provider,
        vehicle_type: vehicle,
        origin_address: result.origin.address,
        origin_lat: result.origin.lat,
        origin_lng: result.origin.lng,
        dest_address: destAddr.trim(),
        dest_apartment: destApt.trim() || null,
        dest_commune: destCommune.trim() || null,
        dest_lat: result.destination.lat,
        dest_lng: result.destination.lng,
        distance_km: result.distance_km,
        eta_minutes: selected.eta_minutes,
        weight_kg: weightNum,
        length_cm: Number(lengthCm) || 22,
        width_cm: Number(widthCm) || 16,
        height_cm: Number(heightCm) || 6,
        declared_value: Number(declaredVal) || 0,
        recipient_name: recName.trim() || null,
        recipient_phone: recPhone.trim() || null,
        recipient_email: recEmail.trim() || null,
        notes: notes.trim() || null,
        quoted_price: selected.price_clp,
        pricing_source: selected.pricing_source,
        external_quote_id: selected.external_quote_id,
        created_by_admin: modo === "admin",
      });
      const code = (res.data as { code: string }).code;
      setSavedCode(code);
      setMsg({
        tono: "ok",
        texto: `Cotización guardada con código ${code} (${selected.short} · ${clp(selected.price_clp)}).`,
      });
      onCreated?.();
    } catch {
      setMsg({ tono: "error", texto: "No se pudo guardar la cotización." });
    } finally {
      setSaving(false);
    }
  };

  const mapUrl =
    destLat != null && destLng != null
      ? `https://www.openstreetmap.org/export/embed.html?bbox=${destLng - 0.012}%2C${destLat - 0.008}%2C${destLng + 0.012}%2C${destLat + 0.008}&layer=mapnik&marker=${destLat}%2C${destLng}`
      : null;

  const waText =
    selected && selected.price_clp && savedCode
      ? encodeURIComponent(
          `Hola Alpacachino Store! Quiero coordinar envío express:\n` +
            `Código: ${savedCode}\nApp: ${selected.short} (${vehicle})\n` +
            `Destino: ${destAddr}${destApt ? ` (${destApt})` : ""}, ${destCommune}\n` +
            `Estimado: ${clp(selected.price_clp)} · ${selected.eta_range}\n` +
            `Recibe: ${recName} ${recPhone}`,
        )
      : "";

  return (
    <div className="space-y-6">
      <form onSubmit={cotizar} className="panel p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-xl font-extrabold text-tinta">
              🛵 Comparador Express Hoy (Uber · PedidosYa · Rappi)
            </h2>
            <p className="text-xs text-tinta-suave">
              Compara precio, tiempo estimado y límites físicos (peso y volumen) en tiempo real para despachos dentro de la ciudad.
            </p>
          </div>
        </div>

        {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

        {/* Direcciones */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="etiqueta-campo" htmlFor="exp-orig">Dirección de retiro (origen)</label>
            <input
              id="exp-orig"
              className="campo"
              value={originAddr}
              onChange={(e) => setOriginAddr(e.target.value)}
              placeholder={meta?.origin.address || "Santiago Centro, Región Metropolitana, Chile"}
            />
          </div>

          <div className="sm:col-span-2">
            <label className="etiqueta-campo" htmlFor="exp-dest">Dirección de entrega (calle y número)</label>
            <div className="flex flex-wrap gap-2">
              <input
                id="exp-dest"
                className="campo flex-1 min-w-52"
                value={destAddr}
                onChange={(e) => setDestAddr(e.target.value)}
                placeholder="Ej: Av. Providencia 1234"
              />
              <button
                type="button"
                disabled={geoLoading}
                onClick={() => void buscarMapa()}
                className="btn btn-secundario !py-2 !px-3.5 text-xs font-bold"
              >
                {geoLoading ? "Buscando…" : "📍 Ubicar en mapa"}
              </button>
            </div>
            {geoHits.length > 1 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {geoHits.map((h, i) => (
                  <button
                    key={`${h.lat}-${h.lng}-${i}`}
                    type="button"
                    onClick={() => {
                      setDestLat(h.lat);
                      setDestLng(h.lng);
                      if (h.commune) setDestCommune(h.commune);
                    }}
                    className={`rounded-full border px-2.5 py-1 text-[11px] truncate max-w-xs ${
                      destLat === h.lat && destLng === h.lng
                        ? "bg-morado-tenue border-morado text-morado-texto font-bold"
                        : "border-humo bg-superficie text-tinta-suave"
                    }`}
                  >
                    {h.display_name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="etiqueta-campo" htmlFor="exp-apt">Depto / Oficina (opcional)</label>
            <input
              id="exp-apt"
              className="campo"
              value={destApt}
              onChange={(e) => setDestApt(e.target.value)}
              placeholder="Ej: Depto 402, Torre B"
            />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="exp-com">Comuna</label>
            <input
              id="exp-com"
              className="campo"
              value={destCommune}
              onChange={(e) => setDestCommune(e.target.value)}
              placeholder="Ej: Providencia / Ñuñoa / Las Condes"
            />
          </div>
        </div>

        {mapUrl && (
          <div className="rounded-xl overflow-hidden border border-humo h-48 bg-papel">
            <iframe title="Mapa destino" src={mapUrl} className="w-full h-full border-0" loading="lazy" />
          </div>
        )}

        {/* Paquete */}
        <div className="space-y-3 border-t border-humo pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wide text-tinta-suave">
              Tamaño y peso del paquete
            </p>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((pr) => (
                <button
                  key={pr.label}
                  type="button"
                  onClick={() => {
                    setWeight(pr.weight);
                    setLengthCm(pr.l);
                    setWidthCm(pr.w);
                    setHeightCm(pr.h);
                  }}
                  className="rounded-full border border-humo bg-nube/60 px-2.5 py-1 text-[11px] font-semibold hover:border-morado hover:text-morado-texto"
                >
                  {pr.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <div>
              <label className="etiqueta-campo">Peso (kg)</label>
              <input className="campo" type="number" step="0.1" min="0.1" max="40" value={weight} onChange={(e) => setWeight(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Largo (cm)</label>
              <input className="campo" type="number" min="2" max="120" value={lengthCm} onChange={(e) => setLengthCm(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Ancho (cm)</label>
              <input className="campo" type="number" min="2" max="100" value={widthCm} onChange={(e) => setWidthCm(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Alto (cm)</label>
              <input className="campo" type="number" min="2" max="100" value={heightCm} onChange={(e) => setHeightCm(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Vehículo</label>
              <select className="campo" value={vehicle} onChange={(e) => setVehicle(e.target.value as "moto" | "auto")}>
                <option value="moto">🏍️ Moto / Bici</option>
                <option value="auto">🚗 Auto</option>
              </select>
            </div>
            <div>
              <label className="etiqueta-campo">Valor decl.</label>
              <input className="campo" type="number" min="0" value={declaredVal} onChange={(e) => setDeclaredVal(e.target.value)} />
            </div>
          </div>

          <p className="text-[11px] text-tinta-suave">
            Volumen calculado: <b>{volCm3.toLocaleString("es-CL")} cm³</b>
            {(volCm3 > 80840 || weightNum > 10) && (
              <span className="ml-2 text-amber-700 font-semibold">
                ⚠️ Supera el tope estándar de PedidosYa Envíos (10 kg / 80.840 cm³).
              </span>
            )}
          </p>
        </div>

        <div className="flex justify-end">
          <button type="submit" disabled={quoting} className="btn btn-primario !px-6 font-bold">
            {quoting ? "Cotizando…" : "Calcular en Uber · PedidosYa · Rappi"}
          </button>
        </div>
      </form>

      {/* Resultados comparativos */}
      {result && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-tinta-suave">
            <span>
              Distancia urbana aprox.: <b className="text-tinta">{result.distance_km} km</b> · Volumen:{" "}
              <b className="text-tinta">{Math.round(result.volume_cm3).toLocaleString("es-CL")} cm³</b>
            </span>
            {result.destination.geocoded_label && (
              <span className="truncate max-w-md">{result.destination.geocoded_label}</span>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {result.quotes.map((q) => {
              const isSel = selected?.provider === q.provider;
              return (
                <div
                  key={q.provider}
                  className={`panel p-5 flex flex-col justify-between border-2 transition-all ${
                    isSel && q.available
                      ? "border-morado shadow-levanta"
                      : q.available
                      ? "border-transparent hover:border-humo"
                      : "border-dashed border-humo opacity-70"
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-white text-lg font-bold"
                          style={{ backgroundColor: q.color }}
                        >
                          {q.badge}
                        </span>
                        <div>
                          <p className="font-display font-bold text-tinta leading-tight">{q.short}</p>
                          <p className="text-[11px] text-tinta-suave">
                            {q.pricing_source === "api_live" ? "🟢 API en vivo" : "Estimado referencial"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {q.available && q.price_clp != null ? (
                      <>
                        <p className="font-display text-3xl font-extrabold text-tinta">
                          {clp(q.price_clp)}
                        </p>
                        <p className="text-xs text-tinta-suave">
                          ⏱️ Entrega estimada: <b>{q.eta_range}</b> · Máx {q.max_weight_kg} kg
                        </p>
                        {q.api_note && (
                          <p className="text-[10px] text-amber-700">{q.api_note}</p>
                        )}
                      </>
                    ) : (
                      <p className="text-xs font-semibold text-alerta bg-alerta-tenue rounded-lg p-2.5">
                        No disponible: {q.unavailable_reason}
                      </p>
                    )}

                    <details className="text-[11px] text-tinta-suave pt-1">
                      <summary className="cursor-pointer font-semibold hover:text-tinta">
                        Ver qué pide {q.short}
                      </summary>
                      <ul className="mt-1.5 list-disc list-inside space-y-0.5">
                        {q.requirements.map((req, idx) => (
                          <li key={idx}>{req}</li>
                        ))}
                      </ul>
                    </details>
                  </div>

                  <div className="pt-4 mt-4 border-t border-humo/60">
                    {q.available ? (
                      <button
                        type="button"
                        onClick={() => setSelected(q)}
                        className={`w-full btn !py-2 text-xs font-bold ${
                          isSel ? "btn-primario" : "btn-secundario"
                        }`}
                      >
                        {isSel ? "✓ Seleccionado" : `Elegir ${q.short}`}
                      </button>
                    ) : (
                      <a
                        href={q.portal_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full btn btn-secundario !py-2 text-xs font-semibold justify-center"
                      >
                        Ver portal ↗
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {selected && selected.available && selected.price_clp != null && (
            <div className="panel p-5 space-y-4 border border-morado/30">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-lg font-extrabold">
                  Datos de entrega para {selected.short} ({clp(selected.price_clp)})
                </h3>
                {savedCode && (
                  <span className="insignia bg-exito-tenue text-exito font-mono">{savedCode}</span>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-3 text-xs">
                <div>
                  <label className="etiqueta-campo">Nombre quien recibe</label>
                  <input className="campo" value={recName} onChange={(e) => setRecName(e.target.value)} placeholder="Nombre y apellido" />
                </div>
                <div>
                  <label className="etiqueta-campo">Teléfono (+56 9...)</label>
                  <input className="campo" value={recPhone} onChange={(e) => setRecPhone(e.target.value)} placeholder="+56 9 1234 5678" />
                </div>
                <div>
                  <label className="etiqueta-campo">Correo (opcional)</label>
                  <input className="campo" type="email" value={recEmail} onChange={(e) => setRecEmail(e.target.value)} placeholder="cliente@correo.cl" />
                </div>
                <div className="sm:col-span-3">
                  <label className="etiqueta-campo">Instrucciones para el repartidor</label>
                  <input className="campo" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej: Dejar en conserjería / tocar timbre 402" />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {savedCode && waText && (
                  <a
                    href={`https://wa.me/?text=${waText}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secundario !py-2 !px-4 text-xs font-bold"
                  >
                    💬 Enviar por WhatsApp
                  </a>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void guardar()}
                  className="btn btn-primario !py-2 !px-5 text-xs font-bold"
                >
                  {saving ? "Guardando…" : "💾 Guardar cotización / Solicitar envío"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
