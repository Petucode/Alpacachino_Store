import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import CotizadorBlueExpress, {
  formatearFichaBlueExpress,
  imprimirEtiquetaBlueExpress,
  type BlueXShipment,
} from "../../components/CotizadorBlueExpress";
import { Aviso, Cargando } from "../../components/ui";
import { clp, fechaHora } from "../../lib/format";

const ESTADOS = [
  "cotizado",
  "borrador_bx",
  "pendiente_aprobacion",
  "generado",
  "despachado",
  "entregado",
  "rechazado",
  "cancelado",
];

const ESTADO_BADGE: Record<string, string> = {
  cotizado: "bg-durazno-tenue text-durazno-hondo",
  borrador_bx: "bg-sky-500/15 text-sky-700",
  pendiente_aprobacion: "bg-amber-500/20 text-amber-800",
  generado: "bg-[#1877F2]/15 text-[#1877F2]",
  despachado: "bg-morado-tenue text-morado-texto",
  entregado: "bg-exito-tenue text-exito",
  rechazado: "bg-red-500/15 text-red-700",
  cancelado: "bg-nube-hondo text-tinta-suave",
};

interface BlueXCoupon {
  id: number;
  code: string;
  description: string | null;
  discount_type: "percent" | "fixed" | "free_shipping";
  discount_value: number;
  max_discount: number | null;
  min_quote_amount: number;
  applies_to: "all" | "punto_blue" | "domicilio";
  is_active: boolean;
  expires_at: string | null;
  max_uses: number | null;
  used_count: number;
}

