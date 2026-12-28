import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import CotizadorExpress from "../../components/CotizadorExpress";
import { clp } from "../../lib/format";

interface ExpressShipment {
  id: number;
  code: string;
  provider: string;
  vehicle_type: string;
  dest_address: string;
  dest_commune: string | null;
  distance_km: number;
  eta_minutes: number;
  weight_kg: number;
  volume_cm3: number;
  recipient_name: string | null;
  recipient_phone: string | null;
  quoted_price: number;
  pricing_source: string;
  status: string;
  notes: string | null;
  created_at: string | null;
}

const LABELS: Record<string, string> = {
  uber: "🚗 Uber Envíos",
  pedidosya: "🔴 PedidosYa",
  rappi: "🟠 Rappi",
};

export default function EnviosExpressTab() {
  const qc = useQueryClient();
  const [provFilter, setProvFilter] = useState("all");

  const { data, isLoading } = useQuery({
    queryKey: ["admin-express-shipments", provFilter],
    queryFn: async () =>
      (
        await api.get("/admin/shipping/express/shipments", {
          params: provFilter !== "all" ? { provider: provFilter } : {},
        })
      ).data as { items: ExpressShipment[] },
  });

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-express-shipments"] });
    qc.invalidateQueries({ queryKey: ["admin-express-status"] });
  };

  const cambiarEstado = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: string }) =>
      (await api.patch(`/admin/shipping/express/shipments/${id}`, { status })).data,
    onSuccess: () => refrescar(),
  });

  const eliminar = useMutation({
    mutationFn: async (id: number) =>
      (await api.delete(`/admin/shipping/express/shipments/${id}`)).data,
    onSuccess: () => refrescar(),
  });

  return (
    <div className="space-y-6">
      <CotizadorExpress modo="admin" onCreated={refrescar} />

      <div className="panel p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-lg font-extrabold text-tinta">
            Cotizaciones y despachos express guardados
          </h3>
          <select
            className="campo !py-1.5 text-xs w-44"
            value={provFilter}
            onChange={(e) => setProvFilter(e.target.value)}
          >
            <option value="all">Todas las apps</option>
            <option value="uber">Uber Envíos</option>
            <option value="pedidosya">PedidosYa Envíos</option>
            <option value="rappi">Rappi Envíos</option>
          </select>
        </div>

        {isLoading ? (
          <p className="text-sm text-tinta-suave">Cargando envíos…</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-humo">
            <table className="min-w-full text-xs">
              <thead className="bg-papel text-tinta-suave">
                <tr>
                  <th className="p-2.5 text-left">Código</th>
                  <th className="p-2.5 text-left">App</th>
                  <th className="p-2.5 text-left">Destino / Receptor</th>
                  <th className="p-2.5 text-right">Precio</th>
                  <th className="p-2.5 text-center">Estado</th>
                  <th className="p-2.5 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-humo">
                {(data?.items ?? []).map((s) => (
                  <tr key={s.id}>
                    <td className="p-2.5 font-mono font-bold">{s.code}</td>
                    <td className="p-2.5">{LABELS[s.provider] || s.provider}</td>
                    <td className="p-2.5">
                      <p className="font-semibold text-tinta">
                        {s.dest_address}
                        {s.dest_commune ? `, ${s.dest_commune}` : ""}
                      </p>
                      <p className="text-[11px] text-tinta-suave">
                        {s.recipient_name || "Sin nombre"} {s.recipient_phone ? `· ${s.recipient_phone}` : ""} ·{" "}
                        {s.distance_km} km · {s.weight_kg} kg
                      </p>
                    </td>
                    <td className="p-2.5 text-right font-bold">{clp(s.quoted_price)}</td>
                    <td className="p-2.5 text-center">
                      <select
                        className="rounded-full border border-humo bg-nube px-2 py-0.5 text-[11px] font-bold"
                        value={s.status}
                        onChange={(e) =>
                          cambiarEstado.mutate({ id: s.id, status: e.target.value })
                        }
                      >
                        <option value="cotizado">Cotizado</option>
                        <option value="solicitado">Solicitado</option>
                        <option value="en_camino">En camino</option>
                        <option value="entregado">Entregado</option>
                        <option value="cancelado">Cancelado</option>
                      </select>
                    </td>
                    <td className="p-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => eliminar.mutate(s.id)}
                        className="text-alerta font-semibold hover:underline"
                      >
                        Eliminar
                      </button>
                    </td>
                  </tr>
                ))}
                {(data?.items ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-tinta-suave">
                      No hay cotizaciones express guardadas todavía.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
