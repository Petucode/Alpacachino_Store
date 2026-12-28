import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface PayPalStatus {
  mode: "sandbox" | "live";
  account_email: string | null;
  paypal_me_url: string | null;
  client_id_masked: string | null;
  client_secret_masked: string | null;
  currency: "USD" | "EUR" | "MXN";
  usd_exchange_rate: number;
  enable_store_checkout: boolean;
  use_for_ads_billing: boolean;
  is_connected: boolean;
  last_test_ok: boolean | null;
  last_test_detail: Record<string, unknown> | null;
  updated_at: string | null;
}

export function PayPalIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-paypal-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/paypal/status")).data as PayPalStatus,
    refetchInterval: 20000,
  });

  const isConn = Boolean(data?.is_connected);
  const modeLabel = data?.mode === "live" ? "Live" : "Sandbox";

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#003087] text-white shadow-xs font-display font-black text-xl">
                P<span className="text-[#009CDE]">P</span>
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">PayPal</h3>
                <p className="text-xs text-tinta-suave">
                  {data?.account_email || "Sin correo vinculado"} · {modeLabel}
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                isConn ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  isConn ? "bg-exito" : "bg-tinta-suave/60"
                }`}
              />
              {isConn ? `Conectado (${modeLabel})` : "Sin conectar"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Uso dual: cobra en la <b>tienda web</b> en {data?.currency || "USD"} (cuando lo actives) y vincula tu cuenta PayPal para pagar <b>publicidad (Meta / TikTok Ads)</b>.
          </p>

          <div className="mt-4 flex flex-wrap gap-2 text-[11px] font-semibold">
            <span
              className={`rounded-full px-2.5 py-1 ${
                data?.enable_store_checkout && isConn
                  ? "bg-exito-tenue text-exito"
                  : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              🛒 Tienda: {data?.enable_store_checkout && isConn ? "Activa" : "Apagada"}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 ${
                data?.use_for_ads_billing
                  ? "bg-[#0070BA]/15 text-[#003087]"
                  : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              📣 Ads: {data?.use_for_ads_billing ? "Disponible" : "No"}
            </span>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            ⚙️ Configurar PayPal
          </button>
        </div>
      </div>

      {modalOpen && (
        <PayPalModal
          initialStatus={data ?? null}
          onClose={() => setModalOpen(false)}
          onNotify={onNotify}
        />
      )}
    </>
  );
}

