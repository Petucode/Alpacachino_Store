import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────────────────────── */

export interface EmailAccountInfo {
  slot: "primary" | "social";
  label: string;
  email_address: string;
  mode: "apps_script" | "imap_smtp";
  webhook_url: string;
  webhook_url_masked: string | null;
  has_app_password: boolean;
  app_password_masked: string | null;
  only_social_filter: boolean;
  can_send: boolean;
  is_active: boolean;
  is_configured: boolean;
  last_sync_at: string | null;
  last_error: string | null;
  apps_script_code: string;
}

export interface EmailStatusResponse {
  any_connected: boolean;
  accounts: {
    primary: EmailAccountInfo | null;
    social: EmailAccountInfo | null;
  };
  rules: {
    blocked_keywords: string;
    allowed_senders: string;
    store_keywords: string;
  };
  counts: {
    compras: number;
    envios: number;
    redes: number;
    clientes: number;
    ignorado: number;
  };
  unread_by_category: Record<string, number>;
  unread_relevant: number;
  audiences: {
    all_users: number;
    buyers: number;
    non_buyers: number;
  };
  active_campaign: {
    id: number;
    name: string;
    total: number;
    sent: number;
    failed: number;
    status: string;
  } | null;
}

interface EmailMessage {
  id: number;
  account_slot: "primary" | "social";
  external_id: string;
  thread_id: string | null;
  sender_name: string;
  sender_email: string;
  subject: string;
  snippet: string;
  body_text: string;
  category: "compras" | "envios" | "redes" | "clientes" | "ignorado";
  is_relevant: boolean;
  is_unread: boolean;
  received_at: string | null;
}

interface EmailCampaign {
  id: number;
  name: string;
  template_kind: string;
  subject: string;
  coupon_code: string | null;
  audience: string;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  status: string;
  last_error: string | null;
  created_at: string | null;
}

const CAT_BADGE: Record<string, { label: string; cls: string }> = {
  compras: { label: "🛍️ Compras", cls: "bg-exito-tenue text-exito" },
  envios: { label: "📦 Blue Express", cls: "bg-morado-tenue text-morado-texto" },
  redes: { label: "📱 FB / IG", cls: "bg-durazno-tenue text-durazno-hondo" },
  clientes: { label: "💬 Cliente", cls: "bg-nube-hondo text-tinta" },
  ignorado: { label: "🚫 Ignorado", cls: "bg-nube-hondo text-tinta-suave" },
};

const PRESETS = [
  {
    id: "cupon",
    label: "🎟️ Cupón de descuento",
    subject: "🦙 {{nombre}}, tienes un cupón especial en Alpacachino Store",
    coupon: "ALPACA10",
    body: "Hola {{nombre}},\n\nQueremos agradecerte por ser parte de Alpacachino Store. Usa el cupón {{cupon}} en tu próxima compra de mangas, cómics o coleccionables.\n\nRevisa las novedades recién subidas en {{tienda_url}}\n\n¡Nos vemos!",
  },
  {
    id: "puntos",
    label: "⭐ Puntos / Fidelidad",
    subject: "⭐ {{nombre}}, suma puntos con tus compras en Alpacachino Store",
    coupon: "PUNTOSALP",
    body: "Hola {{nombre}},\n\n¡Gracias por apoyarnos! Recuerda que tus compras y reseñas te ayudan a acceder a beneficios exclusivos y descuentos.\n\nAprovecha tu beneficio en {{tienda_url}}",
  },
  {
    id: "ofertas",
    label: "🔥 Ofertas y Novedades",
    subject: "🔥 Nuevos mangas y lotes disponibles en Alpacachino Store",
    coupon: "",
    body: "Hola {{nombre}},\n\nAcabamos de sumar nuevos tomos, colecciones completas y cómics al catálogo con envíos por Blue Express a todo Chile y entregas en metro.\n\nMira todo lo nuevo aquí: {{tienda_url}}",
  },
  {
    id: "personalizado",
    label: "📝 Libre",
    subject: "",
    coupon: "",
    body: "Hola {{nombre}},\n\n",
  },
];

