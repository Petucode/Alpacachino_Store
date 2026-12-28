import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { clp } from "../../lib/format";
import { mensajeError, type Pagina, type ProductoAdmin } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

interface TelegramStatus {
  status:
    | "disconnected"
    | "requesting_code"
    | "awaiting_code"
    | "awaiting_2fa"
    | "connected"
    | string;
  bridge_online: boolean;
  api_id: string | null;
  api_hash_masked: string | null;
  phone_number: string | null;
  connected_name: string | null;
  connected_username: string | null;
  code_via_app: boolean;
  last_error: string | null;
  counts: {
    total_chats: number;
    total_groups: number;
    unread_total: number;
  };
}

interface TgChat {
  chat_id: string;
  chat_type: string;
  is_group: boolean;
  name: string;
  username: string | null;
  phone: string | null;
  last_message: string | null;
  last_message_at: string | null;
  unread_count: number;
}

interface TgMessage {
  id: number;
  chat_id: string;
  direction: "inbound" | "outbound";
  sender_name: string;
  body: string;
  media_url: string | null;
  delivery_status: string;
  error_note: string | null;
  created_at: string | null;
}

interface TgParticipant {
  id: string;
  name: string;
  username: string | null;
  phone: string | null;
  is_admin: boolean;
}

interface TgGroup {
  chat_id: string;
  chat_type: "group" | "supergroup" | "channel" | string;
  title: string;
  about: string | null;
  username: string | null;
  participants_count: number;
  is_admin: boolean;
  send_blocked: boolean;
  invite_link: string | null;
  participants: TgParticipant[];
}

interface TgCommand {
  id: number;
  command_type: string;
  status: string;
  result_text: string | null;
}

type TgSubTab = "chats" | "grupos" | "difusion";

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

