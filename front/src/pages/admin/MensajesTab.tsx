import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso, Cargando } from "../../components/ui";
import { mensajeError } from "./comun";

type SubTab = "chats" | "comentarios" | "notificaciones";
type ChatFilter = "all" | "web_chat" | "messenger" | "instagram_dm";

interface InboxSummary {
  unread_by_channel: Record<string, number>;
  unread_messages: number;
  unread_comments: number;
  unread_notifications: number;
  total_badge: number;
  total_conversations: number;
  total_comments: number;
  pc_online: boolean;
}

interface ConversationItem {
  id: number;
  channel: string;
  external_id: string;
  customer_name: string;
  customer_handle: string | null;
  customer_email: string | null;
  product_sku: string | null;
  product_title: string | null;
  thread_url: string | null;
  last_message: string | null;
  last_message_at: string | null;
  unread_count: number;
}

interface MessageItem {
  id: number;
  direction: "inbound" | "outbound";
  sender_name: string;
  body: string;
  delivery_status: string;
  error_note: string | null;
  created_at: string | null;
}

interface CommentItem {
  id: number;
  channel: string;
  post_url: string | null;
  product_sku: string | null;
  product_title: string | null;
  author_name: string;
  author_handle: string | null;
  body: string;
  reply_text: string | null;
  reply_status: string;
  is_own_comment: boolean;
  edit_status: string;
  is_read: boolean;
  commented_at: string | null;
}

interface NotifItem {
  id: number;
  channel: string;
  kind: string;
  title: string;
  body: string | null;
  product_sku: string | null;
  link_url: string | null;
  ref_id: number | null;
  is_read: boolean;
  created_at: string | null;
}

function channelChip(ch: string): { label: string; cls: string } {
  if (ch === "web_chat") return { label: "🌐 Web", cls: "bg-morado-tenue text-morado-texto" };
  if (ch === "messenger") return { label: "📘 Messenger", cls: "bg-[#1877F2]/15 text-[#1877F2]" };
  if (ch === "instagram_dm" || ch === "instagram") return { label: "📸 Instagram", cls: "bg-pink-500/15 text-pink-600" };
  if (ch === "facebook_page") return { label: "📄 Página FB", cls: "bg-indigo-500/15 text-indigo-700" };
  return { label: ch, cls: "bg-nube-hondo text-tinta-suave" };
}

function fmtTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("es-CL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export default function MensajesTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<SubTab>("chats");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [commentFilter, setCommentFilter] = useState<string>("all");
  const [searchQ, setSearchQ] = useState("");
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [replyingCommentId, setReplyingCommentId] = useState<number | null>(null);
  const [commentReplyDraft, setCommentReplyDraft] = useState("");
  const [sugiriendoChat, setSugiriendoChat] = useState(false);
  const [sugiriendoCommentId, setSugiriendoCommentId] = useState<number | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [commentEditDraft, setCommentEditDraft] = useState("");
  const [editingField, setEditingField] = useState<"body" | "reply_text">("reply_text");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);

  const { data: summary } = useQuery({
    queryKey: ["admin-inbox-summary"],
    queryFn: async () => (await api.get("/inbox/admin/summary")).data as InboxSummary,
    refetchInterval: 8000,
  });

  const { data: convData, isLoading: loadingConvs } = useQuery({
    queryKey: ["admin-inbox-convs", chatFilter, searchQ],
    queryFn: async () =>
      (
        await api.get("/inbox/admin/conversations", {
          params: { channel: chatFilter, ...(searchQ.trim() ? { q: searchQ.trim() } : {}) },
        })
      ).data as { items: ConversationItem[] },
    refetchInterval: 8000,
    enabled: subTab === "chats",
  });

  const { data: threadData } = useQuery({
    queryKey: ["admin-inbox-thread", selectedConvId],
    queryFn: async () =>
      (await api.get(`/inbox/admin/conversations/${selectedConvId}/messages`)).data as {
        conversation: ConversationItem;
        messages: MessageItem[];
      },
    enabled: subTab === "chats" && selectedConvId !== null,
    refetchInterval: 5000,
  });

  const { data: commentsData, isLoading: loadingComments } = useQuery({
    queryKey: ["admin-inbox-comments", commentFilter, searchQ],
    queryFn: async () =>
      (
        await api.get("/inbox/admin/comments", {
          params: { channel: commentFilter, ...(searchQ.trim() ? { q: searchQ.trim() } : {}) },
        })
      ).data as { items: CommentItem[] },
    enabled: subTab === "comentarios",
    refetchInterval: 10000,
  });

  const { data: notifsData, isLoading: loadingNotifs } = useQuery({
    queryKey: ["admin-inbox-notifs"],
    queryFn: async () => (await api.get("/inbox/admin/notifications")).data as { items: NotifItem[] },
    enabled: subTab === "notificaciones",
    refetchInterval: 8000,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["admin-inbox-summary"] });
    qc.invalidateQueries({ queryKey: ["admin-inbox-convs"] });
    qc.invalidateQueries({ queryKey: ["admin-inbox-thread"] });
    qc.invalidateQueries({ queryKey: ["admin-inbox-comments"] });
    qc.invalidateQueries({ queryKey: ["admin-inbox-notifs"] });
  };

  const triggerSync = useMutation({
    mutationFn: (scope: "all" | "messenger" | "instagram_dm" | "comments") =>
      api.post("/inbox/admin/sync", { scope }),
    onSuccess: (res, scope) => {
      const online = Boolean((res.data as { pc_online?: boolean }).pc_online);
      setAviso({
        tono: online ? "ok" : "atencion",
        texto: `Sincronización «${scope}» enviada al bot local del PC${online ? "" : " (se ejecutará cuando el puente esté en línea)"}.`,
      });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo solicitar la sincronización.") }),
  });

  const sendReply = useMutation({
    mutationFn: async () => {
      if (!selectedConvId) return;
      return (await api.post(`/inbox/admin/conversations/${selectedConvId}/reply`, { body: replyDraft.trim() })).data;
    },
    onSuccess: (res) => {
      setReplyDraft("");
      invalidateAll();
      if (res?.delivery_status === "queued") {
        setAviso({
          tono: res.pc_online ? "ok" : "atencion",
          texto: "Respuesta en cola para enviarse desde tu PC en el navegador correspondiente.",
        });
      }
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo enviar la respuesta.") }),
  });

  const sendCommentReply = useMutation({
    mutationFn: async ({ id, text }: { id: number; text: string }) =>
      (await api.post(`/inbox/admin/comments/${id}/reply`, { body: text })).data,
    onSuccess: () => {
      setReplyingCommentId(null);
      setCommentReplyDraft("");
      invalidateAll();
      setAviso({ tono: "ok", texto: "Respuesta al comentario encolada para publicarse desde tu PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo responder el comentario.") }),
  });

  const editComment = useMutation({
    mutationFn: async ({ id, field, text }: { id: number; field: "body" | "reply_text"; text: string }) =>
      (await api.patch(`/inbox/admin/comments/${id}`, field === "reply_text" ? { reply_text: text } : { body: text })).data,
    onSuccess: () => {
      setEditingCommentId(null);
      setCommentEditDraft("");
      invalidateAll();
      setAviso({ tono: "ok", texto: "Edición de comentario encolada para aplicarse desde tu PC." });
    },
    onError: (e) => setAviso({ tono: "error", texto: mensajeError(e, "No se pudo editar el comentario.") }),
  });

  const markAllRead = useMutation({
    mutationFn: () => api.post("/inbox/admin/notifications/read-all"),
    onSuccess: invalidateAll,
  });

  const pcOnline = summary?.pc_online ?? false;

  return (
    <div className="space-y-5">
      {/* Cabecera + Acciones de sincronización */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl font-extrabold sm:text-2xl text-tinta">
              Bandeja omnicanal · Chats, comentarios y notificaciones
            </h2>
            <span className={`insignia ${pcOnline ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
              <span className={`inline-block h-2 w-2 rounded-full ${pcOnline ? "bg-exito animate-pulse" : "bg-alerta"}`} />
              {pcOnline ? "PC Casa en Línea" : "PC Casa Offline"}
            </span>
          </div>
          <p className="text-sm text-tinta-suave mt-0.5">
            Gestiona el chat web, Facebook Messenger/Marketplace, Instagram Direct y los comentarios de tus publicaciones desde un solo lugar.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primario !py-1.5 !px-3 text-xs font-bold"
            disabled={triggerSync.isPending}
            onClick={() => triggerSync.mutate("all")}
          >
            🔄 Sincronizar todo
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={triggerSync.isPending}
            onClick={() => triggerSync.mutate("messenger")}
          >
            📘 Sync Messenger
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={triggerSync.isPending}
            onClick={() => triggerSync.mutate("instagram_dm")}
          >
            📸 Sync IG DM
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={triggerSync.isPending}
            onClick={() => triggerSync.mutate("comments")}
          >
            💭 Sync Comentarios
          </button>
        </div>
      </div>

      {/* KPIs rápidos */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="panel p-3.5">
          <p className="text-[11px] font-semibold text-tinta-suave">🌐 Chat Web sin leer</p>
          <p className="font-display text-2xl font-extrabold text-morado-texto mt-0.5">
            {summary?.unread_by_channel?.web_chat ?? 0}
          </p>
        </div>
        <div className="panel p-3.5">
          <p className="text-[11px] font-semibold text-tinta-suave">📘 Messenger / Marketplace sin leer</p>
          <p className="font-display text-2xl font-extrabold text-[#1877F2] mt-0.5">
            {summary?.unread_by_channel?.messenger ?? 0}
          </p>
        </div>
        <div className="panel p-3.5">
          <p className="text-[11px] font-semibold text-tinta-suave">📸 Instagram DM sin leer</p>
          <p className="font-display text-2xl font-extrabold text-pink-600 mt-0.5">
            {summary?.unread_by_channel?.instagram_dm ?? 0}
          </p>
        </div>
        <div className="panel p-3.5">
          <p className="text-[11px] font-semibold text-tinta-suave">💭 Comentarios sin leer</p>
          <p className="font-display text-2xl font-extrabold text-amber-600 mt-0.5">
            {summary?.unread_comments ?? 0}
          </p>
        </div>
      </div>

      {aviso && (
        <div className="relative">
          <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="absolute right-2.5 top-2.5 text-xs font-bold opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Sub-pestañas */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-humo pb-2">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSubTab("chats")}
            className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
              subTab === "chats" ? "bg-morado text-white" : "bg-nube-hondo text-tinta hover:bg-morado-tenue"
            }`}
          >
            💬 Chats Generales ({summary?.total_conversations ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("comentarios")}
            className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
              subTab === "comentarios" ? "bg-morado text-white" : "bg-nube-hondo text-tinta hover:bg-morado-tenue"
            }`}
          >
            💭 Comentarios ({summary?.unread_comments ?? 0} nuevos)
          </button>
          <button
            type="button"
            onClick={() => setSubTab("notificaciones")}
            className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
              subTab === "notificaciones" ? "bg-morado text-white" : "bg-nube-hondo text-tinta hover:bg-morado-tenue"
            }`}
          >
            🔔 Notificaciones ({summary?.unread_notifications ?? 0})
          </button>
        </div>

        {subTab !== "notificaciones" && (
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Buscar cliente, producto o texto…"
            className="campo !py-1.5 !text-xs max-w-xs"
          />
        )}
      </div>

      {/* ── SUB-PESTAÑA 1: CHATS GENERALES ───────────────────────────── */}
      {subTab === "chats" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { k: "all", label: "Todos" },
                { k: "web_chat", label: "🌐 Chat Web" },
                { k: "messenger", label: "📘 Messenger & Marketplace" },
                { k: "instagram_dm", label: "📸 Instagram DM" },
              ] as Array<{ k: ChatFilter; label: string }>
            ).map((f) => (
              <button
                key={f.k}
                type="button"
                onClick={() => setChatFilter(f.k)}
                className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors ${
                  chatFilter === f.k
                    ? "border-morado bg-morado-tenue text-morado-texto"
                    : "border-humo bg-superficie text-tinta-suave hover:text-tinta"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Lista de conversaciones */}
            <div className="lg:col-span-5 panel overflow-hidden flex flex-col max-h-[560px]">
              <div className="px-3.5 py-2.5 border-b border-humo text-xs font-bold text-tinta">
                Conversaciones ({convData?.items.length ?? 0})
              </div>
              <div className="divide-y divide-humo overflow-y-auto flex-1">
                {loadingConvs && <div className="p-4"><Cargando texto="Cargando chats" /></div>}
                {!loadingConvs && (convData?.items.length ?? 0) === 0 && (
                  <p className="p-6 text-center text-xs text-tinta-suave">
                    Aún no hay conversaciones aquí. Usa «🔄 Sincronizar todo» o prueba enviando un mensaje desde el chat web.
                  </p>
                )}
                {(convData?.items ?? []).map((c) => {
                  const chip = channelChip(c.channel);
                  const active = selectedConvId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedConvId(c.id)}
                      className={`w-full text-left p-3.5 transition-colors hover:bg-papel/80 ${
                        active ? "bg-morado-tenue/40 border-l-4 border-morado" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${chip.cls}`}>
                          {chip.label}
                        </span>
                        <span className="text-[10px] text-tinta-suave">{fmtTime(c.last_message_at)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1">
                        <p className="font-semibold text-sm text-tinta truncate">{c.customer_name}</p>
                        {c.unread_count > 0 && (
                          <span className="rounded-full bg-alerta px-1.5 py-0.5 text-[10px] font-bold text-white shrink-0">
                            {c.unread_count}
                          </span>
                        )}
                      </div>
                      {c.product_title && (
                        <p className="text-[11px] text-morado-texto font-medium truncate">📚 {c.product_title}</p>
                      )}
                      <p className="text-xs text-tinta-suave truncate mt-0.5">{c.last_message ?? "Sin mensajes aún"}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Hilo abierto */}
            <div className="lg:col-span-7 panel overflow-hidden flex flex-col min-h-[420px] max-h-[560px]">
              {!selectedConvId || !threadData ? (
                <div className="flex-1 flex items-center justify-center p-8 text-center text-xs text-tinta-suave">
                  Selecciona una conversación a la izquierda para leer el historial y responder desde aquí.
                </div>
              ) : (
                <>
                  <div className="px-4 py-3 border-b border-humo flex flex-wrap items-center justify-between gap-2 bg-papel/50">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${channelChip(threadData.conversation.channel).cls}`}>
                          {channelChip(threadData.conversation.channel).label}
                        </span>
                        <p className="font-bold text-sm text-tinta truncate">{threadData.conversation.customer_name}</p>
                      </div>
                      {threadData.conversation.product_title && (
                        <p className="text-[11px] text-morado-texto truncate mt-0.5">
                          📚 Producto: {threadData.conversation.product_title}
                        </p>
                      )}
                    </div>
                    {threadData.conversation.thread_url && (
                      <a
                        href={threadData.conversation.thread_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secundario !py-1 !px-2.5 text-[11px] font-semibold"
                      >
                        Abrir hilo ↗
                      </a>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-nube/40">
                    {threadData.messages.length === 0 ? (
                      <p className="text-xs text-tinta-suave text-center py-6">
                        Conversación detectada. Responde abajo o abre el hilo directo para ver mensajes previos.
                      </p>
                    ) : (
                      threadData.messages.map((m) => {
                        const out = m.direction === "outbound";
                        return (
                          <div key={m.id} className={`flex flex-col ${out ? "items-end" : "items-start"}`}>
                            <div
                              className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                                out
                                  ? "bg-morado text-white rounded-br-sm"
                                  : "bg-superficie border border-humo text-tinta rounded-bl-sm"
                              }`}
                            >
                              <p className="whitespace-pre-wrap break-words">{m.body}</p>
                            </div>
                            <span className="text-[10px] text-tinta-suave mt-0.5 px-1">
                              {m.sender_name} · {fmtTime(m.created_at)}
                              {out && m.delivery_status === "queued" && " · ⏳ En cola PC"}
                              {out && m.delivery_status === "sent" && " · ✓ Enviado"}
                              {out && m.delivery_status === "failed" && ` · ⚠️ Error${m.error_note ? `: ${m.error_note}` : ""}`}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (replyDraft.trim()) sendReply.mutate();
                    }}
                    className="border-t border-humo p-3 bg-superficie flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      placeholder={
                        threadData.conversation.channel === "web_chat"
                          ? "Responder en el chat web…"
                          : "Responder (se enviará vía bot del PC)…"
                      }
                      className="campo !py-2 !text-xs flex-1"
                    />
                    <button
                      type="button"
                      disabled={sugiriendoChat}
                      onClick={async () => {
                        setSugiriendoChat(true);
                        try {
                          const conv = threadData.conversation;
                          const hist = (threadData.messages ?? []).slice(-8).map((m) => ({
                            sender: m.direction === "outbound" ? "tienda" : m.sender_name || conv.customer_name,
                            body: m.body,
                          }));
                          const res = await api.post("/admin/integrations/gemini/suggest-reply", {
                            channel: conv.channel,
                            customer_name: conv.customer_name,
                            product_title: conv.product_title,
                            product_sku: conv.product_sku,
                            messages: hist,
                          });
                          const sug = String(res.data?.reply ?? "").trim();
                          if (sug) setReplyDraft(sug);
                        } catch (e) {
                          setAviso({ tono: "error", texto: mensajeError(e, "No se pudo sugerir respuesta con Gemini.") });
                        } finally {
                          setSugiriendoChat(false);
                        }
                      }}
                      title="Sugerir respuesta con tu API Key de Gemini usando stock/precio real (0 créditos Antigravity)"
                      className="rounded-full bg-morado px-3 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60 shrink-0"
                    >
                      {sugiriendoChat ? "✨…" : "✨ Gemini"}
                    </button>
                    <button
                      type="submit"
                      disabled={sendReply.isPending || !replyDraft.trim()}
                      className="btn btn-primario !py-2 !px-4 text-xs font-bold shrink-0"
                    >
                      {sendReply.isPending ? "Enviando…" : "Enviar"}
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── SUB-PESTAÑA 2: COMENTARIOS EN PUBLICACIONES ──────────────── */}
      {subTab === "comentarios" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {[
              { k: "all", label: "Todos" },
              { k: "instagram", label: "📸 Instagram" },
              { k: "facebook_page", label: "📄 Página FB" },
            ].map((f) => (
              <button
                key={f.k}
                type="button"
                onClick={() => setCommentFilter(f.k)}
                className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors ${
                  commentFilter === f.k
                    ? "border-morado bg-morado-tenue text-morado-texto"
                    : "border-humo bg-superficie text-tinta-suave"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {loadingComments && <Cargando texto="Cargando comentarios" />}
          {!loadingComments && (commentsData?.items.length ?? 0) === 0 && (
            <div className="panel p-8 text-center text-xs text-tinta-suave">
              No hay comentarios guardados aún. Pulsa «💭 Sync Comentarios» para escanear tus publicaciones recientes de Instagram y Página FB.
            </div>
          )}

          <div className="space-y-3">
            {(commentsData?.items ?? []).map((cm) => {
              const chip = channelChip(cm.channel);
              const isReplying = replyingCommentId === cm.id;
              const isEditing = editingCommentId === cm.id;
              return (
                <div key={cm.id} className={`panel p-4 space-y-2.5 ${!cm.is_read ? "border-l-4 border-morado" : ""}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${chip.cls}`}>{chip.label}</span>
                      <span className="font-bold text-tinta">{cm.author_name}</span>
                      {cm.product_title && <span className="text-morado-texto font-medium">· {cm.product_title}</span>}
                      <span className="text-tinta-suave">{fmtTime(cm.commented_at)}</span>
                    </div>
                    {cm.post_url && (
                      <a href={cm.post_url} target="_blank" rel="noopener noreferrer" className="text-[11px] font-semibold text-morado-texto hover:underline">
                        Ver publicación ↗
                      </a>
                    )}
                  </div>

                  <p className="text-sm text-tinta whitespace-pre-wrap">{cm.body}</p>

                  {cm.reply_text && (
                    <div className="rounded-xl bg-nube p-3 border border-humo text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-morado-texto">↩️ Tu respuesta</span>
                        <span className="text-[10px] text-tinta-suave">
                          {cm.reply_status === "sent" && "✓ Publicada"}
                          {cm.reply_status === "queued" && "⏳ En cola PC"}
                          {cm.reply_status === "failed" && "⚠️ Error al publicar"}
                          {cm.edit_status === "queued" && " · ✏️ Edición en cola"}
                          {cm.edit_status === "edited" && " · ✏️ Editado"}
                        </span>
                      </div>
                      <p className="text-tinta">{cm.reply_text}</p>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      className="btn btn-secundario !py-1 !px-2.5 text-xs"
                      onClick={() => {
                        setEditingCommentId(null);
                        setReplyingCommentId(isReplying ? null : cm.id);
                        setCommentReplyDraft(cm.reply_text ?? "");
                      }}
                    >
                      ↩️ Responder
                    </button>
                    {(cm.reply_text || cm.is_own_comment) && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-xs"
                        onClick={() => {
                          setReplyingCommentId(null);
                          const fld = cm.reply_text ? "reply_text" : "body";
                          setEditingField(fld);
                          setEditingCommentId(isEditing ? null : cm.id);
                          setCommentEditDraft(fld === "reply_text" ? (cm.reply_text ?? "") : cm.body);
                        }}
                      >
                        ✏️ Editar {cm.reply_text ? "respuesta" : "comentario"}
                      </button>
                    )}
                  </div>

                  {isReplying && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={commentReplyDraft}
                        onChange={(e) => setCommentReplyDraft(e.target.value)}
                        placeholder={`Responder a ${cm.author_name}…`}
                        className="campo !py-1.5 !text-xs flex-1"
                      />
                      <button
                        type="button"
                        disabled={sugiriendoCommentId === cm.id}
                        onClick={async () => {
                          setSugiriendoCommentId(cm.id);
                          try {
                            const res = await api.post("/admin/integrations/gemini/suggest-reply", {
                              channel: `comentario_${cm.channel}`,
                              customer_name: cm.author_name,
                              product_title: cm.product_title,
                              product_sku: cm.product_sku,
                              messages: [{ sender: cm.author_name, body: cm.body }],
                            });
                            const sug = String(res.data?.reply ?? "").trim();
                            if (sug) setCommentReplyDraft(sug);
                          } catch (e) {
                            setAviso({ tono: "error", texto: mensajeError(e, "No se pudo sugerir respuesta con Gemini.") });
                          } finally {
                            setSugiriendoCommentId(null);
                          }
                        }}
                        title="Sugerir respuesta con Gemini (0 créditos Antigravity)"
                        className="rounded-full bg-morado px-2.5 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60 shrink-0"
                      >
                        {sugiriendoCommentId === cm.id ? "✨…" : "✨ Gemini"}
                      </button>
                      <button
                        type="button"
                        disabled={sendCommentReply.isPending || !commentReplyDraft.trim()}
                        onClick={() => sendCommentReply.mutate({ id: cm.id, text: commentReplyDraft.trim() })}
                        className="btn btn-primario !py-1.5 !px-3 text-xs font-bold"
                      >
                        Publicar
                      </button>
                    </div>
                  )}

                  {isEditing && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={commentEditDraft}
                        onChange={(e) => setCommentEditDraft(e.target.value)}
                        placeholder="Texto editado…"
                        className="campo !py-1.5 !text-xs flex-1"
                      />
                      <button
                        type="button"
                        disabled={editComment.isPending || !commentEditDraft.trim()}
                        onClick={() => editComment.mutate({ id: cm.id, field: editingField, text: commentEditDraft.trim() })}
                        className="btn btn-primario !py-1.5 !px-3 text-xs font-bold"
                      >
                        Guardar edición
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── SUB-PESTAÑA 3: NOTIFICACIONES ────────────────────────────── */}
      {subTab === "notificaciones" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
              disabled={markAllRead.isPending}
              onClick={() => markAllRead.mutate()}
            >
              ✓ Marcar todas como leídas
            </button>
          </div>
          {loadingNotifs && <Cargando texto="Cargando notificaciones" />}
          {!loadingNotifs && (notifsData?.items.length ?? 0) === 0 && (
            <div className="panel p-8 text-center text-xs text-tinta-suave">
              No hay notificaciones pendientes todavía.
            </div>
          )}
          <div className="panel divide-y divide-humo">
            {(notifsData?.items ?? []).map((n) => {
              const chip = channelChip(n.channel);
              return (
                <div key={n.id} className={`p-3.5 flex flex-wrap items-center justify-between gap-3 ${!n.is_read ? "bg-morado-tenue/20" : ""}`}>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${chip.cls}`}>{chip.label}</span>
                      <p className="text-sm font-bold text-tinta">{n.title}</p>
                      <span className="text-[10px] text-tinta-suave">{fmtTime(n.created_at)}</span>
                    </div>
                    {n.body && <p className="text-xs text-tinta-suave truncate max-w-2xl">{n.body}</p>}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    {n.kind === "message" && n.ref_id && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-xs"
                        onClick={() => {
                          setSelectedConvId(n.ref_id);
                          setSubTab("chats");
                        }}
                      >
                        Abrir chat
                      </button>
                    )}
                    {n.kind === "comment" && (
                      <button
                        type="button"
                        className="btn btn-secundario !py-1 !px-2.5 text-xs"
                        onClick={() => setSubTab("comentarios")}
                      >
                        Ver comentario
                      </button>
                    )}
                    {n.link_url && (
                      <a href={n.link_url} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1 !px-2.5 text-xs">
                        Post ↗
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
