import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError, type Pagina, type ProductoAdmin } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface WhatsAppStatus {
  status: "disconnected" | "pairing" | "qr" | "connecting" | "connected" | string;
  bridge_online: boolean;
  phone_number: string | null;
  connected_name: string | null;
  pairing_code: string | null;
  pairing_expires_at: string | null;
  qr_data_url: string | null;
  last_error: string | null;
  bridge_heartbeat_at: string | null;
  connected_at: string | null;
  counts: {
    total_chats: number;
    total_groups: number;
    unread_total: number;
  };
}

interface WaChat {
  jid: string;
  is_group: boolean;
  name: string;
  phone: string | null;
  last_message: string | null;
  last_message_at: string | null;
  unread_count: number;
}

interface WaMessage {
  id: number;
  chat_jid: string;
  direction: "inbound" | "outbound";
  sender_name: string;
  body: string;
  media_url: string | null;
  delivery_status: string;
  error_note: string | null;
  created_at: string | null;
}

interface WaParticipant {
  jid: string;
  phone: string | null;
  name: string;
  admin: string | null;
}

interface WaGroup {
  jid: string;
  subject: string;
  description: string | null;
  owner_jid: string | null;
  participants_count: number;
  is_admin: boolean;
  announce_only: boolean;
  restrict_edit: boolean;
  invite_code: string | null;
  participants: WaParticipant[];
  updated_at: string | null;
}

interface WaCommand {
  id: number;
  command_type: string;
  status: "pending" | "processing" | "done" | "failed" | string;
  result_text: string | null;
  created_at: string | null;
  processed_at: string | null;
}

type WaSubTab = "chats" | "grupos" | "difusion";

function fmtTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("es-CL", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function waIcon(className = "h-6 w-6") {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.87 9.87 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.14h-.01a8.2 8.2 0 0 1-4.18-1.14l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24 2.2 0 4.27.86 5.83 2.42a8.18 8.18 0 0 1 2.41 5.82c0 4.54-3.7 8.23-8.24 8.23zm4.52-6.17c-.25-.12-1.47-.72-1.7-.8-.23-.08-.39-.12-.56.12-.17.25-.64.81-.79.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.24-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.15.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.35-.77-1.85-.2-.49-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.23.25-.87.85-.87 2.07s.89 2.4 1.01 2.57c.12.17 1.75 2.67 4.24 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.68-1.18.21-.58.21-1.08.15-1.18-.06-.1-.23-.17-.48-.29z" />
    </svg>
  );
}

/* ── Tarjeta para IntegracionesTab ─────────────────────────── */

export function WhatsAppIntegrationCard({
  onOpenWhatsAppTab,
}: {
  onOpenWhatsAppTab?: () => void;
}) {
  const { data } = useQuery({
    queryKey: ["admin-whatsapp-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/whatsapp/status")).data as WhatsAppStatus,
    refetchInterval: 10000,
  });

  const connected = data?.status === "connected";
  const pairing = data?.status === "pairing" || data?.status === "qr";
  const online = Boolean(data?.bridge_online);

  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#25D366]/15 text-[#128C7E]">
              {waIcon("h-6 w-6")}
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">WhatsApp</h3>
              <p className="text-xs text-tinta-suave">
                {online ? "🟢 Puente PC online" : "⚪ Puente PC apagado"}
              </p>
            </div>
          </div>

          <span
            className={`insignia ${
              connected
                ? "bg-exito-tenue text-exito"
                : pairing
                  ? "bg-amber-500/15 text-amber-700"
                  : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                connected ? "bg-exito" : pairing ? "bg-amber-600" : "bg-tinta-suave/60"
              }`}
            />
            {connected ? "Conectado" : pairing ? "Vinculando…" : "Desconectado"}
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Inicia sesión con tu número de teléfono (código de 8 dígitos) para controlar chats, grupos, permisos y difusiones desde la web o el celular.
        </p>

        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{data?.counts.total_chats ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Chats</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-tinta text-base">{data?.counts.total_groups ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Grupos</p>
          </div>
          <div className="rounded-lg border border-humo/60 bg-nube/50 p-2">
            <p className="font-bold text-[#128C7E] text-base">{data?.counts.unread_total ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Sin leer</p>
          </div>
        </div>

        {connected && data?.phone_number && (
          <p className="mt-3 text-xs text-tinta-suave">
            Cuenta vinculada: <b className="text-tinta">{data.connected_name || "WhatsApp"}</b> (+{data.phone_number})
          </p>
        )}
      </div>

      <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
        <button
          type="button"
          onClick={onOpenWhatsAppTab}
          className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
        >
          {connected ? "Abrir panel WhatsApp" : "Conectar con número"}
        </button>
      </div>
    </div>
  );
}

/* ── Selector rápido de producto de la tienda ──────────────── */