function tgIcon(className = "h-6 w-6") {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

/* ── Tarjeta para IntegracionesTab ─────────────────────────── */

export function TelegramIntegrationCard({
  onOpenTelegramTab,
}: {
  onOpenTelegramTab?: () => void;
}) {
  const { data } = useQuery({
    queryKey: ["admin-telegram-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/telegram/status")).data as TelegramStatus,
    refetchInterval: 10000,
  });

  const connected = data?.status === "connected";
  const waiting =
    data?.status === "awaiting_code" ||
    data?.status === "awaiting_2fa" ||
    data?.status === "requesting_code";
  const online = Boolean(data?.bridge_online);

  return (
    <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
      <div>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#229ED9]/15 text-[#0088cc]">
              {tgIcon("h-6 w-6")}
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-tinta">Telegram</h3>
              <p className="text-xs text-tinta-suave">
                {online ? "🟢 Puente PC online" : "⚪ Puente PC apagado"}
              </p>
            </div>
          </div>

          <span
            className={`insignia ${
              connected
                ? "bg-exito-tenue text-exito"
                : waiting
                  ? "bg-amber-500/15 text-amber-700"
                  : "bg-nube-hondo text-tinta-suave"
            }`}
          >
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                connected ? "bg-exito" : waiting ? "bg-amber-600" : "bg-tinta-suave/60"
              }`}
            />
            {connected ? "Conectado" : waiting ? "Verificando…" : "Desconectado"}
          </span>
        </div>

        <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
          Inicia sesión con tu número de teléfono (+ código de 5 dígitos) para controlar chats, grupos, canales, enlaces y difusiones desde la web o el celular.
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
            <p className="font-bold text-[#0088cc] text-base">{data?.counts.unread_total ?? 0}</p>
            <p className="text-[11px] text-tinta-suave">Sin leer</p>
          </div>
        </div>

        {connected && data?.connected_name && (
          <p className="mt-3 text-xs text-tinta-suave">
            Cuenta: <b className="text-tinta">{data.connected_name}</b>
            {data.connected_username ? ` (@${data.connected_username})` : ""}
          </p>
        )}
      </div>

      <div className="mt-5 pt-4 border-t border-humo/60 flex justify-end">
        <button
          type="button"
          onClick={onOpenTelegramTab}
          className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
        >
          {connected ? "Abrir panel Telegram" : "Conectar con número"}
        </button>
      </div>
    </div>
  );
}

/* ── Selector rápido de producto de la tienda ──────────────── */

function TgProductPicker({
  onSelect,
  onClose,
}: {
  onSelect: (text: string, imageUrl: string | null, sku: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const { data, isLoading } = useQuery({
    queryKey: ["tg-product-picker", q],
    queryFn: async () =>
      (
        await api.get("/products/admin", {
          params: { page: 1, size: 12, include_inactive: false, ...(q.trim() ? { q: q.trim() } : {}) },
        })
      ).data as Pagina<ProductoAdmin>,
  });

  return (
    <div className="rounded-xl border border-[#229ED9]/40 bg-superficie p-3 space-y-2.5 shadow-sm">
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
            `📚 ${p.title}\n` +
            `💰 Precio: ${clp(Math.round(Number(p.price)))}` +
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

/* ── Pestaña principal Telegram ────────────────────────────── */

export default function TelegramTab({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<TgSubTab>("chats");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [showCommands, setShowCommands] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  // Estado Login
  const [apiIdInput, setApiIdInput] = useState("");
  const [apiHashInput, setApiHashInput] = useState("");
  const [phoneInput, setPhoneInput] = useState("+56 9 ");
  const [codeInput, setCodeInput] = useState("");
  const [twoFaInput, setTwoFaInput] = useState("");

  // Estado Chats
  const [chatKind, setChatKind] = useState<"all" | "individual" | "group">("all");
  const [chatSearch, setChatSearch] = useState("");
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [draftMsg, setDraftMsg] = useState("");
  const [draftImageUrl, setDraftImageUrl] = useState<string | null>(null);
  const [draftSku, setDraftSku] = useState<string | null>(null);
  const [showChatPicker, setShowChatPicker] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatTarget, setNewChatTarget] = useState("");
  const [newChatText, setNewChatText] = useState("");

  // Estado Grupos y Canales
  const [groupSearch, setGroupSearch] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState("");
  const [newGroupAbout, setNewGroupAbout] = useState("");
  const [newGroupIsChannel, setNewGroupIsChannel] = useState(false);
  const [newGroupMembers, setNewGroupMembers] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editAbout, setEditAbout] = useState("");
  const [groupQuickMsg, setGroupQuickMsg] = useState("");
  const [addMembersInput, setAddMembersInput] = useState("");
  const [partSearch, setPartSearch] = useState("");

  // Estado Difusión
  const [broadcastIds, setBroadcastIds] = useState<string[]>([]);
  const [broadcastSearch, setBroadcastSearch] = useState("");
  const [broadcastText, setBroadcastText] = useState("");
  const [broadcastImageUrl, setBroadcastImageUrl] = useState<string | null>(null);
  const [broadcastDelay, setBroadcastDelay] = useState(5);
  const [showBroadcastPicker, setShowBroadcastPicker] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-telegram-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/telegram/status")).data as TelegramStatus,
    refetchInterval: 4000,
  });

  const { data: chatsData } = useQuery({
    queryKey: ["admin-telegram-chats", chatKind, chatSearch],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/telegram/chats", {
          params: { kind: chatKind, ...(chatSearch.trim() ? { q: chatSearch.trim() } : {}) },
        })
      ).data as { items: TgChat[] },
    refetchInterval: 5000,
  });

  const { data: msgsData } = useQuery({
    queryKey: ["admin-telegram-messages", selectedChatId],
    queryFn: async () =>
      (
        await api.get(
          `/admin/integrations/telegram/chats/${encodeURIComponent(selectedChatId!)}/messages`,
        )
      ).data as { chat_id: string; items: TgMessage[] },
    enabled: Boolean(selectedChatId),
    refetchInterval: 4000,
  });

  const { data: groupsData } = useQuery({
    queryKey: ["admin-telegram-groups", groupSearch],
    queryFn: async () =>
      (
        await api.get("/admin/integrations/telegram/groups", {
          params: groupSearch.trim() ? { q: groupSearch.trim() } : {},
        })
      ).data as { items: TgGroup[] },
    refetchInterval: 10000,
  });

  const { data: cmdsData } = useQuery({
    queryKey: ["admin-telegram-commands"],
    queryFn: async () =>
      (await api.get("/admin/integrations/telegram/commands/recent")).data as { items: TgCommand[] },
    refetchInterval: showCommands ? 4000 : false,
    enabled: showCommands,
  });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["admin-telegram-status"] });
    qc.invalidateQueries({ queryKey: ["admin-telegram-chats"] });
    qc.invalidateQueries({ queryKey: ["admin-telegram-groups"] });
    qc.invalidateQueries({ queryKey: ["admin-telegram-commands"] });
    if (selectedChatId) {
      qc.invalidateQueries({ queryKey: ["admin-telegram-messages", selectedChatId] });
    }
  };

  /* ── Mutaciones de autenticación ───────────────────────── */

  const requestCodeMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/telegram/auth/request-code", {
          api_id: apiIdInput.trim(),
          api_hash: apiHashInput.trim(),
          phone: phoneInput.trim(),
        })
      ).data as { phone_number: string; bridge_online: boolean },
    onSuccess: (res) => {
      refreshAll();
      setAviso({
        tono: res.bridge_online ? "ok" : "atencion",
        texto: res.bridge_online
          ? `Código solicitado para ${res.phone_number}. Revisa tu app de Telegram.`
          : "En cola: ejecuta Automatizacion\\Iniciar_Puente_Telegram.bat en tu PC.",
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo solicitar el código.") }),
  });

  const submitCodeMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/telegram/auth/submit-code", { code: codeInput.trim() })).data,
    onSuccess: () => {
      setCodeInput("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Verificando código en Telegram…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "Código inválido.") }),
  });

  const submit2faMut = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/telegram/auth/submit-2fa", { password: twoFaInput })).data,
    onSuccess: () => {
      setTwoFaInput("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Verificando contraseña 2FA…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "Error verificando 2FA.") }),
  });

  const logoutMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/telegram/logout")).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Cerrando sesión de Telegram…" });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo cerrar sesión.") }),
  });

  const syncMut = useMutation({
    mutationFn: async () => (await api.post("/admin/integrations/telegram/sync")).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Sincronización de chats y grupos enviada al puente." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo sincronizar.") }),
  });

  /* ── Mutaciones de mensajes y grupos ───────────────────── */

  const fetchHistoryMut = useMutation({
    mutationFn: async (cid: string) =>
      (await api.post(`/admin/integrations/telegram/chats/${encodeURIComponent(cid)}/fetch-history`)).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Cargando últimos 40 mensajes desde Telegram…" });
    },
  });

  const sendMsgMut = useMutation({
    mutationFn: async (body: {
      target: string;
      text: string;
      image_url?: string | null;
      product_sku?: string | null;
    }) =>
      (await api.post("/admin/integrations/telegram/chats/send", body)).data as {
        bridge_online: boolean;
      },
    onSuccess: (res) => {
      setDraftMsg("");
      setDraftImageUrl(null);
      setDraftSku(null);
      setShowNewChat(false);
      setNewChatTarget("");
      setNewChatText("");
      setGroupQuickMsg("");
      refreshAll();
      if (!res.bridge_online) {
        setAviso({ tono: "atencion", texto: "Mensaje en cola: se enviará apenas prenda el puente de Telegram." });
      }
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo enviar el mensaje.") }),
  });

  const createGroupMut = useMutation({
    mutationFn: async () => {
      const members = newGroupMembers
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return (
        await api.post("/admin/integrations/telegram/groups/create", {
          title: newGroupTitle.trim(),
          about: newGroupAbout.trim(),
          is_channel: newGroupIsChannel,
          members,
        })
      ).data;
    },
    onSuccess: () => {
      setShowCreateGroup(false);
      setNewGroupTitle("");
      setNewGroupAbout("");
      setNewGroupMembers("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Creación enviada al puente de Telegram." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo crear.") }),
  });

  const updateGroupMut = useMutation({
    mutationFn: async (vars: {
      chat_id: string;
      title?: string;
      about?: string;
      send_blocked?: boolean;
    }) => {
      const { chat_id, ...rest } = vars;
      return (
        await api.patch(`/admin/integrations/telegram/groups/${encodeURIComponent(chat_id)}`, rest)
      ).data;
    },
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Cambios del grupo/canal enviados al puente." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo actualizar.") }),
  });

  const participantsMut = useMutation({
    mutationFn: async (vars: {
      chat_id: string;
      action: "add" | "remove" | "promote" | "demote";
      members: string[];
    }) =>
      (
        await api.post(
          `/admin/integrations/telegram/groups/${encodeURIComponent(vars.chat_id)}/participants`,
          { action: vars.action, members: vars.members },
        )
      ).data,
    onSuccess: () => {
      setAddMembersInput("");
      refreshAll();
      setAviso({ tono: "ok", texto: "Acción sobre miembros enviada al puente." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "Error gestionando miembros.") }),
  });

  const inviteMut = useMutation({
    mutationFn: async (vars: { chat_id: string; revoke: boolean }) =>
      (
        await api.post(
          `/admin/integrations/telegram/groups/${encodeURIComponent(vars.chat_id)}/invite`,
          { revoke: vars.revoke },
        )
      ).data,
    onSuccess: () => {
      refreshAll();
      setAviso({ tono: "ok", texto: "Obteniendo enlace de invitación t.me…" });
    },
  });

  const leaveMut = useMutation({
    mutationFn: async (chat_id: string) =>
      (await api.post(`/admin/integrations/telegram/groups/${encodeURIComponent(chat_id)}/leave`)).data,
    onSuccess: () => {
      setSelectedGroupId(null);
      refreshAll();
      setAviso({ tono: "ok", texto: "Salida enviada al puente." });
    },
  });

  const broadcastMut = useMutation({
    mutationFn: async () =>
      (
        await api.post("/admin/integrations/telegram/groups/broadcast", {
          chat_ids: broadcastIds,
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
        texto: `Difusión encolada para ${res.groups_count} grupo(s)/canal(es).`,
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo iniciar la difusión.") }),
  });

  const isConnected = status?.status === "connected";
  const bridgeOnline = Boolean(status?.bridge_online);
  const chats = chatsData?.items ?? [];
  const groups = groupsData?.items ?? [];
  const activeChat = chats.find((c) => c.chat_id === selectedChatId) ?? null;
  const activeGroup = groups.find((g) => g.chat_id === selectedGroupId) ?? null;

  const selectGroup = (g: TgGroup) => {
    setSelectedGroupId(g.chat_id);
    setEditTitle(g.title);
    setEditAbout(g.about ?? "");
  };

  const broadcastFiltered = groups.filter((g) =>
    !broadcastSearch.trim()
      ? true
      : g.title.toLowerCase().includes(broadcastSearch.trim().toLowerCase()),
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

      {/* Panel de conexión Telegram */}
      <section className="panel p-4 sm:p-5 space-y-4 border-l-4 border-[#229ED9]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#229ED9]/15 text-[#0088cc] shrink-0">
              {tgIcon("h-6 w-6")}
            </div>
            <div>
              <h2 className={`font-display font-extrabold text-tinta ${compact ? "text-base" : "text-xl"}`}>
                Telegram · Control de Chats, Grupos y Canales
              </h2>
              <p className="text-xs text-tinta-suave flex flex-wrap items-center gap-2">
                <span>{bridgeOnline ? "🟢 Puente PC Online" : "⚪ Puente PC Offline"}</span>
                <span>·</span>
                <span>
                  {isConnected
                    ? `✅ Conectado como ${status?.connected_name || "Telegram"}${status?.connected_username ? ` (@${status.connected_username})` : ""}`
                    : status?.status === "awaiting_code"
                      ? "⏳ Ingresa el código de 5 dígitos"
                      : status?.status === "awaiting_2fa"
                        ? "🔐 Ingresa tu contraseña 2FA"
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
                disabled={syncMut.isPending}
                onClick={() => syncMut.mutate()}
              >
                🔄 Sincronizar
              </button>
              <button
                type="button"
                className="btn btn-peligro !py-1.5 !px-3 text-xs font-semibold"
                disabled={logoutMut.isPending}
                onClick={() => {
                  if (window.confirm("¿Cerrar la sesión de Telegram?")) {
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
            <b>Puente local apagado.</b> Ejecuta{" "}
            <code className="font-mono font-semibold">Automatizacion\Iniciar_Puente_Telegram.bat</code>{" "}
            en tu PC para conectar Telegram en tiempo real (0 créditos de IA).
          </div>
        )}

        {status?.last_error && <Aviso tono="error">{status.last_error}</Aviso>}

        {/* Inicio de sesión por número (API ID/Hash + Código 5 dígitos + 2FA) */}
        {!isConnected && (
          <div className="grid gap-4 md:grid-cols-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                requestCodeMut.mutate();
              }}
              className="rounded-xl border border-humo bg-nube/40 p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-bold text-tinta">1. Credenciales y número</p>
                <button
                  type="button"
                  onClick={() => setShowGuide((v) => !v)}
                  className="text-[11px] font-bold text-[#0088cc] underline"
                >
                  {showGuide ? "Ocultar guía" : "¿Cómo obtener API ID/Hash?"}
                </button>
              </div>

              {showGuide && (
                <ol className="rounded-lg bg-[#229ED9]/10 p-2.5 text-[11px] text-tinta-suave list-decimal list-inside space-y-0.5">
                  <li>
                    Entra a{" "}
                    <a
                      href="https://my.telegram.org/apps"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-bold text-[#0088cc] underline"
                    >
                      my.telegram.org/apps ↗
                    </a>{" "}
                    con tu número.
                  </li>
                  <li>Crea una app (ej: <b>AlpacachinoStore</b>, Desktop).</li>
                  <li>Copia <b>App api_id</b> y <b>App api_hash</b> aquí (solo la primera vez).</li>
                </ol>
              )}

              <div className="grid grid-cols-2 gap-2">
                <input
                  className="campo !py-2 !text-xs font-mono"
                  placeholder="API ID (ej. 12345678)"
                  value={apiIdInput}
                  onChange={(e) => setApiIdInput(e.target.value)}
                  required
                />
                <input
                  className="campo !py-2 !text-xs font-mono"
                  placeholder="API Hash (32 caracteres)"
                  value={apiHashInput}
                  onChange={(e) => setApiHashInput(e.target.value)}
                  required
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="tel"
                  className="campo flex-1 min-w-[160px] !py-2 font-mono text-xs"
                  placeholder="+56 9 1234 5678"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  required
                />
                <button
                  type="submit"
                  disabled={requestCodeMut.isPending}
                  className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
                >
                  {requestCodeMut.isPending ? "Enviando…" : "✈️ Enviar código"}
                </button>
              </div>
            </form>

            {/* Paso 2: Código 5 dígitos o 2FA */}
            <div className="rounded-xl border border-[#229ED9]/40 bg-[#229ED9]/5 p-4 flex flex-col justify-center space-y-3">
              {status?.status === "awaiting_2fa" ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submit2faMut.mutate();
                  }}
                  className="space-y-2.5"
                >
                  <p className="text-sm font-bold text-[#0088cc]">🔐 Verificación en dos pasos (2FA)</p>
                  <p className="text-xs text-tinta-suave">
                    Tu cuenta tiene contraseña 2FA activada. Escríbela para terminar el inicio de sesión.
                  </p>
                  <input
                    type="password"
                    className="campo !py-2.5 text-sm"
                    placeholder="Contraseña 2FA de Telegram"
                    value={twoFaInput}
                    onChange={(e) => setTwoFaInput(e.target.value)}
                    required
                  />
                  <button type="submit" disabled={submit2faMut.isPending} className="btn btn-primario w-full justify-center text-xs font-bold">
                    🔓 Verificar 2FA
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitCodeMut.mutate();
                  }}
                  className="space-y-2.5"
                >
                  <p className="text-sm font-bold text-[#0088cc]">2. Confirmar código recibido</p>
                  <p className="text-xs text-tinta-suave">
                    {status?.status === "awaiting_code"
                      ? "Telegram envió un código de 5 dígitos a tu app oficial (o SMS). Ingrésalo aquí:"
                      : "Después de pulsar «Enviar código», ingrésalo aquí para vincular tu sesión."}
                  </p>
                  <div className="flex gap-2">
                    <input
                      inputMode="numeric"
                      className="campo flex-1 !py-2.5 font-mono text-lg tracking-widest text-center font-bold"
                      placeholder="12345"
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      required
                    />
                    <button
                      type="submit"
                      disabled={submitCodeMut.isPending || !codeInput.trim()}
                      className="btn btn-primario !py-2.5 !px-4 text-xs font-bold"
                    >
                      ✅ Confirmar
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {isConnected && (
          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="rounded-xl bg-nube/60 border border-humo/60 py-2">
              <p className="font-display text-xl font-extrabold text-tinta">{status?.counts.total_chats ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Chats</p>
            </div>
            <div className="rounded-xl bg-nube/60 border border-humo/60 py-2">
              <p className="font-display text-xl font-extrabold text-tinta">{status?.counts.total_groups ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Grupos / Canales</p>
            </div>
            <div className="rounded-xl bg-[#229ED9]/10 border border-[#229ED9]/30 py-2">
              <p className="font-display text-xl font-extrabold text-[#0088cc]">{status?.counts.unread_total ?? 0}</p>
              <p className="text-[11px] text-tinta-suave">Sin leer</p>
            </div>
          </div>
        )}
      </section>

      {/* Sub-pestañas */}
      <div className="flex flex-wrap gap-2 border-b border-humo pb-2">
        {(
          [
            { id: "chats" as TgSubTab, label: "💬 Chats" },
            { id: "grupos" as TgSubTab, label: `👥 Grupos y Canales (${groups.length})` },
            { id: "difusion" as TgSubTab, label: "📢 Difusión" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              subTab === t.id
                ? "bg-[#0088cc] text-white"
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
          <div className={`panel p-3 space-y-2.5 ${compact ? "" : "lg:col-span-4"}`}>
            <div className="flex gap-2">
              <input
                type="search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
                placeholder="Buscar chat, @usuario o canal…"
                className="campo !py-2 !text-xs flex-1"
              />
              <button
                type="button"
                onClick={() => setShowNewChat((v) => !v)}
                className="btn btn-primario !py-2 !px-3 text-xs font-bold shrink-0"
                title="Nuevo mensaje por @usuario o teléfono"
              >
                ➕
              </button>
            </div>

            {showNewChat && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMsgMut.mutate({ target: newChatTarget, text: newChatText });
                }}
                className="rounded-xl border border-[#229ED9]/40 bg-[#229ED9]/5 p-2.5 space-y-2"
              >
                <p className="text-[11px] font-bold text-[#0088cc]">Nuevo chat</p>
                <input
                  className="campo !py-1.5 !text-xs font-mono"
                  placeholder="@usuario o +56912345678"
                  value={newChatTarget}
                  onChange={(e) => setNewChatTarget(e.target.value)}
                  required
                />
                <textarea
                  rows={2}
                  className="campo !py-1.5 !text-xs"
                  placeholder="Mensaje…"
                  value={newChatText}
                  onChange={(e) => setNewChatText(e.target.value)}
                  required
                />
                <button type="submit" disabled={sendMsgMut.isPending} className="btn btn-primario !py-1.5 text-xs w-full justify-center">
                  Enviar
                </button>
              </form>
            )}

            <div className="flex gap-1.5">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "individual", label: "Personales" },
                  { id: "group", label: "Grupos/Canales" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setChatKind(f.id)}
                  className={`flex-1 rounded-lg py-1.5 text-[10px] font-bold ${
                    chatKind === f.id ? "bg-[#0088cc] text-white" : "bg-nube text-tinta-suave"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="max-h-[420px] overflow-y-auto divide-y divide-humo/60">
              {chats.length === 0 ? (
                <p className="py-8 text-center text-xs text-tinta-suave">
                  No hay chats aún. Vincula tu cuenta y pulsa <b>Sincronizar</b>.
                </p>
              ) : (
                chats.map((ch) => {
                  const sel = ch.chat_id === selectedChatId;
                  return (
                    <button
                      key={ch.chat_id}
                      type="button"
                      onClick={() => setSelectedChatId(ch.chat_id)}
                      className={`w-full text-left p-2.5 rounded-lg transition-colors flex items-start justify-between gap-2 ${
                        sel ? "bg-[#229ED9]/15" : "hover:bg-nube"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-tinta truncate">
                          {ch.chat_type === "channel" ? "📢 " : ch.is_group ? "👥 " : "👤 "}
                          {ch.name}
                        </p>
                        <p className="text-[11px] text-tinta-suave truncate mt-0.5">
                          {ch.last_message || (ch.username ? `@${ch.username}` : "Sin mensajes")}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="text-[10px] text-tinta-suave">{fmtTime(ch.last_message_at)}</span>
                        {ch.unread_count > 0 && (
                          <span className="rounded-full bg-[#229ED9] px-1.5 py-0.5 text-[10px] font-bold text-white leading-none">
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

          <div className={`panel p-4 flex flex-col min-h-[420px] ${compact ? "" : "lg:col-span-8"}`}>
            {!selectedChatId ? (
              <div className="flex-1 flex items-center justify-center text-center text-sm text-tinta-suave">
                Selecciona un chat o canal (o pulsa <b>➕</b> para escribir a un @usuario o teléfono).
              </div>
            ) : (
              <>
                <div className="pb-3 border-b border-humo flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-tinta truncate">{activeChat?.name || selectedChatId}</h3>
                    <p className="text-[11px] text-tinta-suave font-mono truncate">
                      {activeChat?.username ? `@${activeChat.username} · ` : ""}ID {selectedChatId}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                      onClick={() => fetchHistoryMut.mutate(selectedChatId)}
                    >
                      📥 Cargar historial
                    </button>
                    {activeChat?.is_group && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                        onClick={() => {
                          const grp = groups.find((g) => g.chat_id === selectedChatId);
                          if (grp) selectGroup(grp);
                          setSubTab("grupos");
                        }}
                      >
                        ⚙️ Controlar
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex-1 max-h-[340px] overflow-y-auto py-3 space-y-2">
                  {(msgsData?.items ?? []).length === 0 ? (
                    <p className="py-10 text-center text-xs text-tinta-suave">
                      Sin mensajes guardados todavía. Pulsa <b>📥 Cargar historial</b> para traer los últimos 40.
                    </p>
                  ) : (
                    (msgsData?.items ?? []).map((m) => {
                      const out = m.direction === "outbound";
                      return (
                        <div key={m.id} className={`flex ${out ? "justify-end" : "justify-start"}`}>
                          <div
                            className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs space-y-1 ${
                              out
                                ? "bg-[#229ED9]/20 text-tinta rounded-tr-sm"
                                : "bg-nube text-tinta rounded-tl-sm"
                            }`}
                          >
                            {!out && activeChat?.is_group && (
                              <p className="text-[10px] font-bold text-[#0088cc]">{m.sender_name}</p>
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
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="pt-3 border-t border-humo space-y-2">
                  {showChatPicker && (
                    <TgProductPicker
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
                        target: selectedChatId,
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

      {/* ── Sub-pestaña GRUPOS Y CANALES ──────────────────────── */}
      {subTab === "grupos" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              className="campo !py-2 !text-xs flex-1 min-w-[180px]"
              placeholder="Buscar grupo o canal…"
              value={groupSearch}
              onChange={(e) => setGroupSearch(e.target.value)}
            />
            <button type="button" onClick={() => syncMut.mutate()} className="btn btn-secundario !py-2 !px-3 text-xs font-semibold">
              🔄 Sincronizar
            </button>
            <button type="button" onClick={() => setShowCreateGroup((v) => !v)} className="btn btn-primario !py-2 !px-3 text-xs font-bold">
              ➕ Crear grupo / canal
            </button>
          </div>

          {showCreateGroup && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createGroupMut.mutate();
              }}
              className="panel p-4 space-y-3 border border-[#229ED9]/40"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-tinta">Crear nuevo grupo o canal de Telegram</h3>
                <div className="flex gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setNewGroupIsChannel(false)}
                    className={`rounded-lg px-2.5 py-1 font-bold ${!newGroupIsChannel ? "bg-[#0088cc] text-white" : "bg-nube"}`}
                  >
                    👥 Supergrupo
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewGroupIsChannel(true)}
                    className={`rounded-lg px-2.5 py-1 font-bold ${newGroupIsChannel ? "bg-[#0088cc] text-white" : "bg-nube"}`}
                  >
                    📢 Canal
                  </button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  className="campo !py-2 !text-xs"
                  placeholder="Título"
                  value={newGroupTitle}
                  onChange={(e) => setNewGroupTitle(e.target.value)}
                  required
                />
                <input
                  className="campo !py-2 !text-xs font-mono"
                  placeholder="Miembros iniciales (@usuario, +569...)"
                  value={newGroupMembers}
                  onChange={(e) => setNewGroupMembers(e.target.value)}
                />
              </div>
              <textarea
                rows={2}
                className="campo !py-2 !text-xs"
                placeholder="Descripción opcional…"
                value={newGroupAbout}
                onChange={(e) => setNewGroupAbout(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-secundario !py-1.5 text-xs" onClick={() => setShowCreateGroup(false)}>
                  Cancelar
                </button>
                <button type="submit" disabled={createGroupMut.isPending} className="btn btn-primario !py-1.5 text-xs font-bold">
                  Crear
                </button>
              </div>
            </form>
          )}

          <div className={`grid gap-4 ${compact ? "grid-cols-1" : "lg:grid-cols-12"}`}>
            <div className={`panel p-3 space-y-2 max-h-[520px] overflow-y-auto ${compact ? "" : "lg:col-span-5"}`}>
              {groups.length === 0 ? (
                <p className="py-8 text-center text-xs text-tinta-suave">
                  No hay grupos o canales sincronizados aún.
                </p>
              ) : (
                groups.map((g) => {
                  const sel = g.chat_id === selectedGroupId;
                  return (
                    <button
                      key={g.chat_id}
                      type="button"
                      onClick={() => selectGroup(g)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors ${
                        sel ? "border-[#229ED9] bg-[#229ED9]/10" : "border-humo/60 hover:bg-nube"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-bold text-tinta line-clamp-1">
                          {g.chat_type === "channel" ? "📢 " : "👥 "}
                          {g.title}
                        </p>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            g.is_admin ? "bg-morado-tenue text-morado-texto" : "bg-nube-hondo text-tinta-suave"
                          }`}
                        >
                          {g.is_admin ? "👑 Admin" : "Miembro"}
                        </span>
                      </div>
                      <p className="text-[11px] text-tinta-suave mt-1">
                        {g.participants_count} miembro(s) ·{" "}
                        {g.username ? `@${g.username}` : g.chat_type}
                      </p>
                    </button>
                  );
                })
              )}
            </div>

            <div className={`panel p-4 space-y-4 ${compact ? "" : "lg:col-span-7"}`}>
              {!activeGroup ? (
                <p className="py-16 text-center text-xs text-tinta-suave">
                  Selecciona un grupo o canal para editar título, descripción, permisos, miembros o enlace de invitación.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-humo pb-3">
                    <div>
                      <h3 className="font-display text-base font-extrabold text-tinta">
                        {activeGroup.chat_type === "channel" ? "📢 " : "👥 "}
                        {activeGroup.title}
                      </h3>
                      <p className="text-[11px] text-tinta-suave">
                        {activeGroup.participants_count} miembros · {activeGroup.is_admin ? "Eres admin" : "Miembro"}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-peligro !py-1.5 !px-3 text-xs font-bold"
                      onClick={() => {
                        if (window.confirm(`¿Salir de «${activeGroup.title}»?`)) {
                          leaveMut.mutate(activeGroup.chat_id);
                        }
                      }}
                    >
                      🚪 Salir
                    </button>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!groupQuickMsg.trim()) return;
                      sendMsgMut.mutate({ target: activeGroup.chat_id, text: groupQuickMsg });
                    }}
                    className="flex gap-2"
                  >
                    <input
                      className="campo !py-2 !text-xs flex-1"
                      placeholder="Publicar / enviar mensaje rápido…"
                      value={groupQuickMsg}
                      onChange={(e) => setGroupQuickMsg(e.target.value)}
                    />
                    <button type="submit" disabled={sendMsgMut.isPending} className="btn btn-primario !py-2 !px-3 text-xs font-bold">
                      Enviar
                    </button>
                  </form>

                  <div className="space-y-2 rounded-xl bg-nube/50 p-3 border border-humo/60">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">Información</p>
                    <input
                      className="campo !py-1.5 !text-xs"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="Título"
                    />
                    <textarea
                      rows={2}
                      className="campo !py-1.5 !text-xs"
                      value={editAbout}
                      onChange={(e) => setEditAbout(e.target.value)}
                      placeholder="Descripción / reglas"
                    />
                    <button
                      type="button"
                      className="btn btn-secundario !py-1.5 !px-3 text-xs font-bold"
                      onClick={() =>
                        updateGroupMut.mutate({
                          chat_id: activeGroup.chat_id,
                          title: editTitle.trim() || activeGroup.title,
                          about: editAbout,
                        })
                      }
                    >
                      💾 Guardar título y descripción
                    </button>
                  </div>

                  {activeGroup.chat_type !== "channel" && (
                    <button
                      type="button"
                      onClick={() =>
                        updateGroupMut.mutate({
                          chat_id: activeGroup.chat_id,
                          send_blocked: !activeGroup.send_blocked,
                        })
                      }
                      className={`w-full rounded-xl py-2.5 px-3 text-xs font-bold border transition-colors ${
                        activeGroup.send_blocked
                          ? "bg-amber-500/15 border-amber-500/40 text-amber-800"
                          : "bg-exito-tenue border-exito/30 text-exito"
                      }`}
                    >
                      {activeGroup.send_blocked
                        ? "🔒 Mensajes: Solo admins (clic para permitir a todos)"
                        : "💬 Mensajes: Todos escriben (clic para restringir)"}
                    </button>
                  )}

                  <div className="rounded-xl border border-humo/60 bg-nube/40 p-3 space-y-2">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">Enlace de invitación</p>
                    {activeGroup.invite_link ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          readOnly
                          className="campo !py-1.5 !text-xs font-mono flex-1"
                          value={activeGroup.invite_link}
                        />
                        <button
                          type="button"
                          className="btn btn-secundario !py-1.5 !px-3 text-xs"
                          onClick={() => copiarTexto(activeGroup.invite_link!, "Enlace")}
                        >
                          📋 Copiar
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-tinta-suave">Sin enlace consultado todavía.</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                        onClick={() => inviteMut.mutate({ chat_id: activeGroup.chat_id, revoke: false })}
                      >
                        🔗 Obtener enlace
                      </button>
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px]"
                        onClick={() => {
                          if (window.confirm("¿Revocar el enlace anterior y generar uno nuevo?")) {
                            inviteMut.mutate({ chat_id: activeGroup.chat_id, revoke: true });
                          }
                        }}
                      >
                        ♻️ Revocar
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-[11px] font-bold uppercase text-tinta-suave">
                      Participantes ({activeGroup.participants.length})
                    </p>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const members = addMembersInput
                          .split(/[,;\n]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        if (!members.length) return;
                        participantsMut.mutate({ chat_id: activeGroup.chat_id, action: "add", members });
                      }}
                      className="flex gap-2"
                    >
                      <input
                        className="campo !py-1.5 !text-xs font-mono flex-1"
                        placeholder="Agregar @usuario o +569..."
                        value={addMembersInput}
                        onChange={(e) => setAddMembersInput(e.target.value)}
                      />
                      <button type="submit" className="btn btn-primario !py-1.5 !px-3 text-xs font-bold">
                        + Agregar
                      </button>
                    </form>
                    <input
                      type="search"
                      className="campo !py-1.5 !text-xs"
                      placeholder="Filtrar miembros…"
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
                            (pt.username || "").toLowerCase().includes(q)
                          );
                        })
                        .map((pt) => (
                          <div key={pt.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <p className="font-semibold text-tinta truncate">
                                {pt.name} {pt.is_admin && <span className="text-morado-texto">👑</span>}
                              </p>
                              {pt.username && <p className="text-[10px] text-tinta-suave font-mono">@{pt.username}</p>}
                            </div>
                            <div className="flex gap-1 shrink-0">
                              <button
                                type="button"
                                className="rounded bg-nube px-2 py-1 text-[10px] font-bold hover:bg-humo"
                                onClick={() =>
                                  participantsMut.mutate({
                                    chat_id: activeGroup.chat_id,
                                    action: pt.is_admin ? "demote" : "promote",
                                    members: [pt.username ? `@${pt.username}` : pt.id],
                                  })
                                }
                              >
                                {pt.is_admin ? "⬇️ Quitar" : "⬆️ Admin"}
                              </button>
                              <button
                                type="button"
                                className="rounded bg-alerta-tenue text-alerta px-2 py-1 text-[10px] font-bold"
                                onClick={() => {
                                  if (window.confirm(`¿Expulsar a ${pt.name}?`)) {
                                    participantsMut.mutate({
                                      chat_id: activeGroup.chat_id,
                                      action: "remove",
                                      members: [pt.username ? `@${pt.username}` : pt.id],
                                    });
                                  }
                                }}
                              >
                                🚫
                              </button>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Sub-pestaña DIFUSIÓN ──────────────────────────────── */}
      {subTab === "difusion" && (
        <div className="panel p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm text-tinta">Difusión a grupos y canales de Telegram</h3>
              <p className="text-xs text-tinta-suave">
                Publica anuncios o productos en varios grupos/canales con pausa automática.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-xs"
                onClick={() => setBroadcastIds(broadcastFiltered.map((g) => g.chat_id))}
              >
                Todos
              </button>
              <button
                type="button"
                className="btn btn-secundario !py-1 !px-2.5 text-xs"
                onClick={() => setBroadcastIds([])}
              >
                Ninguno
              </button>
            </div>
          </div>

          <input
            type="search"
            className="campo !py-2 !text-xs"
            placeholder="Filtrar grupos/canales…"
            value={broadcastSearch}
            onChange={(e) => setBroadcastSearch(e.target.value)}
          />

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-56 overflow-y-auto">
            {broadcastFiltered.map((g) => {
              const checked = broadcastIds.includes(g.chat_id);
              return (
                <label
                  key={g.chat_id}
                  className={`flex items-center gap-2 rounded-xl border p-2.5 text-xs cursor-pointer ${
                    checked ? "border-[#229ED9] bg-[#229ED9]/10" : "border-humo"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) setBroadcastIds((prev) => [...prev, g.chat_id]);
                      else setBroadcastIds((prev) => prev.filter((id) => id !== g.chat_id));
                    }}
                  />
                  <span className="truncate font-semibold">
                    {g.chat_type === "channel" ? "📢 " : "👥 "}
                    {g.title}
                  </span>
                </label>
              );
            })}
          </div>

          {showBroadcastPicker && (
            <TgProductPicker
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
              placeholder="Escribe tu anuncio o promoción…"
              value={broadcastText}
              onChange={(e) => setBroadcastText(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-tinta-suave">
              Pausa entre envíos:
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
              disabled={broadcastMut.isPending || broadcastIds.length === 0 || !broadcastText.trim()}
              onClick={() => {
                if (window.confirm(`¿Enviar a ${broadcastIds.length} grupo(s)/canal(es) de Telegram?`)) {
                  broadcastMut.mutate();
                }
              }}
              className="btn btn-primario !py-2.5 !px-5 text-xs font-extrabold"
            >
              📢 Enviar difusión a {broadcastIds.length} destino(s)
            </button>
          </div>
        </div>
      )}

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
