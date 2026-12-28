import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "../api/client";
import { useConfig } from "../api/config";
import { urlWhatsApp } from "../lib/whatsapp";
import { Aviso } from "./ui";
import { clp } from "../lib/format";

export interface StarkenRegion {
  name: string;
  zone: "RM" | "CENTRO_SUR" | "EXTREMO_NORTE" | "EXTREMO_AUSTRAL";
  communes: string[];
}

export interface StarkenSizeMeta {
  code: "XS" | "S" | "M" | "L" | "XL";
  label: string;
  max_kg: number;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  description: string;
}

export interface StarkenMeta {
  regions: StarkenRegion[];
  sizes: StarkenSizeMeta[];
  base_insured_value: number;
  default_origin: { region: string; commune: string };
}

export interface StarkenCouponFeedback {
  code: string;
  valid: boolean;
  message: string;
  description?: string | null;
  discount_type?: string;
  discount_value?: number;
  discount_amount: number;
}

export interface StarkenAgencyItem {
  name: string;
  address: string;
  lat: number;
  lon: number;
}

export interface StarkenQuoteResult {
  zone: string;
  selected_size: string;
  effective_size: string;
  size_upgraded: boolean;
  exceeds_max_dimensions: boolean;
  weight_kg: number;
  volumetric_weight_kg: number;
  billable_weight_kg: number;
  service_type: "normal" | "express";
  delivery_type: "sucursal" | "domicilio";
  payment_mode: "por_pagar" | "pagado";
  declared_value: number;
  insurance_amount: number;
  price_sucursal: number;
  price_domicilio: number;
  subtotal_price?: number;
  discount_amount?: number;
  quoted_price: number;
  coupon?: StarkenCouponFeedback | null;
  estimated_days: string;
  reference_note: string;
}

export interface StarkenShipment {
  id: number;
  code: string;
  origin_region: string;
  origin_commune: string;
  sender_name: string | null;
  sender_rut: string | null;
  sender_phone: string | null;
  sender_email: string | null;
  sender_address: string | null;
  dest_region: string;
  dest_commune: string;
  delivery_type: "sucursal" | "domicilio";
  agency_name: string | null;
  payment_mode: "por_pagar" | "pagado";
  recipient_name: string | null;
  recipient_rut: string | null;
  recipient_phone: string | null;
  recipient_email: string | null;
  dest_street: string | null;
  dest_number: string | null;
  dest_apartment: string | null;
  dest_reference: string | null;
  size_code: string;
  effective_size: string;
  weight_kg: number;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  volumetric_weight_kg: number;
  service_type: "normal" | "express";
  content_description: string | null;
  declared_value: number;
  insurance_amount: number;
  order_reference: string | null;
  quoted_price: number;
  coupon_code?: string | null;
  discount_amount?: number;
  estimated_days: string | null;
  tracking_number: string | null;
  status: string;
  created_by_admin: boolean;
  notes: string | null;
  created_at: string | null;
}

