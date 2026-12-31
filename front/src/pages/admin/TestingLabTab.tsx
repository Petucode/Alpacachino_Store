import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface TestCheck {
  id: string;
  label: string;
  category: string;
  status: "pass" | "warn" | "fail";
  latency_ms: number;
  detail: string;
}

interface SuiteResult {
  ok: boolean;
  status: "pass" | "warn" | "fail";
  passed: number;
  warned: number;
  failed: number;
  total_ms: number;
  summary: string;
  checks: TestCheck[];
}

interface AgentItem {
  id: string;
  code: string;
  name: string;
  role: string;
  trigger_event: string;
  webhook_path: string;
}

interface ActionItem {
  action: string;
  category?: string;
  description: string;
  mutating: boolean;
  example: { action: string; params: Record<string, unknown> };
}

interface HistoryRow {
  id: number;
  kind: string;
  target: string;
  status: string;
  passed_count: number;
  failed_count: number;
  latency_ms: number;
  summary: string;
  created_at: string | null;
}

interface TestingOverview {
  agents: AgentItem[];
  context_scopes: string[];
  actions: ActionItem[];
  history: HistoryRow[];
}

interface SimResult {
  ok: boolean;
  agent_id: string;
  mode: string;
  latency_ms: number;
  steps_trace: Array<{ step: string; status: string; detail: string }>;
  generated_text: string;
  routed_to: string;
  self_tg_sent: boolean;
  webhook_status: string | null;
}

