import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError } from "./comun";

interface AdsPlatform {
  id: string;
  name: string;
  short: string;
  color: string;
  chile_support: string;
  api_label: string;
  manager_url: string;
  billing_url: string;
  default_currency: string;
  supports_remote_paused: boolean;
  account_id: string | null;
  access_token_masked: string | null;
  has_token_fallback: boolean;
  pixel_id: string | null;
  currency: string;
  daily_budget_default: number;
  billing_method_id: number | null;
  notes: string | null;
  is_connected: boolean;
  last_test_ok: boolean | null;
  last_test_detail: Record<string, unknown> | null;
}

interface PaymentMethod {
  id: number;
  method_type: string;
  label: string;
  provider_email: string | null;
  last4: string | null;
  currency: string;
  linked_platforms: string[];
  is_default: boolean;
  notes: string | null;
}

interface CampaignRow {
  id: number;
  platform: string;
  product_sku: string | null;
  campaign_name: string;
  objective: string;
  daily_budget: number;
  currency: string;
  destination_url: string | null;
  external_campaign_id: string | null;
  status: string;
  notes: string | null;
  created_at: string | null;
}

interface AdsOverview {
  platforms: AdsPlatform[];
  payment_methods: PaymentMethod[];
  paypal_summary: {
    configured: boolean;
    is_connected?: boolean;
    account_email: string | null;
    mode: string;
    currency?: string;
  };
  campaigns: CampaignRow[];
  other_platforms_note: string;
  summary: {
    total_platforms: number;
    connected_platforms: number;
    payment_methods_count: number;
    campaigns_count: number;
  };
}

const METHOD_LABELS: Record<string, string> = {
  paypal: "🅿️ PayPal",
  credit_card: "💳 Tarjeta Crédito",
  prepaid_usd: "🌐 Prepago USD (Tenpo / Mach / Wise / Payoneer)",
  mercadopago: "🟡 Mercado Pago",
  bank_transfer: "🏦 Transferencia / Prepago",
};

const OBJECTIVES = [
  { value: "OUTCOME_TRAFFIC", label: "Tráfico a la tienda web" },
  { value: "OUTCOME_ENGAGEMENT", label: "Interacción / Mensajes" },
  { value: "OUTCOME_SALES", label: "Ventas / Conversiones" },
  { value: "OUTCOME_AWARENESS", label: "Reconocimiento / Alcance" },
];