export default function EnviosBlueExpressTab() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [q, setQ] = useState("");
  const [trackingDraft, setTrackingDraft] = useState<Record<number, string>>({});
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [nuevoCupon, setNuevoCupon] = useState({
    code: "",
    description: "",
    discount_type: "percent" as "percent" | "fixed" | "free_shipping",
    discount_value: 10,
    min_quote_amount: 0,
    applies_to: "all" as "all" | "punto_blue" | "domicilio",
    max_uses: "",
    expires_at: "",
  });

  const { data: couponsData } = useQuery({
    queryKey: ["admin-bluex-coupons"],
    queryFn: async () => {
      const res = await api.get("/shipping/bluex/admin/coupons");
      return res.data as { items: BlueXCoupon[] };
    },
  });

  const crearCupon = useMutation({
    mutationFn: async () => {
      await api.post("/shipping/bluex/admin/coupons", {
        code: nuevoCupon.code.trim().toUpperCase(),
        description: nuevoCupon.description.trim() || null,
        discount_type: nuevoCupon.discount_type,
        discount_value: Number(nuevoCupon.discount_value) || 0,
        min_quote_amount: Number(nuevoCupon.min_quote_amount) || 0,
        applies_to: nuevoCupon.applies_to,
        is_active: true,
        max_uses: nuevoCupon.max_uses ? Number(nuevoCupon.max_uses) : null,
        expires_at: nuevoCupon.expires_at ? `${nuevoCupon.expires_at}T23:59:59Z` : null,
      });
    },
    onSuccess: () => {
      setAviso({ tono: "ok", texto: `Cupón «${nuevoCupon.code.toUpperCase()}» creado.` });
      setNuevoCupon({ code: "", description: "", discount_type: "percent", discount_value: 10, min_quote_amount: 0, applies_to: "all", max_uses: "", expires_at: "" });
      qc.invalidateQueries({ queryKey: ["admin-bluex-coupons"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo crear el cupón (revisa que el código no exista)." }),
  });

  const toggleCupon = useMutation({
    mutationFn: async (c: BlueXCoupon) => {
      await api.patch(`/shipping/bluex/admin/coupons/${c.id}`, { is_active: !c.is_active });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-bluex-coupons"] }),
  });

  const borrarCupon = useMutation({
    mutationFn: async (id: number) => {
      await api.delete(`/shipping/bluex/admin/coupons/${id}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-bluex-coupons"] }),
  });

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["admin-bluex-shipments", statusFilter, q],
    queryFn: async () => {
      const res = await api.get("/shipping/bluex/admin/shipments", {
        params: {
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(q.trim() ? { q: q.trim() } : {}),
        },
      });
      return res.data as { items: BlueXShipment[]; total: number };
    },
  });

  const actualizar = useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: Partial<{ status: string; tracking_number: string }> }) => {
      await api.patch(`/shipping/bluex/admin/shipments/${id}`, patch);
    },
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Envío actualizado." });
      qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo actualizar el envío." }),
  });

  const eliminar = useMutation({
    mutationFn: async (id: number) => {
      await api.delete(`/shipping/bluex/admin/shipments/${id}`);
    },
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Registro eliminado." });
      qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo eliminar el registro." }),
  });

  const { data: bxInt } = useQuery({
    queryKey: ["admin-bluex-integration-status"],
    queryFn: async () =>
      (await api.get("/shipping/bluex/admin/integration/status")).data as {
        config: { session_status: string; account_email: string | null };
        pc_online: boolean;
        pending_approval: number;
      },
    refetchInterval: 15_000,
  });

  const prepararDraft = useMutation({
    mutationFn: async (id: number) => {
      return (await api.post(`/shipping/bluex/admin/shipments/${id}/prepare-draft`)).data;
    },
    onSuccess: (res) => {
      setAviso({
        tono: "ok",
        texto: res?.pc_online
          ? "Borrador enviado a Selenium en tu PC (SIN pagar). Refresca en unos segundos para revisarlo."
          : "Orden encolada para cuando tu puente del PC esté encendido.",
      });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-integration-status"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo preparar el borrador en Blue Express." }),
  });

  const aprobarDraft = useMutation({
    mutationFn: async (args: { id: number; open_portal: boolean }) => {
      return (
        await api.post(`/shipping/bluex/admin/shipments/${args.id}/approve-draft`, {
          open_portal: args.open_portal,
        })
      ).data;
    },
    onSuccess: () => {
      setAviso({
        tono: "ok",
        texto: "✅ Envío aprobado. Se abrió app.bluex.cl en Chrome para completar el pago y pegar el N° OT real.",
      });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-integration-status"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo aprobar el borrador." }),
  });

  const rechazarDraft = useMutation({
    mutationFn: async (id: number) => {
      return (await api.post(`/shipping/bluex/admin/shipments/${id}/reject-draft`, {})).data;
    },
    onSuccess: () => {
      setAviso({ tono: "ok", texto: "Borrador rechazado (no se pagó ni se generó ningún ticket)." });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
      void qc.invalidateQueries({ queryKey: ["admin-bluex-integration-status"] });
    },
    onError: () => setAviso({ tono: "error", texto: "No se pudo rechazar el borrador." }),
  });

  const items = data?.items ?? [];
  const pendingDrafts = items.filter((s) => s.bx_draft_status === "draft_ready" || s.status === "pendiente_aprobacion");

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <h2 className="font-display text-2xl font-extrabold text-tinta">
            Envíos y cotizador Blue Express
          </h2>
          <p className="text-sm text-tinta-suave">
            Simulador fiel a Blue Express (sin recargos inventados), mapa oficial de Puntos Blue / Copec / Lockers y borradores Selenium <b>sin pagar</b> con aprobación humana previa antes de generar cualquier orden real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#1877F2]/30 bg-[#1877F2]/5 px-3 py-2 text-xs">
          <span
            className={`font-bold ${
              bxInt?.config?.session_status === "connected" ? "text-emerald-700" : "text-amber-700"
            }`}
          >
            {bxInt?.config?.session_status === "connected" ? "● Blue Express conectado" : "○ Sesión BX pendiente"}
          </span>
          <button
            type="button"
            className="btn btn-secundario !py-1 !px-2.5 text-[11px] font-bold"
            onClick={async () => {
              try {
                await api.post("/shipping/bluex/admin/integration/open-login");
                setAviso({ tono: "ok", texto: "Abriendo app.bluex.cl en tu PC para iniciar sesión." });
              } catch {
                setAviso({ tono: "error", texto: "No se pudo abrir app.bluex.cl en tu PC." });
              }
            }}
          >
            🔐 Iniciar sesión BX
          </button>
          <button
            type="button"
            className="btn !border !border-[#1877F2]/40 !bg-[#1877F2]/10 !py-1 !px-2.5 text-[11px] font-bold !text-[#1877F2]"
            onClick={async () => {
              try {
                const res = await api.post("/shipping/bluex/admin/integration/test-draft");
                setAviso({
                  tono: "ok",
                  texto: `🧪 Envío de prueba ${res.data?.shipment?.code ?? ""} enviado (SIN pagar).`,
                });
                void refetch();
              } catch {
                setAviso({ tono: "error", texto: "No se pudo crear el envío de prueba." });
              }
            }}
          >
            🧪 Prueba sin pagar
          </button>
        </div>
      </div>

      {pendingDrafts.length > 0 && (
        <div className="space-y-3 rounded-2xl border-2 border-amber-500/50 bg-amber-500/5 p-4">
          <h3 className="font-display text-base font-extrabold text-amber-900">
            ⏳ Borradores listos en app.bluex.cl pendientes de tu aprobación ({pendingDrafts.length})
          </h3>
          <div className="grid gap-3 md:grid-cols-2">
            {pendingDrafts.map((d) => (
              <div key={d.id} className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2.5 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold text-sm text-tinta">
                      {d.code} {d.is_test_shipment && <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-700">PRUEBA</span>}
                    </p>
                    <p className="text-xs text-tinta-suave">
                      {d.recipient_name || "Destinatario"} · {d.dest_commune} ({d.effective_size})
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] text-tinta-suave">Simulador: {clp(d.quoted_price)}</p>
                    {d.bx_live_price != null && (
                      <p className="text-sm font-extrabold text-[#1877F2]">Real BX: {clp(d.bx_live_price)}</p>
                    )}
                  </div>
                </div>
                {d.bx_draft_screenshot_url && (
                  <a href={d.bx_draft_screenshot_url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-lg border border-humo">
                    <img src={d.bx_draft_screenshot_url} alt={`Captura ${d.code}`} className="w-full h-40 object-cover" />
                  </a>
                )}
                {d.bx_draft_notes && <p className="text-[11px] text-tinta-suave">{d.bx_draft_notes}</p>}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={aprobarDraft.isPending}
                    onClick={() => aprobarDraft.mutate({ id: d.id, open_portal: true })}
                    className="btn !border !border-emerald-600 !bg-emerald-600 !py-1.5 !px-3 text-xs font-bold text-white"
                  >
                    ✅ Es correcto — Generar orden
                  </button>
                  <button
                    type="button"
                    disabled={rechazarDraft.isPending}
                    onClick={() => rechazarDraft.mutate(d.id)}
                    className="btn !border !border-red-500/40 !bg-red-500/10 !py-1.5 !px-3 text-xs font-bold !text-red-700"
                  >
                    ❌ Rechazar (no pagar)
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <CotizadorBlueExpress modo="admin" onSaved={() => void refetch()} />

      {/* Gestor de cupones Blue Express */}
      <div className="panel p-5 space-y-4">
        <div>
          <h3 className="font-display text-lg font-extrabold text-tinta">🎟️ Cupones de descuento Blue Express</h3>
          <p className="text-xs text-tinta-suave">
            Crea, activa o desactiva cupones válidos en el cotizador público y en el panel de envíos.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!nuevoCupon.code.trim()) return;
            crearCupon.mutate();
          }}
          className="grid gap-2.5 sm:grid-cols-4 lg:grid-cols-7 items-end rounded-xl bg-nube/60 p-3"
        >
          <div>
            <label className="block text-[10px] font-bold uppercase text-tinta-suave">Código *</label>
            <input
              className="campo !py-1.5 !text-xs uppercase"
              placeholder="BLUEX20"
              value={nuevoCupon.code}
              onChange={(e) => setNuevoCupon((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-tinta-suave">Descripción</label>
            <input
              className="campo !py-1.5 !text-xs"
              placeholder="Ej. Promo envío gratis"
              value={nuevoCupon.description}
              onChange={(e) => setNuevoCupon((p) => ({ ...p, description: e.target.value }))}
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-tinta-suave">Tipo</label>
            <select
              className="campo !py-1.5 !text-xs"
              value={nuevoCupon.discount_type}
              onChange={(e) =>
                setNuevoCupon((p) => ({ ...p, discount_type: e.target.value as "percent" | "fixed" | "free_shipping" }))
              }
            >
              <option value="percent">% Descuento</option>
              <option value="fixed">$ Fijo CLP</option>
              <option value="free_shipping">Envío gratis</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-tinta-suave">Valor</label>
            <input
              type="number"
              min={0}
              disabled={nuevoCupon.discount_type === "free_shipping"}
              className="campo !py-1.5 !text-xs"
              value={nuevoCupon.discount_value}
              onChange={(e) => setNuevoCupon((p) => ({ ...p, discount_value: Number(e.target.value) }))}
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-tinta-suave">Aplica a</label>
            <select
              className="campo !py-1.5 !text-xs"
              value={nuevoCupon.applies_to}
              onChange={(e) =>
                setNuevoCupon((p) => ({ ...p, applies_to: e.target.value as "all" | "punto_blue" | "domicilio" }))
              }
            >
              <option value="all">Todos</option>
              <option value="punto_blue">Punto Blue</option>
              <option value="domicilio">Domicilio</option>
            </select>
          </div>
          <button type="submit" disabled={crearCupon.isPending} className="btn btn-primario !py-1.5 !px-3 text-xs">
            + Crear
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {(couponsData?.items ?? []).map((c) => (
            <div
              key={c.id}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                c.is_active ? "border-exito/40 bg-exito-tenue/20" : "border-humo bg-nube-hondo opacity-70"
              }`}
            >
              <div>
                <p className="font-bold text-tinta">
                  {c.code}{" "}
                  <span className="font-semibold text-morado-texto">
                    {c.discount_type === "free_shipping"
                      ? "(Gratis)"
                      : c.discount_type === "percent"
                        ? `(-${c.discount_value}%)`
                        : `(-${clp(c.discount_value)})`}
                  </span>
                </p>
                <p className="text-[10px] text-tinta-suave">
                  {c.description || "Sin descripción"} · Usos: {c.used_count}
                  {c.max_uses ? `/${c.max_uses}` : ""} ·{" "}
                  {c.applies_to === "all" ? "Todos" : c.applies_to === "punto_blue" ? "Punto Blue" : "Domicilio"}
                </p>
              </div>
              <button
                type="button"
                className="rounded bg-superficie border border-humo px-2 py-0.5 text-[10px] font-semibold"
                onClick={() => toggleCupon.mutate(c)}
              >
                {c.is_active ? "Desactivar" : "Activar"}
              </button>
              <button
                type="button"
                className="rounded bg-alerta-tenue px-1.5 py-0.5 text-[10px] font-bold text-alerta"
                onClick={() => {
                  if (window.confirm(`¿Eliminar cupón ${c.code}?`)) borrarCupon.mutate(c.id);
                }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-4 pt-4 border-t border-humo">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-xl font-extrabold text-tinta">
            Cotizaciones y envíos registrados ({data?.total ?? 0})
          </h3>
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              className="campo !py-1.5 !text-xs w-56"
              placeholder="Buscar código, nombre, comuna, OT…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select
              className="campo !py-1.5 !text-xs w-40"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">Todos los estados</option>
              {ESTADOS.map((st) => (
                <option key={st} value={st}>
                  {st.charAt(0).toUpperCase() + st.slice(1)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}
        {isLoading && <Cargando texto="Cargando envíos Blue Express" />}

        {!isLoading && items.length === 0 && (
          <p className="panel px-6 py-10 text-center text-sm text-tinta-suave">
            Aún no hay cotizaciones ni envíos registrados.
          </p>
        )}

        {items.length > 0 && (
          <div className="panel overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-papel text-tinta-suave">
                <tr>
                  <th className="px-3 py-3 text-left font-medium">Código</th>
                  <th className="px-3 py-3 text-left font-medium">Destinatario / Destino</th>
                  <th className="px-3 py-3 text-left font-medium">Paquete</th>
                  <th className="px-3 py-3 text-right font-medium">Tarifa est.</th>
                  <th className="px-3 py-3 text-left font-medium">N° Seguimiento / OT</th>
                  <th className="px-3 py-3 text-left font-medium">Estado</th>
                  <th className="px-3 py-3 text-left font-medium">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-humo">
                {items.map((s) => {
                  const draftVal = trackingDraft[s.id] ?? s.tracking_number ?? "";
                  return (
                    <tr key={s.id}>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <p className="font-bold text-tinta">{s.code}</p>
                        <p className="text-[11px] text-tinta-suave">{s.created_at ? fechaHora(s.created_at) : ""}</p>
                        {s.order_reference && (
                          <span className="inline-block mt-0.5 rounded bg-nube-hondo px-1.5 py-0.5 text-[10px] font-semibold">
                            Ref: {s.order_reference}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-semibold text-tinta">{s.recipient_name || "(Sin nombre)"}</p>
                        <p className="text-[11px] text-tinta-suave">
                          {s.delivery_type === "punto_blue"
                            ? `Punto Blue: ${s.pickup_point_name || "Por definir"}`
                            : `${s.dest_street || ""} ${s.dest_number || ""}`}
                        </p>
                        <p className="text-[11px] text-tinta-suave">
                          {s.dest_commune}, {s.dest_region}
                        </p>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span className="rounded bg-morado-tenue px-1.5 py-0.5 font-bold text-morado-texto">
                          {s.effective_size}
                        </span>
                        <span className="ml-1.5 text-tinta-suave">
                          {s.weight_kg} kg · {s.length_cm}×{s.width_cm}×{s.height_cm} cm
                        </span>
                        <p className="text-[10px] text-tinta-suave mt-0.5">
                          {s.delivery_type === "punto_blue" ? "Punto Blue" : "Domicilio"} · {s.service_type}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-right font-bold text-tinta whitespace-nowrap">
                        {clp(s.quoted_price)}
                        {s.coupon_code && (s.discount_amount ?? 0) > 0 && (
                          <p className="text-[10px] font-semibold text-exito">
                            🎟️ {s.coupon_code} (-{clp(s.discount_amount ?? 0)})
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <input
                            className="campo !py-1 !text-xs w-32"
                            placeholder="N° OT…"
                            value={draftVal}
                            onChange={(e) => setTrackingDraft((p) => ({ ...p, [s.id]: e.target.value }))}
                          />
                          <button
                            type="button"
                            className="btn btn-secundario !py-1 !px-2 text-[11px]"
                            onClick={() =>
                              actualizar.mutate({
                                id: s.id,
                                patch: {
                                  tracking_number: draftVal,
                                  ...(draftVal.trim() && s.status === "generado" ? { status: "despachado" } : {}),
                                },
                              })
                            }
                          >
                            OK
                          </button>
                        </div>
                        {s.tracking_number && (
                          <a
                            href={`https://www.blue.cl/seguimiento/?n_seguimiento=${encodeURIComponent(s.tracking_number)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-block mt-1 text-[11px] font-semibold text-[#1877F2] hover:underline"
                          >
                            Rastrear en Blue Express ↗
                          </a>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <select
                          className={`rounded-full px-2.5 py-1 text-[11px] font-bold border-0 cursor-pointer ${ESTADO_BADGE[s.status] ?? "bg-nube-hondo"}`}
                          value={s.status}
                          onChange={(e) => actualizar.mutate({ id: s.id, patch: { status: e.target.value } })}
                        >
                          {ESTADOS.map((st) => (
                            <option key={st} value={st}>
                              {st.charAt(0).toUpperCase() + st.slice(1)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={prepararDraft.isPending}
                            className="btn !border !border-[#1877F2]/30 !bg-[#1877F2]/10 !py-1 !px-2 text-[11px] !text-[#1877F2]"
                            title="Preparar borrador en app.bluex.cl con Selenium (SIN pagar)"
                            onClick={() => prepararDraft.mutate(s.id)}
                          >
                            🤖 BX
                          </button>
                          <button
                            type="button"
                            className="btn btn-secundario !py-1 !px-2 text-[11px]"
                            title="Imprimir etiqueta"
                            onClick={() => imprimirEtiquetaBlueExpress(s)}
                          >
                            🖨️
                          </button>
                          <button
                            type="button"
                            className="btn btn-secundario !py-1 !px-2 text-[11px]"
                            title="Copiar datos para app.bluex.cl"
                            onClick={() => {
                              void navigator.clipboard.writeText(formatearFichaBlueExpress(s));
                              setAviso({ tono: "ok", texto: `Ficha ${s.code} copiada.` });
                            }}
                          >
                            📋
                          </button>
                          <button
                            type="button"
                            className="btn btn-secundario !py-1 !px-2 text-[11px] text-alerta"
                            title="Eliminar registro"
                            onClick={() => {
                              if (window.confirm(`¿Eliminar el registro ${s.code}?`)) eliminar.mutate(s.id);
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
