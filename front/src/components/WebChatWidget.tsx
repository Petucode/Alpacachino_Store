import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { api } from "../api/client";
import { useAuth } from "../store/auth";

interface ChatMsg {
  id: number;
  direction: "inbound" | "outbound";
  sender_name: string;
  body: string;
  delivery_status: string;
  created_at: string | null;
}

const SESSION_KEY = "alpacachino_web_chat_session";

function getOrCreateSessionId(): string {
  try {
    let sid = localStorage.getItem(SESSION_KEY);
    if (!sid) {
      sid = `web-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-6)}`;
      localStorage.setItem(SESSION_KEY, sid);
    }
    return sid;
  } catch {
    return `web-${Date.now().toString(36)}`;
  }
}

export default function WebChatWidget() {
  const { user } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [sessionId] = useState<string>(() => getOrCreateSessionId());
  const [name, setName] = useState<string>(user?.username ?? "");
  const [email, setEmail] = useState<string>(user?.email ?? "");
  const [started, setStarted] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // Detectar si está en una página de producto para pasar contexto automático
  const productMatch = location.pathname.match(/^\/producto\/([^/]+)/);
  const productContextSku = productMatch ? decodeURIComponent(productMatch[1]) : undefined;

  useEffect(() => {
    if (user?.username && !name) setName(user.username);
    if (user?.email && !email) setEmail(user.email);
  }, [user, name, email]);

  const loadMessages = async () => {
    try {
      const res = await api.get(`/inbox/web-chat/${encodeURIComponent(sessionId)}/messages`);
      const list = (res.data?.messages ?? []) as ChatMsg[];
      setMessages(list);
      if (list.length > 0) setStarted(true);
    } catch {
      // Silencioso en polling
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadMessages();
    const t = setInterval(() => {
      void loadMessages();
    }, 4000);
    return () => clearInterval(t);
  }, [open, sessionId]);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, open]);

  const startAndSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    try {
      if (!started) {
        await api.post("/inbox/web-chat/start", {
          session_id: sessionId,
          customer_name: name.trim() || "Visitante Web",
          customer_email: email.trim() || undefined,
          product_sku: productContextSku,
        });
        setStarted(true);
      }
      await api.post(`/inbox/web-chat/${encodeURIComponent(sessionId)}/messages`, {
        body: text,
        sender_name: name.trim() || "Visitante Web",
        product_sku: productContextSku,
      });
      setDraft("");
      await loadMessages();
    } catch {
      setError("No se pudo enviar tu mensaje. Intenta nuevamente.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {open && (
        <div className="fixed bottom-36 right-5 z-50 w-[calc(100vw-2.5rem)] max-w-sm rounded-2xl border border-humo bg-superficie shadow-2xl overflow-hidden flex flex-col max-h-[70vh]">
          <div className="bg-morado px-4 py-3 text-white flex items-center justify-between gap-2">
            <div>
              <p className="font-display text-sm font-extrabold leading-tight">💬 Chat AlpacachinoStore</p>
              <p className="text-[11px] text-white/80">Respondemos consultas de stock, tomos y envíos</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Cerrar chat"
              className="rounded-full px-2 py-1 text-xs font-bold hover:bg-white/20"
            >
              ✕
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5 bg-papel/60 min-h-[200px]">
            {messages.length === 0 ? (
              <div className="rounded-xl border border-humo bg-superficie p-3 text-xs text-tinta-suave space-y-2">
                <p className="font-semibold text-tinta">¡Hola! ¿En qué manga o cómic te podemos ayudar?</p>
                {!user && (
                  <div className="space-y-1.5 pt-1">
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Tu nombre (opcional)"
                      className="campo !py-1.5 !text-xs"
                    />
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Tu correo (opcional)"
                      className="campo !py-1.5 !text-xs"
                    />
                  </div>
                )}
              </div>
            ) : (
              messages.map((m) => {
                const mine = m.direction === "inbound";
                return (
                  <div key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3 py-2 text-xs leading-relaxed ${
                        mine
                          ? "bg-morado text-white rounded-br-sm"
                          : "bg-superficie border border-humo text-tinta rounded-bl-sm"
                      }`}
                    >
                      <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    </div>
                    <span className="mt-0.5 text-[10px] text-tinta-suave px-1">
                      {mine ? "Tú" : m.sender_name}
                      {m.created_at
                        ? ` · ${new Date(m.created_at).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" })}`
                        : ""}
                    </span>
                  </div>
                );
              })
            )}
            <div ref={endRef} />
          </div>

          {error && <p className="px-3 py-1.5 text-[11px] bg-alerta-tenue text-alerta">{error}</p>}

          <form onSubmit={(e) => void startAndSend(e)} className="border-t border-humo p-2.5 bg-superficie flex items-center gap-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Escribe tu mensaje…"
              className="campo !py-2 !text-xs flex-1"
              maxLength={2000}
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="btn btn-primario !py-2 !px-3.5 text-xs font-bold shrink-0"
            >
              {sending ? "…" : "Enviar"}
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Abrir chat de soporte"
        title="Chatear con AlpacachinoStore"
        className="fixed bottom-20 right-5 z-40 flex items-center gap-2 rounded-full bg-morado px-4 py-2.5 text-sm font-bold text-white shadow-lg transition-transform hover:scale-105 hover:bg-morado-hondo"
      >
        <span>{open ? "✕" : "💬"}</span>
        <span className="hidden sm:inline">{open ? "Cerrar" : "Chat"}</span>
      </button>
    </>
  );
}