export function AdsIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-ads-overview"],
    queryFn: async () =>
      (await api.get("/admin/integrations/ads/overview")).data as AdsOverview,
    refetchInterval: 25000,
  });

  const conn = data?.summary.connected_platforms ?? 0;
  const total = data?.summary.total_platforms ?? 5;

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#1877F2] to-[#7C3AED] text-white shadow-xs text-2xl">
                📣
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-tinta">Publicidad y Ads</h3>
                <p className="text-xs text-tinta-suave">
                  Meta (FB/IG) · TikTok · Mercado · Amazon · Google
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                conn > 0 ? "bg-exito-tenue text-exito" : "bg-morado-tenue text-morado-texto"
              }`}
            >
              {conn > 0 ? `${conn}/${total} conectadas` : "Modo seguro"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Deja listas tus cuentas publicitarias, vincula <b>PayPal</b> u otros métodos de pago (sin guardar tarjetas) y crea borradores de campañas <b>siempre en pausa</b> (cero gasto automático).
          </p>

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-tinta text-base">
                {conn}/{total}
              </p>
              <p className="text-[11px] text-tinta-suave">Canales Ads</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-[#003087] text-base">
                {data?.summary.payment_methods_count ?? 0}
              </p>
              <p className="text-[11px] text-tinta-suave">Métodos Pago</p>
            </div>
            <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
              <p className="font-bold text-morado-texto text-base">
                {data?.summary.campaigns_count ?? 0}
              </p>
              <p className="text-[11px] text-tinta-suave">Borradores</p>
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            📣 Abrir Hub de Ads y Pagos
          </button>
        </div>
      </div>

      {modalOpen && (
        <AdsHubModal onClose={() => setModalOpen(false)} onNotify={onNotify} />
      )}
    </>
  );
}

type HubTab = "plataformas" | "pagos" | "promocionar" | "campanas";

function AdsHubModal({
  onClose,
  onNotify,
}: {
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<HubTab>("plataformas");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [editingPlatform, setEditingPlatform] = useState<string | null>("meta");

  const { data, isLoading } = useQuery({
    queryKey: ["admin-ads-overview"],
    queryFn: async () =>
      (await api.get("/admin/integrations/ads/overview")).data as AdsOverview,
  });

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-ads-overview"] });
  };

  // Formularios por plataforma
  const [platDrafts, setPlatDrafts] = useState<
    Record<
      string,
      {
        account_id?: string;
        access_token?: string;
        pixel_id?: string;
        currency?: string;
        daily_budget_default?: string;
        billing_method_id?: string;
        notes?: string;
      }
    >
  >({});

  const getDraft = (p: AdsPlatform) => {
    const d = platDrafts[p.id];
    return {
      account_id: d?.account_id ?? p.account_id ?? "",
      access_token: d?.access_token ?? "",
      pixel_id: d?.pixel_id ?? p.pixel_id ?? "",
      currency: d?.currency ?? p.currency ?? p.default_currency,
      daily_budget_default: d?.daily_budget_default ?? String(p.daily_budget_default ?? 5000),
      billing_method_id: d?.billing_method_id ?? String(p.billing_method_id ?? ""),
      notes: d?.notes ?? p.notes ?? "",
    };
  };

  const setDraftField = (pid: string, k: string, v: string) => {
    setPlatDrafts((prev) => ({
      ...prev,
      [pid]: { ...(prev[pid] ?? {}), [k]: v },
    }));
  };

  const guardarPlataforma = useMutation({
    mutationFn: async (p: AdsPlatform) => {
      const d = getDraft(p);
      return (
        await api.put(`/admin/integrations/ads/platform/${p.id}`, {
          account_id: d.account_id.trim(),
          ...(d.access_token.trim() ? { access_token: d.access_token.trim() } : {}),
          pixel_id: d.pixel_id.trim(),
          currency: d.currency,
          daily_budget_default: Math.max(0, Number(d.daily_budget_default) || 5000),
          billing_method_id: d.billing_method_id ? Number(d.billing_method_id) : 0,
          notes: d.notes.trim(),
        })
      ).data;
    },
    onSuccess: (_, p) => {
      setDraftField(p.id, "access_token", "");
      refrescar();
      const texto = `${p.short} guardado correctamente.`;
      setMsg({ tono: "ok", texto });
      onNotify?.("ok", texto);
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const probarPlataforma = useMutation({
    mutationFn: async (pid: string) =>
      (await api.post(`/admin/integrations/ads/platform/${pid}/test`)).data as {
        ok: boolean;
        detail?: Record<string, unknown>;
        error?: string;
      },
    onSuccess: (res) => {
      refrescar();
      if (res.ok) {
        const name = res.detail?.name ? ` (${String(res.detail.name)})` : "";
        setMsg({ tono: "ok", texto: `Conexión verificada${name}.` });
      } else {
        setMsg({ tono: "error", texto: res.error || "Falló la prueba." });
      }
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error al probar.") }),
  });

  const desconectarPlataforma = useMutation({
    mutationFn: async (pid: string) =>
      (await api.delete(`/admin/integrations/ads/platform/${pid}`)).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Plataforma de Ads desconectada." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error al desconectar.") }),
  });

  // Métodos de pago
  const [pmType, setPmType] = useState("paypal");
  const [pmLabel, setPmLabel] = useState("");
  const [pmEmail, setPmEmail] = useState("");
  const [pmLast4, setPmLast4] = useState("");
  const [pmCur, setPmCur] = useState("USD");
  const [pmPlats, setPmPlats] = useState<string[]>(["meta", "tiktok"]);
  const [pmNotes, setPmNotes] = useState("");

  const addPm = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/ads/payment-methods", {
          method_type: pmType,
          label: pmLabel.trim(),
          provider_email: pmEmail.trim() || null,
          last4: pmLast4.trim() || null,
          currency: pmCur,
          linked_platforms: pmPlats,
          notes: pmNotes.trim() || null,
        })
      ).data,
    onSuccess: () => {
      setPmLabel("");
      setPmEmail("");
      setPmLast4("");
      setPmNotes("");
      refrescar();
      setMsg({ tono: "ok", texto: "Método de pago registrado (sin datos sensibles)." });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo agregar.") }),
  });

  const linkPayPal = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/ads/payment-methods/link-paypal")).data as {
        email?: string | null;
      },
    onSuccess: (res) => {
      refrescar();
      setMsg({
        tono: "ok",
        texto: `PayPal vinculado en 1 clic (${res.email || "credenciales API"}) para Meta, TikTok y Google Ads.`,
      });
    },
    onError: (e) =>
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudo vincular PayPal.") }),
  });

  const delPm = useMutation({
    mutationFn: async (id: number) =>
      (await api.delete(`/admin/integrations/ads/payment-methods/${id}`)).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Método de pago eliminado." });
    },
  });

  // Promocionar producto / borrador
  const [qProd, setQProd] = useState("");
  const [campPlat, setCampPlat] = useState("meta");
  const [campSku, setCampSku] = useState("");
  const [campName, setCampName] = useState("");
  const [campObj, setCampObj] = useState("OUTCOME_TRAFFIC");
  const [campBudget, setCampBudget] = useState("5000");
  const [campCur, setCampCur] = useState("CLP");
  const [campUrl, setCampUrl] = useState("");
  const [campNotes, setCampNotes] = useState("");

  const { data: prods } = useQuery({
    queryKey: ["ads-product-picker", qProd],
    queryFn: async () =>
      (
        await api.get("/products/admin", {
          params: { page: 1, size: 20, include_inactive: false, ...(qProd.trim() ? { q: qProd.trim() } : {}) },
        })
      ).data as { items: Array<{ sku: string; title: string; price: number }> },
    enabled: tab === "promocionar",
  });

  const crearBorrador = useMutation({
    mutationFn: async (pushPausedMeta: boolean) =>
      (
        await api.post("/admin/integrations/ads/campaigns/draft", {
          platform: campPlat,
          product_sku: campSku || null,
          campaign_name: campName.trim(),
          objective: campObj,
          daily_budget: Math.max(0, Number(campBudget) || 5000),
          currency: campCur,
          destination_url: campUrl.trim() || null,
          notes: campNotes.trim() || null,
          push_paused_to_meta: pushPausedMeta,
        })
      ).data as { status: string; external_campaign_id?: string | null },
    onSuccess: (res) => {
      setCampName("");
      setCampNotes("");
      refrescar();
      setMsg({
        tono: "ok",
        texto:
          res.status === "paused_remote"
            ? `Campaña creada en Meta Ads en estado PAUSED (ID: ${res.external_campaign_id}). No gastará nada hasta que la actives manualmente.`
            : "Borrador guardado en el Hub de Ads.",
      });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo crear campaña.") }),
  });

  const delCamp = useMutation({
    mutationFn: async (id: number) =>
      (await api.delete(`/admin/integrations/ads/campaigns/${id}`)).data,
    onSuccess: () => refrescar(),
  });

  const [metaLive, setMetaLive] = useState<Array<Record<string, unknown>> | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);

  const cargarMetaLive = async () => {
    setLoadingLive(true);
    try {
      const res = await api.get("/admin/integrations/ads/platform/meta/campaigns");
      setMetaLive((res.data as { items: Array<Record<string, unknown>> }).items ?? []);
    } catch (e) {
      setMsg({ tono: "error", texto: mensajeError(e, "No se pudieron leer campañas de Meta Ads.") });
    } finally {
      setLoadingLive(false);
    }
  };

  const togglePmPlat = (pid: string) => {
    setPmPlats((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]
    );
  };

  const metaConnected = Boolean(
    data?.platforms.find((p) => p.id === "meta")?.is_connected
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="panel w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Cabecera */}
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-humo bg-superficie">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#1877F2] to-[#7C3AED] text-white text-xl">
              📣
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-tinta">
                Hub de Publicidad (Ads) y Métodos de Pago
              </h3>
              <p className="text-xs text-tinta-suave">
                Preparado para promocionar mangas y cómics cuando decidas invertir · Cero gasto automático
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-tinta-suave hover:text-tinta p-1.5 font-bold text-lg"
          >
            ✕
          </button>
        </div>

        {/* Pestañas */}
        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel overflow-x-auto">
          {(
            [
              ["plataformas", "🧭 Plataformas Ads"],
              ["pagos", "💳 Métodos de pago Ads"],
              ["promocionar", "🚀 Promocionar producto"],
              ["campanas", "📊 Campañas"],
            ] as Array<[HubTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setMsg(null);
              }}
              className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap transition-colors ${
                tab === k
                  ? "border-morado text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}
          {isLoading && <p className="text-sm text-tinta-suave">Cargando configuración de Ads…</p>}

          {tab === "plataformas" && data && (
            <div className="space-y-3">
              <div className="rounded-xl border border-humo bg-nube/50 p-3 text-xs text-tinta-suave">
                ℹ️ <b>Otras plataformas:</b> {data.other_platforms_note}
              </div>

              {data.platforms.map((p) => {
                const open = editingPlatform === p.id;
                const d = getDraft(p);
                return (
                  <div key={p.id} className="rounded-xl border border-humo bg-superficie overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setEditingPlatform(open ? null : p.id)}
                      className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-nube/40"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: p.color }}
                        />
                        <div className="min-w-0">
                          <p className="font-bold text-sm text-tinta">{p.name}</p>
                          <p className="text-[11px] text-tinta-suave truncate">{p.chile_support}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`insignia !text-[10px] ${
                            p.is_connected
                              ? "bg-exito-tenue text-exito"
                              : "bg-nube-hondo text-tinta-suave"
                          }`}
                        >
                          {p.is_connected ? "Conectada" : "Lista para configurar"}
                        </span>
                        <span className="text-xs text-tinta-suave">{open ? "▲" : "▼"}</span>
                      </div>
                    </button>

                    {open && (
                      <div className="px-4 pb-4 pt-2 border-t border-humo/60 space-y-3 text-xs">
                        <div className="grid sm:grid-cols-2 gap-3">
                          <div>
                            <label className="etiqueta-campo">
                              {p.id === "meta"
                                ? "Ad Account ID (act_...)"
                                : p.id === "tiktok"
                                ? "Advertiser ID"
                                : "ID de cuenta publicitaria"}
                            </label>
                            <input
                              className="campo"
                              placeholder={p.id === "meta" ? "act_1234567890" : "ID de cuenta"}
                              value={d.account_id}
                              onChange={(e) => setDraftField(p.id, "account_id", e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="etiqueta-campo">
                              Access Token ({p.api_label})
                              {p.id === "meta" && p.has_token_fallback && (
                                <span className="ml-1 text-emerald-700 font-normal">
                                  (opcional: reusa FB)
                                </span>
                              )}
                            </label>
                            <input
                              type="password"
                              className="campo"
                              placeholder={
                                p.access_token_masked
                                  ? `Actual: ${p.access_token_masked} (vacío = mantener)`
                                  : "Pega token si aplica"
                              }
                              value={d.access_token}
                              onChange={(e) => setDraftField(p.id, "access_token", e.target.value)}
                              autoComplete="off"
                            />
                          </div>
                          <div>
                            <label className="etiqueta-campo">Pixel / Tag ID (opcional)</label>
                            <input
                              className="campo"
                              placeholder="Para medir ventas en la web"
                              value={d.pixel_id}
                              onChange={(e) => setDraftField(p.id, "pixel_id", e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="etiqueta-campo">Método de pago vinculado</label>
                            <select
                              className="campo"
                              value={d.billing_method_id}
                              onChange={(e) =>
                                setDraftField(p.id, "billing_method_id", e.target.value)
                              }
                            >
                              <option value="">Sin asignar aún</option>
                              {data.payment_methods.map((m) => (
                                <option key={m.id} value={String(m.id)}>
                                  {m.label} {m.provider_email ? `(${m.provider_email})` : ""}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="etiqueta-campo">Moneda</label>
                            <select
                              className="campo"
                              value={d.currency}
                              onChange={(e) => setDraftField(p.id, "currency", e.target.value)}
                            >
                              <option value="CLP">CLP</option>
                              <option value="USD">USD</option>
                              <option value="EUR">EUR</option>
                              <option value="MXN">MXN</option>
                            </select>
                          </div>
                          <div>
                            <label className="etiqueta-campo">Presupuesto diario sugerido</label>
                            <input
                              type="number"
                              min="0"
                              className="campo"
                              value={d.daily_budget_default}
                              onChange={(e) =>
                                setDraftField(p.id, "daily_budget_default", e.target.value)
                              }
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                          <div className="flex flex-wrap gap-2">
                            <a
                              href={p.manager_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secundario !py-1.5 !px-3 text-[11px] font-semibold"
                            >
                              🌐 Ads Manager ↗
                            </a>
                            <a
                              href={p.billing_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secundario !py-1.5 !px-3 text-[11px] font-semibold"
                            >
                              💳 Facturación ↗
                            </a>
                            <button
                              type="button"
                              disabled={probarPlataforma.isPending}
                              onClick={() => probarPlataforma.mutate(p.id)}
                              className="btn btn-secundario !py-1.5 !px-3 text-[11px] font-semibold"
                            >
                              🔌 Probar conexión
                            </button>
                            {p.is_connected && (
                              <button
                                type="button"
                                onClick={() => desconectarPlataforma.mutate(p.id)}
                                className="btn btn-peligro !py-1.5 !px-3 text-[11px] font-semibold"
                              >
                                Desconectar
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={guardarPlataforma.isPending}
                            onClick={() => guardarPlataforma.mutate(p)}
                            className="btn btn-primario !py-1.5 !px-4 text-xs font-bold"
                          >
                            Guardar {p.short}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {tab === "pagos" && data && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#0070BA]/30 bg-[#0070BA]/10 p-3.5 text-xs flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-[#003087]">
                    🔒 Seguridad: nunca guardamos números de tarjeta ni CVV
                  </p>
                  <p className="text-tinta-suave mt-0.5">
                    Este registro organiza qué cuenta PayPal o tarjeta usas en cada plataforma; el cobro real siempre se configura en la facturación oficial de Meta / TikTok / Google.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={linkPayPal.isPending}
                  onClick={() => linkPayPal.mutate()}
                  className="btn btn-primario !py-2 !px-3.5 text-xs font-bold shrink-0"
                >
                  ⚡ Vincular mi PayPal en 1 clic
                </button>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 rounded-xl border border-humo p-4 bg-superficie text-xs">
                <p className="sm:col-span-2 font-bold text-sm text-tinta">
                  Agregar método de pago para publicidad
                </p>
                <div>
                  <label className="etiqueta-campo">Tipo</label>
                  <select
                    className="campo"
                    value={pmType}
                    onChange={(e) => setPmType(e.target.value)}
                  >
                    {Object.entries(METHOD_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="etiqueta-campo">Alias descriptivo</label>
                  <input
                    className="campo"
                    placeholder="Ej: PayPal Tienda USD / Tenpo Ads"
                    value={pmLabel}
                    onChange={(e) => setPmLabel(e.target.value)}
                  />
                </div>
                <div>
                  <label className="etiqueta-campo">Correo PayPal / cuenta (opcional)</label>
                  <input
                    className="campo"
                    placeholder="alpacachino.store@gmail.com"
                    value={pmEmail}
                    onChange={(e) => setPmEmail(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="etiqueta-campo">Últimos 4 dígitos</label>
                    <input
                      className="campo"
                      maxLength={4}
                      placeholder="1234"
                      value={pmLast4}
                      onChange={(e) => setPmLast4(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="etiqueta-campo">Moneda</label>
                    <select
                      className="campo"
                      value={pmCur}
                      onChange={(e) => setPmCur(e.target.value)}
                    >
                      <option value="USD">USD</option>
                      <option value="CLP">CLP</option>
                      <option value="EUR">EUR</option>
                    </select>
                  </div>
                </div>
                <div className="sm:col-span-2 flex flex-wrap gap-3 items-center">
                  <span className="font-semibold text-tinta-suave">Usar en:</span>
                  {data.platforms.map((p) => (
                    <label key={p.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pmPlats.includes(p.id)}
                        onChange={() => togglePmPlat(p.id)}
                      />
                      <span>{p.short}</span>
                    </label>
                  ))}
                </div>
                <div className="sm:col-span-2 flex justify-end">
                  <button
                    type="button"
                    disabled={pmLabel.trim().length < 2 || addPm.isPending}
                    onClick={() => addPm.mutate()}
                    className="btn btn-primario !py-2 !px-4 text-xs font-bold disabled:opacity-50"
                  >
                    + Agregar método
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {data.payment_methods.length === 0 ? (
                  <p className="text-center py-4 text-xs text-tinta-suave">
                    Aún no has registrado métodos de pago para Ads.
                  </p>
                ) : (
                  data.payment_methods.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-humo bg-superficie p-3 text-xs"
                    >
                      <div>
                        <p className="font-bold text-tinta">
                          {METHOD_LABELS[m.method_type] || m.method_type} · {m.label}
                          {m.last4 ? ` •••• ${m.last4}` : ""}
                        </p>
                        <p className="text-tinta-suave">
                          {m.provider_email ? `${m.provider_email} · ` : ""}
                          {m.currency} · Plataformas:{" "}
                          {m.linked_platforms.length ? m.linked_platforms.join(", ") : "ninguna"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => delPm.mutate(m.id)}
                        className="btn btn-peligro !py-1 !px-2.5 text-[11px]"
                      >
                        Eliminar
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "promocionar" && data && (
            <div className="space-y-4 text-xs">
              <div className="rounded-xl border border-emerald-600/30 bg-emerald-500/10 p-3 text-emerald-900">
                🛡️ <b>Seguridad de presupuesto:</b> las campañas creadas desde aquí se guardan como borrador o se envían a Meta Ads en estado <b>PAUSED</b> (pausadas, sin gastar dinero hasta que las actives tú).
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">Buscar producto para promocionar (opcional)</label>
                  <input
                    className="campo mb-2"
                    placeholder="Buscar manga/cómic por título o SKU…"
                    value={qProd}
                    onChange={(e) => setQProd(e.target.value)}
                  />
                  <select
                    className="campo"
                    value={campSku}
                    onChange={(e) => {
                      const sku = e.target.value;
                      setCampSku(sku);
                      const found = prods?.items.find((x) => x.sku === sku);
                      if (found && !campName) {
                        setCampName(`Promo ${found.title.slice(0, 45)}`);
                      }
                    }}
                  >
                    <option value="">Campaña general de Alpacachino Store</option>
                    {(prods?.items ?? []).map((p) => (
                      <option key={p.sku} value={p.sku}>
                        {p.sku} — {p.title} ({clp(Number(p.price))})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="etiqueta-campo">Plataforma</label>
                  <select
                    className="campo"
                    value={campPlat}
                    onChange={(e) => setCampPlat(e.target.value)}
                  >
                    {data.platforms.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="etiqueta-campo">Objetivo</label>
                  <select
                    className="campo"
                    value={campObj}
                    onChange={(e) => setCampObj(e.target.value)}
                  >
                    {OBJECTIVES.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">Nombre de la campaña</label>
                  <input
                    className="campo"
                    placeholder="Ej: Promo Pack Dragon Ball — Instagram"
                    value={campName}
                    onChange={(e) => setCampName(e.target.value)}
                  />
                </div>

                <div>
                  <label className="etiqueta-campo">Presupuesto diario</label>
                  <input
                    type="number"
                    min="0"
                    className="campo"
                    value={campBudget}
                    onChange={(e) => setCampBudget(e.target.value)}
                  />
                </div>
                <div>
                  <label className="etiqueta-campo">Moneda</label>
                  <select
                    className="campo"
                    value={campCur}
                    onChange={(e) => setCampCur(e.target.value)}
                  >
                    <option value="CLP">CLP</option>
                    <option value="USD">USD</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">URL destino (opcional, auto-rellena el producto)</label>
                  <input
                    className="campo"
                    placeholder="https://alpacachino-store.vercel.app/..."
                    value={campUrl}
                    onChange={(e) => setCampUrl(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={campName.trim().length < 2 || crearBorrador.isPending}
                  onClick={() => crearBorrador.mutate(false)}
                  className="btn btn-secundario !py-2 !px-4 text-xs font-bold disabled:opacity-50"
                >
                  💾 Guardar borrador local
                </button>
                {campPlat === "meta" && (
                  <button
                    type="button"
                    disabled={!metaConnected || campName.trim().length < 2 || crearBorrador.isPending}
                    title={
                      metaConnected
                        ? "Crea la campaña en Meta Ads Manager en estado PAUSED"
                        : "Conecta Meta Ads en la primera pestaña"
                    }
                    onClick={() => crearBorrador.mutate(true)}
                    className="btn btn-primario !py-2 !px-4 text-xs font-bold disabled:opacity-50"
                  >
                    ⏸️ Crear en Meta Ads (PAUSADA)
                  </button>
                )}
              </div>
            </div>
          )}

          {tab === "campanas" && data && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-sm text-tinta">
                  Borradores y campañas guardadas ({data.campaigns.length})
                </p>
                <button
                  type="button"
                  disabled={!metaConnected || loadingLive}
                  onClick={() => void cargarMetaLive()}
                  className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold disabled:opacity-50"
                >
                  {loadingLive ? "Consultando…" : "🔄 Ver campañas en vivo de Meta Ads"}
                </button>
              </div>

              {metaLive && (
                <div className="rounded-xl border border-[#1877F2]/30 bg-[#1877F2]/5 p-3 space-y-1.5">
                  <p className="font-bold text-[#1877F2]">Campañas en Meta Ads Manager ({metaLive.length})</p>
                  {metaLive.length === 0 ? (
                    <p className="text-tinta-suave">No hay campañas en la cuenta aún.</p>
                  ) : (
                    metaLive.map((c) => (
                      <div key={String(c.id)} className="flex justify-between gap-2 border-t border-humo/50 pt-1">
                        <span className="font-semibold">{String(c.name)}</span>
                        <span className="font-mono">{String(c.status)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              <div className="overflow-x-auto rounded-xl border border-humo">
                <table className="min-w-full">
                  <thead className="bg-papel text-tinta-suave">
                    <tr>
                      <th className="p-2.5 text-left">Campaña</th>
                      <th className="p-2.5 text-left">Canal</th>
                      <th className="p-2.5 text-right">Presup./día</th>
                      <th className="p-2.5 text-center">Estado</th>
                      <th className="p-2.5 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {data.campaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="p-2.5">
                          <p className="font-semibold text-tinta">{c.campaign_name}</p>
                          <p className="text-[11px] text-tinta-suave">
                            {c.product_sku || "General"} · {c.objective}
                          </p>
                        </td>
                        <td className="p-2.5">{c.platform}</td>
                        <td className="p-2.5 text-right font-semibold">
                          {c.daily_budget.toLocaleString("es-CL")} {c.currency}
                        </td>
                        <td className="p-2.5 text-center">
                          <span className="rounded-full bg-amber-500/15 text-amber-700 px-2 py-0.5 font-bold">
                            {c.status === "paused_remote" ? "⏸️ PAUSED Meta" : "📝 Borrador"}
                          </span>
                        </td>
                        <td className="p-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => delCamp.mutate(c.id)}
                            className="text-alerta hover:underline font-semibold"
                          >
                            Eliminar
                          </button>
                        </td>
                      </tr>
                    ))}
                    {data.campaigns.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-tinta-suave">
                          Aún no hay borradores creados.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