export function formatearFichaStarken(
  s: Partial<StarkenShipment> & { quoted_price?: number; estimated_days?: string | null },
): string {
  const destino =
    s.delivery_type === "sucursal"
      ? `Agencia / Sucursal Starken: ${s.agency_name || "(Por confirmar)"}`
      : `${s.dest_street || ""} ${s.dest_number || ""}${s.dest_apartment ? `, ${s.dest_apartment}` : ""}`.trim();
  return [
    `=== ENVÍO STARKEN (${s.code || "COTIZACIÓN"}) ===`,
    `Origen: ${s.origin_commune || ""}, ${s.origin_region || ""}`,
    `Destino: ${s.dest_commune || ""}, ${s.dest_region || ""}`,
    `Modalidad: ${s.delivery_type === "sucursal" ? "Retiro en Agencia / Sucursal Starken" : "Entrega a Domicilio"} · Servicio: ${s.service_type === "express" ? "Express" : "Normal"}`,
    `Pago de flete: ${s.payment_mode === "pagado" ? "PAGADO en origen" : "POR PAGAR en destino"}`,
    `Dirección / Agencia: ${destino || "—"}`,
    s.dest_reference ? `Referencia: ${s.dest_reference}` : "",
    `--- Destinatario ---`,
    `Nombre: ${s.recipient_name || "—"}`,
    `RUT: ${s.recipient_rut || "—"}`,
    `Teléfono: ${s.recipient_phone || "—"}`,
    `Email: ${s.recipient_email || "—"}`,
    `--- Paquete ---`,
    `Talla efectiva: ${s.effective_size || s.size_code || "S"} (${s.weight_kg ?? 0} kg · ${s.length_cm ?? 0}x${s.width_cm ?? 0}x${s.height_cm ?? 0} cm)`,
    `Contenido: ${s.content_description || "Mangas / Cómics"}`,
    `Valor declarado: ${clp(Number(s.declared_value || 0))}`,
    s.order_reference ? `Ref. Pedido/SKU: ${s.order_reference}` : "",
    `--- Cotización ---`,
    (s.insurance_amount ?? 0) > 0 ? `Seguro adicional: ${clp(Number(s.insurance_amount || 0))}` : "",
    s.coupon_code && (s.discount_amount ?? 0) > 0
      ? `Cupón aplicado: ${s.coupon_code} (-${clp(Number(s.discount_amount || 0))})`
      : "",
    `Tarifa estimada: ${clp(Number(s.quoted_price || 0))} (${s.estimated_days || "según destino"})`,
    s.tracking_number ? `Orden de Flete (OF): ${s.tracking_number}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function imprimirEtiquetaStarken(s: Partial<StarkenShipment>) {
  const win = window.open("", "_blank", "width=720,height=900");
  if (!win) return;
  const destAddr =
    s.delivery_type === "sucursal"
      ? `AGENCIA / SUCURSAL STARKEN: ${s.agency_name || "Por definir"}`
      : `${s.dest_street || ""} ${s.dest_number || ""}${s.dest_apartment ? `, ${s.dest_apartment}` : ""}`;
  const payLabel = s.payment_mode === "pagado" ? "PAGADO EN ORIGEN" : "POR PAGAR EN DESTINO";
  const payColor = s.payment_mode === "pagado" ? "#00843D" : "#FF6B00";
  win.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Etiqueta Envío ${s.code || "Starken"}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 24px; color: #111; }
    .box { border: 3px solid #111; padding: 20px; max-width: 540px; margin: 0 auto; border-radius: 8px; }
    .head { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #111; padding-bottom: 12px; margin-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 900; }
    .badge { background: #00843D; color: #fff; padding: 4px 10px; border-radius: 4px; font-size: 13px; font-weight: 700; }
    .pay { display: inline-block; margin-top: 6px; background: ${payColor}; color: #fff; padding: 3px 10px; border-radius: 4px; font-size: 11px; font-weight: 800; }
    .sec { border-bottom: 1px dashed #666; padding: 10px 0; font-size: 13px; line-height: 1.45; }
    .sec:last-child { border-bottom: none; }
    .lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; color: #555; letter-spacing: .5px; }
    .big { font-size: 17px; font-weight: 800; }
    .row { display: flex; justify-content: space-between; gap: 16px; }
    @media print { button { display: none; } }
  </style>
</head>
<body>
  <div class="box">
    <div class="head">
      <div>
        <div class="brand">ALPACACHINO STORE</div>
        <div style="font-size:12px;">Código: <b>${s.code || "—"}</b>${s.order_reference ? ` · Ref: ${s.order_reference}` : ""}</div>
        <span class="pay">${payLabel}</span>
      </div>
      <div class="badge">STARKEN · ${s.effective_size || s.size_code || "S"}</div>
    </div>
    <div class="sec">
      <div class="lbl">Destinatario</div>
      <div class="big">${s.recipient_name || "—"}</div>
      <div>RUT: <b>${s.recipient_rut || "—"}</b> · Tel: <b>${s.recipient_phone || "—"}</b></div>
      ${s.recipient_email ? `<div>Email: ${s.recipient_email}</div>` : ""}
      <div style="margin-top:6px;"><b>${destAddr}</b></div>
      <div><b>${s.dest_commune || ""}, ${s.dest_region || ""}</b></div>
      ${s.dest_reference ? `<div>Ref: ${s.dest_reference}</div>` : ""}
    </div>
    <div class="sec row">
      <div>
        <div class="lbl">Remitente</div>
        <div><b>${s.sender_name || "Alpacachino Store"}</b></div>
        <div>${s.sender_rut ? `RUT: ${s.sender_rut}` : ""}</div>
        <div>${s.sender_phone || ""}</div>
        <div>${s.origin_commune || ""}, ${s.origin_region || ""}</div>
      </div>
      <div style="text-align:right;">
        <div class="lbl">Paquete</div>
        <div>Peso: <b>${s.weight_kg ?? 0} kg</b></div>
        <div>Medidas: <b>${s.length_cm ?? 0}×${s.width_cm ?? 0}×${s.height_cm ?? 0} cm</b></div>
        <div>Servicio: <b>${s.service_type === "express" ? "Express" : "Normal"}</b></div>
        <div>Valor decl.: <b>${clp(Number(s.declared_value || 0))}</b></div>
      </div>
    </div>
    <div class="sec">
      <div class="lbl">Contenido</div>
      <div>${s.content_description || "Mangas / Cómics"} · Tarifa est.: <b>${clp(Number(s.quoted_price || 0))}</b>${s.coupon_code && (s.discount_amount ?? 0) > 0 ? ` (Cupón ${s.coupon_code}: -${clp(Number(s.discount_amount || 0))})` : ""}</div>
      ${s.tracking_number ? `<div style="margin-top:6px;">Orden de Flete (OF) Starken: <b style="font-size:15px;">${s.tracking_number}</b></div>` : ""}
    </div>
  </div>
  <div style="text-align:center;margin-top:16px;">
    <button onclick="window.print()" style="padding:10px 20px;font-weight:700;cursor:pointer;">🖨️ Imprimir etiqueta</button>
  </div>
</body>
</html>`);
  win.document.close();
}

