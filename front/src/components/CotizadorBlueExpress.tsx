import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { api } from "../api/client";
import { useConfig } from "../api/config";
import { urlWhatsApp } from "../lib/whatsapp";
import { Aviso } from "./ui";
import { clp } from "../lib/format";

export interface BlueXRegion {
  name: string;
  zone: "RM" | "CENTRO" | "EXTREMA";
  communes: string[];
}

export interface BlueXSizeMeta {
  code: "XS" | "S" | "M" | "L";
  label: string;
  max_kg: number;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  description: string;
}

export const DEFAULT_ORIGIN_POINT =
  "Punto Blue Express · Av. Apoquindo 7068, Loc K, 7571727 Las Condes, Región Metropolitana";

export interface BlueXMeta {
  regions: BlueXRegion[];
  sizes: BlueXSizeMeta[];
  default_origin: {
    region: string;
    commune: string;
    point_label?: string;
    address?: string;
  };
}

export interface BlueXCouponFeedback {
  code: string;
  valid: boolean;
  message: string;
  description?: string | null;
  discount_type?: string;
  discount_value?: number;
  discount_amount: number;
}

export interface BlueXPointItem {
  name: string;
  point_type?: string;
  address: string;
  lat: number;
  lon: number;
  schedule?: string | null;
}

export interface BlueXQuoteResult {
  zone: string;
  selected_size: string;
  effective_size: string;
  size_upgraded: boolean;
  exceeds_max_dimensions: boolean;
  weight_kg: number;
  volumetric_weight_kg: number;
  billable_weight_kg: number;
  service_type: "estandar";
  delivery_type: "domicilio" | "punto_blue";
  price_punto_blue: number;
  price_domicilio: number;
  subtotal_price?: number;
  discount_amount?: number;
  quoted_price: number;
  coupon?: BlueXCouponFeedback | null;
  estimated_days: string;
  reference_note: string;
}

export interface BlueXShipment {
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
  delivery_type: "domicilio" | "punto_blue";
  pickup_point_name: string | null;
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
  service_type: string;
  content_description: string | null;
  declared_value: number;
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
  bx_draft_status?: "none" | "queued" | "draft_ready" | "approved" | "rejected" | "error";
  bx_live_price?: number | null;
  bx_draft_screenshot_url?: string | null;
  bx_draft_notes?: string | null;
  bx_approved_at?: string | null;
  is_test_shipment?: boolean;
}