function PayPalModal({
  initialStatus,
  onClose,
  onNotify,
}: {
  initialStatus: PayPalStatus | null;
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"sandbox" | "live">(initialStatus?.mode ?? "sandbox");
  const [email, setEmail] = useState(initialStatus?.account_email ?? "");
  const [paypalMe, setPaypalMe] = useState(initialStatus?.paypal_me_url ?? "");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [currency, setCurrency] = useState<"USD" | "EUR" | "MXN">(initialStatus?.currency ?? "USD");
  const [fxRate, setFxRate] = useState(String(initialStatus?.usd_exchange_rate ?? 950));
  const [enableStore, setEnableStore] = useState(initialStatus?.enable_store_checkout ?? false);
  const [useAds, setUseAds] = useState(initialStatus?.use_for_ads_billing ?? true);
  const [msg, setMsg] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  const { data: status } = useQuery({
    queryKey: ["admin-paypal-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/paypal/status")).data as PayPalStatus,
  });

  useEffect(() => {
    if (!status) return;
    setMode(status.mode);
    setEmail(status.account_email ?? "");
    setPaypalMe(status.paypal_me_url ?? "");
    setCurrency(status.currency);
    setFxRate(String(status.usd_exchange_rate));
    setEnableStore(status.enable_store_checkout);
    setUseAds(status.use_for_ads_billing);
  }, [status?.updated_at]);

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-paypal-status"] });
    qc.invalidateQueries({ queryKey: ["admin-ads-overview"] });
    qc.invalidateQueries({ queryKey: ["paypal-public-config"] });
  };

  const guardar = useMutation({
    mutationFn: async () =>
      (
        await api.put("/admin/integrations/paypal/config", {
          mode,
          account_email: email.trim(),
          paypal_me_url: paypalMe.trim(),
          ...(clientId.trim() ? { client_id: clientId.trim() } : {}),
          ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
          currency,
          usd_exchange_rate: Math.max(10, Number(fxRate) || 950),
          enable_store_checkout: enableStore,
          use_for_ads_billing: useAds,
        })
      ).data as { ok: boolean; is_connected: boolean },
    onSuccess: (res) => {
      setClientId("");
      setClientSecret("");
      refrescar();
      const texto = res.is_connected
        ? "PayPal guardado con credenciales API listas para probar."
        : "Datos de cuenta PayPal guardados (ya puedes vincularla en Ads).";
      setMsg({ tono: "ok", texto });
      onNotify?.("ok", texto);
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar PayPal.") }),
  });

  const probar = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/paypal/test")).data as {
        ok: boolean;
        detail?: { mode?: string; app_id?: string };
        error?: string;
      },
    onSuccess: (res) => {
      refrescar();
      if (res.ok) {
        setMsg({
          tono: "ok",
          texto: `Conexión OAuth2 PayPal verificada (${res.detail?.mode || mode}).`,
        });
      } else {
        setMsg({ tono: "error", texto: res.error || "No se pudo validar PayPal." });
      }
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error al probar PayPal.") }),
  });

  const desconectar = useMutation({
    mutationFn: async () => (await api.delete("/admin/integrations/paypal/config")).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Credenciales API de PayPal eliminadas." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error al desconectar.") }),
  });

  const eff = status ?? initialStatus;
  const fxNum = Math.max(10, Number(fxRate) || 950);
  const ejemplo = (10000 / fxNum).toFixed(2);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="panel w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-humo pb-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#003087] text-white font-display font-black text-lg">
              P<span className="text-[#009CDE]">P</span>
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-tinta">Configurar PayPal</h3>
              <p className="text-xs text-tinta-suave">
                Checkout internacional en la tienda + método de pago para Ads
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-tinta-suave hover:text-tinta p-1 font-bold text-lg"
          >
            ✕
          </button>
        </div>

        {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="etiqueta-campo" htmlFor="pp-mode">Entorno</label>
            <select
              id="pp-mode"
              className="campo"
              value={mode}
              onChange={(e) => setMode(e.target.value as "sandbox" | "live")}
            >
              <option value="sandbox">Sandbox (Pruebas)</option>
              <option value="live">Live (Producción)</option>
            </select>
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="pp-cur">Moneda</label>
            <select
              id="pp-cur"
              className="campo"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as "USD" | "EUR" | "MXN")}
            >
              <option value="USD">USD — Dólar</option>
              <option value="EUR">EUR — Euro</option>
              <option value="MXN">MXN — Peso mexicano</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="etiqueta-campo" htmlFor="pp-email">
              Correo de tu cuenta PayPal (sirve para vincular en Ads)
            </label>
            <input
              id="pp-email"
              type="email"
              className="campo"
              placeholder="alpacachino.store@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label className="etiqueta-campo" htmlFor="pp-me">PayPal.me (opcional)</label>
            <input
              id="pp-me"
              className="campo"
              placeholder="https://paypal.me/alpacachinostore"
              value={paypalMe}
              onChange={(e) => setPaypalMe(e.target.value)}
            />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="pp-fx">
              Tipo de cambio (CLP por 1 {currency})
            </label>
            <input
              id="pp-fx"
              type="number"
              min="10"
              step="1"
              className="campo"
              value={fxRate}
              onChange={(e) => setFxRate(e.target.value)}
            />
            <p className="mt-1 text-[11px] text-tinta-suave">
              $10.000 CLP ≈ <b>{ejemplo} {currency}</b>
            </p>
          </div>

          <div className="sm:col-span-2">
            <label className="etiqueta-campo" htmlFor="pp-cid">
              Client ID (REST API — opcional si solo usarás PayPal para Ads)
            </label>
            <input
              id="pp-cid"
              className="campo"
              placeholder={
                eff?.client_id_masked
                  ? `Actual: ${eff.client_id_masked} (vacío = mantener)`
                  : "AXxxxxxxxx..."
              }
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="etiqueta-campo" htmlFor="pp-sec">Client Secret</label>
            <div className="relative">
              <input
                id="pp-sec"
                type={showSecret ? "text" : "password"}
                className="campo pr-12"
                placeholder={
                  eff?.client_secret_masked
                    ? `Actual: ${eff.client_secret_masked} (vacío = mantener)`
                    : "EXxxxxxxxx..."
                }
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-tinta-suave"
              >
                {showSecret ? "🙈" : "👁️"}
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-humo bg-nube/50 p-3.5 text-xs">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={enableStore}
              onChange={(e) => setEnableStore(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Habilitar PayPal en el Checkout de la tienda web</b>
              <span className="text-tinta-suave">
                Apagado por defecto. Solo se muestra en el carrito si tienes Client ID y Secret guardados.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={useAds}
              onChange={(e) => setUseAds(e.target.checked)}
            />
            <span>
              <b className="text-tinta block">Disponible como método de pago para Ads (FB / IG / TikTok)</b>
              <span className="text-tinta-suave">
                Permite vincular esta cuenta en 1 clic desde el Hub de Publicidad.
              </span>
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-humo">
          <div className="flex flex-wrap gap-2">
            <a
              href="https://developer.paypal.com/dashboard/applications"
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
            >
              🔑 Developer Portal ↗
            </a>
            <button
              type="button"
              disabled={!eff?.is_connected || probar.isPending}
              onClick={() => probar.mutate()}
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold disabled:opacity-50"
            >
              {probar.isPending ? "Probando…" : "🔌 Probar OAuth2"}
            </button>
            {eff?.is_connected && (
              <button
                type="button"
                disabled={desconectar.isPending}
                onClick={() => desconectar.mutate()}
                className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
              >
                Desconectar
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
    </div>
  );
}
