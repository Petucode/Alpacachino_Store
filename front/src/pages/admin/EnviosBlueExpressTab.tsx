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

const ESTADOS = ["cotizado", "generado", "despachado", "entregado", "cancelado"];

const ESTADO_BADGE: Record<string, string> = {
  cotizado: "bg-durazno-tenue text-durazno-hondo",
  generado: "bg-[#1877F2]/15 text-[#1877F2]",
  despachado: "bg-morado-tenue text-morado-texto",
  entregado: "bg-exito-tenue text-exito",
  cancelado: "bg-nube-hondo text-tinta-suave",
};

export default function EnviosBlueExpressTab() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [q, setQ] = useState("");
  const [trackingDraft, setTrackingDraft] = useState<Record<number, string>>({});
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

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

  const items = data?.items ?? [];

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h2 className="font-display text-2xl font-extrabold text-tinta">
          Envíos y cotizador Blue Express
        </h2>
        <p className="text-sm text-tinta-suave">
          Genera envíos con los mismos campos que Blue Express, copia la ficha para pegarla en <b>app.bluex.cl</b>, imprime la etiqueta y lleva el registro de cotizaciones de tus clientes y sus números de seguimiento (OT).
        </p>
      </div>

      <CotizadorBlueExpress modo="admin" onSaved={() => void refetch()} />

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