export function formatearFichaBlueExpress(s: Partial<BlueXShipment> & { quoted_price?: number; estimated_days?: string | null }): string {
  const destino = s.delivery_type === "punto_blue"
    ? `Punto Blue Express / Copec: ${s.pickup_point_name || "(Por confirmar)"}`
    : `${s.dest_street || ""} ${s.dest_number || ""}${s.dest_apartment ? `, ${s.dest_apartment}` : ""}`.trim();
  return [
    `=== ENVÍO BLUE EXPRESS (${s.code || "COTIZACIÓN"}) ===`,
    `Origen: ${s.sender_address || DEFAULT_ORIGIN_POINT}`,
    `Destino: ${s.dest_commune || ""}, ${s.dest_region || ""}`,
    `Modalidad: ${s.delivery_type === "punto_blue" ? "Retiro en Punto Blue / Copec / Locker" : "Entrega a Domicilio"} (Servicio estándar Blue Express)`,
    `Dirección / Punto: ${destino || "—"}`,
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
    s.coupon_code && (s.discount_amount ?? 0) > 0
      ? `Cupón aplicado: ${s.coupon_code} (-${clp(Number(s.discount_amount || 0))})`
      : "",
    `Tarifa estimada: ${clp(Number(s.quoted_price || 0))} (${s.estimated_days || "según destino"})`,
    s.tracking_number ? `N° Seguimiento / OT: ${s.tracking_number}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function imprimirEtiquetaBlueExpress(s: Partial<BlueXShipment>) {
  const win = window.open("", "_blank", "width=720,height=900");
  if (!win) return;
  const destAddr =
    s.delivery_type === "punto_blue"
      ? `PUNTO BLUE / COPEC: ${s.pickup_point_name || "Por definir"}`
      : `${s.dest_street || ""} ${s.dest_number || ""}${s.dest_apartment ? `, ${s.dest_apartment}` : ""}`;
  win.document.write(`<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Etiqueta Envío ${s.code || "Blue Express"}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 24px; color: #111; }
    .box { border: 3px solid #111; padding: 20px; max-width: 540px; margin: 0 auto; border-radius: 8px; }
    .head { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #111; padding-bottom: 12px; margin-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 900; }
    .badge { background: #1d4ed8; color: #fff; padding: 4px 10px; border-radius: 4px; font-size: 13px; font-weight: 700; }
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
      </div>
      <div class="badge">BLUE EXPRESS · ${s.effective_size || s.size_code || "S"}</div>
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
        <div>${s.sender_address || DEFAULT_ORIGIN_POINT}</div>
      </div>
      <div style="text-align:right;">
        <div class="lbl">Paquete</div>
        <div>Peso: <b>${s.weight_kg ?? 0} kg</b></div>
        <div>Medidas: <b>${s.length_cm ?? 0}×${s.width_cm ?? 0}×${s.height_cm ?? 0} cm</b></div>
        <div>Servicio: <b>Estándar Blue Express</b></div>
        <div>Valor decl.: <b>${clp(Number(s.declared_value || 0))}</b></div>
      </div>
    </div>
    <div class="sec">
      <div class="lbl">Contenido</div>
      <div>${s.content_description || "Mangas / Cómics"} · Tarifa est.: <b>${clp(Number(s.quoted_price || 0))}</b>${s.coupon_code && (s.discount_amount ?? 0) > 0 ? ` (Cupón ${s.coupon_code}: -${clp(Number(s.discount_amount || 0))})` : ""}</div>
      ${s.tracking_number ? `<div style="margin-top:6px;">OT / Seguimiento Blue Express: <b style="font-size:15px;">${s.tracking_number}</b></div>` : ""}
    </div>
  </div>
  <div style="text-align:center;margin-top:16px;">
    <button onclick="window.print()" style="padding:10px 20px;font-weight:700;cursor:pointer;">🖨️ Imprimir etiqueta</button>
  </div>
</body>
</html>`);
  win.document.close();
}

export default function CotizadorBlueExpress({
  modo,
  onSaved,
}: {
  modo: "cliente" | "admin";
  onSaved?: () => void;
}) {
  const { data: config } = useConfig();

  const { data: meta } = useQuery({
    queryKey: ["bluex-meta"],
    queryFn: async () => {
      const res = await api.get("/shipping/bluex/meta");
      return res.data as BlueXMeta;
    },
    staleTime: 1000 * 60 * 30,
  });

  const regions = meta?.regions ?? [];
  const sizes = meta?.sizes ?? [];

  const [originRegion, setOriginRegion] = useState("Región Metropolitana");
  const [originCommune, setOriginCommune] = useState("Las Condes");
  const [destRegion, setDestRegion] = useState("Región Metropolitana");
  const [destCommune, setDestCommune] = useState("Santiago");
  const [deliveryType, setDeliveryType] = useState<"domicilio" | "punto_blue">("punto_blue");
  const serviceType = "estandar" as const;
  const [pickupPointName, setPickupPointName] = useState("");
  const [mapMode, setMapMode] = useState<"oficial" | "google">("oficial");
  const [preparandoDraft, setPreparandoDraft] = useState(false);

  const [sizeCode, setSizeCode] = useState<"XS" | "S" | "M" | "L">("S");
  const [weightKg, setWeightKg] = useState(0.8);
  const [lengthCm, setLengthCm] = useState(25);
  const [widthCm, setWidthCm] = useState(20);
  const [heightCm, setHeightCm] = useState(8);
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
  const [senderAddress, setSenderAddress] = useState(DEFAULT_ORIGIN_POINT);
  const [trackingNumber, setTrackingNumber] = useState("");
  const [notes, setNotes] = useState("");

  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [validatingCoupon, setValidatingCoupon] = useState(false);

  const [nearbyPoints, setNearbyPoints] = useState<BlueXPointItem[]>([]);
  const [buscandoPuntos, setBuscandoPuntos] = useState(false);
  const [mapQuery, setMapQuery] = useState("Blue Express Copec Santiago, Región Metropolitana, Chile");

  const [quote, setQuote] = useState<BlueXQuoteResult | null>(null);
  const [cotizando, setCotizando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ultimoEnvio, setUltimoEnvio] = useState<BlueXShipment | null>(null);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  // En modo admin, precargar remitente desde la integración Blue Express
  const { data: bxIntStatus } = useQuery({
    queryKey: ["admin-bluex-integration-status"],
    queryFn: async () => (await api.get("/shipping/bluex/admin/integration/status")).data as {
      config: {
        account_email?: string | null;
        sender_name?: string | null;
        sender_rut?: string | null;
        sender_phone?: string | null;
        sender_region?: string | null;
        sender_commune?: string | null;
        sender_address?: string | null;
      };
    },
    enabled: modo === "admin",
    staleTime: 60_000,
  });

  useEffect(() => {
    const c = bxIntStatus?.config;
    if (!c || modo !== "admin") return;
    if (c.sender_name && senderName === "Alpacachino Store") setSenderName(c.sender_name);
    if (c.sender_rut && !senderRut) setSenderRut(c.sender_rut);
    if (c.sender_phone && !senderPhone) setSenderPhone(c.sender_phone);
    if (c.account_email && !senderEmail) setSenderEmail(c.account_email);
    if (c.sender_address && !senderAddress) setSenderAddress(c.sender_address);
  }, [bxIntStatus, modo]);

  const originCommunes = useMemo(
    () => regions.find((r) => r.name === originRegion)?.communes ?? [],
    [regions, originRegion]
  );
  const destCommunes = useMemo(
    () => regions.find((r) => r.name === destRegion)?.communes ?? [],
    [regions, destRegion]
  );

  // Actualizar mapa interactivo Blue Express / dirección con debounce (500ms)
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      if (deliveryType === "punto_blue") {
        const qTerm = pickupPointName.trim();
        const mq = `Blue Express Copec ${qTerm ? `${qTerm} ` : ""}${destCommune}, ${destRegion}, Chile`;
        setMapQuery(mq);
        setBuscandoPuntos(true);
        try {
          const res = await api.get("/shipping/bluex/points", {
            params: { commune: destCommune, region: destRegion, ...(qTerm ? { q: qTerm } : {}) },
          });
          const d = res.data as { items: BlueXPointItem[]; map_query?: string };
          setNearbyPoints(d.items ?? []);
          if (d.map_query) setMapQuery(d.map_query);
        } catch {
          setNearbyPoints([]);
        } finally {
          setBuscandoPuntos(false);
        }
      } else {
        setNearbyPoints([]);
        const addr = [destStreet.trim(), destNumber.trim()].filter(Boolean).join(" ");
        setMapQuery(`${addr ? `${addr}, ` : ""}${destCommune}, ${destRegion}, Chile`);
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [deliveryType, pickupPointName, destStreet, destNumber, destCommune, destRegion]);

  // Cotizar automáticamente en vivo cuando cambia trayecto, talla, peso, medidas o cupón
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setCotizando(true);
      try {
        const res = await api.post("/shipping/bluex/quote", {
          origin_region: originRegion,
          origin_commune: originCommune,
          dest_region: destRegion,
          dest_commune: destCommune,
          delivery_type: deliveryType,
          service_type: serviceType,
          size_code: sizeCode,
          weight_kg: Math.max(0.05, Number(weightKg) || 0.5),
          length_cm: Math.max(1, Number(lengthCm) || 15),
          width_cm: Math.max(1, Number(widthCm) || 12),
          height_cm: Math.max(1, Number(heightCm) || 8),
          ...(appliedCoupon ? { coupon_code: appliedCoupon } : {}),
        });
        setQuote(res.data as BlueXQuoteResult);
      } catch {
        // Silencioso en recálculo en vivo
      } finally {
        setCotizando(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [originRegion, originCommune, destRegion, destCommune, deliveryType, serviceType, sizeCode, weightKg, lengthCm, widthCm, heightCm, appliedCoupon]);

  const validarCupon = async () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      setAppliedCoupon("");
      return;
    }
    setValidatingCoupon(true);
    try {
      const res = await api.post("/shipping/bluex/quote", {
        origin_region: originRegion,
        origin_commune: originCommune,
        dest_region: destRegion,
        dest_commune: destCommune,
        delivery_type: deliveryType,
        service_type: serviceType,
        size_code: sizeCode,
        weight_kg: Math.max(0.05, Number(weightKg) || 0.5),
        length_cm: Math.max(1, Number(lengthCm) || 15),
        width_cm: Math.max(1, Number(widthCm) || 12),
        height_cm: Math.max(1, Number(heightCm) || 8),
        coupon_code: code,
      });
      const qRes = res.data as BlueXQuoteResult;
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

  const elegirTalla = (s: BlueXSizeMeta) => {
    setSizeCode(s.code);
    if (s.code === "XS") {
      setWeightKg(0.4);
      setLengthCm(15);
      setWidthCm(12);
      setHeightCm(6);
    } else if (s.code === "S") {
      setWeightKg(1.0);
      setLengthCm(25);
      setWidthCm(20);
      setHeightCm(10);
    } else if (s.code === "M") {
      setWeightKg(3.5);
      setLengthCm(30);
      setWidthCm(28);
      setHeightCm(20);
    } else {
      setWeightKg(8.0);
      setLengthCm(45);
      setWidthCm(35);
      setHeightCm(30);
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
    pickup_point_name: deliveryType === "punto_blue" ? pickupPointName || null : null,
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
    width_cm: Math.max(1, Number(widthCm) || 12),
    height_cm: Math.max(1, Number(heightCm) || 8),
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
      const endpoint = modo === "admin" ? "/shipping/bluex/admin/shipments" : "/shipping/bluex/shipments";
      const res = await api.post(endpoint, payloadActual());
      const sh = (res.data as { shipment: BlueXShipment }).shipment;
      setUltimoEnvio(sh);
      setAviso({
        tono: "ok",
        texto:
          modo === "admin"
            ? `Envío ${sh.code} generado y guardado correctamente (${clp(sh.quoted_price)}).`
            : `Cotización ${sh.code} guardada (${clp(sh.quoted_price)}). Puedes enviarla por WhatsApp para coordinar el despacho.`,
      });
      onSaved?.();
    } catch {
      setAviso({ tono: "error", texto: "No se pudo guardar el registro. Revisa los datos e intenta nuevamente." });
    } finally {
      setGuardando(false);
    }
  };

  const copiarFicha = async () => {
    const txt = formatearFichaBlueExpress({
      ...payloadActual(),
      code: ultimoEnvio?.code,
      effective_size: quote?.effective_size ?? sizeCode,
      quoted_price: quote?.quoted_price ?? 0,
      estimated_days: quote?.estimated_days,
      delivery_type: deliveryType,
      service_type: serviceType,
    } as Partial<BlueXShipment>);
    try {
      await navigator.clipboard.writeText(txt);
      setAviso({ tono: "ok", texto: "Ficha de envío copiada. Lista para pegar en app.bluex.cl o WhatsApp." });
    } catch {
      setAviso({ tono: "atencion", texto: "No se pudo acceder al portapapeles." });
    }
  };

  const whatsappUrl = useMemo(() => {
    const msg = formatearFichaBlueExpress({
      ...payloadActual(),
      code: ultimoEnvio?.code,
      effective_size: quote?.effective_size ?? sizeCode,
      quoted_price: quote?.quoted_price ?? 0,
      estimated_days: quote?.estimated_days,
      delivery_type: deliveryType,
      service_type: serviceType,
    } as Partial<BlueXShipment>);
    return urlWhatsApp(import.meta.env.VITE_WHATSAPP_NUMBER ?? config?.seller?.phone, msg);
  }, [config?.seller?.phone, ultimoEnvio, quote, originRegion, originCommune, destRegion, destCommune, deliveryType, pickupPointName, serviceType, sizeCode, weightKg, lengthCm, widthCm, heightCm, contentDescription, declaredValue, orderReference, recipientName, recipientRut, recipientPhone, recipientEmail, destStreet, destNumber, destApartment, destReference]);

  return (
    <form onSubmit={guardar} className="grid gap-6 lg:grid-cols-[1fr_22rem] items-start">
      {/* Columna principal de campos Blue Express */}
      <div className="space-y-5">
        {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

        {/* 1. Trayecto y tipo de entrega */}
        <fieldset className="panel p-5 space-y-4">
          <legend className="px-2 font-display text-base font-extrabold text-tinta">
            1. Origen, destino y tipo de entrega
          </legend>

          {modo === "cliente" ? (
            <div className="rounded-xl border border-[#1877F2]/25 bg-[#1877F2]/5 px-4 py-3 text-xs">
              <p className="font-bold text-[#1877F2] uppercase tracking-wide text-[10px]">
                📍 Punto Blue Express de despacho (origen fijo)
              </p>
              <p className="mt-1 font-semibold text-tinta">
                {meta?.default_origin?.point_label || DEFAULT_ORIGIN_POINT}
              </p>
            </div>
          ) : (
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
              <p className="sm:col-span-2 text-[11px] text-tinta-suave">
                📍 Punto Blue Express preconfigurado: <b>Av. Apoquindo 7068, Loc K, Las Condes</b> (los clientes no ven tu dirección personal).
              </p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">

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
              onClick={() => setDeliveryType("punto_blue")}
              className={`rounded-xl border-2 p-3 text-left transition-all ${
                deliveryType === "punto_blue"
                  ? "border-[#1877F2] bg-[#1877F2]/10"
                  : "border-humo hover:border-tinta-suave/40"
              }`}
            >
              <p className="font-bold text-sm text-tinta">🏪 Punto Blue Express / Copec</p>
              <p className="text-xs text-tinta-suave mt-0.5">Retiras en sucursal o estación Copec (más económico)</p>
            </button>
            <button
              type="button"
              onClick={() => setDeliveryType("domicilio")}
              className={`rounded-xl border-2 p-3 text-left transition-all ${
                deliveryType === "domicilio"
                  ? "border-[#1877F2] bg-[#1877F2]/10"
                  : "border-humo hover:border-tinta-suave/40"
              }`}
            >
              <p className="font-bold text-sm text-tinta">🏠 Entrega a domicilio</p>
              <p className="text-xs text-tinta-suave mt-0.5">Llega directo a tu casa u oficina</p>
            </button>
          </div>

          {deliveryType === "punto_blue" && (
            <div>
              <label className="etiqueta-campo">Nombre o dirección Punto Blue / Copec / Locker</label>
              <input
                className="campo"
                placeholder="Ej. Copec Av. Apoquindo 4500 o Punto Blue seleccionado en el mapa"
                value={pickupPointName}
                onChange={(e) => setPickupPointName(e.target.value)}
              />
            </div>
          )}

          {/* Mapa interactivo Oficial Blue Express / Google Maps */}
          <div className="rounded-xl border border-[#1877F2]/30 bg-[#1877F2]/5 p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-tinta">
                🗺️ {deliveryType === "punto_blue"
                  ? `Puntos Blue Express / Copec / Lockers (${destCommune})`
                  : `Ubicación en mapa · ${destStreet.trim() ? `${destStreet} ${destNumber}, ` : ""}${destCommune}`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {deliveryType === "punto_blue" && (
                  <div className="inline-flex rounded-full border border-[#1877F2]/30 bg-superficie p-0.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setMapMode("oficial")}
                      className={`rounded-full px-2.5 py-0.5 transition-colors ${
                        mapMode === "oficial" ? "bg-[#1877F2] text-white" : "text-tinta-suave hover:text-tinta"
                      }`}
                    >
                      🔵 Mapa oficial Blue Express
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapMode("google")}
                      className={`rounded-full px-2.5 py-0.5 transition-colors ${
                        mapMode === "google" ? "bg-[#1877F2] text-white" : "text-tinta-suave hover:text-tinta"
                      }`}
                    >
                      Google Maps
                    </button>
                  </div>
                )}
                <a
                  href="https://www.blue.cl/lockers-puntos/encuentra-tu-punto"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-bold text-[#1877F2] hover:underline"
                >
                  Abrir en Blue.cl ↗
                </a>
              </div>
            </div>

            {deliveryType === "punto_blue" && (
              <div className="space-y-1.5">
                {buscandoPuntos && (
                  <p className="text-[11px] text-tinta-suave">Buscando sucursales Copec / Blue Express cercanas…</p>
                )}
                {!buscandoPuntos && nearbyPoints.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {nearbyPoints.map((pt, idx) => (
                      <button
                        key={`${pt.lat}-${pt.lon}-${idx}`}
                        type="button"
                        onClick={() => {
                          setPickupPointName(pt.address);
                          setMapQuery(`${pt.address}, Chile`);
                        }}
                        className="rounded-full border border-[#1877F2]/30 bg-superficie px-2.5 py-1 text-[11px] font-medium text-tinta hover:border-[#1877F2] hover:bg-[#1877F2]/10 transition-colors"
                      >
                        📍 {pt.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="overflow-hidden rounded-lg border border-humo bg-superficie">
              {deliveryType === "punto_blue" && mapMode === "oficial" ? (
                <iframe
                  title="Buscador Oficial Puntos Blue Express"
                  src="https://mapa-pickup.blue.cl/"
                  className="w-full h-[440px] border-0"
                  loading="lazy"
                  allow="geolocation"
                />
              ) : (
                <iframe
                  title="Mapa de ubicación"
                  src={`https://maps.google.com/maps?q=${encodeURIComponent(mapQuery)}&t=&z=14&ie=UTF8&iwloc=&output=embed`}
                  className="w-full h-72 border-0"
                  loading="lazy"
                  referrerPolicy="no-referrer-when-downgrade"
                />
              )}
            </div>
            <p className="text-[11px] text-tinta-suave">
              {deliveryType === "punto_blue"
                ? "Usa el buscador oficial de Blue Express arriba para encontrar cualquier Punto Blue, Copec o Locker real (con horarios y tipo de servicio), luego copia o elige su nombre/dirección."
                : "Al escribir la calle y número en «Datos del destinatario», el mapa se actualiza automáticamente para verificar la ubicación."}
            </p>
          </div>
        </fieldset>

        {/* 2. Tamaño, peso y medidas del paquete */}
        <fieldset className="panel p-5 space-y-4">
          <legend className="px-2 font-display text-base font-extrabold text-tinta">
            2. Tamaño, peso y contenido del paquete
          </legend>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {sizes.map((s) => {
              const active = sizeCode === s.code;
              return (
                <button
                  key={s.code}
                  type="button"
                  onClick={() => elegirTalla(s)}
                  className={`rounded-xl border-2 p-3 text-left transition-all ${
                    active ? "border-morado bg-morado-tenue/40" : "border-humo hover:border-morado/40"
                  }`}
                >
                  <p className="font-display text-lg font-extrabold text-tinta">{s.code}</p>
                  <p className="text-[11px] font-semibold text-morado-texto">Hasta {s.max_kg} kg</p>
                  <p className="text-[10px] text-tinta-suave mt-0.5">{s.length_cm}×{s.width_cm}×{s.height_cm} cm</p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="etiqueta-campo">Peso (kg)</label>
              <input
                type="number"
                step="0.1"
                min={0.05}
                max={50}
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

        {/* 3. Datos del destinatario (mismos campos que Blue Express) */}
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

        {/* 4. Datos del remitente y seguimiento (solo Admin) */}
        {modo === "admin" && (
          <fieldset className="panel p-5 space-y-4">
            <legend className="px-2 font-display text-base font-extrabold text-tinta">
              4. Remitente y seguimiento Blue Express (OT)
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
                <label className="etiqueta-campo">Punto Blue Express de origen (remitente)</label>
                <input className="campo" value={senderAddress} onChange={(e) => setSenderAddress(e.target.value)} />
                <p className="mt-1 text-[11px] text-tinta-suave">
                  Preconfigurado en <b>Av. Apoquindo 7068, Loc K, Las Condes</b> para proteger tu dirección personal.
                </p>
              </div>
              <div>
                <label className="etiqueta-campo">N° Seguimiento / OT Blue Express (opcional)</label>
                <input className="campo" placeholder="Ej. 9876543210" value={trackingNumber} onChange={(e) => setTrackingNumber(e.target.value)} />
              </div>
              <div>
                <label className="etiqueta-campo">Notas internas</label>
                <input className="campo" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          </fieldset>
        )}
      </div>

      {/* Panel lateral fijo con resultado de cotización */}
      <aside className="panel p-5 space-y-4 lg:sticky lg:top-24 border-2 border-[#1877F2]/30">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-[#1877F2]">Cotización Blue Express</p>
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

        {/* Validador de cupones Blue Express */}
        <div className="space-y-2 border-t border-humo pt-3">
          <label className="block text-xs font-bold text-tinta">🎟️ Cupón de descuento Blue Express</label>
          <div className="flex gap-1.5">
            <input
              className="campo !py-1.5 !text-xs uppercase flex-1"
              placeholder="Ej. BLUEX10 o PUNTOBLUE"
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
              <span className="text-tinta-suave">Zona tarifaria</span>
              <span className="font-bold text-tinta">{quote.zone}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-tinta-suave">Talla efectiva</span>
              <span className="font-bold text-morado-texto">{quote.effective_size}</span>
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

            {quote.size_upgraded && (
              <p className="rounded-lg bg-durazno-tenue px-2.5 py-2 text-[11px] font-semibold text-durazno-hondo">
                Por peso o dimensiones ({quote.billable_weight_kg} kg), el paquete sube automáticamente de talla {quote.selected_size} a <b>{quote.effective_size}</b>.
              </p>
            )}
            {quote.exceeds_max_dimensions && (
              <p className="rounded-lg bg-alerta-tenue px-2.5 py-2 text-[11px] font-semibold text-alerta">
                Supera el máximo estándar Blue Express (70 cm / 20 kg). Confirma antes de despachar.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-humo">
              <div className={`rounded-lg p-2 border ${deliveryType === "punto_blue" ? "border-[#1877F2] bg-[#1877F2]/10" : "border-humo"}`}>
                <p className="text-[10px] text-tinta-suave">Punto Blue / Copec</p>
                <p className="font-bold text-sm text-tinta">{clp(quote.price_punto_blue)}</p>
              </div>
              <div className={`rounded-lg p-2 border ${deliveryType === "domicilio" ? "border-[#1877F2] bg-[#1877F2]/10" : "border-humo"}`}>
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
                ? "📦 Generar y guardar envío"
                : "💾 Guardar solicitud de cotización"}
          </button>

          {modo === "admin" ? (
            <>
              <button
                type="button"
                disabled={preparandoDraft}
                onClick={async () => {
                  setAviso(null);
                  setPreparandoDraft(true);
                  try {
                    const res = await api.post("/shipping/bluex/admin/integration/test-draft", {
                      ...payloadActual(),
                    });
                    const sh = res.data?.shipment as BlueXShipment | undefined;
                    if (sh) setUltimoEnvio(sh);
                    setAviso({
                      tono: res.data?.pc_online ? "ok" : "atencion",
                      texto: res.data?.pc_online
                        ? `🧪 Borrador ${sh?.code ?? ""} enviado a Selenium en tu PC (SIN pagar). Revísalo en la lista abajo para aprobar o rechazar.`
                        : `🧪 Borrador ${sh?.code ?? ""} creado (SIN pagar). Prende el puente del PC para que Selenium lo prepare en app.bluex.cl.`,
                    });
                    onSaved?.();
                  } catch {
                    setAviso({ tono: "error", texto: "No se pudo encolar el borrador en app.bluex.cl." });
                  } finally {
                    setPreparandoDraft(false);
                  }
                }}
                className="btn w-full text-xs !border !border-[#1877F2]/40 !bg-[#1877F2]/10 !text-[#1877F2] hover:!bg-[#1877F2]/20 font-bold"
              >
                {preparandoDraft ? "⏳ Enviando a Chrome PC…" : "🧪 Preparar borrador en app.bluex.cl (sin pagar)"}
              </button>
              <button type="button" onClick={() => void copiarFicha()} className="btn btn-secundario w-full text-xs">
                📋 Copiar ficha para Blue Express
              </button>
              <button
                type="button"
                onClick={() =>
                  imprimirEtiquetaBlueExpress({
                    ...payloadActual(),
                    code: ultimoEnvio?.code,
                    effective_size: quote?.effective_size ?? sizeCode,
                    quoted_price: quote?.quoted_price ?? 0,
                    estimated_days: quote?.estimated_days,
                  } as Partial<BlueXShipment>)
                }
                className="btn btn-secundario w-full text-xs"
              >
                🖨️ Imprimir etiqueta
              </button>
              <a
                href="https://app.bluex.cl/"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secundario w-full text-xs text-center"
              >
                🌐 Abrir app.bluex.cl ↗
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
                href="https://www.blue.cl/seguimiento/"
                target="_blank"
                rel="noopener noreferrer"
                className="block text-center text-xs font-semibold text-[#1877F2] hover:underline pt-1"
              >
                Seguir un envío en Blue Express ↗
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
