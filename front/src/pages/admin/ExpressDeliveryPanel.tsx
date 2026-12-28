import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface ExpressProviderStatus {
  id: "uber" | "pedidosya" | "rappi";
  name: string;
  short: string;
  color: string;
  badge: string;
  mode: "sandbox" | "live";
  client_id_masked: string | null;
  client_secret_masked: string | null;
  account_id: string | null;
  extra_token_masked: string | null;
  origin_address: string;
  origin_lat: number;
  origin_lng: number;
  origin_contact_name: string;
  origin_contact_phone: string | null;
  base_fee_clp: number;
  per_km_clp: number;
  max_km: number;
  is_enabled: boolean;
  is_connected: boolean;
  portal_url: string;
  api_fields: {
    account_id: string;
    client_id: string;
    client_secret: string;
    extra_token: string;
  };
  requirements: string[];
  shipments_count: number;
}

export function ExpressDeliveryIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-express-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/express-delivery/status")).data as {
        providers: ExpressProviderStatus[];
      },
    refetchInterval: 30000,
  });

  const providers = data?.providers ?? [];
  const connected = providers.filter((p) => p.is_connected).length;
  const totalShip = providers.reduce((acc, p) => acc + (p.shipments_count || 0), 0);

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#111827] via-[#EA044E] to-[#FF441F] text-white text-2xl shadow-xs">
                🛵
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Envíos Express</h3>
                <p className="text-xs text-tinta-suave">
                  Uber Envíos · PedidosYa · Rappi
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                connected > 0 ? "bg-exito-tenue text-exito" : "bg-morado-tenue text-morado-texto"
              }`}
            >
              {connected > 0 ? `${connected}/3 APIs` : "Estimador activo"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Cotizador en vivo y espacio listo para las APIs oficiales de <b>Uber Direct</b>, <b>PedidosYa Envíos</b> y <b>Cargo by Rappi</b> (Chile), respetando límites de peso, volumen y cobertura.
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            {providers.map((p) => (
              <div key={p.id} className="rounded-lg border border-humo/60 bg-nube/50 p-2">
                <p className="font-bold text-tinta text-xs truncate">
                  {p.badge} {p.id === "pedidosya" ? "PeYa" : p.id === "uber" ? "Uber" : "Rappi"}
                </p>
                <p className="text-[10px] text-tinta-suave">
                  {p.is_connected ? "API OK" : "Estimador"}
                </p>
              </div>
            ))}
          </div>
          {totalShip > 0 && (
            <p className="mt-2 text-[11px] text-tinta-suave">
              Cotizaciones express guardadas: <b className="text-tinta">{totalShip}</b>
            </p>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            ⚙️ Configurar APIs y Tarifas
          </button>
        </div>
      </div>

      {modalOpen && (
        <ExpressModal onClose={() => setModalOpen(false)} onNotify={onNotify} />
      )}
    </>
  );
}

function ExpressModal({
  onClose,
  onNotify,
}: {
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [active, setActive] = useState<"uber" | "pedidosya" | "rappi">("uber");
  const [msg, setMsg] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});

  const { data } = useQuery({
    queryKey: ["admin-express-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/express-delivery/status")).data as {
        providers: ExpressProviderStatus[];
      },
  });

  const provider = data?.providers.find((p) => p.id === active);
  const d = (k: string, fallback: string) => drafts[active]?.[k] ?? fallback;
  const setD = (k: string, v: string) =>
    setDrafts((prev) => ({ ...prev, [active]: { ...(prev[active] ?? {}), [k]: v } }));

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-express-status"] });
    qc.invalidateQueries({ queryKey: ["express-meta"] });
  };

  const guardar = useMutation({
    mutationFn: async () => {
      if (!provider) return;
      return (
        await api.put(`/admin/integrations/express-delivery/config/${provider.id}`, {
          mode: d("mode", provider.mode),
          account_id: d("account_id", provider.account_id ?? ""),
          ...(d("client_id", "").trim() ? { client_id: d("client_id", "").trim() } : {}),
          ...(d("client_secret", "").trim() ? { client_secret: d("client_secret", "").trim() } : {}),
          ...(d("extra_token", "").trim() ? { extra_token: d("extra_token", "").trim() } : {}),
          origin_address: d("origin_address", provider.origin_address),
          origin_lat: Number(d("origin_lat", String(provider.origin_lat))) || -33.4489,
          origin_lng: Number(d("origin_lng", String(provider.origin_lng))) || -70.6693,
          base_fee_clp: Math.max(0, Number(d("base_fee_clp", String(provider.base_fee_clp))) || 1800),
          per_km_clp: Math.max(0, Number(d("per_km_clp", String(provider.per_km_clp))) || 440),
          max_km: Math.max(1, Number(d("max_km", String(provider.max_km))) || 18),
        })
      ).data;
    },
    onSuccess: () => {
      setD("client_id", "");
      setD("client_secret", "");
      setD("extra_token", "");
      refrescar();
      const text = `${provider?.short ?? active} guardado correctamente.`;
      setMsg({ tono: "ok", texto: text });
      onNotify?.("ok", text);
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const probar = useMutation({
    mutationFn: async () =>
      (await api.post(`/admin/integrations/express-delivery/test/${active}`)).data as {
        ok: boolean;
        detail?: { status?: string };
        error?: string;
      },
    onSuccess: (res) => {
      refrescar();
      if (res.ok) setMsg({ tono: "ok", texto: `Prueba OK: ${res.detail?.status || "Conectado"}` });
      else setMsg({ tono: "error", texto: res.error || "Falló la prueba." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error al probar.") }),
  });

  const desconectar = useMutation({
    mutationFn: async () =>
      (await api.delete(`/admin/integrations/express-delivery/config/${active}`)).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Credenciales eliminadas (vuelve a modo estimador)." });
    },
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="panel w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-humo bg-superficie">
          <div>
            <h3 className="font-display text-xl font-bold text-tinta">
              Configurar APIs de Envíos Express
            </h3>
            <p className="text-xs text-tinta-suave">
              Uber Envíos · PedidosYa Envíos · Rappi Envíos (estimador activo mientras no ingreses API keys)
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-tinta-suave hover:text-tinta p-1 font-bold text-lg">
            ✕
          </button>
        </div>

        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel">
          {(["uber", "pedidosya", "rappi"] as const).map((pid) => (
            <button
              key={pid}
              type="button"
              onClick={() => {
                setActive(pid);
                setMsg(null);
              }}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                active === pid
                  ? "border-morado text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {pid === "uber" ? "🚗 Uber Envíos" : pid === "pedidosya" ? "🔴 PedidosYa Envíos" : "🟠 Rappi Envíos"}
            </button>
          ))}
        </div>

        {provider && (
          <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
            {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

            <div className="rounded-xl border border-humo bg-nube/50 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="font-bold text-tinta">Requisitos de {provider.name}</p>
                <a
                  href={provider.portal_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-morado-texto font-semibold hover:underline"
                >
                  Portal oficial ↗
                </a>
              </div>
              <ul className="list-disc list-inside text-tinta-suave space-y-0.5">
                {provider.requirements.map((req, idx) => (
                  <li key={idx}>{req}</li>
                ))}
              </ul>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="etiqueta-campo">Modo</label>
                <select
                  className="campo"
                  value={d("mode", provider.mode)}
                  onChange={(e) => setD("mode", e.target.value)}
                >
                  <option value="sandbox">Sandbox (Pruebas)</option>
                  <option value="live">Producción</option>
                </select>
              </div>
              <div>
                <label className="etiqueta-campo">{provider.api_fields.account_id}</label>
                <input
                  className="campo"
                  value={d("account_id", provider.account_id ?? "")}
                  onChange={(e) => setD("account_id", e.target.value)}
                />
              </div>
              <div>
                <label className="etiqueta-campo">{provider.api_fields.client_id}</label>
                <input
                  className="campo"
                  placeholder={provider.client_id_masked ? `Actual: ${provider.client_id_masked}` : ""}
                  value={d("client_id", "")}
                  onChange={(e) => setD("client_id", e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="etiqueta-campo">{provider.api_fields.client_secret}</label>
                <input
                  type="password"
                  className="campo"
                  placeholder={provider.client_secret_masked ? `Actual: ${provider.client_secret_masked}` : ""}
                  value={d("client_secret", "")}
                  onChange={(e) => setD("client_secret", e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="etiqueta-campo">{provider.api_fields.extra_token}</label>
                <input
                  type="password"
                  className="campo"
                  placeholder={provider.extra_token_masked ? `Actual: ${provider.extra_token_masked}` : ""}
                  value={d("extra_token", "")}
                  onChange={(e) => setD("extra_token", e.target.value)}
                  autoComplete="off"
                />
              </div>
            </div>

            <hr className="border-humo" />

            <div className="grid sm:grid-cols-3 gap-3">
              <div className="sm:col-span-3">
                <label className="etiqueta-campo">Dirección de retiro de la tienda</label>
                <input
                  className="campo"
                  value={d("origin_address", provider.origin_address)}
                  onChange={(e) => setD("origin_address", e.target.value)}
                />
              </div>
              <div>
                <label className="etiqueta-campo">Tarifa base CLP</label>
                <input
                  type="number"
                  min="0"
                  className="campo"
                  value={d("base_fee_clp", String(provider.base_fee_clp))}
                  onChange={(e) => setD("base_fee_clp", e.target.value)}
                />
              </div>
              <div>
                <label className="etiqueta-campo">CLP por km</label>
                <input
                  type="number"
                  min="0"
                  className="campo"
                  value={d("per_km_clp", String(provider.per_km_clp))}
                  onChange={(e) => setD("per_km_clp", e.target.value)}
                />
              </div>
              <div>
                <label className="etiqueta-campo">Cobertura máx. (km)</label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  className="campo"
                  value={d("max_km", String(provider.max_km))}
                  onChange={(e) => setD("max_km", e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-humo">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={probar.isPending}
                  onClick={() => probar.mutate()}
                  className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
                >
                  {probar.isPending ? "Probando…" : "🔌 Probar conexión"}
                </button>
                {provider.is_connected && (
                  <button
                    type="button"
                    onClick={() => desconectar.mutate()}
                    className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
                  >
                    Desconectar API
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={guardar.isPending}
                onClick={() => guardar.mutate()}
                className="btn btn-primario !py-2 !px-5 text-xs font-bold"
              >
                {guardar.isPending ? "Guardando…" : "Guardar"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