function ProductQuickPicker({
  onSelect,
  onClose,
}: {
  onSelect: (text: string, imageUrl: string | null, sku: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["wa-product-picker", q],
    queryFn: async () =>
      (
        await api.get("/products/admin", {
          params: { page: 1, size: 12, include_inactive: false, ...(q.trim() ? { q: q.trim() } : {}) },
        })
      ).data as Pagina<ProductoAdmin>,
  });

  return (
    <div className="rounded-xl border border-[#25D366]/40 bg-superficie p-3 space-y-2.5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-tinta">Adjuntar producto de AlpacachinoStore</p>
        <button type="button" onClick={onClose} className="text-xs font-bold text-tinta-suave px-1">
          ✕
        </button>
      </div>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar por título, SKU o editorial…"
        className="campo !py-1.5 !text-xs"
      />
      {isLoading && <p className="text-xs text-tinta-suave">Buscando…</p>}
      <div className="max-h-48 overflow-y-auto divide-y divide-humo/60">
        {(data?.items ?? []).map((p) => {
          const msg =
            `📚 *${p.title}*\n` +
            `💰 Precio: *${clp(Math.round(Number(p.price)))}*` +
            (p.publisher ? `\n🏢 Editorial: ${p.publisher}` : "") +
            `\n🔗 Ver ficha: https://alpacachino-store.vercel.app/producto/${p.sku}`;
          return (
            <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {p.cover_url && (
                  <img
                    src={p.cover_url}
                    alt=""
                    className="h-10 w-7 rounded object-cover shrink-0 border border-humo"
                  />
                )}
                <div className="min-w-0">
                  <p className="font-semibold truncate text-tinta">{p.title}</p>
                  <p className="text-[11px] text-tinta-suave">
                    {p.sku} · {clp(Math.round(Number(p.price)))}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2 text-[11px] shrink-0"
                onClick={() => onSelect(msg, p.cover_url ?? null, p.sku)}
              >
                Usar
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Pestaña principal WhatsApp ────────────────────────────── */

export default function WhatsAppTab({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<WaSubTab>("chats");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [phoneInput, setPhoneInput] = useState("+56 9 ");
  const [showCommands, setShowCommands] = useState(false);

  // Estado Chats
  const [chatKind, setChatKind] = useState<"all" | "individual" | "group">("all");
  const [chatSearch, setChatSearch] = useState("");
  const [selectedJid, setSelectedJid] = useState<string | null>(null);
  const [draftMsg, setDraftMsg] = useState("");
  const [draftImageUrl, setDraftImageUrl] = useState<string | null>(null);
  const [draftSku, setDraftSku] = useState<string | null>(null);
  const [showChatPicker, setShowChatPicker] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatPhone, setNewChatPhone] = useState("+56 9 ");
  const [newChatText, setNewChatText] = useState("");

  // Estado Grupos
  const [groupSearch, setGroupSearch] = useState("");
  const [selectedGroupJid, setSelectedGroupJid] = useState<string | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupSubject, setNewGroupSubject] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [newGroupPhones, setNewGroupPhones] = useState("");
  const [editSubject, setEditSubject] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [groupQuickMsg, setGroupQuickMsg] = useState("");
  const [addPartPhones, setAddPartPhones] = useState("");
  const [partSearch, setPartSearch] = useState("");

  // Estado Difusión
  const [selectedBroadcastJids, setSelectedBroadcastJids] = useState<string[]>([]);
  const [broadcastSearch, setBroadcastSearch] = useState("");
  const [broadcastText, setBroadcastText] = useState("");
  const [broadcastImageUrl, setBroadcastImageUrl] = useState<string | null>(null);
  const [broadcastDelay, setBroadcastDelay] = useState(5);
  const [showBroadcastPicker, setShowBroadcastPicker] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-whatsapp-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/whatsapp/status")).data as WhatsAppStatus,
    refetchInterval: 4000,
  });

  const { data: chatsData } = useQuery({
    queryKey: ["admin-whatsapp-chats", chatKind, chatSearch],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/whatsapp/chats", {
          params: { kind: chatKind, ...(chatSearch.trim() ? { q: chatSearch.trim() } : {}) },
        })
      ).data as { items: WaChat[] },
    refetchInterval: 5000,
  });

  const { data: msgsData } = useQuery({
    queryKey: ["admin-whatsapp-messages", selectedJid],
    queryFn: async () =>
      (
        await api.get(
          `/admin/integrations/whatsapp/chats/${encodeURIComponent(selectedJid!)}/messages`,
        )
      ).data as { jid: string; items: WaMessage[] },
    enabled: Boolean(selectedJid),
    refetchInterval: 4000,
  });

  const { data: groupsData } = useQuery({
    queryKey: ["admin-whatsapp-groups", groupSearch],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/whatsapp/groups", {
          params: groupSearch.trim() ? { q: groupSearch.trim() } : {},
        })
      ).data as { items: WaGroup[] },
    refetchInterval: 10000,
  });

  const { data: cmdsData } = useQuery({
    queryKey: ["admin-whatsapp-commands"],
    queryFn: async () =>
      (await api.get("/admin/integrations/whatsapp/commands/recent")).data as { items: WaCommand[] },
    refetchInterval: showCommands ? 4000 : false,
    enabled: showCommands,
  });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["admin-whatsapp-status"] });
    qc.invalidateQueries({ queryKey: ["admin-whatsapp-chats"] });
    qc.invalidateQueries({ queryKey: ["admin-whatsapp-groups"] });
    qc.invalidateQueries({ queryKey: ["admin-whatsapp-commands"] });
    if (selectedJid) {
      qc.invalidateQueries({ queryKey: ["admin-whatsapp-messages", selectedJid] });
    }
  };

  /* ── Mutaciones de conexión ────────────────────────────── */

  const pairPhoneMut = useMutation({
    mutationFn: async (phone: string) =>
      (await api.post("/admin/integrations/whatsapp/pair-phone", { phone })).data as {
        phone_number: string;
        bridge_online: boolean;
      },
    onSuccess: (res) => {
      refreshAll();
      setAviso({
        tono: res.bridge_online ? "ok" : "atencion",
        texto: res.bridge_online
          ? `Solicitando código de 8 dígitos para +${res.phone_number}. Aparecerá aquí en unos segundos.`
          : "Solicitud en cola. Enciende Automatizacion\\Iniciar_Puente_WhatsApp.bat en tu PC para recibir el código.",
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo solicitar el código.") }),
  });

  const pairQrMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/whatsapp/pair-qr")).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Generando código QR en el puente del PC…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo solicitar el QR.") }),
  });

  const logoutMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/whatsapp/logout")).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Cerrando sesión de WhatsApp…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo cerrar la sesión.") }),
  });

  const syncGroupsMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/whatsapp/sync-groups")).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Sincronización de grupos enviada al puente del PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo sincronizar grupos.") }),
  });

  /* ── Mutaciones de mensajes y grupos ───────────────────── */

  const sendMsgMut = useMutation({
    mutationFn: async (body: {
      jid_or_phone: string;
      text: string;
      image_url?: string | null;
      product_sku?: string | null;
    }) =>
      (await api.post("/admin/integrations/whatsapp/chats/send", body)).data as {
        jid: string;
        bridge_online: boolean;
      },
    onSuccess: (res) => {
      setDraftMsg("");
      setDraftImageUrl(null);
      setDraftSku(null);
      setSelectedJid(res.jid);
      setShowNewChat(false);
      setNewChatText("");
      setGroupQuickMsg("");
      refreshAll();
      if (!res.bridge_online) {
        setAviso({ tono: "atencion", texto: "Mensaje en cola: se enviará apenas prenda el puente de WhatsApp en tu PC." });
      }
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo enviar el mensaje.") }),
  });

  const createGroupMut = useMutation({
    mutationFn: async () => {
      const phones = newGroupPhones
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return (
        await api.post("/admin/integrations/whatsapp/groups/create", {
          subject: newGroupSubject.trim(),
          description: newGroupDesc.trim() || null,
          phones,
        })
      ).data;
    },
    onSuccess: () => {
      setShowCreateGroup(false);
      setNewGroupSubject("");
      setNewGroupDesc("");
      setNewGroupPhones("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Creación de grupo enviada al puente del PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo crear el grupo.") }),
  });

  const updateGroupMut = useMutation({
    mutationFn: async (vars: {
      jid: string;
      subject?: string;
      description?: string;
      announce_only?: boolean;
      restrict_edit?: boolean;
    }) => {
      const { jid, ...rest } = vars;
      return (
        await api.patch(`/admin/integrations/whatsapp/groups/${encodeURIComponent(jid)}`, rest)
      ).data;
    },
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Cambios del grupo enviados al puente del PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo actualizar el grupo.") }),
  });

  const participantsMut = useMutation({
    mutationFn: async (vars: {
      jid: string;
      action: "add" | "remove" | "promote" | "demote";
      phones: string[];
    }) =>
      (
        await api.post(
          `/admin/integrations/whatsapp/groups/${encodeURIComponent(vars.jid)}/participants`,
          { action: vars.action, phones: vars.phones },
        )
      ).data,
    onSuccess: () => {
      setAddPartPhones("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Acción sobre participantes enviada al puente del PC." });
    },
    onError: (e) =>
      setAviso({ tono: "error", texto: mensajeError(e, "No se pudo actualizar los participantes.") }),
  });

  const inviteMut = useMutation({
    mutationFn: async (vars: { jid: string; revoke: boolean }) =>
      (
        await api.post(
          `/admin/integrations/whatsapp/groups/${encodeURIComponent(vars.jid)}/invite`,
          { revoke: vars.revoke },
        )
      ).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Solicitando enlace de invitación actualizado…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo obtener el enlace.") }),
  });

  const leaveMut = useMutation({
    mutationFn: async (jid: string) =>
      (await api.post(`/admin/integrations/whatsapp/groups/${encodeURIComponent(jid)}/leave`)).data,
    onSuccess: () => {
      setSelectedGroupJid(null);
      refreshAll();
      setAviso({ tono: "ok", texto: "Salida del grupo encolada." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo salir del grupo.") }),
  });

  const broadcastMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/whatsapp/groups/broadcast", {
          group_jids: selectedBroadcastJids,
          text: broadcastText.trim(),
          image_url: broadcastImageUrl || null,
          delay_sec: broadcastDelay,
        })
      ).data as { groups_count: number; bridge_online: boolean },
    onSuccess: (res) => {
      setBroadcastText("");
      setBroadcastImageUrl(null);
      refreshAll();
      setAviso({
        tono: res.bridge_online ? "ok" : "atencion",
        texto: `Difusión encolada para ${res.groups_count} grupo(s) con pausa de ${broadcastDelay}s entre envíos.`,
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo iniciar la difusión.") }),
  });

  const isConnected = status?.status === "connected";
  const bridgeOnline = Boolean(status?.bridge_online);
  const chats = chatsData?.items ?? [];
  const groups = groupsData?.items ?? [];
  const activeChat = chats.find((c) => c.jid === selectedJid) ?? null;
  const activeGroup = groups.find((g) => g.jid === selectedGroupJid) ?? null;

  const selectGroup = (g: WaGroup) => {
    setSelectedGroupJid(g.jid);
    setEditSubject(g.subject);
    setEditDesc(g.description ?? "");
  };

  const broadcastFiltered = groups.filter((g) =>
    !broadcastSearch.trim()
      ? true
      : g.subject.toLowerCase().includes(broadcastSearch.trim().toLowerCase()),
  );

  const copiarTexto = (txt: string, label: string) => {
    navigator.clipboard?.writeText(txt).then(() => {
      setAviso({ tono: "ok", texto: `${label} copiado al portapapeles.` });
    });
  };

  return (
    <div className="space-y-4">
      {aviso && (
        <div className="relative">
          <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="absolute right-2 top-2 px-1.5 py-0.5 text-xs font-bold opacity-70"
          >
            ✕
          </button>
        </div>
      )}

      {/* Panel de conexión / Vinculación por número */}
      <section className="panel p-4 sm:p-5 space-y-4 border-l-4 border-[#25D366]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#25D366]/15 text-[#128C7E] shrink-0">
              {waIcon("h-6 w-6")}
            </div>
            <div>
              <h2 className={`font-display font-extrabold text-tinta ${compact ? "text-base" : "text-xl"}`}>
                WhatsApp · Control de Chats y Grupos
              </h2>
              <p className="text-xs text-tinta-suave flex flex-wrap items-center gap-2">
                <span>
                  {bridgeOnline ? "🟢 Puente PC Online" : "⚪ Puente PC Offline"}
                </span>
                <span>·</span>
                <span>
                  {isConnected
                    ? `✅ Conectado como ${status?.connected_name || "WhatsApp"} (+${status?.phone_number || ""})`
                    : status?.status === "pairing"
                      ? "⏳ Esperando vinculación con código"
                      : status?.status === "qr"
                        ? "⏳ Esperando escaneo de QR"
                        : "Sin sesión iniciada"}
                </span>
              </p>
            </div>
          </div>

          {isConnected && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                disabled={syncGroupsMut.isPending}
                onClick={() => syncGroupsMut.mutate()}
              >
                🔄 Sincronizar grupos
              </button>
              <button
                type="button"
                className="btn btn-peligro !py-1.5 !px-3 text-xs font-semibold"
                disabled={logoutMut.isPending}
                onClick={() => {
                  if (window.confirm("¿Cerrar la sesión de WhatsApp vinculada?")) {
                    logoutMut.mutate();
                  }
                }}
              >
                Cerrar sesión
              </button>
            </div>
          )}
        </div>

        {!bridgeOnline && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-900">
            <b>Puente local apagado.</b> En tu PC ejecuta{" "}
            <code className="font-mono font-semibold">Automatizacion\Iniciar_Puente_WhatsApp.bat</code>{" "}
            para activar la conexión de WhatsApp en tiempo real (0 créditos de IA).
          </div>
        )}

        {status?.last_error && (
          <Aviso tono="error">{status.last_error}</Aviso>
        )}

        {/* Formulario de inicio de sesión por número */}
        {!isConnected && (
          <div className="grid gap-4 md:grid-cols-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                pairPhoneMut.mutate(phoneInput);
              }}
              className="rounded-xl border border-humo bg-nube/40 p-4 space-y-3"
            >
              <p className="text-sm font-bold text-tinta">
                1. Vincular con tu número de teléfono
              </p>
              <p className="text-xs text-tinta-suave">
                Ingresa el número con código de país (ej. Chile: <b>+56 9 1234 5678</b>). Te daremos un código de 8 dígitos para ingresarlo en tu celular.
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  type="tel"
                  className="campo flex-1 min-w-[180px] !py-2.5 font-mono text-sm"
                  placeholder="+56 9 1234 5678"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  required
                />
                <button
                  type="submit"
                  disabled={pairPhoneMut.isPending}
                  className="btn btn-primario !py-2.5 !px-4 text-xs font-bold"
                >
                  {pairPhoneMut.isPending ? "Solicitando…" : "📱 Obtener código"}
                </button>
              </div>
              <button
                type="button"
                className="text-xs font-semibold text-morado-texto underline"
                disabled={pairQrMut.isPending}
                onClick={() => pairQrMut.mutate()}
              >
                Prefiero vincular escaneando código QR
              </button>
            </form>

            {/* Muestra código de 8 dígitos o QR */}
            <div className="rounded-xl border border-[#25D366]/40 bg-[#25D366]/5 p-4 flex flex-col justify-center">
              {status?.pairing_code ? (
                <div className="space-y-3 text-center">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#128C7E]">
                    Ingresa este código en tu WhatsApp
                  </p>
                  <div className="font-mono text-3xl sm:text-4xl font-extrabold tracking-widest text-tinta bg-superficie rounded-xl border border-[#25D366]/40 py-3">
                    {status.pairing_code}
                  </div>
                  <button
                    type="button"
                    className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                    onClick={() => copiarTexto(status.pairing_code!, "Código")}
                  >
                    📋 Copiar código
                  </button>
                  <ol className="text-left text-[11px] text-tinta-suave list-decimal list-inside space-y-0.5">
                    <li>Abre <b>WhatsApp</b> en tu celular.</li>
                    <li>Toca <b>⋮ → Dispositivos vinculados → Vincular un dispositivo</b>.</li>
                    <li>Toca <b>“Vincular con el número de teléfono”</b> abajo.</li>
                    <li>Escribe <b>{status.pairing_code}</b> y espera la conexión.</li>
                  </ol>
                </div>
              ) : status?.qr_data_url ? (
                <div className="flex flex-col items-center gap-2 text-center">
                  <p className="text-xs font-bold text-[#128C7E]">Escanea este QR con WhatsApp</p>
                  <img
                    src={status.qr_data_url}
                    alt="Código QR de WhatsApp"
                    className="h-44 w-44 rounded-lg border border-humo bg-white p-1"
                  />
                </div>
              ) : (
                <div className="text-center text-xs text-tinta-suave space-y-1">
                  <p className="font-semibold text-tinta">Aquí aparecerá tu código de 8 dígitos</p>
                  <p>
                    Una vez vinculado, la sesión queda guardada en tu PC y no volverás a pedir código.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Contadores rápidos */}
        {isConnected && (
          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="rounded-xl bg-nube/60 border border-humo/60 py-2">
              <p className="font-display text-xl font-extrabold text-tinta">{status?.counts.total_chats ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Chats activos</p>
            </div>
            <div className="rounded-xl bg-nube/60 border border-humo/60 py-2">
              <p className="font-display text-xl font-extrabold text-tinta">{status?.counts.total_groups ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Grupos</p>
            </div>
            <div className="rounded-xl bg-[#25D366]/10 border border-[#25D366]/30 py-2">
              <p className="font-display text-xl font-extrabold text-[#128C7E]">{status?.counts.unread_total ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Sin leer</p>
            </div>
          </div>
        )}
      </section>

      {/* Sub-pestañas */}
      <div className="flex flex-wrap gap-2 border-b border-humo pb-2">
        {(
          [
            { id: "chats" as WaSubTab, label: "💬 Chats" },
            { id: "grupos" as WaSubTab, label: `👥 Grupos (${groups.length})` },
            { id: "difusion" as WaSubTab, label: "📢 Difusión a Grupos" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              subTab === t.id
                ? "bg-[#128C7E] text-white"
                : "bg-superficie border border-humo text-tinta hover:bg-nube"
            }`}
          >
            {t.label}
          </button>
        ))}

        <button
          type="button"
          onClick={() => setShowCommands((v) => !v)}
          className="ml-auto rounded-xl px-3 py-2 text-xs font-semibold text-tinta-suave hover:text-tinta"
        >
          {showCommands ? "Ocultar historial" : "🕒 Actividad"}
        </button>
      </div>

      {/* ── Sub-pestaña CHATS ─────────────────────────────────── */}
      {subTab === "chats" && (
        <div className={`grid gap-4 ${compact ? "grid-cols-1" : "lg:grid-cols-12"}`}>
          {/* Lista de chats */}
          <div className={`panel p-3 space-y-2.5 ${compact ? "" : "lg:col-span-4"}`}>
            <div className="flex gap-2">
              <input
                type="search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Buscar chat o grupo…"
                className="campo !py-2 !text-xs flex-1"
              />
              <button
                type="button"
                onClick={() => setShowNewChat((v) => !v)}
                className="btn btn-primario !py-2 !px-3 text-xs font-bold shrink-0"
                title="Iniciar chat con un número"
              >
                ➕
              </button>
            </div>

            {showNewChat && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMsgMut.mutate({ jid_or_phone: newChatPhone, text: newChatText });
                }}
                className="rounded-xl border border-[#25D366]/40 bg-[#25D366]/5 p-2.5 space-y-2"
              >
                <p className="text-[11px] font-bold text-[#128C7E]">Nuevo chat por número</p>
                <input
                  type="tel"
                  className="campo !py-1.5 !text-xs font-mono"
                  placeholder="+56 9 1234 5678"
                  value={newChatPhone}
                  onChange={(e) => setNewChatPhone(e.target.value)}
                  required
                />
                <textarea
                  rows={2}
                  className="campo !py-1.5 !text-xs"
                  placeholder="Escribe el primer mensaje…"
                  value={newChatText}
                  onChange={(e) => setNewChatText(e.target.value)}
                  required
                />
                <button type="submit" disabled={sendMsgMut.isPending} className="btn btn-primario !py-1.5 text-xs w-full justify-center">
                  Enviar mensaje
                </button>
              </form>
            )}

            <div className="flex gap-1.5">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "individual", label: "Personales" },
                  { id: "group", label: "Grupos" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setChatKind(f.id)}
                  className={`flex-1 rounded-lg py-1.5 text-[11px] font-bold ${
                    chatKind === f.id
                      ? "bg-morado text-white"
                      : "bg-nube text-tinta-suave"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="max-h-[420px] overflow-y-auto divide-y divide-humo/60">
              {chats.length === 0 ? (
                <p className="py-8 text-center text-xs text-tinta-suave">
                  No hay chats registrados aún. Al vincular WhatsApp llegarán aquí en tiempo real.
                </p>
              ) : (
                chats.map((ch) => {
                  const sel = ch.jid === selectedJid;
                  return (
                    <button
                      key={ch.jid}
                      type="button"
                      onClick={() => setSelectedJid(ch.jid)}
                      className={`w-full text-left p-2.5 rounded-lg transition-colors flex items-start justify-between gap-2 ${
                        sel ? "bg-[#25D366]/15" : "hover:bg-nube"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-tinta truncate">
                          {ch.is_group ? "👥 " : "👤 "}
                          {ch.name}
                        </p>
                        <p className="text-[11px] text-tinta-suave truncate mt-0.5">
                          {ch.last_message || "Sin mensajes aún"}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="text-[10px] text-tinta-suave">{fmtTime(ch.last_message_at)}</span>
                        {ch.unread_count > 0 && (
                          <span className="rounded-full bg-[#25D366] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
                            {ch.unread_count}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Conversación activa */}
          <div className={`panel p-4 flex flex-col min-h-[420px] ${compact ? "" : "lg:col-span-8"}`}>
            {!selectedJid ? (
              <div className="flex-1 flex items-center justify-center text-center text-sm text-tinta-suave">
                Selecciona un chat o grupo a la izquierda (o pulsa <b>➕</b> para escribir a un número nuevo).
              </div>
            ) : (
              <>
                <div className="pb-3 border-b border-humo flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-tinta truncate">
                      {activeChat?.is_group ? "👥 " : "👤 "}
                      {activeChat?.name || selectedJid.split("@")[0]}
                    </h3>
                    <p className="text-[11px] text-tinta-suave font-mono truncate">{selectedJid}</p>
                  </div>
                  {activeChat?.is_group && (
                    <button
                      type="button"
                      className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                      onClick={() => {
                        const grp = groups.find((g) => g.jid === selectedJid);
                        if (grp) selectGroup(grp);
                        setSubTab("grupos");
                      }}
                    >
                      ⚙️ Controlar grupo
                    </button>
                  )}
                </div>

                <div className="flex-1 max-h-[340px] overflow-y-auto py-3 space-y-2">
                  {(msgsData?.items ?? []).map((m) => {
                    const out = m.direction === "outbound";
                    return (
                      <div key={m.id} className={`flex ${out ? "justify-end" : "justify-start"}`}>
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs space-y-1 ${
                            out
                              ? "bg-[#25D366]/20 text-tinta rounded-tr-sm"
                              : "bg-nube text-tinta rounded-tl-sm"
                          }`}
                        >
                          {!out && activeChat?.is_group && (
                            <p className="text-[10px] font-bold text-[#128C7E]">{m.sender_name}</p>
                          )}
                          {m.media_url && (
                            <img src={m.media_url} alt="" className="max-h-40 rounded-lg object-cover" />
                          )}
                          <p className="whitespace-pre-wrap break-words">{m.body}</p>
                          <p className="text-[10px] text-tinta-suave text-right">
                            {fmtTime(m.created_at)}
                            {out && (
                              <span className="ml-1">
                                {m.delivery_status === "sent"
                                  ? "✓"
                                  : m.delivery_status === "queued"
                                    ? "⏳"
                                    : "⚠️"}
                              </span>
                            )}
                          </p>
                          {m.error_note && (
                            <p className="text-[10px] text-alerta">{m.error_note}</p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-3 border-t border-humo space-y-2">
                  {showChatPicker && (
                    <ProductQuickPicker
                      onClose={() => setShowChatPicker(false)}
                      onSelect={(txt, img, sku) => {
                        setDraftMsg(txt);
                        setDraftImageUrl(img);
                        setDraftSku(sku);
                        setShowChatPicker(false);
                      }}
                    />
                  )}
                  {draftImageUrl && (
                    <div className="flex items-center gap-2 text-xs bg-nube rounded-lg p-1.5">
                      <img src={draftImageUrl} alt="" className="h-9 w-7 rounded object-cover" />
                      <span className="flex-1 truncate text-tinta-suave">
                        Portada adjunta {draftSku ? `(${draftSku})` : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftImageUrl(null);
                          setDraftSku(null);
                        }}
                        className="text-alerta font-bold px-1.5"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!draftMsg.trim()) return;
                      sendMsgMut.mutate({
                        jid_or_phone: selectedJid,
                        text: draftMsg,
                        image_url: draftImageUrl,
                        product_sku: draftSku,
                      });
                    }}
                    className="flex gap-2 items-end"
                  >
                    <button
                      type="button"
                      onClick={() => setShowChatPicker((v) => !v)}
                      className="btn btn-secundario !py-2.5 !px-3 text-xs shrink-0"
                      title="Adjuntar producto de la tienda"
                    >
                      🛍️
                    </button>
                    <textarea
                      rows={2}
                      className="campo !py-2 !text-xs flex-1 resize-none"
                      placeholder="Escribe tu respuesta…"
                      value={draftMsg}
                      onChange={(e) => setDraftMsg(e.target.value)}
                    />
                    <button
                      type="submit"
                      disabled={sendMsgMut.isPending || !draftMsg.trim()}
                      className="btn btn-primario !py-2.5 !px-4 text-xs font-bold shrink-0"
                    >
                      Enviar
                    </button>
                  </form>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Sub-pestaña GRUPOS ────────────────────────────────── */}
      {subTab === "grupos" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              className="campo !py-2 !text-xs flex-1 min-w-[180px]"
              placeholder="Buscar grupo…"
              value={groupSearch}
              onChange={(e) => setGroupSearch(e.target.value)}
            />
            <button
              type="button"
              onClick={() => syncGroupsMut.mutate()}
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
            >
              🔄 Sincronizar
            </button>
            <button
              type="button"
              onClick={() => setShowCreateGroup((v) => !v)}
              className="btn btn-primario !py-2 !px-3 text-xs font-bold"
            >
              ➕ Crear grupo
            </button>
          </div>

          {showCreateGroup && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createGroupMut.mutate();
              }}
              className="panel p-4 space-y-3 border border-[#25D366]/40"
            >
              <h3 className="font-bold text-sm text-tinta">Crear nuevo grupo de WhatsApp</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  className="campo !py-2 !text-xs"
                  placeholder="Nombre del grupo (ej. Novedades AlpacachinoStore)"
                  value={newGroupSubject}
                  onChange={(e) => setNewGroupSubject(e.target.value)}
                  required
                />
                <input
                  className="campo !py-2 !text-xs font-mono"
                  placeholder="Números iniciales separados por coma (+569..., +569...)"
                  value={newGroupPhones}
                  onChange={(e) => setNewGroupPhones(e.target.value)}
                />
              </div>
              <textarea
                rows={2}
                className="campo !py-2 !text-xs"
                placeholder="Descripción opcional…"
                value={newGroupDesc}
                onChange={(e) => setNewGroupDesc(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-secundario !py-1.5 text-xs" onClick={() => setShowCreateGroup(false)}>
                  Cancelar
                </button>
                <button type="submit" disabled={createGroupMut.isPending} className="btn btn-primario !py-1.5 text-xs font-bold">
                  Crear grupo
                </button>
              </div>
            </form>
          )}

          <div className={`grid gap-4 ${compact ? "grid-cols-1" : "lg:grid-cols-12"}`}>
            <div className={`panel p-3 space-y-2 max-h-[520px] overflow-y-auto ${compact ? "" : "lg:col-span-5"}`}>
              {groups.length === 0 ? (
                <p className="py-8 text-center text-xs text-tinta-suave">
                  No hay grupos sincronizados todavía. Vincula tu WhatsApp y pulsa <b>Sincronizar</b>.
                </p>
              ) : (
                groups.map((g) => {
                  const sel = g.jid === selectedGroupJid;
                  return (
                    <button
                      key={g.jid}
                      type="button"
                      onClick={() => selectGroup(g)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors ${
                        sel
                          ? "border-[#25D366] bg-[#25D366]/10"
                          : "border-humo/60 hover:bg-nube"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-bold text-tinta line-clamp-1">{g.subject}</p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            g.is_admin ? "bg-morado-tenue text-morado-texto" : "bg-nube-hondo text-tinta-suave"
                          }`}
                        >
                          {g.is_admin ? "👑 Admin" : "Miembro"}
                        </span>
                      </div>
                      <p className="text-[11px] text-tinta-suave mt-1">
                        {g.participants_count} integrante(s) ·{" "}
                        {g.announce_only ? "🔒 Solo admins escriben" : "💬 Todos escriben"}
                      </p>
                    </button>
                  );
                })
              )}
            </div>

            <div className={`panel p-4 space-y-4 ${compact ? "" : "lg:col-span-7"}`}>
              {!activeGroup ? (
                <p className="py-16 text-center text-xs text-tinta-suave">
                  Selecciona un grupo para editar nombre, permisos, participantes, enlace de invitación o enviar mensajes.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-humo pb-3">
                    <div>
                      <h3 className="font-display text-base font-extrabold text-tinta">
                        {activeGroup.subject}
                      </h3>
                      <p className="text-[11px] text-tinta-suave">
                        {activeGroup.participants_count} participantes ·{" "}
                        {activeGroup.is_admin ? "Tienes permisos de administrador" : "Solo miembro (algunas acciones requieren admin)"}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-peligro !py-1.5 !px-3 text-xs font-bold"
                      onClick={() => {
                        if (window.confirm(`¿Salir del grupo «${activeGroup.subject}»?`)) {
                          leaveMut.mutate(activeGroup.jid);
                        }
                      }}
                    >
                      🚪 Salir
                    </button>
                  </div>

                  {/* Envío rápido al grupo */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!groupQuickMsg.trim()) return;
                      sendMsgMut.mutate({ jid_or_phone: activeGroup.jid, text: groupQuickMsg });
                    }}
                    className="flex gap-2"
                  >
                    <input
                      className="campo !py-2 !text-xs flex-1"
                      placeholder="Enviar mensaje rápido a este grupo…"
                      value={groupQuickMsg}
                      onChange={(e) => setGroupQuickMsg(e.target.value)}
                    />
                    <button type="submit" disabled={sendMsgMut.isPending} className="btn btn-primario !py-2 !px-3 text-xs font-bold">
                      Enviar
                    </button>
                  </form>

                  {/* Editar nombre y descripción */}
                  <div className="space-y-2 rounded-xl bg-nube/50 p-3 border border-humo/60">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">Información del grupo</p>
                    <input
                      className="campo !py-1.5 !text-xs"
                      value={editSubject}
                      onChange={(e) => setEditSubject(e.target.value)}
                      placeholder="Nombre del grupo"
                    />
                    <textarea
                      rows={2}
                      className="campo !py-1.5 !text-xs"
                      value={editDesc}
                      onChange={(e) => setEditDesc(e.target.value)}
                      placeholder="Descripción / reglas del grupo"
                    />
                    <button
                      type="button"
                      className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                      onClick={() =>
                        updateGroupMut.mutate({
                          jid: activeGroup.jid,
                          subject: editSubject.trim() || activeGroup.subject,
                          description: editDesc,
                        })
                      }
                    >
                      💾 Guardar nombre y descripción
                    </button>
                  </div>

                  {/* Permisos del grupo */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateGroupMut.mutate({
                          jid: activeGroup.jid,
                          announce_only: !activeGroup.announce_only,
                        })
                      }
                      className={`rounded-xl py-2.5 px-3 text-xs font-bold border transition-colors ${
                        activeGroup.announce_only
                          ? "bg-amber-500/15 border-amber-500/40 text-amber-800"
                          : "bg-exito-tenue border-exito/30 text-exito"
                      }`}
                    >
                      {activeGroup.announce_only
                        ? "🔒 Mensajes: Solo admins (clic para abrir)"
                        : "💬 Mensajes: Todos escriben (clic para cerrar)"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateGroupMut.mutate({
                          jid: activeGroup.jid,
                          restrict_edit: !activeGroup.restrict_edit,
                        })
                      }
                      className={`rounded-xl py-2.5 px-3 text-xs font-bold border transition-colors ${
                        activeGroup.restrict_edit
                          ? "bg-amber-500/15 border-amber-500/40 text-amber-800"
                          : "bg-nube border-humo text-tinta"
                      }`}
                    >
                      {activeGroup.restrict_edit
                        ? "🔒 Editar info: Solo admins"
                        : "✏️ Editar info: Todos"}
                    </button>
                  </div>

                  {/* Enlace de invitación */}
                  <div className="rounded-xl border border-humo/60 bg-nube/40 p-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">Enlace de invitación</p>
                    {activeGroup.invite_code ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          readOnly
                          className="campo !py-1.5 !text-xs font-mono flex-1"
                          value={`https://chat.whatsapp.com/${activeGroup.invite_code}`}
                        />
                        <button
                          type="button"
                          className="btn btn-secundario !py-1.5 !px-3 text-xs"
                          onClick={() =>
                            copiarTexto(
                              `https://chat.whatsapp.com/${activeGroup.invite_code}`,
                              "Enlace de grupo",
                            )
                          }
                        >
                          📋 Copiar
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-tinta-suave">Aún no se ha consultado el enlace.</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                        onClick={() => inviteMut.mutate({ jid: activeGroup.jid, revoke: false })}
                      >
                        🔗 Obtener enlace
                      </button>
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                        onClick={() => {
                          if (window.confirm("¿Revocar el enlace anterior y crear uno nuevo?")) {
                            inviteMut.mutate({ jid: activeGroup.jid, revoke: true });
                          }
                        }}
                      >
                        ♻️ Revocar enlace
                      </button>
                    </div>
                  </div>

                  {/* Gestión de participantes */}
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">
                      Participantes ({activeGroup.participants.length})
                    </p>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const phones = addPartPhones
                          .split(/[,;\n]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        if (!phones.length) return;
                        participantsMut.mutate({ jid: activeGroup.jid, action: "add", phones });
                      }}
                      className="flex gap-2"
                    >
                      <input
                        className="campo !py-1.5 !text-xs font-mono flex-1"
                        placeholder="Agregar números (+569..., +569...)"
                        value={addPartPhones}
                        onChange={(e) => setAddPartPhones(e.target.value)}
                      />
                      <button type="submit" className="btn btn-primario !py-1.5 !px-3 text-xs font-bold">
                        + Agregar
                      </button>
                    </form>
                    <input
                      type="search"
                      className="campo !py-1.5 !text-xs"
                      placeholder="Filtrar integrantes…"
                      value={partSearch}
                      onChange={(e) => setPartSearch(e.target.value)}
                    />
                    <div className="max-h-52 overflow-y-auto divide-y divide-humo/60 border border-humo/60 rounded-xl px-2">
                      {activeGroup.participants
                        .filter((pt) => {
                          if (!partSearch.trim()) return true;
                          const q = partSearch.trim().toLowerCase();
                          return (
                            pt.name.toLowerCase().includes(q) ||
                            (pt.phone || "").includes(q) ||
                            pt.jid.toLowerCase().includes(q)
                          );
                        })
                        .map((pt) => {
                          const isAdm = pt.admin === "admin" || pt.admin === "superadmin";
                          return (
                            <div key={pt.jid} className="py-2 flex items-center justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <p className="font-semibold text-tinta truncate">
                                  {pt.name} {isAdm && <span className="text-morado-texto">👑</span>}
                                </p>
                                {pt.phone && <p className="text-[10px] text-tinta-suave font-mono">+{pt.phone}</p>}
                              </div>
                              <div className="flex gap-1 shrink-0">
                                <button
                                  type="button"
                                  className="rounded bg-nube px-2 py-1 text-[10px] font-bold hover:bg-humo"
                                  onClick={() =>
                                    participantsMut.mutate({
                                      jid: activeGroup.jid,
                                      action: isAdm ? "demote" : "promote",
                                      phones: [pt.jid],
                                    })
                                  }
                                >
                                  {isAdm ? "⬇️ Quitar" : "⬆️ Admin"}
                                </button>
                                <button
                                  type="button"
                                  className="rounded bg-alerta-tenue text-alerta px-2 py-1 text-[10px] font-bold"
                                  onClick={() => {
                                    if (window.confirm(`¿Expulsar a ${pt.name}?`)) {
                                      participantsMut.mutate({
                                        jid: activeGroup.jid,
                                        action: "remove",
                                        phones: [pt.jid],
                                      });
                                    }
                                  }}
                                >
                                  🚫
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Sub-pestaña DIFUSIÓN A GRUPOS ─────────────────────── */}
      {subTab === "difusion" && (
        <div className="panel p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm text-tinta">Difusión controlada a múltiples grupos</h3>
              <p className="text-xs text-tinta-suave">
                Envía un anuncio o ficha de producto a los grupos seleccionados con pausa automática para cuidar tu número.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-xs"
                onClick={() => setSelectedBroadcastJids(broadcastFiltered.map((g) => g.jid))}
              >
                Seleccionar todos
              </button>
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-xs"
                onClick={() => setSelectedBroadcastJids([])}
              >
                Ninguno
              </button>
            </div>
          </div>

          <input
            type="search"
            className="campo !py-2 !text-xs"
            placeholder="Filtrar grupos…"
            value={broadcastSearch}
            onChange={(e) => setBroadcastSearch(e.target.value)}
          />

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-56 overflow-y-auto">
            {broadcastFiltered.map((g) => {
              const checked = selectedBroadcastJids.includes(g.jid);
              return (
                <label
                  key={g.jid}
                  className={`flex items-center gap-2 rounded-xl border p-2.5 text-xs cursor-pointer ${
                    checked ? "border-[#25D366] bg-[#25D366]/10" : "border-humo"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedBroadcastJids((prev) => [...prev, g.jid]);
                      } else {
                        setSelectedBroadcastJids((prev) => prev.filter((j) => j !== g.jid));
                      }
                    }}
                  />
                  <span className="truncate font-semibold">{g.subject}</span>
                </label>
              );
            })}
          </div>

          {showBroadcastPicker && (
            <ProductQuickPicker
              onClose={() => setShowBroadcastPicker(false)}
              onSelect={(txt, img) => {
                setBroadcastText(txt);
                setBroadcastImageUrl(img);
                setShowBroadcastPicker(false);
              }}
            />
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-tinta">Mensaje a difundir</label>
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-xs"
                onClick={() => setShowBroadcastPicker((v) => !v)}
              >
                🛍️ Adjuntar producto del catálogo
              </button>
            </div>
            {broadcastImageUrl && (
              <div className="flex items-center gap-2 text-xs bg-nube rounded-lg p-1.5">
                <img src={broadcastImageUrl} alt="" className="h-10 w-8 rounded object-cover" />
                <span className="flex-1 truncate text-tinta-suave">Se enviará con la imagen del producto</span>
                <button type="button" onClick={() => setBroadcastImageUrl(null)} className="text-alerta font-bold px-1.5">
                  ✕
                </button>
              </div>
            )}
            <textarea
              rows={4}
              className="campo !text-xs"
              placeholder="Escribe tu promoción, novedades o link de AlpacachinoStore…"
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-tinta-suave">
              Pausa entre grupos:
              <input
                type="number"
                min={3}
                max={30}
                value={broadcastDelay}
                onChange={(e) => setBroadcastDelay(Math.max(3, Math.min(30, Number(e.target.value) || 5)))}
                className="campo !w-16 !py-1 !text-xs text-center font-bold"
              />
              seg
            </label>

            <button
              type="button"
              disabled={
                broadcastMut.isPending ||
                selectedBroadcastJids.length === 0 ||
                !broadcastText.trim()
              }
              onClick={() => {
                if (
                  window.confirm(
                    `¿Enviar este mensaje a ${selectedBroadcastJids.length} grupo(s) de WhatsApp?`,
                  )
                ) {
                  broadcastMut.mutate();
                }
              }}
              className="btn btn-primario !py-2.5 !px-5 text-xs font-extrabold"
            >
              📢 Enviar difusión a {selectedBroadcastJids.length} grupo(s)
            </button>
          </div>
        </div>
      )}

      {/* Historial de comandos recientes */}
      {showCommands && (
        <section className="panel p-4 space-y-2">
          <p className="text-xs font-bold uppercase text-tinta-suave">Últimas acciones enviadas al puente</p>
          <div className="divide-y divide-humo/60 text-xs max-h-56 overflow-y-auto">
            {(cmdsData?.items ?? []).length === 0 ? (
              <p className="py-3 text-tinta-suave">Sin acciones recientes.</p>
            ) : (
              (cmdsData?.items ?? []).map((c) => (
                <div key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <b>#{c.id}</b> {c.command_type} ·{" "}
                    <span className="text-tinta-suave">{c.result_text || "En proceso…"}</span>
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      c.status === "done"
                        ? "bg-exito-tenue text-exito"
                        : c.status === "failed"
                          ? "bg-alerta-tenue text-alerta"
                          : "bg-amber-500/15 text-amber-700"
                    }`}
                  >
                    {c.status === "done" ? "✅ Listo" : c.status === "failed" ? "❌ Error" : "⏳ Cola"}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}