export default function CotizadorStarken({
  modo,
  onSaved,
}: {
  modo: "cliente" | "admin";
  onSaved?: () => void;
}) {
  const { data: config } = useConfig();

  const { data: meta } = useQuery({
    queryKey: ["starken-meta"],
    queryFn: async () => {
      const res = await api.get("/shipping/starken/meta");
      return res.data as StarkenMeta;
    },
    staleTime: 1000 * 60 * 30,
  });

  const regions = meta?.regions ?? [];
  const sizes = meta?.sizes ?? [];

  const [originRegion, setOriginRegion] = useState("Región Metropolitana");
  const [originCommune, setOriginCommune] = useState("Las Condes");
  const [destRegion, setDestRegion] = useState("Región Metropolitana");
  const [destCommune, setDestCommune] = useState("Santiago");
  const [deliveryType, setDeliveryType] = useState<"sucursal" | "domicilio">("sucursal");
  const [serviceType, setServiceType] = useState<"normal" | "express">("normal");
  const [paymentMode, setPaymentMode] = useState<"por_pagar" | "pagado">("por_pagar");
  const [agencyName, setAgencyName] = useState("");

  const [sizeCode, setSizeCode] = useState<"XS" | "S" | "M" | "L" | "XL">("S");
  const [weightKg, setWeightKg] = useState(0.8);
  const [lengthCm, setLengthCm] = useState(25);
  const [widthCm, setWidthCm] = useState(20);
  const [heightCm, setHeightCm] = useState(10);
  const [contentDescription, setContentDescription] = useState("Mangas / Cómics");
  const [declaredValue, setDeclaredValue] = useState(0);
  const [orderReference, setOrderReference] = useState("");

  const [recipientName, setRecipientName] = useState("");
  const [recipientRut, setRecipientRut] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [destStreet, setDestStreet] = useState("");
  const [destNumber, setDestNumber] = useState("");
  const [destApartment, setDestApartment] = useState("");
  const [destReference, setDestReference] = useState("");

  const [senderName, setSenderName] = useState("Alpacachino Store");
  const [senderRut, setSenderRut] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [senderAddress, setSenderAddress] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [notes, setNotes] = useState("");

  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [validatingCoupon, setValidatingCoupon] = useState(false);

  const [nearbyAgencies, setNearbyAgencies] = useState<StarkenAgencyItem[]>([]);
  const [buscandoAgencias, setBuscandoAgencias] = useState(false);
  const [mapQuery, setMapQuery] = useState("Starken Santiago, Región Metropolitana, Chile");

  const [quote, setQuote] = useState<StarkenQuoteResult | null>(null);
  const [cotizando, setCotizando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ultimoEnvio, setUltimoEnvio] = useState<StarkenShipment | null>(null);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const originCommunes = useMemo(
    () => regions.find((r) => r.name === originRegion)?.communes ?? [],
    [regions, originRegion],
  );
  const destCommunes = useMemo(
    () => regions.find((r) => r.name === destRegion)?.communes ?? [],
    [regions, destRegion],
  );

  // Actualizar mapa interactivo Starken / dirección con debounce (500ms)
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      if (deliveryType === "sucursal") {
        const qTerm = agencyName.trim();
        const mq = `Starken ${qTerm ? `${qTerm} ` : ""}${destCommune}, ${destRegion}, Chile`;
        setMapQuery(mq);
        setBuscandoAgencias(true);
        try {
          const res = await api.get("/shipping/starken/agencies", {
            params: { commune: destCommune, region: destRegion, ...(qTerm ? { q: qTerm } : {}) },
          });
          const d = res.data as { items: StarkenAgencyItem[]; map_query?: string };
          setNearbyAgencies(d.items ?? []);
          if (d.map_query) setMapQuery(d.map_query);
        } catch {
          setNearbyAgencies([]);
        } finally {
          setBuscandoAgencias(false);
        }
      } else {
        setNearbyAgencies([]);
        const addr = [destStreet.trim(), destNumber.trim()].filter(Boolean).join(" ");
        setMapQuery(`${addr ? `${addr}, ` : ""}${destCommune}, ${destRegion}, Chile`);
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [deliveryType, agencyName, destStreet, destNumber, destCommune, destRegion]);

  // Cotizar automáticamente en vivo
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setCotizando(true);
      try {
        const res = await api.post("/shipping/starken/quote", {
          origin_region: originRegion,
          origin_commune: originCommune,
          dest_region: destRegion,
          dest_commune: destCommune,
          delivery_type: deliveryType,
          service_type: serviceType,
          payment_mode: paymentMode,
          size_code: sizeCode,
          weight_kg: Math.max(0.05, Number(weightKg) || 0.5),
          length_cm: Math.max(1, Number(lengthCm) || 15),
          width_cm: Math.max(1, Number(widthCm) || 10),
          height_cm: Math.max(1, Number(heightCm) || 10),
          declared_value: Math.max(0, Math.round(Number(declaredValue) || 0)),
          ...(appliedCoupon ? { coupon_code: appliedCoupon } : {}),
        });
        setQuote(res.data as StarkenQuoteResult);
      } catch {
        // Silencioso en recálculo en vivo
      } finally {
        setCotizando(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    originRegion,
    originCommune,
    destRegion,
    destCommune,
    deliveryType,
    serviceType,
    paymentMode,
    sizeCode,
    weightKg,
    lengthCm,
    widthCm,
    heightCm,
    declaredValue,
    appliedCoupon,
  ]);

  const validarCupon = async () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      setAppliedCoupon("");
      return;
    }
    setValidatingCoupon(true);
    try {
      const res = await api.post("/shipping/starken/quote", {
        origin_region: originRegion,
        origin_commune: originCommune,
        dest_region: destRegion,
        dest_commune: destCommune,
        delivery_type: deliveryType,
        service_type: serviceType,
        payment_mode: paymentMode,
        size_code: sizeCode,
        weight_kg: Math.max(0.05, Number(weightKg) || 0.5),
        length_cm: Math.max(1, Number(lengthCm) || 15),
        width_cm: Math.max(1, Number(widthCm) || 10),
        height_cm: Math.max(1, Number(heightCm) || 10),
        declared_value: Math.max(0, Math.round(Number(declaredValue) || 0)),
        coupon_code: code,
      });
      const qRes = res.data as StarkenQuoteResult;
      setQuote(qRes);
      if (qRes.coupon?.valid) {
        setAppliedCoupon(qRes.coupon.code);
        setCouponInput(qRes.coupon.code);
      } else {
        setAppliedCoupon("");
      }
    } finally {
      setValidatingCoupon(false);
    }
  };

  const elegirTalla = (s: StarkenSizeMeta) => {
    setSizeCode(s.code);
    if (s.code === "XS") {
      setWeightKg(0.5);
      setLengthCm(20);
      setWidthCm(10);
      setHeightCm(10);
    } else if (s.code === "S") {
      setWeightKg(1.5);
      setLengthCm(30);
      setWidthCm(20);
      setHeightCm(15);
    } else if (s.code === "M") {
      setWeightKg(4.0);
      setLengthCm(40);
      setWidthCm(20);
      setHeightCm(30);
    } else if (s.code === "L") {
      setWeightKg(7.5);
      setLengthCm(60);
      setWidthCm(25);
      setHeightCm(25);
    } else {
      setWeightKg(14.0);
      setLengthCm(70);
      setWidthCm(50);
      setHeightCm(50);
    }
  };

  const payloadActual = () => ({
    origin_region: originRegion,
    origin_commune: originCommune,
    sender_name: senderName || "Alpacachino Store",
    sender_rut: senderRut || null,
    sender_phone: senderPhone || null,
    sender_email: senderEmail || null,
    sender_address: senderAddress || null,
    dest_region: destRegion,
    dest_commune: destCommune,
    delivery_type: deliveryType,
    agency_name: deliveryType === "sucursal" ? agencyName || null : null,
    payment_mode: paymentMode,
    recipient_name: recipientName || null,
    recipient_rut: recipientRut || null,
    recipient_phone: recipientPhone || null,
    recipient_email: recipientEmail || null,
    dest_street: deliveryType === "domicilio" ? destStreet || null : null,
    dest_number: deliveryType === "domicilio" ? destNumber || null : null,
    dest_apartment: deliveryType === "domicilio" ? destApartment || null : null,
    dest_reference: destReference || null,
    size_code: sizeCode,
    weight_kg: Math.max(0.05, Number(weightKg) || 0.5),
    length_cm: Math.max(1, Number(lengthCm) || 15),
    width_cm: Math.max(1, Number(widthCm) || 10),
    height_cm: Math.max(1, Number(heightCm) || 10),
    service_type: serviceType,
    content_description: contentDescription || "Mangas / Cómics",
    declared_value: Math.max(0, Math.round(Number(declaredValue) || 0)),
    order_reference: orderReference || null,
    coupon_code: quote?.coupon?.valid ? quote.coupon.code : null,
    tracking_number: modo === "admin" ? trackingNumber || null : null,
    notes: notes || null,
  });

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setAviso(null);
    if (!recipientName.trim() && modo === "admin") {
      setAviso({ tono: "error", texto: "Ingresa el nombre del destinatario para generar el envío." });
      return;
    }
    if (deliveryType === "domicilio" && modo === "admin" && !destStreet.trim()) {
      setAviso({ tono: "error", texto: "Ingresa la calle de destino para entrega a domicilio." });
      return;
    }
    setGuardando(true);
    try {
      const endpoint = modo === "admin" ? "/shipping/starken/admin/shipments" : "/shipping/starken/shipments";
      const res = await api.post(endpoint, payloadActual());
      const sh = (res.data as { shipment: StarkenShipment }).shipment;
      setUltimoEnvio(sh);
      setAviso({
        tono: "ok",
        texto:
          modo === "admin"
            ? `Envío Starken ${sh.code} generado y guardado correctamente (${clp(sh.quoted_price)}).`
            : `Cotización Starken ${sh.code} guardada (${clp(sh.quoted_price)}). Puedes enviarla por WhatsApp para coordinar el despacho.`,
      });
      onSaved?.();
    } catch {
      setAviso({ tono: "error", texto: "No se pudo guardar el registro. Revisa los datos e intenta nuevamente." });
    } finally {
      setGuardando(false);
    }
  };

  const copiarFicha = async () => {
    const txt = formatearFichaStarken({
      ...payloadActual(),
      code: ultimoEnvio?.code,
      effective_size: quote?.effective_size ?? sizeCode,
      insurance_amount: quote?.insurance_amount ?? 0,
      quoted_price: quote?.quoted_price ?? 0,
      estimated_days: quote?.estimated_days,
    } as Partial<StarkenShipment>);
    try {
      await navigator.clipboard.writeText(txt);
      setAviso({ tono: "ok", texto: "Ficha Starken copiada. Lista para pegar en starken.cl o WhatsApp." });
    } catch {
      setAviso({ tono: "atencion", texto: "No se pudo acceder al portapapeles." });
    }
  };

  const whatsappUrl = useMemo(() => {
    const msg = formatearFichaStarken({
      ...payloadActual(),
      code: ultimoEnvio?.code,
      effective_size: quote?.effective_size ?? sizeCode,
      insurance_amount: quote?.insurance_amount ?? 0,
      quoted_price: quote?.quoted_price ?? 0,
      estimated_days: quote?.estimated_days,
    } as Partial<StarkenShipment>);
    return urlWhatsApp(import.meta.env.VITE_WHATSAPP_NUMBER ?? config?.seller?.phone, msg);
  }, [
    config?.seller?.phone,
    ultimoEnvio,
    quote,
    originRegion,
    originCommune,
    destRegion,
    destCommune,
    deliveryType,
    agencyName,
    paymentMode,
    serviceType,
    sizeCode,
    weightKg,
    lengthCm,
    widthCm,
    heightCm,
    contentDescription,
    declaredValue,
    orderReference,
    recipientName,
    recipientRut,
    recipientPhone,
    recipientEmail,
    destStreet,
    destNumber,
    destApartment,
    destReference,
  ]);

  return (
    <form onSubmit={guardar} className="grid gap-6 lg:grid-cols-[1fr_22rem] items-start">
      <div className="space-y-5">
        {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

        {/* 1. Trayecto, modalidad y tipo de pago */}
        <fieldset className="panel p-5 space-y-4">
          <legend className="px-2 font-display text-base font-extrabold text-tinta">
            1. Origen, destino y modalidad Starken
          </legend>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="etiqueta-campo">Región de origen</label>
              <select
                className="campo"
                value={originRegion}
                onChange={(e) => {
                  const r = e.target.value;
                  setOriginRegion(r);
                  const first = regions.find((x) => x.name === r)?.communes[0];
                  if (first) setOriginCommune(first);
                }}
              >
                {regions.map((r) => (
                  <option key={r.name} value={r.name}>{r.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="etiqueta-campo">Comuna de origen</label>
              <select className="campo" value={originCommune} onChange={(e) => setOriginCommune(e.target.value)}>
                {originCommunes.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="etiqueta-campo">Región de destino *</label>
              <select
                className="campo"
                value={destRegion}
                onChange={(e) => {
                  const r = e.target.value;
                  setDestRegion(r);
                  const first = regions.find((x) => x.name === r)?.communes[0];
                  if (first) setDestCommune(first);
                }}
              >
                {regions.map((r) => (
                  <option key={r.name} value={r.name}>{r.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="etiqueta-campo">Comuna de destino *</label>
              <select className="campo" value={destCommune} onChange={(e) => setDestCommune(e.target.value)}>
                {destCommunes.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setDeliveryType("sucursal")}
              className={`rounded-xl border-2 p-3 text-left transition-all ${
                deliveryType === "sucursal"
                  ? "border-[#00843D] bg-[#00843D]/10"
                  : "border-humo hover:border-tinta-suave/40"
              }`}
            >
              <p className="font-bold text-sm text-tinta">🏢 Retiro en Agencia / Sucursal Starken</p>
              <p className="text-xs text-tinta-suave mt-0.5">Retiras en sucursal Starken de tu ciudad (más económico)</p>
            </button>
            <button
              type="button"
              onClick={() => setDeliveryType("domicilio")}
              className={`rounded-xl border-2 p-3 text-left transition-all ${
                deliveryType === "domicilio"
                  ? "border-[#00843D] bg-[#00843D]/10"
                  : "border-humo hover:border-tinta-suave/40"
              }`}
            >
              <p className="font-bold text-sm text-tinta">🏠 Entrega a domicilio</p>
              <p className="text-xs text-tinta-suave mt-0.5">Llega directo a tu casa u oficina</p>
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="etiqueta-campo">Tipo de servicio</label>
              <select
                className="campo"
                value={serviceType}
                onChange={(e) => setServiceType(e.target.value as "normal" | "express")}
              >
                <option value="normal">Normal (tarifa estándar)</option>
                <option value="express">Express (entrega prioritaria, +25% est.)</option>
              </select>
            </div>
            <div>
              <label className="etiqueta-campo">Modalidad de pago del envío</label>
              <select
                className="campo"
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as "por_pagar" | "pagado")}
              >
                <option value="por_pagar">Por Pagar (pagas al retirar / recibir)</option>
                <option value="pagado">Pagado en origen (prepago con el pedido)</option>
              </select>
            </div>
          </div>

          {deliveryType === "sucursal" && (
            <div>
              <label className="etiqueta-campo">Nombre o dirección Agencia / Sucursal Starken</label>
              <input
                className="campo"
                placeholder="Ej. Starken Av. Providencia 1234"
                value={agencyName}
                onChange={(e) => setAgencyName(e.target.value)}
              />
            </div>
          )}

          {/* Mapa interactivo de Agencias Starken / Dirección */}
          <div className="rounded-xl border border-[#00843D]/30 bg-[#00843D]/5 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-tinta">
                🗺️{" "}
                {deliveryType === "sucursal"
                  ? `Mapa de Agencias / Sucursales Starken en ${destCommune}`
                  : `Ubicación en mapa · ${destStreet.trim() ? `${destStreet} ${destNumber}, ` : ""}${destCommune}`}
              </p>
              <a
                href="https://www.starken.cl/sucursales"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] font-bold text-[#00843D] hover:underline"
              >
                Ver sucursales oficiales Starken ↗
              </a>
            </div>

            {deliveryType === "sucursal" && (
              <div className="space-y-1.5">
                {buscandoAgencias && (
                  <p className="text-[11px] text-tinta-suave">Buscando agencias Starken cercanas…</p>
                )}
                {!buscandoAgencias && nearbyAgencies.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {nearbyAgencies.map((pt, idx) => (
                      <button
                        key={`${pt.lat}-${pt.lon}-${idx}`}
                        type="button"
                        onClick={() => {
                          setAgencyName(pt.address);
                          setMapQuery(`${pt.address}, Chile`);
                        }}
                        className="rounded-full border border-[#00843D]/30 bg-superficie px-2.5 py-1 text-[11px] font-medium text-tinta hover:border-[#00843D] hover:bg-[#00843D]/10 transition-colors"
                      >
                        📍 {pt.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="overflow-hidden rounded-lg border border-humo bg-superficie">
              <iframe
                title="Mapa Starken"
                src={`https://maps.google.com/maps?q=${encodeURIComponent(mapQuery)}&t=&z=14&ie=UTF8&iwloc=&output=embed`}
                className="w-full h-64 border-0"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </div>
            <p className="text-[11px] text-tinta-suave">
              {deliveryType === "sucursal"
                ? "Haz clic en una sucursal sugerida para autocompletarla o escribe la calle/comuna para ubicar tu agencia Starken más cercana."
                : "Al escribir la calle y número en «Datos del destinatario», el mapa se actualiza automáticamente para verificar la dirección."}
            </p>
          </div>
        </fieldset>

        {/* 2. Tamaño, peso y medidas del paquete */}
        <fieldset className="panel p-5 space-y-4">
          <legend className="px-2 font-display text-base font-extrabold text-tinta">
            2. Tamaño, peso y contenido del paquete (Tarifa Simple)
          </legend>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {sizes.map((s) => {
              const active = sizeCode === s.code;
              return (
                <button
                  key={s.code}
                  type="button"
                  onClick={() => elegirTalla(s)}
                  className={`rounded-xl border-2 p-3 text-left transition-all ${
                    active ? "border-[#00843D] bg-[#00843D]/10" : "border-humo hover:border-[#00843D]/40"
                  }`}
                >
                  <p className="font-display text-lg font-extrabold text-tinta">{s.code}</p>
                  <p className="text-[11px] font-semibold text-[#00843D]">Hasta {s.max_kg} kg</p>
                  <p className="text-[10px] text-tinta-suave mt-0.5">
                    {s.length_cm}×{s.width_cm}×{s.height_cm} cm
                  </p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="etiqueta-campo">Peso (kg)</label>
              <input
                type="number"
                step="0.05"
                min={0.05}
                max={80}
                className="campo"
                value={weightKg}
                onChange={(e) => setWeightKg(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Largo (cm)</label>
              <input
                type="number"
                min={1}
                max={200}
                className="campo"
                value={lengthCm}
                onChange={(e) => setLengthCm(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Ancho (cm)</label>
              <input
                type="number"
                min={1}
                max={200}
                className="campo"
                value={widthCm}
                onChange={(e) => setWidthCm(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Alto (cm)</label>
              <input
                type="number"
                min={1}
                max={200}
                className="campo"
                value={heightCm}
                onChange={(e) => setHeightCm(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="etiqueta-campo">Contenido del paquete</label>
              <input
                className="campo"
                maxLength={200}
                value={contentDescription}
                onChange={(e) => setContentDescription(e.target.value)}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Valor declarado (CLP)</label>
              <input
                type="number"
                min={0}
                step={500}
                className="campo"
                value={declaredValue}
                onChange={(e) => setDeclaredValue(Number(e.target.value))}
              />
              <p className="mt-1 text-[10px] text-tinta-suave">
                Hasta $50.000 incluido; sobre eso +1% seguro estimado.
              </p>
            </div>
            <div>
              <label className="etiqueta-campo">N° Pedido / SKU (opcional)</label>
              <input
                className="campo"
                placeholder="Ej. ALP-0206"
                value={orderReference}
                onChange={(e) => setOrderReference(e.target.value)}
              />
            </div>
          </div>
        </fieldset>

        {/* 3. Datos del destinatario */}
        <fieldset className="panel p-5 space-y-4">
          <legend className="px-2 font-display text-base font-extrabold text-tinta">
            3. Datos del destinatario
          </legend>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="etiqueta-campo">Nombre completo {modo === "admin" ? "*" : ""}</label>
              <input className="campo" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">RUT (ej. 12.345.678-9)</label>
              <input className="campo" placeholder="12.345.678-9" value={recipientRut} onChange={(e) => setRecipientRut(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Teléfono (+56 9…)</label>
              <input className="campo" placeholder="+56 9 1234 5678" value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} />
            </div>
            <div>
              <label className="etiqueta-campo">Correo electrónico</label>
              <input type="email" className="campo" placeholder="cliente@correo.cl" value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} />
            </div>
          </div>

          {deliveryType === "domicilio" && (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">Calle {modo === "admin" ? "*" : ""}</label>
                <input className="campo" value={destStreet} onChange={(e) => setDestStreet(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Número</label>
                <input className="campo" value={destNumber} onChange={(e) => setDestNumber(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Depto / Casa / Oficina</label>
                <input className="campo" value={destApartment} onChange={(e) => setDestApartment(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">Referencia de entrega</label>
                <input className="campo" placeholder="Portón negro, conserjería, entre calles…" value={destReference} onChange={(e) => setDestReference(e.target.value)} />
              </div>
            </div>
          )}
        </fieldset>

        {/* 4. Remitente y Orden de Flete (solo Admin) */}
        {modo === "admin" && (
          <fieldset className="panel p-5 space-y-4">
            <legend className="px-2 font-display text-base font-extrabold text-tinta">
              4. Remitente y Orden de Flete (OF) Starken
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="etiqueta-campo">Nombre remitente</label>
                <input className="campo" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">RUT remitente</label>
                <input className="campo" value={senderRut} onChange={(e) => setSenderRut(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Teléfono remitente</label>
                <input className="campo" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Correo remitente</label>
                <input type="email" className="campo" value={senderEmail} onChange={(e) => setSenderEmail(e.target.value)} />
              </div>
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">Dirección de origen</label>
                <input className="campo" value={senderAddress} onChange={(e) => setSenderAddress(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">N° Orden de Flete / OF Starken (opcional)</label>
                <input className="campo" placeholder="Ej. 612345678" value={trackingNumber} onChange={(e) => setTrackingNumber(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Notas internas</label>
                <input className="campo" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          </fieldset>
        )}
      </div>

      {/* Panel lateral fijo */}
      <aside className="panel p-5 space-y-4 lg:sticky lg:top-24 border-2 border-[#00843D]/35">
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold uppercase tracking-wide text-[#00843D]">Cotización Starken</p>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold text-white ${
                paymentMode === "pagado" ? "bg-[#00843D]" : "bg-[#FF6B00]"
              }`}
            >
              {paymentMode === "pagado" ? "Pagado" : "Por Pagar"}
            </span>
          </div>
          {quote?.coupon?.valid && (quote.discount_amount ?? 0) > 0 && (
            <p className="mt-1 text-sm font-semibold text-tinta-suave line-through">
              {clp(quote.subtotal_price ?? quote.quoted_price + (quote.discount_amount ?? 0))}
            </p>
          )}
          <p className="mt-0.5 font-display text-4xl font-extrabold text-tinta">
            {quote ? clp(quote.quoted_price) : "…"}
          </p>
          {quote?.coupon?.valid && (quote.discount_amount ?? 0) > 0 && (
            <p className="mt-1 text-xs font-bold text-exito">
              ✓ Ahorro {clp(quote.discount_amount ?? 0)} con cupón {quote.coupon.code}
            </p>
          )}
          <p className="text-xs text-tinta-suave mt-1">
            {cotizando ? "Calculando…" : quote?.estimated_days ? `Entrega estimada: ${quote.estimated_days}` : ""}
          </p>
        </div>

        {/* Validador de cupones Starken */}
        <div className="space-y-2 border-t border-humo pt-3">
          <label className="block text-xs font-bold text-tinta">🎟️ Cupón de descuento Starken</label>
          <div className="flex gap-1.5">
            <input
              className="campo !py-1.5 !text-xs uppercase flex-1"
              placeholder="Ej. STARKEN10 o AGENCIA500"
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void validarCupon();
                }
              }}
            />
            {appliedCoupon ? (
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs"
                onClick={() => {
                  setAppliedCoupon("");
                  setCouponInput("");
                }}
              >
                Quitar
              </button>
            ) : (
              <button
                type="button"
                disabled={validatingCoupon || !couponInput.trim()}
                className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                onClick={() => void validarCupon()}
              >
                {validatingCoupon ? "…" : "Validar"}
              </button>
            )}
          </div>
          {quote?.coupon && (
            <p
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                quote.coupon.valid ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"
              }`}
            >
              {quote.coupon.valid ? "✓ " : "✗ "}
              {quote.coupon.message}
            </p>
          )}
        </div>

        {quote && (
          <div className="space-y-2.5 text-xs border-t border-humo pt-3">
            <div className="flex justify-between">
              <span className="text-tinta-suave">Macrozona</span>
              <span className="font-bold text-tinta">{quote.zone.replace("_", " ")}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-tinta-suave">Talla efectiva</span>
              <span className="font-bold text-[#00843D]">{quote.effective_size}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-tinta-suave">Peso físico / volumétrico</span>
              <span className="font-semibold text-tinta">
                {quote.weight_kg} kg / {quote.volumetric_weight_kg} kg
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-tinta-suave">Peso tarifable</span>
              <span className="font-bold text-tinta">{quote.billable_weight_kg} kg</span>
            </div>
            {quote.insurance_amount > 0 && (
              <div className="flex justify-between">
                <span className="text-tinta-suave">Seguro adicional (&gt;$50.000)</span>
                <span className="font-semibold text-tinta">+{clp(quote.insurance_amount)}</span>
              </div>
            )}

            {quote.size_upgraded && (
              <p className="rounded-lg bg-durazno-tenue px-2.5 py-2 text-[11px] font-semibold text-durazno-hondo">
                Por peso o dimensiones ({quote.billable_weight_kg} kg), el paquete sube automáticamente de talla {quote.selected_size} a <b>{quote.effective_size}</b>.
              </p>
            )}
            {quote.exceeds_max_dimensions && (
              <p className="rounded-lg bg-alerta-tenue px-2.5 py-2 text-[11px] font-semibold text-alerta">
                Supera el máximo estándar Tarifa Simple (100 cm / 25 kg). Confirma en sucursal antes de despachar.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-humo">
              <div className={`rounded-lg p-2 border ${deliveryType === "sucursal" ? "border-[#00843D] bg-[#00843D]/10" : "border-humo"}`}>
                <p className="text-[10px] text-tinta-suave">Agencia / Sucursal</p>
                <p className="font-bold text-sm text-tinta">{clp(quote.price_sucursal)}</p>
              </div>
              <div className={`rounded-lg p-2 border ${deliveryType === "domicilio" ? "border-[#00843D] bg-[#00843D]/10" : "border-humo"}`}>
                <p className="text-[10px] text-tinta-suave">Domicilio</p>
                <p className="font-bold text-sm text-tinta">{clp(quote.price_domicilio)}</p>
              </div>
            </div>
          </div>
        )}

        <div className="space-y-2 pt-2 border-t border-humo">
          <button type="submit" disabled={guardando} className="btn btn-primario w-full">
            {guardando
              ? "Guardando…"
              : modo === "admin"
                ? "📦 Generar y guardar envío Starken"
                : "💾 Guardar solicitud de cotización"}
          </button>

          {modo === "admin" ? (
            <>
              <button type="button" onClick={() => void copiarFicha()} className="btn btn-secundario w-full text-xs">
                📋 Copiar ficha para Starken
              </button>
              <button
                type="button"
                onClick={() =>
                  imprimirEtiquetaStarken({
                    ...payloadActual(),
                    code: ultimoEnvio?.code,
                    effective_size: quote?.effective_size ?? sizeCode,
                    insurance_amount: quote?.insurance_amount ?? 0,
                    quoted_price: quote?.quoted_price ?? 0,
                    estimated_days: quote?.estimated_days,
                  } as Partial<StarkenShipment>)
                }
                className="btn btn-secundario w-full text-xs"
              >
                🖨️ Imprimir etiqueta
              </button>
              <a
                href="https://www.starken.cl/cotizador"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secundario w-full text-xs text-center"
              >
                🌐 Abrir cotizador starken.cl ↗
              </a>
            </>
          ) : (
            <>
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secundario w-full text-xs text-center"
                >
                  📲 Enviar cotización por WhatsApp
                </a>
              )}
              <button type="button" onClick={() => void copiarFicha()} className="btn btn-secundario w-full text-xs">
                📋 Copiar cotización
              </button>
              <a
                href="https://www.starken.cl/seguimiento"
                target="_blank"
                rel="noopener noreferrer"
                className="block text-center text-xs font-semibold text-[#00843D] hover:underline pt-1"
              >
                Seguir un envío en Starken ↗
              </a>
            </>
          )}
        </div>

        {quote?.reference_note && (
          <p className="text-[11px] leading-relaxed text-tinta-suave">{quote.reference_note}</p>
        )}
      </aside>
    </form>
  );
}
