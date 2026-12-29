import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface BlueXIntegrationStatus {
  config: {
    account_email: string | null;
    sender_name: string | null;
    sender_rut: string | null;
    sender_phone: string | null;
    sender_region: string | null;
    sender_commune: string | null;
    sender_address: string | null;
    portal_url: string;
    session_status: "disconnected" | "login_required" | "connected" | string;
    last_login_at: string | null;
    last_check_at: string | null;
    last_draft_status: string | null;
    last_draft_message: string | null;
    last_draft_price: number | null;
    last_draft_screenshot_url: string | null;
  };
  pc_online: boolean;
  total_shipments: number;
  pending_approval: number;
  test_shipments: number;
  cached_points: number;
  official_map_url: string;
  official_portal_url: string;
}

export function BlueExpressIntegrationCard({
  onNotify,
  onOpenEnvios,
}: {
  onNotify: (tono: "ok" | "error", texto: string) => void;
  onOpenEnvios?: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({
    account_email: "alpacachino.store@gmail.com",
    sender_name: "Alpacachino Store",
    sender_rut: "",
    sender_phone: "",
    sender_region: "Región Metropolitana",
    sender_commune: "Las Condes",
    sender_address: "Punto Blue Express · Av. Apoquindo 7068, Loc K, 7571727 Las Condes, Región Metropolitana",
  });

  const { data } = useQuery({
    queryKey: ["admin-bluex-integration-status"],
    queryFn: async () =>
      (await api.get("/shipping/bluex/admin/integration/status")).data as BlueXIntegrationStatus,
    refetchInterval: 15_000,
  });

  useEffect(() => {
    const c = data?.config;
    if (!c) return;
    setForm({
      account_email: c.account_email ?? "alpacachino.store@gmail.com",
      sender_name: c.sender_name ?? "Alpacachino Store",
      sender_rut: c.sender_rut ?? "",
      sender_phone: c.sender_phone ?? "",
      sender_region: c.sender_region ?? "Región Metropolitana",
      sender_commune: c.sender_commune ?? "Las Condes",
      sender_address:
        c.sender_address || "Punto Blue Express · Av. Apoquindo 7068, Loc K, 7571727 Las Condes, Región Metropolitana",
    });
  }, [data?.config?.account_email, data?.config?.sender_name, data?.config?.sender_rut, data?.config?.sender_phone, data?.config?.sender_address]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin-bluex-integration-status"] });
    void qc.invalidateQueries({ queryKey: ["admin-bluex-shipments"] });
  };

  const guardarConfig = useMutation({
    mutationFn: async () => {
      await api.put("/shipping/bluex/admin/integration/config", form);
    },
    onSuccess: () => {
      refresh();
      onNotify("ok", "Configuración de cuenta y remitente Blue Express guardada.");
    },
    onError: (err) => onNotify("error", mensajeError(err, "No se pudo guardar la configuración.")),
  });

  const runAction = async (kind: "login" | "check" | "test") => {
    setBusy(kind);
    try {
      if (kind === "login") {
        const res = await api.post("/shipping/bluex/admin/integration/open-login");
        onNotify(
          "ok",
          res.data?.pc_online
            ? "Ventana de inicio de sesión app.bluex.cl enviada a tu PC (perfil aislado BlueExpress)."
            : "Orden BX_OPEN_LOGIN encolada. Se abrirá apenas esté activo tu puente del PC."
        );
      } else if (kind === "check") {
        const res = await api.post("/shipping/bluex/admin/integration/check-session");
        onNotify(
          "ok",
          res.data?.pc_online
            ? "Verificando sesión en app.bluex.cl desde tu PC…"
            : "Orden BX_CHECK_SESSION encolada para tu puente del PC."
        );
      } else {
        const res = await api.post("/shipping/bluex/admin/integration/test-draft");
        const code = res.data?.shipment?.code ?? "";
        onNotify(
          "ok",
          res.data?.pc_online
            ? `🧪 Envío de prueba ${code} enviado a Selenium (SIN pagar). Aprueba o rechaza en Envíos → Blue Express.`
            : `🧪 Envío de prueba ${code} creado (SIN pagar). Encola cuando prendas el puente del PC.`
        );
      }
      refresh();
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo ejecutar la acción en Blue Express."));
    } finally {
      setBusy(null);
    }
  };

  const sessionSt = data?.config?.session_status ?? "disconnected";
  const badge =
    sessionSt === "connected"
      ? { txt: "Conectado", cls: "bg-emerald-500/15 text-emerald-700" }
      : sessionSt === "login_required"
        ? { txt: "Requiere login", cls: "bg-amber-500/15 text-amber-700" }
        : { txt: "Desconectado", cls: "bg-nube-hondo text-tinta-suave" };

  return (
    <div className="panel p-5 space-y-4 border-2 border-[#1877F2]/25">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#1877F2]/15 text-lg">
              📦
            </span>
            <h3 className="font-display text-lg font-extrabold text-tinta">Blue Express (app.bluex.cl)</h3>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${badge.cls}`}>{badge.txt}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                data?.pc_online ? "bg-emerald-500/10 text-emerald-700" : "bg-red-500/10 text-red-700"
              }`}
            >
              {data?.pc_online ? "● PC online" : "○ PC offline"}
            </span>
          </div>
          <p className="text-xs text-tinta-suave max-w-2xl">
            Inicia sesión en tu cuenta Blue Express en un perfil de Chrome aislado, arma borradores de envío (<b>SIN pagar nunca</b>) y aprueba manualmente antes de generar cualquier ticket u OT real.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(data?.pending_approval ?? 0) > 0 && (
            <span className="rounded-full bg-amber-500/20 px-3 py-1.5 text-xs font-extrabold text-amber-800">
              ⏳ {data?.pending_approval} por aprobar
            </span>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="btn btn-secundario !py-1.5 !px-3 text-xs"
          >
            {open ? "Ocultar panel" : "⚙️ Configurar / Probar"}
          </button>
          {onOpenEnvios && (
            <button type="button" onClick={onOpenEnvios} className="btn btn-primario !py-1.5 !px-3 text-xs">
              Ir a Envíos
            </button>
          )}
        </div>
      </div>

      {open && (
        <div className="space-y-4 border-t border-humo pt-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                Correo cuenta Blue Express
              </label>
              <input
                type="email"
                className="campo !py-1.5 !text-xs"
                value={form.account_email}
                onChange={(e) => setForm((p) => ({ ...p, account_email: e.target.value }))}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                Nombre remitente
              </label>
              <input
                className="campo !py-1.5 !text-xs"
                value={form.sender_name}
                onChange={(e) => setForm((p) => ({ ...p, sender_name: e.target.value }))}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                RUT remitente
              </label>
              <input
                className="campo !py-1.5 !text-xs"
                placeholder="12.345.678-9"
                value={form.sender_rut}
                onChange={(e) => setForm((p) => ({ ...p, sender_rut: e.target.value }))}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                Teléfono remitente
              </label>
              <input
                className="campo !py-1.5 !text-xs"
                placeholder="+56 9 1234 5678"
                value={form.sender_phone}
                onChange={(e) => setForm((p) => ({ ...p, sender_phone: e.target.value }))}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                Comuna origen
              </label>
              <input
                className="campo !py-1.5 !text-xs"
                value={form.sender_commune}
                onChange={(e) => setForm((p) => ({ ...p, sender_commune: e.target.value }))}
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-tinta-suave mb-1">
                Punto Blue Express de origen (remitente)
              </label>
              <input
                className="campo !py-1.5 !text-xs"
                value={form.sender_address}
                onChange={(e) => setForm((p) => ({ ...p, sender_address: e.target.value }))}
              />
              <p className="mt-1 text-[10px] text-tinta-suave">
                Los clientes cotizan desde este punto (tu dirección personal no se muestra).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={guardarConfig.isPending}
              onClick={() => guardarConfig.mutate()}
              className="btn btn-primario !py-1.5 !px-4 text-xs"
            >
              {guardarConfig.isPending ? "Guardando…" : "💾 Guardar datos remitente"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runAction("login")}
              className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
            >
              {busy === "login" ? "Abriendo…" : "🔐 Iniciar sesión en app.bluex.cl (Chrome PC)"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runAction("check")}
              className="btn btn-secundario !py-1.5 !px-3 text-xs"
            >
              {busy === "check" ? "Verificando…" : "🔍 Verificar sesión"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runAction("test")}
              className="btn !border !border-[#1877F2]/40 !bg-[#1877F2]/10 !py-1.5 !px-3 text-xs font-bold !text-[#1877F2] hover:!bg-[#1877F2]/20"
            >
              {busy === "test" ? "Creando…" : "🧪 Hacer envío de prueba (SIN pagar)"}
            </button>
            <a
              href="https://mapa-pickup.blue.cl/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-[#1877F2] hover:underline ml-auto"
            >
              Mapa oficial Puntos Blue ↗
            </a>
          </div>

          {(data?.config?.last_draft_message || data?.config?.last_draft_screenshot_url) && (
            <div className="rounded-xl border border-humo bg-nube/60 p-3 flex flex-wrap items-start gap-4">
              {data.config.last_draft_screenshot_url && (
                <a
                  href={data.config.last_draft_screenshot_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 overflow-hidden rounded-lg border border-humo block w-48"
                >
                  <img
                    src={data.config.last_draft_screenshot_url}
                    alt="Última captura Blue Express"
                    className="w-full h-28 object-cover"
                  />
                </a>
              )}
              <div className="space-y-1 text-xs min-w-0 flex-1">
                <p className="font-bold text-tinta">
                  Último estado Selenium ({data.config.last_draft_status || "sesión"})
                </p>
                {data.config.last_draft_price != null && (
                  <p className="font-extrabold text-[#1877F2]">
                    Tarifa real leída: {clp(data.config.last_draft_price)}
                  </p>
                )}
                {data.config.last_draft_message && (
                  <p className="text-tinta-suave leading-relaxed">{data.config.last_draft_message}</p>
                )}
                <p className="text-[11px] text-tinta-suave">
                  Seguridad activa: Selenium tiene bloqueados todos los botones de pago (`Webpay`, `Pagar`, `Checkout`).
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