function MailLogo({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

function useEmailStatus() {
  return useQuery({
    queryKey: ["admin-email-status"],
    queryFn: async () => (await api.get("/admin/integrations/email/status")).data as EmailStatusResponse,
    refetchInterval: (q) => ((q.state.data as EmailStatusResponse | undefined)?.active_campaign ? 3000 : 25000),
  });
}

/* ── Tarjeta para la grilla de Integraciones ───────────────────────────────── */

export function EmailIntegrationCard({
  onOpenEmailTab,
  onNotify,
}: {
  onOpenEmailTab?: (subTab?: "bandeja" | "campanas" | "cuentas") => void;
  onNotify: (tono: "ok" | "error", texto: string) => void;
}) {
  const { data } = useEmailStatus();
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const prim = data?.accounts.primary;
  const soc = data?.accounts.social;
  const isConnected = Boolean(data?.any_connected);

  const handleTest = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const slot = prim?.is_configured ? "primary" : "social";
      const res = await api.post(`/admin/integrations/email/account/${slot}/test`);
      const d = res.data as { ok: boolean; detail?: string; error?: string };
      setTestMsg({ ok: d.ok, text: d.ok ? (d.detail || "Conexión OK") : (d.error || "Error") });
      onNotify(d.ok ? "ok" : "error", d.ok ? (d.detail || "Correo conectado OK.") : (d.error || "Error al probar correo."));
    } catch (err) {
      const m = mensajeError(err, "Error de red al probar correo.");
      setTestMsg({ ok: false, text: m });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-xs"
              style={{ background: "rgba(234, 67, 53, 0.14)", color: "#D93025" }}
            >
              <MailLogo className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">Correo / Gmail</h3>
              {isConnected && (
                <p className="text-xs text-tinta-suave">
                  {data?.unread_relevant ?? 0} relevantes sin leer
                </p>
              )}
            </div>
          </div>

          <span className={`insignia ${isConnected ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
            <span className={`inline-block h-1.5 w-1.5 rounded-full ${isConnected ? "bg-exito" : "bg-tinta-suave/60"}`} />
            {isConnected ? "Conectado" : "Desconectado"}
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Revisa solo correos de la tienda (compras, Blue Express, FB/IG), ignora promos como Buscalibre y envía correos personales o campañas de cupones.
        </p>

        <div className="mt-4 rounded-xl border border-humo/60 bg-nube/50 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg border border-humo/50 bg-superficie p-2">
            <span className="text-[11px] text-tinta-suave block">Tienda y Blue Express</span>
            <span className="font-mono text-[11px] font-semibold text-tinta truncate block mt-0.5">
              {prim?.is_configured ? `✅ ${prim.email_address}` : "⚪ Sin conectar"}
            </span>
          </div>
          <div className="rounded-lg border border-humo/50 bg-superficie p-2">
            <span className="text-[11px] text-tinta-suave block">Solo FB / IG (Opcional)</span>
            <span className="font-mono text-[11px] font-semibold text-tinta truncate block mt-0.5">
              {soc?.is_configured ? `✅ ${soc.email_address}` : "⚪ Sin conectar"}
            </span>
          </div>
        </div>

        {testMsg && (
          <div className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs ${testMsg.ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
            {testMsg.ok ? "✅ " : "❌ "}
            {testMsg.text}
          </div>
        )}
      </div>

      <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {isConnected && (
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
              onClick={() => void handleTest()}
              disabled={testing}
            >
              {testing ? "Probando…" : "🔌 Probar"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            onClick={() => onOpenEmailTab?.("bandeja")}
          >
            📥 Abrir Correo
          </button>
        </div>

        <button
          type="button"
          className={isConnected ? "btn btn-secundario !py-2 !px-4 text-xs font-semibold" : "btn btn-primario !py-2 !px-5 text-xs font-semibold"}
          onClick={() => onOpenEmailTab?.("cuentas")}
        >
          {isConnected ? "Configurar" : "Conectar"}
        </button>
      </div>
    </div>
  );
}

/* ── Pestaña Principal de Correo ───────────────────────────────────────────── */

export default function CorreoTab({ initialSubTab = "bandeja" }: { initialSubTab?: "bandeja" | "campanas" | "cuentas" }) {
  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<"bandeja" | "campanas" | "cuentas">(initialSubTab);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  const { data: statusData } = useEmailStatus();
  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["admin-email-status"] });
    queryClient.invalidateQueries({ queryKey: ["admin-email-messages"] });
    queryClient.invalidateQueries({ queryKey: ["admin-email-campaigns"] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-extrabold sm:text-2xl text-tinta">
            Correo Alpacachino Store
          </h2>
          <p className="text-sm text-tinta-suave max-w-2xl">
            Bandeja inteligente (solo tienda, Blue Express, FB/IG y clientes; filtra promos), respuestas en hilo, correos personales y campañas de cupones.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { id: "bandeja", label: "📥 Bandeja" },
            { id: "campanas", label: "📣 Correos Masivos" },
            { id: "cuentas", label: "⚙️ Cuentas y Filtros" },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as "bandeja" | "campanas" | "cuentas")}
              className={`btn !py-2 !px-4 text-xs font-semibold ${subTab === t.id ? "btn-primario" : "btn-secundario"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      {subTab === "bandeja" && (
        <BandejaSection
          statusData={statusData}
          onNotify={(tono, texto) => setAviso({ tono, texto })}
          onRefresh={refreshAll}
          onGoConfig={() => setSubTab("cuentas")}
        />
      )}

      {subTab === "campanas" && (
        <CampanasSection
          statusData={statusData}
          onNotify={(tono, texto) => setAviso({ tono, texto })}
          onRefresh={refreshAll}
        />
      )}

      {subTab === "cuentas" && (
        <CuentasYFiltrosSection
          statusData={statusData}
          onNotify={(tono, texto) => setAviso({ tono, texto })}
          onRefresh={refreshAll}
        />
      )}
    </div>
  );
}

/* ── Sección 1: Bandeja inteligente + Responder + Correo personal ──────────── */

function BandejaSection({
  statusData,
  onNotify,
  onRefresh,
  onGoConfig,
}: {
  statusData?: EmailStatusResponse;
  onNotify: (t: "ok" | "error", m: string) => void;
  onRefresh: () => void;
  onGoConfig: () => void;
}) {
  const [category, setCategory] = useState("relevant");
  const [accountSlot, setAccountSlot] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [sugiriendoReply, setSugiriendoReply] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeForm, setComposeForm] = useState({ to: "", subject: "", body: "", coupon_code: "" });
  const [sendingNew, setSendingNew] = useState(false);

  const { data: msgData, isLoading } = useQuery({
    queryKey: ["admin-email-messages", category, accountSlot, searchQ],
    queryFn: async () => {
      const res = await api.get("/admin/integrations/email/messages", {
        params: {
          category,
          ...(accountSlot ? { account_slot: accountSlot } : {}),
          ...(searchQ.trim() ? { q: searchQ.trim() } : {}),
          limit: 60,
        },
      });
      return res.data as { items: EmailMessage[] };
    },
  });

  const { data: audData } = useQuery({
    queryKey: ["admin-email-audiences"],
    queryFn: async () =>
      (await api.get("/admin/integrations/email/audiences")).data as {
        counts: { all_users: number; buyers: number; non_buyers: number };
        users: Array<{ email: string; username: string }>;
      },
  });

  const items = msgData?.items ?? [];
  const selected = items.find((m) => m.id === selectedId) ?? items[0] ?? null;

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await api.post("/admin/integrations/email/sync");
      const d = res.data as { fetched: number; relevant: number; ignored: number; errors: Array<{ slot: string; error: string }> };
      onRefresh();
      if (d.errors?.length) {
        onNotify("error", `Sincronizado con aviso: ${d.errors[0].error}`);
      } else {
        onNotify("ok", `Listo: ${d.fetched} revisados · ${d.relevant} relevantes de la tienda · ${d.ignored} ignorados/promos.`);
      }
    } catch (err) {
      onNotify("error", mensajeError(err, "Error sincronizando correos."));
    } finally {
      setSyncing(false);
    }
  };

  const handleSelect = async (m: EmailMessage) => {
    setSelectedId(m.id);
    setReplyText("");
    if (m.is_unread) {
      try {
        await api.post(`/admin/integrations/email/messages/${m.id}/mark-read`);
        onRefresh();
      } catch {
        // noop
      }
    }
  };

  const handleReply = async () => {
    if (!selected || !replyText.trim()) return;
    setSendingReply(true);
    try {
      await api.post(`/admin/integrations/email/messages/${selected.id}/reply`, { body_text: replyText.trim(), as_html: true });
      setReplyText("");
      onRefresh();
      onNotify("ok", `Respuesta enviada a ${selected.sender_email}.`);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo enviar la respuesta."));
    } finally {
      setSendingReply(false);
    }
  };

  const handleBlockSender = async (m: EmailMessage) => {
    const dom = m.sender_email.includes("@") ? m.sender_email.split("@")[1] : m.sender_email;
    if (!window.confirm(`¿Bloquear correos futuros de "${dom}"? Pasarán automáticamente a Ignorados.`)) return;
    try {
      await api.post("/admin/integrations/email/filters/block-sender", { sender: dom });
      onRefresh();
      onNotify("ok", `Remitente/dominio "${dom}" bloqueado.`);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo bloquear."));
    }
  };

  const handleSendNew = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingNew(true);
    try {
      await api.post("/admin/integrations/email/send", {
        to: composeForm.to.trim(),
        subject: composeForm.subject.trim(),
        body_text: composeForm.body.trim(),
        coupon_code: composeForm.coupon_code.trim() || null,
        account_slot: "primary",
        as_html: true,
      });
      setComposeOpen(false);
      setComposeForm({ to: "", subject: "", body: "", coupon_code: "" });
      onNotify("ok", `Correo personal enviado a ${composeForm.to.trim()}.`);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo enviar el correo."));
    } finally {
      setSendingNew(false);
    }
  };

  const c = statusData?.counts;
  const relTotal = (c?.compras ?? 0) + (c?.envios ?? 0) + (c?.redes ?? 0) + (c?.clientes ?? 0);

  return (
    <div className="space-y-4">
      {!statusData?.any_connected && (
        <div className="panel p-4 flex flex-wrap items-center justify-between gap-3 bg-nube/60 text-xs">
          <p className="text-tinta-suave">
            Conecta <b className="text-tinta">alpacachino.store@gmail.com</b> (y opcionalmente{" "}
            <b className="text-tinta">lucasvic99@gmail.com</b> con filtro estricto solo FB/IG) para leer y enviar correos desde aquí.
          </p>
          <button type="button" className="btn btn-primario !py-1.5 !px-3.5 text-xs" onClick={onGoConfig}>
            ⚙️ Conectar correo ahora
          </button>
        </div>
      )}

      {/* Barra superior */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: "relevant", label: `Relevantes (${relTotal})` },
            { id: "compras", label: `🛍️ Compras (${c?.compras ?? 0})` },
            { id: "envios", label: `📦 Blue Express (${c?.envios ?? 0})` },
            { id: "redes", label: `📱 FB / IG (${c?.redes ?? 0})` },
            { id: "clientes", label: `💬 Clientes (${c?.clientes ?? 0})` },
            { id: "ignorado", label: `🚫 Ignorados (${c?.ignorado ?? 0})` },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setCategory(p.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                category === p.id ? "bg-morado text-white" : "bg-nube-hondo text-tinta-suave hover:text-tinta"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select className="campo !py-1.5 !text-xs w-auto" value={accountSlot} onChange={(e) => setAccountSlot(e.target.value)}>
            <option value="">Todas las cuentas</option>
            <option value="primary">alpacachino.store</option>
            <option value="social">lucasvic99 (FB/IG)</option>
          </select>
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Buscar asunto o remitente…"
            className="campo !py-1.5 !text-xs w-48"
          />
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" disabled={syncing} onClick={() => void handleSync()}>
            {syncing ? "Revisando…" : "🔄 Sincronizar"}
          </button>
          <button type="button" className="btn btn-primario !py-1.5 !px-3.5 text-xs font-semibold" onClick={() => setComposeOpen(true)}>
            ✉️ Nuevo correo
          </button>
        </div>
      </div>

      {/* Lista + Lector */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        <div className="lg:col-span-2 panel overflow-hidden">
          <div className="max-h-[540px] overflow-y-auto divide-y divide-humo">
            {isLoading && <p className="p-4 text-xs text-tinta-suave">Cargando correos…</p>}
            {!isLoading && items.length === 0 && (
              <p className="p-6 text-xs text-tinta-suave text-center">
                No hay correos en esta categoría. Pulsa <b>🔄 Sincronizar</b> para traer los más recientes.
              </p>
            )}
            {items.map((m) => {
              const badge = CAT_BADGE[m.category] ?? CAT_BADGE.clientes;
              const isSel = selected?.id === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void handleSelect(m)}
                  className={`w-full text-left p-3.5 transition-colors hover:bg-nube/70 ${isSel ? "bg-morado-tenue/60" : ""}`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${badge.cls}`}>{badge.label}</span>
                    <span className="text-tinta-suave">
                      {m.account_slot === "social" ? "FB/IG · " : ""}
                      {m.received_at ? new Date(m.received_at).toLocaleDateString("es-CL") : ""}
                    </span>
                  </div>
                  <p className={`text-xs mt-1.5 truncate ${m.is_unread ? "font-extrabold text-tinta" : "font-medium text-tinta"}`}>
                    {m.is_unread && <span className="inline-block h-2 w-2 rounded-full bg-morado mr-1.5" />}
                    {m.subject}
                  </p>
                  <p className="text-[11px] text-tinta-suave truncate mt-0.5">{m.sender_name || m.sender_email}</p>
                  <p className="text-[11px] text-tinta-suave/80 line-clamp-1 mt-0.5">{m.snippet}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-3 panel p-5 flex flex-col justify-between min-h-[420px]">
          {!selected ? (
            <p className="text-sm text-tinta-suave m-auto">Selecciona un correo para leerlo y responder.</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-humo pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${(CAT_BADGE[selected.category] ?? CAT_BADGE.clientes).cls}`}>
                      {(CAT_BADGE[selected.category] ?? CAT_BADGE.clientes).label}
                    </span>
                    <span className="text-[11px] text-tinta-suave">
                      Cuenta: {selected.account_slot === "social" ? "lucasvic99 (solo FB/IG)" : "alpacachino.store"}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-bold text-tinta">{selected.subject}</h3>
                  <p className="text-xs text-tinta-suave mt-0.5">
                    De: <b className="text-tinta">{selected.sender_name}</b> &lt;{selected.sender_email}&gt; ·{" "}
                    {selected.received_at ? new Date(selected.received_at).toLocaleString("es-CL") : ""}
                  </p>
                </div>

                <button
                  type="button"
                  className="btn btn-secundario !py-1 !px-2.5 text-[11px] shrink-0"
                  onClick={() => void handleBlockSender(selected)}
                  title="Bloquear este remitente / dominio (ej. promociones)"
                >
                  🚫 Bloquear remitente
                </button>
              </div>

              <div className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm text-tinta leading-relaxed bg-nube/40 rounded-xl p-4 border border-humo/60">
                {selected.body_text || selected.snippet || "(Sin contenido de texto)"}
              </div>

              <div className="space-y-2 pt-2 border-t border-humo">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-tinta">↩️ Responder a {selected.sender_email}</label>
                  <button
                    type="button"
                    disabled={sugiriendoReply}
                    onClick={async () => {
                      setSugiriendoReply(true);
                      try {
                        const res = await api.post("/admin/integrations/gemini/suggest-reply", {
                          channel: "email",
                          customer_name: selected.sender_name || selected.sender_email,
                          subject: selected.subject,
                          messages: [
                            {
                              sender: selected.sender_name || selected.sender_email,
                              body: selected.body_text || selected.snippet || "",
                            },
                          ],
                        });
                        const sug = String(res.data?.reply ?? "").trim();
                        if (sug) {
                          setReplyText(sug);
                          onNotify("ok", "Borrador redactado con Gemini (0 créditos Antigravity). Revísalo antes de enviar.");
                        }
                      } catch (err) {
                        onNotify("error", mensajeError(err, "No se pudo redactar respuesta con Gemini."));
                      } finally {
                        setSugiriendoReply(false);
                      }
                    }}
                    className="rounded-full bg-morado px-3 py-1 text-[11px] font-bold text-white hover:opacity-90 disabled:opacity-60"
                    title="Usa tu API Key de Gemini para redactar la respuesta (0 créditos Antigravity)"
                  >
                    {sugiriendoReply ? "✨ Redactando…" : "✨ Redactar respuesta (Gemini)"}
                  </button>
                </div>
                <textarea
                  rows={3}
                  className="campo text-sm"
                  placeholder="Escribe tu respuesta (se enviará con formato Alpacachino Store)…"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    className="btn btn-primario !py-1.5 !px-4 text-xs font-semibold"
                    disabled={sendingReply || !replyText.trim()}
                    onClick={() => void handleReply()}
                  >
                    {sendingReply ? "Enviando…" : "Enviar respuesta"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal nuevo correo personal */}
      {composeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
          <form onSubmit={handleSendNew} className="panel w-full max-w-lg p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-humo pb-3">
              <h3 className="font-display text-lg font-bold text-tinta">✉️ Nuevo correo personal</h3>
              <button type="button" onClick={() => setComposeOpen(false)} className="text-tinta-suave hover:text-tinta">✕</button>
            </div>
            <div>
              <label className="etiqueta-campo" htmlFor="em-to">Para (correo del cliente o usuario)</label>
              <input
                id="em-to"
                list="store-users-emails"
                type="email"
                required
                className="campo text-sm"
                value={composeForm.to}
                onChange={(e) => setComposeForm((p) => ({ ...p, to: e.target.value }))}
                placeholder="cliente@ejemplo.com"
              />
              <datalist id="store-users-emails">
                {(audData?.users ?? []).map((u) => (
                  <option key={u.email} value={u.email}>{u.username}</option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="etiqueta-campo" htmlFor="em-subj">Asunto</label>
              <input
                id="em-subj"
                type="text"
                required
                className="campo text-sm"
                value={composeForm.subject}
                onChange={(e) => setComposeForm((p) => ({ ...p, subject: e.target.value }))}
                placeholder="Ej: Estado de tu envío Blue Express"
              />
            </div>
            <div>
              <label className="etiqueta-campo" htmlFor="em-cup">Cupón destacado (opcional)</label>
              <input
                id="em-cup"
                type="text"
                className="campo text-sm font-mono uppercase"
                value={composeForm.coupon_code}
                onChange={(e) => setComposeForm((p) => ({ ...p, coupon_code: e.target.value }))}
                placeholder="ALPACA10"
              />
            </div>
            <div>
              <label className="etiqueta-campo" htmlFor="em-body">Mensaje</label>
              <textarea
                id="em-body"
                rows={5}
                required
                className="campo text-sm"
                value={composeForm.body}
                onChange={(e) => setComposeForm((p) => ({ ...p, body: e.target.value }))}
                placeholder="Escribe tu mensaje…"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-humo">
              <button type="button" className="btn btn-secundario text-xs" onClick={() => setComposeOpen(false)}>Cancelar</button>
              <button type="submit" className="btn btn-primario text-xs" disabled={sendingNew}>
                {sendingNew ? "Enviando…" : "Enviar correo"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

/* ── Sección 2: Correos masivos (Cupones, Puntos, Ofertas) ─────────────────── */

function CampanasSection({
  statusData,
  onNotify,
  onRefresh,
}: {
  statusData?: EmailStatusResponse;
  onNotify: (t: "ok" | "error", m: string) => void;
  onRefresh: () => void;
}) {
  const [templateKind, setTemplateKind] = useState("cupon");
  const [name, setName] = useState("Campaña cupón comunidad");
  const [subject, setSubject] = useState(PRESETS[0].subject);
  const [couponCode, setCouponCode] = useState(PRESETS[0].coupon);
  const [bodyText, setBodyText] = useState(PRESETS[0].body);
  const [audience, setAudience] = useState<"all_users" | "buyers" | "non_buyers" | "custom">("all_users");
  const [customEmails, setCustomEmails] = useState("");
  const [sending, setSending] = useState(false);

  const { data: campData } = useQuery({
    queryKey: ["admin-email-campaigns"],
    queryFn: async () => (await api.get("/admin/integrations/email/campaigns")).data as { items: EmailCampaign[] },
    refetchInterval: (q) =>
      ((q.state.data as { items: EmailCampaign[] } | undefined)?.items ?? []).some((x) => x.status === "running") ? 3000 : 25000,
  });

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setTemplateKind(p.id);
    if (p.subject) setSubject(p.subject);
    setCouponCode(p.coupon);
    setBodyText(p.body);
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    const audCnt =
      audience === "custom"
        ? customEmails.split(/[\s,;]+/).filter((x) => x.includes("@")).length
        : (statusData?.audiences[audience] ?? 0);
    if (!window.confirm(`¿Enviar esta campaña a ${audCnt} destinatario(s) desde alpacachino.store@gmail.com?`)) return;

    setSending(true);
    try {
      const res = await api.post("/admin/integrations/email/campaigns", {
        name: name.trim() || "Campaña Alpacachino",
        template_kind: templateKind,
        subject: subject.trim(),
        body_text: bodyText.trim(),
        coupon_code: couponCode.trim() || null,
        audience,
        custom_emails: audience === "custom" ? customEmails.split(/[\s,;]+/).filter(Boolean) : [],
      });
      const d = res.data as { total_recipients: number };
      onRefresh();
      onNotify("ok", `Campaña iniciada para ${d.total_recipients} destinatario(s). Se envía en segundo plano con pausas seguras.`);
    } catch (err) {
      onNotify("error", mensajeError(err, "No se pudo iniciar la campaña."));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleLaunch} className="panel p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p)}
              className={`btn !py-1.5 !px-3 text-xs font-semibold ${templateKind === p.id ? "btn-primario" : "btn-secundario"}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="etiqueta-campo" htmlFor="cmp-name">Nombre interno</label>
            <input id="cmp-name" className="campo text-sm" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="cmp-aud">Audiencia</label>
            <select
              id="cmp-aud"
              className="campo text-sm"
              value={audience}
              onChange={(e) => setAudience(e.target.value as "all_users" | "buyers" | "non_buyers" | "custom")}
            >
              <option value="all_users">Todos los usuarios ({statusData?.audiences.all_users ?? 0})</option>
              <option value="buyers">Solo compradores ({statusData?.audiences.buyers ?? 0})</option>
              <option value="non_buyers">Registrados sin compras ({statusData?.audiences.non_buyers ?? 0})</option>
              <option value="custom">Lista personalizada</option>
            </select>
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="cmp-cup">Código cupón (opcional)</label>
            <input id="cmp-cup" className="campo text-sm font-mono uppercase" value={couponCode} onChange={(e) => setCouponCode(e.target.value)} placeholder="ALPACA10" />
          </div>
        </div>

        {audience === "custom" && (
          <div>
            <label className="etiqueta-campo" htmlFor="cmp-custom">Correos separados por coma o salto de línea</label>
            <textarea id="cmp-custom" rows={2} className="campo text-xs font-mono" value={customEmails} onChange={(e) => setCustomEmails(e.target.value)} placeholder="correo1@gmail.com, correo2@gmail.com" />
          </div>
        )}

        <div>
          <label className="etiqueta-campo" htmlFor="cmp-subj">Asunto del correo</label>
          <input id="cmp-subj" required className="campo text-sm" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>

        <div>
          <label className="etiqueta-campo" htmlFor="cmp-body">
            Mensaje <span className="text-tinta-suave font-normal">(variables: {"{{nombre}}"}, {"{{cupon}}"}, {"{{tienda_url}}"})</span>
          </label>
          <textarea id="cmp-body" rows={5} required className="campo text-sm" value={bodyText} onChange={(e) => setBodyText(e.target.value)} />
        </div>

        <div className="flex justify-end">
          <button type="submit" className="btn btn-primario !py-2 !px-5 text-xs font-semibold" disabled={sending}>
            {sending ? "Iniciando…" : "🚀 Enviar campaña masiva"}
          </button>
        </div>
      </form>

      {/* Historial de campañas */}
      <div className="panel overflow-x-auto">
        <div className="p-4 border-b border-humo">
          <h3 className="font-display font-bold text-tinta text-sm">Historial de campañas</h3>
        </div>
        <table className="min-w-full text-xs">
          <thead className="bg-papel text-tinta-suave">
            <tr>
              <th className="text-left px-4 py-2.5">Campaña</th>
              <th className="text-left px-4 py-2.5">Cupón</th>
              <th className="text-left px-4 py-2.5">Audiencia</th>
              <th className="text-right px-4 py-2.5">Enviados</th>
              <th className="text-left px-4 py-2.5">Estado</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-humo">
            {(campData?.items ?? []).length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-tinta-suave">Aún no has enviado campañas.</td></tr>
            ) : (
              (campData?.items ?? []).map((cp) => (
                <tr key={cp.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-semibold text-tinta">{cp.name}</p>
                    <p className="text-[11px] text-tinta-suave truncate max-w-xs">{cp.subject}</p>
                  </td>
                  <td className="px-4 py-2.5 font-mono">{cp.coupon_code || "—"}</td>
                  <td className="px-4 py-2.5">{cp.audience}</td>
                  <td className="px-4 py-2.5 text-right font-semibold">
                    {cp.sent_count} / {cp.total_recipients}
                    {cp.failed_count > 0 && <span className="text-alerta ml-1">({cp.failed_count} err)</span>}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${cp.status === "completed" ? "bg-exito-tenue text-exito" : cp.status === "error" ? "bg-alerta-tenue text-alerta" : "bg-morado-tenue text-morado-texto"}`}>
                      {cp.status}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Sección 3: Cuentas (Doble Gmail) y Filtros Anti-Promos ────────────────── */

function AccountSetupCard({
  account,
  title,
  subtitle,
  onNotify,
  onRefresh,
}: {
  account: EmailAccountInfo;
  title: string;
  subtitle: string;
  onNotify: (t: "ok" | "error", m: string) => void;
  onRefresh: () => void;
}) {
  const [email, setEmail] = useState(account.email_address);
  const [mode, setMode] = useState<"apps_script" | "imap_smtp">(account.mode);
  const [webhookUrl, setWebhookUrl] = useState(account.webhook_url);
  const [appPassword, setAppPassword] = useState("");
  const [onlySocial, setOnlySocial] = useState(account.only_social_filter);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSaveAndTest = async (doTest: boolean) => {
    if (doTest) setTesting(true); else setSaving(true);
    setTestMsg(null);
    try {
      await api.put(`/admin/integrations/email/account/${account.slot}`, {
        email_address: email.trim(),
        mode,
        webhook_url: webhookUrl.trim(),
        app_password: appPassword.trim() || undefined,
        only_social_filter: onlySocial,
      });
      if (doTest) {
        const res = await api.post(`/admin/integrations/email/account/${account.slot}/test`);
        const d = res.data as { ok: boolean; detail?: string; error?: string };
        setTestMsg({ ok: d.ok, text: d.ok ? (d.detail || "OK") : (d.error || "Error") });
        onNotify(d.ok ? "ok" : "error", d.ok ? (d.detail || "Cuenta verificada.") : (d.error || "Error"));
      } else {
        onNotify("ok", `Configuración de ${title} guardada.`);
      }
      onRefresh();
    } catch (err) {
      const m = mensajeError(err, "Error guardando cuenta.");
      setTestMsg({ ok: false, text: m });
      onNotify("error", m);
    } finally {
      setSaving(false);
      setTesting(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(account.apps_script_code);
      setCopied(true);
      onNotify("ok", "Código Apps Script Gmail copiado.");
      setTimeout(() => setCopied(false), 2500);
    } catch {
      onNotify("error", "No se pudo copiar automáticamente.");
    }
  };

  return (
    <div className="panel p-5 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-display font-bold text-tinta">{title}</h3>
          <p className="text-xs text-tinta-suave mt-0.5">{subtitle}</p>
        </div>
        <span className={`insignia ${account.is_configured && account.is_active ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
          {account.is_configured && account.is_active ? "Conectado" : "Sin conectar"}
        </span>
      </div>

      <div className="flex gap-2">
        <button type="button" onClick={() => setMode("apps_script")} className={`btn !py-1 !px-3 text-xs ${mode === "apps_script" ? "btn-primario" : "btn-secundario"}`}>
          Apps Script (Recomendado)
        </button>
        <button type="button" onClick={() => setMode("imap_smtp")} className={`btn !py-1 !px-3 text-xs ${mode === "imap_smtp" ? "btn-primario" : "btn-secundario"}`}>
          IMAP / SMTP App Password
        </button>
      </div>

      <div>
        <label className="etiqueta-campo">Correo Gmail</label>
        <input className="campo text-xs font-mono" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>

      {mode === "apps_script" ? (
        <div className="space-y-2 rounded-xl border border-humo bg-nube/40 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-tinta">Código Apps Script listo ({account.slot === "social" ? "solo FB/IG" : "principal"})</span>
            <button type="button" className="btn btn-secundario !py-1 !px-2.5 text-[11px]" onClick={() => void handleCopy()}>
              {copied ? "✅ Copiado" : "📋 Copiar"}
            </button>
          </div>
          <textarea readOnly rows={4} value={account.apps_script_code} className="campo font-mono text-[10px]" />
          <p className="text-[11px] text-tinta-suave">
            Pégalo en <a href="https://script.google.com/home/start" target="_blank" rel="noopener noreferrer" className="text-morado-texto hover:underline">script.google.com ↗</a>{" "}
            con <b>{email}</b> → Implementar → Aplicación web (<b>Yo</b> / <b>Cualquier persona</b>).
          </p>
          <input
            type="url"
            className="campo text-xs font-mono"
            placeholder="https://script.google.com/macros/s/.../exec"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
          />
        </div>
      ) : (
        <div>
          <label className="etiqueta-campo">Contraseña de aplicación Gmail (16 letras)</label>
          <input
            type="password"
            className="campo text-xs font-mono"
            value={appPassword}
            onChange={(e) => setAppPassword(e.target.value)}
            placeholder={account.app_password_masked ? `Actual: ${account.app_password_masked} (vacío = mantener)` : "xxxx xxxx xxxx xxxx"}
          />
        </div>
      )}

      <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
        <input type="checkbox" checked={onlySocial} onChange={(e) => setOnlySocial(e.target.checked)} />
        <span>Filtro estricto: leer <b>SOLO</b> notificaciones de Facebook / Instagram / Alpacachino</span>
      </label>

      {testMsg && (
        <div className={`rounded-xl px-3 py-2 text-xs ${testMsg.ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
          {testMsg.ok ? "✅ " : "❌ "}
          {testMsg.text}
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs" disabled={testing} onClick={() => void handleSaveAndTest(true)}>
          {testing ? "Probando…" : "🔌 Guardar y Probar"}
        </button>
        <button type="button" className="btn btn-primario !py-1.5 !px-3 text-xs" disabled={saving} onClick={() => void handleSaveAndTest(false)}>
          {saving ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </div>
  );
}

function CuentasYFiltrosSection({
  statusData,
  onNotify,
  onRefresh,
}: {
  statusData?: EmailStatusResponse;
  onNotify: (t: "ok" | "error", m: string) => void;
  onRefresh: () => void;
}) {
  const [blocked, setBlocked] = useState(statusData?.rules.blocked_keywords ?? "");
  const [allowed, setAllowed] = useState(statusData?.rules.allowed_senders ?? "");
  const [storeKws, setStoreKws] = useState(statusData?.rules.store_keywords ?? "");
  const [savingRules, setSavingRules] = useState(false);

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const res = await api.put("/admin/integrations/email/filters", {
        blocked_keywords: blocked,
        allowed_senders: allowed,
        store_keywords: storeKws,
      });
      const d = res.data as { reclassified: number };
      onRefresh();
      onNotify("ok", `Filtros guardados. ${d.reclassified} correos reclasificados al instante.`);
    } catch (err) {
      onNotify("error", mensajeError(err, "Error guardando filtros."));
    } finally {
      setSavingRules(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-humo bg-nube/50 p-4 text-xs text-tinta-suave leading-relaxed">
        <b className="text-tinta">💡 Consejo para tus dos correos:</b> tienes <b className="text-tinta">alpacachino.store@gmail.com</b> para la web y Blue Express,
        y <b className="text-tinta">lucasvic99@gmail.com</b> para Facebook/Instagram. Aquí puedes conectar <b>ambas cuentas</b> dejando la personal con el{" "}
        <b>filtro estricto solo FB/IG</b> (no lee correos personales ni promos), <i>o bien</i> en Gmail de <code>lucasvic99</code> crear un filtro automático que reenvíe solo{" "}
        <code>from:(facebookmail.com OR mail.instagram.com)</code> a <code>alpacachino.store@gmail.com</code> y conectar solo 1 cuenta.
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {statusData?.accounts.primary && (
          <AccountSetupCard
            account={statusData.accounts.primary}
            title="Cuenta Principal · Tienda y Blue Express"
            subtitle="Recibe compras, envíos y clientes. Envía todos tus correos personales y campañas."
            onNotify={onNotify}
            onRefresh={onRefresh}
          />
        )}
        {statusData?.accounts.social && (
          <AccountSetupCard
            account={statusData.accounts.social}
            title="Cuenta Social · Solo FB / IG (Opcional)"
            subtitle="Para lucasvic99@gmail.com. Trae únicamente notificaciones de Facebook, Instagram y Marketplace."
            onNotify={onNotify}
            onRefresh={onRefresh}
          />
        )}
      </div>

      <form onSubmit={handleSaveRules} className="panel p-5 space-y-4">
        <h3 className="font-display font-bold text-tinta">🛡️ Filtros inteligentes anti-promociones</h3>
        <div>
          <label className="etiqueta-campo" htmlFor="fl-blk">Palabras o dominios bloqueados (separados por coma)</label>
          <textarea id="fl-blk" rows={3} className="campo text-xs font-mono" value={blocked} onChange={(e) => setBlocked(e.target.value)} />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="etiqueta-campo" htmlFor="fl-all">Remitentes siempre permitidos</label>
            <textarea id="fl-all" rows={2} className="campo text-xs font-mono" value={allowed} onChange={(e) => setAllowed(e.target.value)} />
          </div>
          <div>
            <label className="etiqueta-campo" htmlFor="fl-kw">Palabras clave de la tienda</label>
            <textarea id="fl-kw" rows={2} className="campo text-xs font-mono" value={storeKws} onChange={(e) => setStoreKws(e.target.value)} />
          </div>
        </div>
        <div className="flex justify-end">
          <button type="submit" className="btn btn-primario !py-1.5 !px-4 text-xs font-semibold" disabled={savingRules}>
            {savingRules ? "Reclasificando…" : "Guardar filtros y reclasificar"}
          </button>
        </div>
      </form>
    </div>
  );
}