export default function TestingLabTab() {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<"suite" | "agents" | "console" | "history">("suite");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  // Suite state
  const [suiteRes, setSuiteRes] = useState<SuiteResult | null>(null);

  // Agent simulator state
  const [agentId, setAgentId] = useState("agent_sales_omnichannel");
  const [simMode, setSimMode] = useState<"preview" | "send_self_tg" | "trigger_n8n_webhook">("preview");
  const [useGemini, setUseGemini] = useState(true);
  const [simChannel, setSimChannel] = useState("messenger");
  const [simMessage, setSimMessage] = useState("Hola! ¿Tienes disponible este tomo y cuánto sale envío a Viña del Mar?");
  const [simRegion, setSimRegion] = useState("Valparaíso");
  const [simCommune, setSimCommune] = useState("Viña del Mar");
  const [simSku, setSimSku] = useState("");
  const [simPermuta, setSimPermuta] = useState("Ofrezco Berserk Tomo 1 y 2 Ivrea en buen estado");
  const [simRating, setSimRating] = useState(5);
  const [simComment, setSimComment] = useState("Excelente atención y mangas impecables.");
  const [simRes, setSimRes] = useState<SimResult | null>(null);

  // Mini-Bruno console state
  const [consoleKind, setConsoleKind] = useState<"context" | "action">("context");
  const [consoleTarget, setConsoleTarget] = useState("integrations_health");
  const [consoleParams, setConsoleParams] = useState('{\n  "limit": 10\n}');
  const [confirmMutating, setConfirmMutating] = useState(false);
  const [consoleRes, setConsoleRes] = useState<{ latency_ms: number; result: unknown } | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-testing-overview"],
    queryFn: async () => (await api.get("/admin/testing/overview")).data as TestingOverview,
    refetchInterval: 25000,
  });

  const selectedAction = useMemo(
    () => (data?.actions ?? []).find((a) => a.action === consoleTarget),
    [data?.actions, consoleTarget],
  );

  const suiteMut = useMutation({
    mutationFn: async () => (await api.post("/admin/testing/run-suite")).data as SuiteResult,
    onSuccess: (r) => {
      setSuiteRes(r);
      setAviso({ tono: r.failed === 0 ? "ok" : "error", texto: `Suite ejecutada: ${r.summary}` });
      qc.invalidateQueries({ queryKey: ["admin-testing-overview"] });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "No se pudo ejecutar la suite.") }),
  });

  const simMut = useMutation({
    mutationFn: async () => {
      const inputs: Record<string, unknown> = {
        channel: simChannel,
        message: simMessage,
        dest_region: simRegion,
        dest_commune: simCommune,
        product_sku: simSku || undefined,
        offered_summary: simPermuta,
        rating: simRating,
        comment: simComment,
      };
      return (
        await api.post("/admin/testing/simulate-agent", {
          agent_id: agentId,
          mode: simMode,
          use_gemini: useGemini,
          inputs,
        })
      ).data as SimResult;
    },
    onSuccess: (r) => {
      setSimRes(r);
      setAviso({
        tono: "ok",
        texto:
          r.self_tg_sent
            ? "✅ Simulación lista y copia enviada a tu Telegram @Petuflash."
            : r.webhook_status
              ? `✅ Simulación lista y evento emitido (${r.webhook_status}).`
              : "✅ Simulación segura lista (0 cambios en producción).",
      });
      qc.invalidateQueries({ queryKey: ["admin-testing-overview"] });
    },
    onError: (err) => setAviso({ tono: "error", texto: mensajeError(err, "Error simulando agente.") }),
  });

  const consoleMut = useMutation({
    mutationFn: async () => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(consoleParams || "{}");
      } catch {
        throw new Error("El JSON de parámetros no es válido.");
      }
      return (
        await api.post("/admin/testing/run-action", {
          kind: consoleKind,
          target: consoleTarget,
          params: parsed,
          confirm_mutating: confirmMutating,
        })
      ).data as { latency_ms: number; result: unknown };
    },
    onSuccess: (r) => {
      setConsoleRes(r);
      setAviso({ tono: "ok", texto: `Ejecutado OK en ${r.latency_ms} ms.` });
      qc.invalidateQueries({ queryKey: ["admin-testing-overview"] });
    },
    onError: (err) =>
      setAviso({
        tono: "error",
        texto: err instanceof Error && err.message.includes("JSON") ? err.message : mensajeError(err, "Error ejecutando función."),
      }),
  });

  const handleConsoleKindChange = (k: "context" | "action") => {
    setConsoleKind(k);
    setConfirmMutating(false);
    setConsoleRes(null);
    if (k === "context") {
      setConsoleTarget("integrations_health");
      setConsoleParams('{\n  "limit": 10\n}');
    } else {
      const first = data?.actions?.[0];
      if (first) {
        setConsoleTarget(first.action);
        setConsoleParams(JSON.stringify(first.example?.params ?? {}, null, 2));
      }
    }
  };

  const handleActionSelect = (actName: string) => {
    setConsoleTarget(actName);
    setConfirmMutating(false);
    const found = (data?.actions ?? []).find((a) => a.action === actName);
    if (found) {
      setConsoleParams(JSON.stringify(found.example?.params ?? {}, null, 2));
    }
  };

  if (isLoading) return <p className="text-sm text-tinta-suave">Cargando zona de testeos…</p>;
  if (error || !data) return <p className="text-sm text-alerta">No se pudo cargar la zona de testeos.</p>;

  const statusBadge = (st: string) =>
    st === "pass" || st === "ok"
      ? "bg-exito-tenue text-exito"
      : st === "warn"
        ? "bg-amber-100 text-amber-800"
        : "bg-alerta-tenue text-alerta";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-extrabold text-tinta sm:text-2xl">
            🧪 Zona de Testeos & QA (Sin Postman)
          </h2>
          <p className="text-xs sm:text-sm text-tinta-suave">
            Prueba automática del stack, simulador seguro de los 6 agentes IA y consola tipo Mini-Bruno para las 30 funciones y 10 scopes.
          </p>
        </div>
        <button
          type="button"
          disabled={suiteMut.isPending}
          onClick={() => {
            setSubTab("suite");
            suiteMut.mutate();
          }}
          className="btn btn-primario !py-2 !px-4 text-xs"
        >
          {suiteMut.isPending ? "Ejecutando 12 checks…" : "⚡ Ejecutar Suite (12 tests)"}
        </button>
      </div>

      {aviso && <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>}

      <div className="flex flex-wrap gap-2 border-b border-humo">
        {[
          { id: "suite" as const, label: "⚡ Suite Automática (12)" },
          { id: "agents" as const, label: "🤖 Simulador de Agentes" },
          { id: "console" as const, label: "🧰 Consola Mini-Bruno" },
          { id: "history" as const, label: `📜 Historial QA (${data.history.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-4 py-2 text-xs sm:text-sm font-semibold border-b-2 transition-colors ${
              subTab === t.id ? "border-morado text-morado-texto" : "border-transparent text-tinta-suave hover:text-tinta"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── SUITE AUTOMÁTICA ────────────────────────────────── */}
      {subTab === "suite" && (
        <div className="space-y-4">
          {!suiteRes ? (
            <div className="panel p-6 border border-humo text-center space-y-3">
              <p className="text-sm text-tinta font-semibold">
                Ejecuta 12 verificaciones seguras en 1 clic (DB, catálogo, 6 grafos n8n, Blue Express, Starken, Buscalibre, puentes locales y Gemini).
              </p>
              <p className="text-xs text-tinta-suave">
                No envía mensajes a clientes, no modifica stock y consume 0 créditos de Gemini/Antigravity.
              </p>
              <button
                type="button"
                disabled={suiteMut.isPending}
                onClick={() => suiteMut.mutate()}
                className="btn btn-primario !py-2 !px-5 text-xs"
              >
                {suiteMut.isPending ? "Ejecutando…" : "⚡ Correr Suite Ahora"}
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="panel p-3 border border-humo">
                  <p className="text-2xl font-black text-exito">{suiteRes.passed}</p>
                  <p className="text-[11px] text-tinta-suave">Pasaron</p>
                </div>
                <div className="panel p-3 border border-humo">
                  <p className="text-2xl font-black text-amber-600">{suiteRes.warned}</p>
                  <p className="text-[11px] text-tinta-suave">Avisos</p>
                </div>
                <div className="panel p-3 border border-humo">
                  <p className="text-2xl font-black text-alerta">{suiteRes.failed}</p>
                  <p className="text-[11px] text-tinta-suave">Fallos</p>
                </div>
                <div className="panel p-3 border border-humo">
                  <p className="text-2xl font-black text-tinta">{suiteRes.total_ms} ms</p>
                  <p className="text-[11px] text-tinta-suave">Duración total</p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-humo panel">
                <table className="w-full text-xs">
                  <thead className="bg-nube/70 text-tinta-suave">
                    <tr>
                      <th className="p-2.5 text-left">Test</th>
                      <th className="p-2.5 text-left">Área</th>
                      <th className="p-2.5 text-center">Estado</th>
                      <th className="p-2.5 text-left">Detalle</th>
                      <th className="p-2.5 text-right">Latencia</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-humo">
                    {suiteRes.checks.map((c) => (
                      <tr key={c.id}>
                        <td className="p-2.5 font-semibold text-tinta">{c.label}</td>
                        <td className="p-2.5 text-tinta-suave">{c.category}</td>
                        <td className="p-2.5 text-center">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge(c.status)}`}>
                            {c.status}
                          </span>
                        </td>
                        <td className="p-2.5 text-tinta-suave">{c.detail}</td>
                        <td className="p-2.5 text-right text-tinta-suave whitespace-nowrap">{c.latency_ms} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── SIMULADOR SEGURO DE AGENTES ─────────────────────── */}
      {subTab === "agents" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="panel p-5 border border-humo space-y-4 text-xs">
            <h3 className="font-display text-base font-extrabold text-tinta">Configurar simulación</h3>

            <div>
              <label className="font-semibold text-tinta-suave">Agente a probar</label>
              <select
                className="campo mt-1 !text-xs"
                value={agentId}
                onChange={(e) => {
                  setAgentId(e.target.value);
                  setSimRes(null);
                }}
              >
                {data.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="font-semibold text-tinta-suave">Modo de seguridad</label>
              <select className="campo mt-1 !text-xs" value={simMode} onChange={(e) => setSimMode(e.target.value as typeof simMode)}>
                <option value="preview">👁 Solo vista previa (100% seguro, no envía nada)</option>
                <option value="send_self_tg">✈️ Vista previa + enviarme copia a @Petuflash (Telegram)</option>
                <option value="trigger_n8n_webhook">⚡ Disparar webhook real en n8n</option>
              </select>
            </div>

            {agentId === "agent_sales_omnichannel" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="font-semibold text-tinta-suave">Canal simulado</label>
                    <select className="campo mt-1 !text-xs" value={simChannel} onChange={(e) => setSimChannel(e.target.value)}>
                      <option value="web_chat">Chat Web</option>
                      <option value="messenger">FB Marketplace / Messenger</option>
                      <option value="instagram_dm">Instagram DM</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="telegram">Telegram</option>
                      <option value="email">Correo</option>
                    </select>
                  </div>
                  <div>
                    <label className="font-semibold text-tinta-suave">SKU (opcional)</label>
                    <input className="campo mt-1 !text-xs font-mono" value={simSku} onChange={(e) => setSimSku(e.target.value)} placeholder="ALP-0243" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="font-semibold text-tinta-suave">Región destino</label>
                    <input className="campo mt-1 !text-xs" value={simRegion} onChange={(e) => setSimRegion(e.target.value)} />
                  </div>
                  <div>
                    <label className="font-semibold text-tinta-suave">Comuna destino</label>
                    <input className="campo mt-1 !text-xs" value={simCommune} onChange={(e) => setSimCommune(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="font-semibold text-tinta-suave">Mensaje del cliente</label>
                  <textarea className="campo mt-1 !text-xs min-h-[70px]" value={simMessage} onChange={(e) => setSimMessage(e.target.value)} />
                </div>
              </div>
            )}

            {(agentId === "agent_sold_post_sale" || agentId === "agent_catalog_launcher") && (
              <div>
                <label className="font-semibold text-tinta-suave">SKU de prueba (opcional)</label>
                <input className="campo mt-1 !text-xs font-mono" value={simSku} onChange={(e) => setSimSku(e.target.value)} placeholder="Vacío = último producto activo" />
              </div>
            )}

            {agentId === "agent_permuta_evaluator" && (
              <div>
                <label className="font-semibold text-tinta-suave">Oferta de permuta simulada</label>
                <textarea className="campo mt-1 !text-xs min-h-[64px]" value={simPermuta} onChange={(e) => setSimPermuta(e.target.value)} />
              </div>
            )}

            {agentId === "agent_reputation_reviews" && (
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="font-semibold text-tinta-suave">Estrellas</label>
                  <select className="campo mt-1 !text-xs" value={simRating} onChange={(e) => setSimRating(Number(e.target.value))}>
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>{n}★</option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="font-semibold text-tinta-suave">Comentario</label>
                  <input className="campo mt-1 !text-xs" value={simComment} onChange={(e) => setSimComment(e.target.value)} />
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-tinta cursor-pointer">
              <input type="checkbox" checked={useGemini} onChange={(e) => setUseGemini(e.target.checked)} />
              Usar Gemini IA real para redactar la respuesta (0 créditos Antigravity)
            </label>

            <button
              type="button"
              disabled={simMut.isPending}
              onClick={() => simMut.mutate()}
              className="btn btn-primario !py-2 !px-4 text-xs w-full"
            >
              {simMut.isPending ? "Simulando…" : "▶ Probar Agente Ahora"}
            </button>
          </div>

          <div className="panel p-5 border border-humo space-y-4 text-xs">
            <h3 className="font-display text-base font-extrabold text-tinta">Resultado de la simulación</h3>
            {!simRes ? (
              <p className="text-tinta-suave py-8 text-center">
                Elige un agente a la izquierda y pulsa <b>Probar Agente Ahora</b> para ver su razonamiento paso a paso y el texto exacto que enviaría.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-exito-tenue text-exito px-2.5 py-0.5 font-bold">
                    Ruta: {simRes.routed_to}
                  </span>
                  <span className="text-tinta-suave">{simRes.latency_ms} ms</span>
                </div>

                <div className="space-y-2">
                  {simRes.steps_trace.map((s, idx) => (
                    <div key={idx} className="rounded-lg border border-humo bg-nube/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-tinta">{s.step}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge(s.status)}`}>
                          {s.status}
                        </span>
                      </div>
                      <p className="text-tinta-suave mt-0.5">{s.detail}</p>
                    </div>
                  ))}
                </div>

                <div className="space-y-1">
                  <p className="font-bold text-tinta">Salida generada:</p>
                  <pre className="rounded-xl border border-humo bg-nube/40 p-3 whitespace-pre-wrap font-sans text-xs text-tinta leading-relaxed">
                    {simRes.generated_text}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── CONSOLA MINI-BRUNO ──────────────────────────────── */}
      {subTab === "console" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          <div className="panel p-5 border border-humo space-y-4">
            <h3 className="font-display text-base font-extrabold text-tinta">Consola de funciones (Mini-Bruno)</h3>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleConsoleKindChange("context")}
                className={`btn !py-1.5 !px-3 text-xs flex-1 ${consoleKind === "context" ? "btn-primario" : "btn-secundario"}`}
              >
                GET · Contexto ({data.context_scopes.length})
              </button>
              <button
                type="button"
                onClick={() => handleConsoleKindChange("action")}
                className={`btn !py-1.5 !px-3 text-xs flex-1 ${consoleKind === "action" ? "btn-primario" : "btn-secundario"}`}
              >
                POST · Acción ({data.actions.length})
              </button>
            </div>

            {consoleKind === "context" ? (
              <div>
                <label className="font-semibold text-tinta-suave">Scope</label>
                <select className="campo mt-1 font-mono !text-xs" value={consoleTarget} onChange={(e) => setConsoleTarget(e.target.value)}>
                  {data.context_scopes.map((sc) => (
                    <option key={sc} value={sc}>{sc}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="font-semibold text-tinta-suave">Acción</label>
                <select className="campo mt-1 font-mono !text-xs" value={consoleTarget} onChange={(e) => handleActionSelect(e.target.value)}>
                  {data.actions.map((a) => (
                    <option key={a.action} value={a.action}>
                      {a.mutating ? "⚠️ " : ""}{a.action} ({a.category || "hub"})
                    </option>
                  ))}
                </select>
                {selectedAction && <p className="text-[11px] text-tinta-suave mt-1">{selectedAction.description}</p>}
              </div>
            )}

            <div>
              <label className="font-semibold text-tinta-suave">Parámetros (JSON)</label>
              <textarea
                className="campo mt-1 font-mono text-[11px] min-h-[140px]"
                value={consoleParams}
                onChange={(e) => setConsoleParams(e.target.value)}
              />
            </div>

            {consoleKind === "action" && selectedAction?.mutating && (
              <label className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-amber-900 cursor-pointer">
                <input type="checkbox" checked={confirmMutating} onChange={(e) => setConfirmMutating(e.target.checked)} />
                <span>Confirmo ejecutar acción real (puede modificar datos o enviar mensajes).</span>
              </label>
            )}

            <button
              type="button"
              disabled={consoleMut.isPending || (consoleKind === "action" && Boolean(selectedAction?.mutating) && !confirmMutating)}
              onClick={() => consoleMut.mutate()}
              className="btn btn-primario !py-2 !px-4 text-xs w-full"
            >
              {consoleMut.isPending ? "Ejecutando…" : "▶ Ejecutar Prueba"}
            </button>
          </div>

          <div className="panel p-5 border border-humo space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-tinta">Respuesta</h3>
              {consoleRes && <span className="text-tinta-suave">{consoleRes.latency_ms} ms</span>}
            </div>
            {!consoleRes ? (
              <p className="text-tinta-suave py-8 text-center">Ejecuta una consulta o acción para ver el JSON de respuesta aquí.</p>
            ) : (
              <pre className="rounded-xl border border-humo bg-nube/40 p-3 font-mono text-[11px] overflow-auto max-h-[380px] text-tinta">
                {JSON.stringify(consoleRes.result, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* ── HISTORIAL QA ────────────────────────────────────── */}
      {subTab === "history" && (
        <div className="panel p-5 border border-humo">
          {data.history.length === 0 ? (
            <p className="text-xs text-tinta-suave py-6 text-center">Aún no hay pruebas registradas.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-humo">
              <table className="w-full text-xs">
                <thead className="bg-nube/70 text-tinta-suave">
                  <tr>
                    <th className="p-2 text-left">Fecha</th>
                    <th className="p-2 text-left">Tipo</th>
                    <th className="p-2 text-left">Objetivo</th>
                    <th className="p-2 text-center">Estado</th>
                    <th className="p-2 text-left">Resumen</th>
                    <th className="p-2 text-right">Latencia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-humo">
                  {data.history.map((h) => (
                    <tr key={h.id}>
                      <td className="p-2 whitespace-nowrap text-tinta-suave">
                        {h.created_at ? new Date(h.created_at).toLocaleString("es-CL") : "—"}
                      </td>
                      <td className="p-2 font-mono text-[11px] text-tinta-suave">{h.kind}</td>
                      <td className="p-2 font-semibold text-tinta">{h.target}</td>
                      <td className="p-2 text-center">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge(h.status)}`}>
                          {h.status}
                        </span>
                      </td>
                      <td className="p-2 text-tinta-suave">{h.summary}</td>
                      <td className="p-2 text-right text-tinta-suave">{h.latency_ms} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
