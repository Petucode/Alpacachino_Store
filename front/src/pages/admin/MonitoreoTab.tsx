import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

/* ── Tipos ─────────────────────────────────────────────────── */

type MonitorChannel = "marketplace" | "instagram" | "facebook_page" | "tiktok" | "yapo" | "pulga";

interface RemoteBotLiveInfo {
  pid?: number | null;
  daemon_state?: string;
  state?: string;
  paused?: boolean;
  tanda_num?: number;
  tanda_index?: number;
  tanda_total?: number;
  current_id?: number | string | null;
  current_sku?: string;
  current_title?: string;
  current_price?: number;
  detail?: string;
  wait_reason?: string;
  wait_remaining_sec?: number;
  wait_total_sec?: number;
  live_frame_url?: string;
  live_frame_caption?: string;
  live_frame_at?: string;
  updated_at?: string;
}

interface RemoteBotStats {
  total_posts?: number;
  published_total?: number;
  skipped_total?: number;
  pending_total?: number;
  delete_pending?: number;
  edit_pending?: number;
  published_24h?: number;
  val_published?: number;
  val_total?: number;
  val_pending?: number;
}

interface RemoteBotConfig {
  perfil_activo?: string;
  limites_seguridad?: {
    max_por_tanda?: number;
    max_por_dia_24h?: number;
    descanso_entre_tandas_min_minutos?: number;
    descanso_entre_tandas_max_minutos?: number;
    espera_entre_publicaciones_min?: number;
    espera_entre_publicaciones_max?: number;
  };
  grupos_facebook?: {
    activar_publicacion_en_grupos?: boolean;
    max_grupos_por_publicacion_min?: number;
    max_grupos_por_publicacion_max?: number;
  };
}

interface ChannelBotConfig {
  perfil_activo?: string;
  max_por_dia_24h?: number;
  delay_min_sec?: number;
  delay_max_sec?: number;
  break_every_n?: number;
  break_min_sec?: number;
  break_max_sec?: number;
}

interface ChannelBotTelemetry {
  alive?: boolean;
  live?: RemoteBotLiveInfo;
  config?: ChannelBotConfig;
  stats?: RemoteBotStats;
  recent_published?: Array<{ sku: string; title: string; url?: string | null; published_at: string }>;
  next_pending?: Array<{ sku: string; title: string; price: number }>;
  log_tail?: string[];
}

interface RemoteBotTelemetry {
  alive?: boolean;
  live?: RemoteBotLiveInfo;
  config?: RemoteBotConfig;
  stats?: RemoteBotStats;
  recent_published?: Array<{ id: number; title: string; price: number; published_at: string; groups?: number; groups_count?: number }>;
  next_pending?: Array<{ id: number; sku?: string; title: string; price: number }>;
  top_groups?: Array<[string, number]>;
  log_tail?: string[];
  instagram?: ChannelBotTelemetry;
  facebook_page?: ChannelBotTelemetry;
  tiktok?: ChannelBotTelemetry;
  yapo?: ChannelBotTelemetry;
  pulga?: ChannelBotTelemetry;
}

interface RemoteBotStateResponse {
  pc_online: boolean;
  heartbeat_at: string | null;
  live_frame_url: string | null;
  telemetry: RemoteBotTelemetry;
}

const REMOTE_PRESETS: Record<
  "conservador" | "equilibrado" | "rapido",
  {
    label: string;
    desc: string;
    limites_seguridad: NonNullable<RemoteBotConfig["limites_seguridad"]>;
    grupos_facebook: NonNullable<RemoteBotConfig["grupos_facebook"]>;
  }
> = {
  conservador: {
    label: "🐢 Conservador",
    desc: "12/tanda · máx 24/día · espera 70-120s",
    limites_seguridad: {
      max_por_tanda: 12,
      max_por_dia_24h: 24,
      descanso_entre_tandas_min_minutos: 120,
      descanso_entre_tandas_max_minutos: 180,
      espera_entre_publicaciones_min: 70,
      espera_entre_publicaciones_max: 120,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 8, max_grupos_por_publicacion_max: 12 },
  },
  equilibrado: {
    label: "⚖️ Equilibrado (Recomendado)",
    desc: "18/tanda · máx 55/día · espera 42-75s",
    limites_seguridad: {
      max_por_tanda: 18,
      max_por_dia_24h: 55,
      descanso_entre_tandas_min_minutos: 25,
      descanso_entre_tandas_max_minutos: 40,
      espera_entre_publicaciones_min: 42,
      espera_entre_publicaciones_max: 75,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 6, max_grupos_por_publicacion_max: 10 },
  },
  rapido: {
    label: "⚡ Rápido / Demo",
    desc: "25/tanda · máx 85/día · espera 28-48s",
    limites_seguridad: {
      max_por_tanda: 25,
      max_por_dia_24h: 85,
      descanso_entre_tandas_min_minutos: 10,
      descanso_entre_tandas_max_minutos: 18,
      espera_entre_publicaciones_min: 28,
      espera_entre_publicaciones_max: 48,
    },
    grupos_facebook: { activar_publicacion_en_grupos: true, max_grupos_por_publicacion_min: 4, max_grupos_por_publicacion_max: 7 },
  },
};

const CHANNEL_PRESETS: Record<
  "conservador" | "equilibrado" | "rapido",
  { label: string; desc: string; config: Required<ChannelBotConfig> }
> = {
  conservador: {
    label: "🐢 Conservador",
    desc: "Máx 20/día · espera 120-210s · descanso cada 4",
    config: {
      perfil_activo: "conservador",
      max_por_dia_24h: 20,
      delay_min_sec: 120,
      delay_max_sec: 210,
      break_every_n: 4,
      break_min_sec: 240,
      break_max_sec: 420,
    },
  },
  equilibrado: {
    label: "⚖️ Equilibrado (Recomendado)",
    desc: "Sin tope diario · espera 80-140s · descanso cada 6",
    config: {
      perfil_activo: "equilibrado",
      max_por_dia_24h: 0,
      delay_min_sec: 80,
      delay_max_sec: 140,
      break_every_n: 6,
      break_min_sec: 180,
      break_max_sec: 300,
    },
  },
  rapido: {
    label: "⚡ Rápido / Demo",
    desc: "Sin tope diario · espera 40-75s · descanso cada 10",
    config: {
      perfil_activo: "rapido",
      max_por_dia_24h: 0,
      delay_min_sec: 40,
      delay_max_sec: 75,
      break_every_n: 10,
      break_min_sec: 120,
      break_max_sec: 210,
    },
  },
};

function formatWaitSeconds(sec?: number): string {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
  return `${String(m).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
}

function stateBadgeClass(state: string): string {
  if (state === "PUBLICANDO" || state === "ACTIVO" || state === "EDITANDO" || state === "BORRANDO") {
    return "bg-exito-tenue text-exito";
  }
  if (state === "ENFRIAMIENTO" || state === "ENFRIANDO" || state === "DESCANSANDO" || state === "LIMITE_24H") {
    return "bg-amber-500/15 text-amber-700";
  }
  if (state === "PAUSADO" || state === "EN_REPOSO") {
    return "bg-morado-tenue text-morado-texto";
  }
  if (state === "PAUSADO_SEGURIDAD") {
    return "bg-alerta-tenue text-alerta";
  }
  return "bg-nube-hondo text-tinta-suave";
}

/* ── Componente principal de la pestaña Monitoreo ──────────── */

export default function MonitoreoTab() {
  const qc = useQueryClient();
  const [canal, setCanal] = useState<MonitorChannel>("marketplace");
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);

  const { data: botData, isLoading } = useQuery({
    queryKey: ["admin-marketplace-bot-state"],
    queryFn: async () => {
      const res = await api.get("/admin/integrations/marketplace-bot/state");
      return res.data as RemoteBotStateResponse;
    },
    refetchInterval: 3000,
  });

  const sendCommand = async (type: string, payload?: Record<string, unknown>, label?: string) => {
    try {
      await api.post("/admin/integrations/marketplace-bot/command", { type, payload: payload ?? {} });
      setAviso({ tono: "ok", texto: label ?? `Comando remoto «${type}» enviado al PC de casa.` });
      setTimeout(() => qc.invalidateQueries({ queryKey: ["admin-marketplace-bot-state"] }), 1800);
      return true;
    } catch (err) {
      setAviso({ tono: "error", texto: mensajeError(err, "No se pudo enviar el comando remoto al bot.") });
      return false;
    }
  };

  const pcOnline = botData?.pc_online ?? false;
  const tel = botData?.telemetry ?? {};
  const mpAlive = Boolean(tel.alive);
  const mpState = mpAlive ? (tel.live?.daemon_state ?? "ACTIVO") : "DETENIDO";
  const mpPub = tel.stats?.published_total ?? 0;
  const mpPend = tel.stats?.pending_total ?? 0;

  const igTel = tel.instagram ?? {};
  const igAlive = Boolean(igTel.alive);
  const igState = igAlive ? (igTel.live?.state ?? "ACTIVO") : "DETENIDO";
  const igPub = igTel.stats?.published_total ?? 0;
  const igPend = igTel.stats?.pending_total ?? 0;

  const fpTel = tel.facebook_page ?? {};
  const fpAlive = Boolean(fpTel.alive);
  const fpState = fpAlive ? (fpTel.live?.state ?? "ACTIVO") : "DETENIDO";
  const fpPub = fpTel.stats?.published_total ?? 0;
  const fpPend = fpTel.stats?.pending_total ?? 0;

  const ttTel = tel.tiktok ?? {};
  const ttAlive = Boolean(ttTel.alive);
  const ttState = ttAlive ? (ttTel.live?.state ?? "ACTIVO") : "DETENIDO";
  const ttPub = ttTel.stats?.published_total ?? 0;
  const ttPend = ttTel.stats?.pending_total ?? 0;

  const ypTel = tel.yapo ?? {};
  const ypAlive = Boolean(ypTel.alive);
  const ypState = ypAlive ? (ypTel.live?.state ?? "ACTIVO") : "DETENIDO";
  const ypPub = ypTel.stats?.published_total ?? 0;
  const ypPend = ypTel.stats?.pending_total ?? 0;

  const pgTel = tel.pulga ?? {};
  const pgAlive = Boolean(pgTel.alive);
  const pgState = pgAlive ? (pgTel.live?.state ?? "ACTIVO") : "DETENIDO";
  const pgPub = pgTel.stats?.published_total ?? 0;
  const pgPend = pgTel.stats?.pending_total ?? 0;

  const cards: Array<{
    key: MonitorChannel;
    title: string;
    subtitle: string;
    accent: string;
    borderActive: string;
    state: string;
    pub: number;
    pend: number;
  }> = [
    {
      key: "marketplace",
      title: "📘 Facebook Marketplace",
      subtitle: "Catálogo + Grupos + Vendidos",
      accent: "text-[#1877F2]",
      borderActive: "border-[#1877F2] bg-[#1877F2]/5",
      state: mpState,
      pub: mpPub,
      pend: mpPend,
    },
    {
      key: "instagram",
      title: "📸 Instagram",
      subtitle: "@alpacachino_store",
      accent: "text-pink-600",
      borderActive: "border-pink-500 bg-pink-500/5",
      state: igState,
      pub: igPub,
      pend: igPend,
    },
    {
      key: "facebook_page",
      title: "📄 Página de Facebook",
      subtitle: "Alpacachino Store (61595944425685)",
      accent: "text-indigo-700",
      borderActive: "border-indigo-500 bg-indigo-500/5",
      state: fpState,
      pub: fpPub,
      pend: fpPend,
    },
    {
      key: "tiktok",
      title: "🎵 TikTok",
      subtitle: "TikTok Studio · Láminas 9:16",
      accent: "text-tinta",
      borderActive: "border-black bg-black/5",
      state: ttState,
      pub: ttPub,
      pend: ttPend,
    },
    {
      key: "yapo",
      title: "🟠 Yapo.cl",
      subtitle: "Avisos sincronizados",
      accent: "text-[#FF6600]",
      borderActive: "border-[#FF6600] bg-[#FF6600]/5",
      state: ypState,
      pub: ypPub,
      pend: ypPend,
    },
    {
      key: "pulga",
      title: "🟢 Pulga.cl",
      subtitle: "Marketplace segunda mano",
      accent: "text-[#00A884]",
      borderActive: "border-[#00A884] bg-[#00A884]/5",
      state: pgState,
      pub: pgPub,
      pend: pgPend,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-extrabold sm:text-2xl text-tinta">
            Monitoreo en vivo y control remoto
          </h2>
          <p className="text-sm text-tinta-suave max-w-3xl mt-0.5">
            Elige qué canal monitorear o controlar a distancia desde cualquier dispositivo (pantalla Chrome en vivo, consola, cola, tiempos y arranque remoto).
          </p>
        </div>
        <span className={`insignia ${pcOnline ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
          <span className={`inline-block h-2 w-2 rounded-full ${pcOnline ? "bg-exito animate-pulse" : "bg-alerta"}`} />
          {pcOnline ? "PC Casa en Línea · Puente Activo" : "PC Casa Sin Señal Reciente"}
        </span>
      </div>

      {aviso && (
        <div className="relative">
          <Aviso tono={aviso.tono}>{aviso.texto}</Aviso>
          <button
            type="button"
            aria-label="Cerrar aviso"
            onClick={() => setAviso(null)}
            className="absolute right-2.5 top-2.5 text-xs font-bold opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Selector de Canal a Monitorear */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {cards.map((c) => {
          const active = canal === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setCanal(c.key)}
              className={`panel p-4 text-left border-2 transition-all ${
                active ? c.borderActive : "border-transparent hover:border-humo"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`font-display text-base font-extrabold ${c.accent}`}>{c.title}</span>
                <span className={`insignia !text-[10px] !py-0.5 !px-2 ${stateBadgeClass(c.state)}`}>{c.state}</span>
              </div>
              <p className="text-[11px] text-tinta-suave mt-0.5">{c.subtitle}</p>
              <p className="text-xs font-semibold text-tinta mt-2">
                ✅ {c.pub} publicados · ⏳ {c.pend} pendientes
              </p>
            </button>
          );
        })}
      </div>

      {/* Panel del Canal Seleccionado */}
      {canal === "marketplace" && (
        <MarketplaceBotPanel
          botData={botData}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}

      {canal === "instagram" && (
        <ChannelBotLivePanel
          channel="instagram"
          prefix="IG"
          title="Control Remoto en Vivo · Instagram (@alpacachino_store)"
          subtitle="Supervisa las subidas, ediciones y eliminaciones de Instagram desde tu PC. Puedes ver Chrome en directo, cambiar tiempos y encolar los productos activos faltantes."
          accentBorder="border-pink-500/35"
          accentText="text-pink-600"
          profileUrl="https://www.instagram.com/alpacachino_store/"
          profileLabel="Ver @alpacachino_store →"
          pcOnline={pcOnline}
          heartbeatAt={botData?.heartbeat_at ?? null}
          data={igTel}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}

      {canal === "facebook_page" && (
        <ChannelBotLivePanel
          channel="facebook_page"
          prefix="FP"
          title="Control Remoto en Vivo · Página de Facebook (Alpacachino Store)"
          subtitle="Supervisa la publicación en la Página id=61595944425685 (con cambio automático de perfil). Puedes ver Chrome en directo, ajustar tiempos y subir los faltantes."
          accentBorder="border-indigo-500/35"
          accentText="text-indigo-700"
          profileUrl="https://www.facebook.com/profile.php?id=61595944425685"
          profileLabel="Ver Página FB →"
          pcOnline={pcOnline}
          heartbeatAt={botData?.heartbeat_at ?? null}
          data={fpTel}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}

      {canal === "tiktok" && (
        <ChannelBotLivePanel
          channel="tiktok"
          prefix="TT"
          title="Control Remoto en Vivo · TikTok Studio (@alpacachino_store)"
          subtitle="Supervisa la carga masiva de carruseles 9:16 en TikTok Studio desde tu PC. Ajusta tiempos, pausa/reanuda y mira Chrome en directo."
          accentBorder="border-black/25"
          accentText="text-tinta"
          profileUrl="https://www.tiktok.com/@alpacachino_store"
          profileLabel="Ver TikTok →"
          pcOnline={pcOnline}
          heartbeatAt={botData?.heartbeat_at ?? null}
          data={ttTel}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}

      {canal === "yapo" && (
        <ChannelBotLivePanel
          channel="yapo"
          prefix="YP"
          title="Control Remoto en Vivo · Yapo.cl"
          subtitle="Supervisa publicaciones, ediciones y retiros por venta en Yapo.cl. Ajusta tiempos, pausa/reanuda y mira Chrome en directo."
          accentBorder="border-[#FF6600]/35"
          accentText="text-[#FF6600]"
          profileUrl="https://www.yapo.cl/my-ads"
          profileLabel="Ver Mis Avisos Yapo →"
          pcOnline={pcOnline}
          heartbeatAt={botData?.heartbeat_at ?? null}
          data={ypTel}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}

      {canal === "pulga" && (
        <ChannelBotLivePanel
          channel="pulga"
          prefix="PG"
          title="Control Remoto en Vivo · Pulga.cl"
          subtitle="Supervisa publicaciones, ediciones y retiros por venta en Pulga.cl. Ajusta tiempos, pausa/reanuda y mira Chrome en directo."
          accentBorder="border-[#00A884]/35"
          accentText="text-[#00A884]"
          profileUrl="https://pulga.cl/"
          profileLabel="Ver Pulga.cl →"
          pcOnline={pcOnline}
          heartbeatAt={botData?.heartbeat_at ?? null}
          data={pgTel}
          isLoading={isLoading}
          onSendCommand={sendCommand}
        />
      )}
    </div>
  );
}

/* ── Panel replicable para Instagram y Página de Facebook ──── */

function ChannelBotLivePanel({
  channel,
  prefix,
  title,
  subtitle,
  accentBorder,
  accentText,
  profileUrl,
  profileLabel,
  pcOnline,
  heartbeatAt,
  data,
  isLoading,
  onSendCommand,
}: {
  channel: "instagram" | "facebook_page" | "tiktok" | "yapo" | "pulga";
  prefix: "IG" | "FP" | "TT" | "YP" | "PG";
  title: string;
  subtitle: string;
  accentBorder: string;
  accentText: string;
  profileUrl: string;
  profileLabel: string;
  pcOnline: boolean;
  heartbeatAt: string | null;
  data: ChannelBotTelemetry;
  isLoading: boolean;
  onSendCommand: (type: string, payload?: Record<string, unknown>, label?: string) => Promise<boolean>;
}) {
  const [showLiveScreen, setShowLiveScreen] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLDivElement | null>(null);
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [showLogsPanel, setShowLogsPanel] = useState(true);
  const [sendingCmd, setSendingCmd] = useState<string | null>(null);
  const [cfgSyncedOnce, setCfgSyncedOnce] = useState(false);

  const defaultCfg = CHANNEL_PRESETS.equilibrado.config;
  const [cfgForm, setCfgForm] = useState<Required<ChannelBotConfig>>(defaultCfg);

  useEffect(() => {
    const cfg = data.config;
    if (!cfgSyncedOnce && cfg) {
      setCfgForm({
        perfil_activo: cfg.perfil_activo ?? defaultCfg.perfil_activo,
        max_por_dia_24h: cfg.max_por_dia_24h ?? defaultCfg.max_por_dia_24h,
        delay_min_sec: cfg.delay_min_sec ?? defaultCfg.delay_min_sec,
        delay_max_sec: cfg.delay_max_sec ?? defaultCfg.delay_max_sec,
        break_every_n: cfg.break_every_n ?? defaultCfg.break_every_n,
        break_min_sec: cfg.break_min_sec ?? defaultCfg.break_min_sec,
        break_max_sec: cfg.break_max_sec ?? defaultCfg.break_max_sec,
      });
      setCfgSyncedOnce(true);
    }
  }, [data.config, cfgSyncedOnce, defaultCfg]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) setIsFullscreen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setIsFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const openFs = () => {
    setIsFullscreen(true);
    setTimeout(() => fullscreenRef.current?.requestFullscreen?.().catch(() => {}), 30);
  };
  const closeFs = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setIsFullscreen(false);
  };

  const cmd = async (suffix: string, payload?: Record<string, unknown>, label?: string) => {
    const fullType = `${prefix}_${suffix}`;
    setSendingCmd(fullType);
    try {
      await onSendCommand(fullType, payload, label);
    } finally {
      setSendingCmd(null);
    }
  };

  const lv = data.live ?? {};
  const st = data.stats ?? {};
  const daemonAlive = Boolean(data.alive);
  const daemonState = daemonAlive ? (lv.state ?? "ACTIVO") : "DETENIDO";
  const pubTotal = st.published_total ?? 0;
  const pendingTotal = st.pending_total ?? 0;
  const totalScope = pubTotal + pendingTotal;
  const pct = totalScope > 0 ? Math.min(100, Number(((pubTotal / totalScope) * 100).toFixed(1))) : 0;
  const waitRem = lv.wait_remaining_sec ?? 0;
  const waitTot = lv.wait_total_sec ?? 1;
  const waitPct = waitRem > 0 && waitTot > 0 ? Math.min(100, Math.round(((waitTot - waitRem) / waitTot) * 100)) : daemonAlive ? 100 : 0;
  const cacheBust = lv.live_frame_at ?? heartbeatAt ?? "";
  const frameSrc = lv.live_frame_url ? `${lv.live_frame_url}?t=${encodeURIComponent(cacheBust)}` : null;

  const chName = channel === "instagram" ? "Instagram" : "Página de Facebook";

  return (
    <div className={`panel p-6 space-y-5 border-2 ${accentBorder} shadow-sm`}>
      {/* Cabecera */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`insignia ${stateBadgeClass(daemonState)}`}>
              Motor {chName}: {daemonState}
              {lv.pid ? ` (PID ${lv.pid})` : ""}
            </span>
            {(st.delete_pending ?? 0) > 0 && (
              <span className="insignia bg-alerta-tenue text-alerta">🗑 {st.delete_pending} borrados pendientes</span>
            )}
            {(st.edit_pending ?? 0) > 0 && (
              <span className="insignia bg-amber-500/15 text-amber-700">✏️ {st.edit_pending} ediciones pendientes</span>
            )}
          </div>
          <h3 className={`font-display text-lg font-extrabold sm:text-xl ${accentText}`}>{title}</h3>
          <p className="text-xs sm:text-sm text-tinta-suave max-w-3xl">{subtitle}</p>
        </div>

        {/* Botonera de Mando Remoto */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
            disabled={sendingCmd !== null || !pcOnline}
            onClick={() =>
              void cmd(
                "ENQUEUE_MISSING",
                { auto_start: true },
                `⬆️ Buscando productos activos faltantes en ${chName}, encolando e iniciando el bot en tu PC...`
              )
            }
          >
            ⬆️ Subir faltantes ({chName})
          </button>

          {daemonAlive && waitRem > 0 && (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-bold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => void cmd("SKIP_WAIT", {}, `⚡ Espera omitida en ${chName}: publicando enseguida...`)}
            >
              ⚡ Saltar Espera
            </button>
          )}

          {daemonAlive && daemonState !== "PAUSADO" ? (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => void cmd("PAUSE", {}, `⏸️ Pausa enviada al bot de ${chName}.`)}
            >
              ⏸️ Pausar
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() =>
                void cmd(
                  daemonAlive ? "RESUME" : "START",
                  {},
                  daemonAlive ? `▶️ Reanudando bot de ${chName}...` : `🚀 Iniciando Chrome y bot de ${chName} en PC casa...`
                )
              }
            >
              {daemonAlive ? "▶️ Reanudar" : "🚀 Iniciar Bot"}
            </button>
          )}

          <button
            type="button"
            className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
            disabled={sendingCmd !== null || !pcOnline}
            onClick={() => void cmd("SCAN", {}, `🔍 Escaneo de publicaciones existentes enviado al bot de ${chName}.`)}
          >
            🔍 Escanear
          </button>

          {daemonAlive && (
            <button
              type="button"
              className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => {
                if (window.confirm(`¿Detener el bot de ${chName} en el PC de casa? (La cola y el progreso quedan guardados)`)) {
                  void cmd("STOP", {}, `⏹️ Orden de detención enviada al bot de ${chName}.`);
                }
              }}
            >
              ⏹️ Detener
            </button>
          )}
        </div>
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Conectando con el puente en tiempo real…</p>}

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Avance Cola Local</p>
          <p className="font-display text-2xl font-extrabold text-tinta mt-1">
            {pubTotal} <span className="text-sm font-semibold text-tinta-suave">/ {totalScope}</span>
          </p>
          <div className="mt-2 h-2 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-exito transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1.5">
            {pct}% completado · {pendingTotal} en cola
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Publicados últimas 24h</p>
          <p className={`font-display text-2xl font-extrabold mt-1 ${accentText}`}>
            {st.published_24h ?? 0}
            {(data.config?.max_por_dia_24h ?? 0) > 0 && (
              <span className="text-sm font-semibold text-tinta-suave"> / {data.config?.max_por_dia_24h}</span>
            )}
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">
            {(data.config?.max_por_dia_24h ?? 0) > 0 ? "Tope diario activo" : "Sin tope diario (solo pausas)"}
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Valor Pendiente en Cola</p>
          <p className="font-display text-2xl font-extrabold text-exito mt-1">
            ${(st.val_pending ?? 0).toLocaleString("es-CL")}
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">CLP en {pendingTotal} producto(s)</p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Próxima Acción / Reloj</p>
          <p className="font-display text-xl font-extrabold text-morado-texto mt-1">
            {daemonAlive && waitRem > 0 ? formatWaitSeconds(waitRem) : daemonAlive ? "Operando en vivo" : "En espera"}
          </p>
          <div className="mt-2 h-1.5 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-morado transition-all duration-500" style={{ width: `${waitPct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1 truncate" title={lv.detail ?? ""}>
            {lv.detail ?? "Listo para operar"}
          </p>
        </div>
      </div>

      {/* Barra de actividad + toggles */}
      <div className="rounded-xl border border-humo bg-superficie p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-wider font-semibold text-tinta-suave">
            {lv.current_sku ? `Producto actual / último: ${lv.current_sku}` : `Estado de ${chName}`}
          </p>
          <p className="text-sm font-bold text-tinta truncate">
            {lv.current_title ?? lv.live_frame_caption ?? `Sesión de ${chName} lista en Chrome`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowLiveScreen((v) => !v)}>
            {showLiveScreen ? "🙈 Ocultar Pantalla Chrome" : "📺 Ver Pantalla Chrome"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
            onClick={() => void cmd("CAPTURE_FRAME", {}, `📸 Captura en vivo solicitada a Chrome (${chName})...`)}
          >
            📸 Refrescar Captura
          </button>
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowConfigPanel((v) => !v)}>
            🎛️ {showConfigPanel ? "Ocultar Tiempos" : "Ajustar Tiempos"}
          </button>
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowLogsPanel((v) => !v)}>
            🖥️ {showLogsPanel ? "Ocultar Consola" : "Ver Consola"}
          </button>
        </div>
      </div>

      {/* Pantalla Chrome en Vivo + Consola */}
      {(showLiveScreen || showLogsPanel) && (
        <div className={`grid grid-cols-1 ${showLiveScreen && showLogsPanel ? "lg:grid-cols-2" : ""} gap-4`}>
          {showLiveScreen && (
            <div className="rounded-xl border border-humo bg-[#0b1120] text-white overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${daemonAlive ? "bg-emerald-400 animate-pulse" : "bg-slate-500"}`} />
                  📺 Vista en Directo · Chrome {chName} (PC Casa)
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">
                    {lv.live_frame_at ? `Frame: ${lv.live_frame_at.split("T")[1] ?? lv.live_frame_at}` : "Auto-stream WebP"}
                  </span>
                  <button
                    type="button"
                    onClick={openFs}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2.5 py-1 text-[11px] font-bold text-white"
                  >
                    ⛶ Pantalla completa
                  </button>
                </div>
              </div>
              {frameSrc ? (
                <div
                  onClick={openFs}
                  className="group relative bg-black flex items-center justify-center min-h-[250px] max-h-[380px] cursor-zoom-in"
                >
                  <img src={frameSrc} alt={`Pantalla en vivo Chrome ${chName}`} className="w-full h-full max-h-[380px] object-contain" />
                  <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-2.5 right-2.5 rounded-lg bg-black/75 border border-white/20 px-2.5 py-1 text-[11px] font-semibold text-white">
                    ⛶ Clic para ampliar
                  </span>
                </div>
              ) : (
                <div className="p-8 text-center text-xs text-slate-400 space-y-2 min-h-[240px] flex flex-col items-center justify-center">
                  <p className="text-sm font-semibold text-slate-200">Esperando primera captura de Chrome ({chName})…</p>
                  <p>Inicia el bot o pulsa «📸 Refrescar Captura» para ver aquí la ventana real del navegador.</p>
                </div>
              )}
              <div className="px-3.5 py-2 bg-slate-950/90 border-t border-slate-800 text-[11px] text-sky-300 truncate">
                {lv.live_frame_caption ?? lv.detail ?? `Monitoreando ${chName}`}
              </div>
            </div>
          )}

          {isFullscreen && (
            <div ref={fullscreenRef} className="fixed inset-0 z-[100] bg-black text-white flex flex-col justify-between select-none">
              <div className="px-4 py-2.5 bg-slate-950/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-bold text-sm">📺 Vista en Directo · Chrome {chName}</span>
                  <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px]">
                    {pubTotal} publicados · {pendingTotal} en cola · {daemonState}
                    {daemonAlive && waitRem > 0 ? ` (${formatWaitSeconds(waitRem)})` : ""}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
                    onClick={() => void cmd("CAPTURE_FRAME", {}, `📸 Refrescando captura de ${chName}...`)}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    📸 Refrescar Captura
                  </button>
                  <button
                    type="button"
                    onClick={closeFs}
                    className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-bold"
                  >
                    ✕ Salir Pantalla Completa
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center bg-black p-2 overflow-hidden">
                {frameSrc ? (
                  <img src={frameSrc} alt={`Fullscreen ${chName}`} className="max-w-full max-h-full w-auto h-auto object-contain" />
                ) : (
                  <p className="text-sm text-slate-400">Esperando señal de video WebP desde Chrome…</p>
                )}
              </div>
              <div className="px-4 py-2 bg-slate-950/95 border-t border-slate-800 flex items-center justify-between gap-3 text-xs">
                <span className="text-sky-300 truncate">{lv.live_frame_caption ?? lv.detail ?? ""}</span>
                <span className="font-mono text-[11px] text-emerald-400 truncate max-w-2xl">
                  {(data.log_tail ?? []).slice(-1)[0] ?? ""}
                </span>
              </div>
            </div>
          )}

          {showLogsPanel && (
            <div className="rounded-xl border border-humo bg-[#070b14] text-slate-200 overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold">🖥️ Consola en Vivo · {chName}</span>
                <span className="text-[11px] text-slate-400">
                  {heartbeatAt ? `Latido: ${new Date(heartbeatAt).toLocaleTimeString("es-CL")}` : "—"}
                </span>
              </div>
              <div className="p-3 font-mono text-[11px] leading-relaxed overflow-y-auto max-h-[380px] min-h-[250px] space-y-0.5">
                {(data.log_tail ?? []).length === 0 ? (
                  <p className="text-slate-500">Sin registros recientes en el log de {chName}.</p>
                ) : (
                  (data.log_tail ?? []).slice(-50).map((ln, idx) => {
                    const color = ln.includes("[OK]")
                      ? "text-emerald-400"
                      : ln.includes("[ERR") || ln.includes("ERROR")
                        ? "text-rose-400"
                        : ln.includes("[WARN]")
                          ? "text-amber-300"
                          : ln.includes("[STEP]")
                            ? "text-purple-300 font-bold"
                            : "text-slate-300";
                    return (
                      <div key={idx} className={`${color} break-words`}>
                        {ln}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Ajustes de velocidad / descansos */}
      {showConfigPanel && (
        <div className="rounded-xl border border-humo bg-nube/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-tinta">🎛️ Velocidad y descansos anti-baneo ({chName})</h4>
            <span className="text-xs text-tinta-suave">
              Perfil actual: <b className="uppercase text-tinta">{data.config?.perfil_activo ?? cfgForm.perfil_activo}</b>
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["conservador", "equilibrado", "rapido"] as const).map((k) => {
              const p = CHANNEL_PRESETS[k];
              const active = (data.config?.perfil_activo ?? cfgForm.perfil_activo) === k;
              return (
                <button
                  key={k}
                  type="button"
                  disabled={!pcOnline || sendingCmd !== null}
                  onClick={() => {
                    setCfgForm(p.config);
                    void cmd("UPDATE_CONFIG", p.config, `Perfil «${p.label}» aplicado en ${chName}.`);
                  }}
                  className={`text-left rounded-xl border p-3 transition-all ${
                    active ? `${accentBorder} bg-superficie` : "border-humo bg-superficie hover:border-morado/50"
                  }`}
                >
                  <p className="text-xs font-bold text-tinta">{p.label}</p>
                  <p className="text-[11px] text-tinta-suave mt-0.5">{p.desc}</p>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="etiqueta-campo">Máximo 24h (0 = sin tope)</label>
              <input
                type="number"
                className="campo !py-1.5 !text-xs"
                value={cfgForm.max_por_dia_24h}
                onChange={(e) => setCfgForm((p) => ({ ...p, max_por_dia_24h: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Espera entre posts Mín/Máx (s)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.delay_min_sec}
                  onChange={(e) => setCfgForm((p) => ({ ...p, delay_min_sec: Number(e.target.value) }))}
                />
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.delay_max_sec}
                  onChange={(e) => setCfgForm((p) => ({ ...p, delay_max_sec: Number(e.target.value) }))}
                />
              </div>
            </div>
            <div>
              <label className="etiqueta-campo">Descanso largo cada N posts</label>
              <input
                type="number"
                className="campo !py-1.5 !text-xs"
                value={cfgForm.break_every_n}
                onChange={(e) => setCfgForm((p) => ({ ...p, break_every_n: Number(e.target.value) }))}
              />
            </div>
            <div>
              <label className="etiqueta-campo">Descanso largo Mín/Máx (s)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.break_min_sec}
                  onChange={(e) => setCfgForm((p) => ({ ...p, break_min_sec: Number(e.target.value) }))}
                />
                <input
                  type="number"
                  className="campo !py-1.5 !text-xs"
                  value={cfgForm.break_max_sec}
                  onChange={(e) => setCfgForm((p) => ({ ...p, break_max_sec: Number(e.target.value) }))}
                />
              </div>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              className="btn btn-primario !py-1.5 !px-4 text-xs font-semibold"
              disabled={!pcOnline || sendingCmd !== null}
              onClick={() =>
                void cmd(
                  "UPDATE_CONFIG",
                  { ...cfgForm, perfil_activo: "personalizado" },
                  `Parámetros de ${chName} actualizados remotamente.`
                )
              }
            >
              💾 Guardar Parámetros Remotamente
            </button>
          </div>
        </div>
      )}

      {/* Últimos publicados + próximos en cola */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
          <p className="text-xs font-bold text-tinta flex items-center justify-between">
            <span>✅ Últimos Publicados en {chName}</span>
            <a href={profileUrl} target="_blank" rel="noopener noreferrer" className={`text-[11px] hover:underline ${accentText}`}>
              {profileLabel}
            </a>
          </p>
          <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
            {(data.recent_published ?? []).length === 0 ? (
              <p className="text-tinta-suave py-3">Aún sin publicaciones registradas en la cola local.</p>
            ) : (
              (data.recent_published ?? []).map((item) => (
                <div key={item.sku} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>{item.sku}</b> · {item.title}
                  </span>
                  {item.url ? (
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className={`shrink-0 text-[11px] font-semibold hover:underline ${accentText}`}>
                      Ver ↗
                    </a>
                  ) : (
                    <span className="shrink-0 text-[11px] text-exito font-semibold">OK</span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
          <p className="text-xs font-bold text-tinta">⏳ Próximos en Cola ({pendingTotal} restantes)</p>
          <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
            {(data.next_pending ?? []).length === 0 ? (
              <p className="text-tinta-suave py-3">Cola vacía.</p>
            ) : (
              (data.next_pending ?? []).map((item) => (
                <div key={item.sku} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>{item.sku}</b> · {item.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-tinta-suave font-semibold">
                    ${item.price.toLocaleString("es-CL")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Panel Facebook Marketplace (movido intacto desde IntegracionesTab) ── */

function MarketplaceBotPanel({
  botData,
  isLoading,
  onSendCommand,
}: {
  botData: RemoteBotStateResponse | undefined;
  isLoading: boolean;
  onSendCommand: (type: string, payload?: Record<string, unknown>, label?: string) => Promise<boolean>;
}) {
  const [showLiveScreen, setShowLiveScreen] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLDivElement | null>(null);
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [showLogsPanel, setShowLogsPanel] = useState(true);
  const [sendingCmd, setSendingCmd] = useState<string | null>(null);
  const [cfgSyncedOnce, setCfgSyncedOnce] = useState(false);

  const openFullscreenView = () => {
    setIsFullscreen(true);
    setTimeout(() => fullscreenRef.current?.requestFullscreen?.().catch(() => {}), 30);
  };
  const closeFullscreenView = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setIsFullscreen(false);
  };

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) setIsFullscreen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setIsFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const [cfgForm, setCfgForm] = useState({
    perfil_activo: "equilibrado",
    max_por_tanda: 18,
    max_por_dia_24h: 55,
    descanso_min: 25,
    descanso_max: 40,
    espera_min: 42,
    espera_max: 75,
    grupos_activos: true,
    grupos_min: 6,
    grupos_max: 10,
  });

  useEffect(() => {
    const cfg = botData?.telemetry?.config;
    if (!cfgSyncedOnce && cfg && cfg.limites_seguridad) {
      const lim = cfg.limites_seguridad;
      const grp = cfg.grupos_facebook ?? {};
      setCfgForm({
        perfil_activo: cfg.perfil_activo ?? "equilibrado",
        max_por_tanda: lim.max_por_tanda ?? 18,
        max_por_dia_24h: lim.max_por_dia_24h ?? 55,
        descanso_min: lim.descanso_entre_tandas_min_minutos ?? 25,
        descanso_max: lim.descanso_entre_tandas_max_minutos ?? 40,
        espera_min: lim.espera_entre_publicaciones_min ?? 42,
        espera_max: lim.espera_entre_publicaciones_max ?? 75,
        grupos_activos: grp.activar_publicacion_en_grupos !== false,
        grupos_min: grp.max_grupos_por_publicacion_min ?? 6,
        grupos_max: grp.max_grupos_por_publicacion_max ?? 10,
      });
      setCfgSyncedOnce(true);
    }
  }, [botData, cfgSyncedOnce]);

  const sendCommand = async (type: string, payload?: Record<string, unknown>, label?: string) => {
    setSendingCmd(type);
    try {
      await onSendCommand(type, payload, label);
    } finally {
      setSendingCmd(null);
    }
  };

  const handlePresetClick = (key: "conservador" | "equilibrado" | "rapido") => {
    const p = REMOTE_PRESETS[key];
    setCfgForm({
      perfil_activo: key,
      max_por_tanda: p.limites_seguridad.max_por_tanda ?? 18,
      max_por_dia_24h: p.limites_seguridad.max_por_dia_24h ?? 55,
      descanso_min: p.limites_seguridad.descanso_entre_tandas_min_minutos ?? 25,
      descanso_max: p.limites_seguridad.descanso_entre_tandas_max_minutos ?? 40,
      espera_min: p.limites_seguridad.espera_entre_publicaciones_min ?? 42,
      espera_max: p.limites_seguridad.espera_entre_publicaciones_max ?? 75,
      grupos_activos: p.grupos_facebook.activar_publicacion_en_grupos !== false,
      grupos_min: p.grupos_facebook.max_grupos_por_publicacion_min ?? 6,
      grupos_max: p.grupos_facebook.max_grupos_por_publicacion_max ?? 10,
    });
    void sendCommand(
      "UPDATE_CONFIG",
      { perfil_activo: key, limites_seguridad: p.limites_seguridad, grupos_facebook: p.grupos_facebook },
      `Perfil remoto «${p.label}» aplicado en caliente en el PC de casa.`
    );
  };

  const handleSaveCustomConfig = () => {
    void sendCommand(
      "UPDATE_CONFIG",
      {
        perfil_activo: "personalizado",
        limites_seguridad: {
          max_por_tanda: Number(cfgForm.max_por_tanda),
          max_por_dia_24h: Number(cfgForm.max_por_dia_24h),
          descanso_entre_tandas_min_minutos: Number(cfgForm.descanso_min),
          descanso_entre_tandas_max_minutos: Number(cfgForm.descanso_max),
          espera_entre_publicaciones_min: Number(cfgForm.espera_min),
          espera_entre_publicaciones_max: Number(cfgForm.espera_max),
        },
        grupos_facebook: {
          activar_publicacion_en_grupos: cfgForm.grupos_activos,
          max_grupos_por_publicacion_min: Number(cfgForm.grupos_min),
          max_grupos_por_publicacion_max: Number(cfgForm.grupos_max),
        },
      },
      "Parámetros de espera y grupos actualizados remotamente en el PC de casa."
    );
  };

  const pcOnline = botData?.pc_online ?? false;
  const tel = botData?.telemetry ?? {};
  const st = tel.stats ?? {};
  const lv = tel.live ?? {};
  const lim = tel.config?.limites_seguridad ?? {};
  const daemonAlive = Boolean(tel.alive);
  const daemonState = daemonAlive ? (lv.daemon_state ?? "ACTIVO") : "DETENIDO";

  const totalPosts = st.total_posts ?? 178;
  const pubTotal = st.published_total ?? 0;
  const pendingTotal = st.pending_total ?? Math.max(0, totalPosts - pubTotal);
  const pct = totalPosts > 0 ? Math.min(100, Number(((pubTotal / totalPosts) * 100).toFixed(1))) : 0;
  const pub24h = st.published_24h ?? 0;
  const max24h = lim.max_por_dia_24h ?? 55;
  const waitRem = lv.wait_remaining_sec ?? 0;
  const waitTot = lv.wait_total_sec ?? 1;
  const waitPct = waitRem > 0 && waitTot > 0 ? Math.min(100, Math.round(((waitTot - waitRem) / waitTot) * 100)) : daemonAlive ? 100 : 0;

  const cacheBust = lv.live_frame_at ?? botData?.heartbeat_at ?? "";
  const frameSrc = botData?.live_frame_url
    ? `${botData.live_frame_url}?t=${encodeURIComponent(cacheBust)}`
    : null;

  return (
    <div className="panel p-6 space-y-5 border-2 border-[#1877F2]/35 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`insignia ${stateBadgeClass(daemonState)}`}>
              Motor Selenium: {daemonState}
              {lv.pid ? ` (PID ${lv.pid})` : ""}
            </span>
          </div>
          <h3 className="font-display text-lg font-extrabold text-tinta sm:text-xl">
            Control Remoto en Vivo · Carga Masiva Facebook Marketplace + Grupos
          </h3>
          <p className="text-xs sm:text-sm text-tinta-suave max-w-3xl">
            Monitorea y controla a distancia el publicador automático que corre en tu PC sin usar AnyDesk ni Escritorio Remoto.
            Puedes saltar esperas, pausar, cambiar tiempos, sincronizar vendidos desde Facebook y ver Chrome en directo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn !border !border-emerald-600/35 !bg-emerald-500/10 !py-2 !px-3 text-xs font-bold !text-emerald-800 hover:!bg-emerald-500/20"
            disabled={sendingCmd !== null || !pcOnline}
            onClick={() =>
              void sendCommand(
                "SYNC_SOLD_FROM_FB",
                {},
                "🔄 Escaneo de 'Vendidos y agotados' de Facebook iniciado en el PC."
              )
            }
          >
            🔄 Sincronizar vendidos FB
          </button>

          <button
            type="button"
            className="btn btn-primario !py-2 !px-3.5 text-xs font-bold"
            disabled={sendingCmd !== null || !pcOnline}
            onClick={() =>
              void sendCommand(
                "SKIP_WAIT",
                {},
                "⚡ Espera saltada remotamente: el PC de casa iniciará la publicación en vivo en segundos."
              )
            }
          >
            ⚡ Saltar Espera / Publicar Ahora
          </button>

          {daemonAlive && daemonState !== "PAUSADO" ? (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => void sendCommand("PAUSE", {}, "⏸️ Pausa enviada al publicador de Facebook Marketplace.")}
            >
              ⏸️ Pausar
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secundario !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() =>
                void sendCommand(
                  daemonAlive ? "RESUME" : "START_DAEMON",
                  {},
                  daemonAlive ? "▶️ Reanudando publicador..." : "🚀 Iniciando navegador Chrome y publicador en PC casa..."
                )
              }
            >
              {daemonAlive ? "▶️ Reanudar" : "🚀 Iniciar Bot"}
            </button>
          )}

          {daemonAlive && (
            <button
              type="button"
              className="btn btn-peligro !py-2 !px-3 text-xs font-semibold"
              disabled={sendingCmd !== null || !pcOnline}
              onClick={() => {
                if (window.confirm("¿Detener el navegador de publicación en el PC de casa?")) {
                  void sendCommand("STOP_DAEMON", {}, "⏹️ Orden de detención enviada al PC de casa.");
                }
              }}
            >
              ⏹️ Detener
            </button>
          )}
        </div>
      </div>

      {isLoading && <p className="text-xs text-tinta-suave">Conectando con el puente en tiempo real…</p>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Progreso Catálogo FB</p>
          <p className="font-display text-2xl font-extrabold text-tinta mt-1">
            {pubTotal} <span className="text-sm font-semibold text-tinta-suave">/ {totalPosts}</span>
          </p>
          <div className="mt-2 h-2 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-exito transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1.5">
            {pct}% completado · {pendingTotal} pendientes
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Cuota Segura 24 Horas</p>
          <p className="font-display text-2xl font-extrabold text-[#1877F2] mt-1">
            {pub24h} <span className="text-sm font-semibold text-tinta-suave">/ {max24h}</span>
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">
            {lv.tanda_num ? `Tanda #${lv.tanda_num} (ítem ${lv.tanda_index ?? 0}/${lv.tanda_total ?? 0})` : "Protección anti-ban activa"}
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Valor Publicado en FB</p>
          <p className="font-display text-2xl font-extrabold text-exito mt-1">
            ${(st.val_published ?? 0).toLocaleString("es-CL")}
          </p>
          <p className="text-[11px] text-tinta-suave mt-2">
            de ${(st.val_total ?? 0).toLocaleString("es-CL")} CLP en catálogo
          </p>
        </div>

        <div className="rounded-xl border border-humo bg-nube/60 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-tinta-suave">Próxima Acción / Reloj</p>
          <p className="font-display text-xl font-extrabold text-morado-texto mt-1">
            {daemonAlive && waitRem > 0 ? formatWaitSeconds(waitRem) : daemonAlive ? "Publicando en vivo" : "En espera"}
          </p>
          <div className="mt-2 h-1.5 w-full rounded-full bg-humo/70 overflow-hidden">
            <div className="h-full bg-morado transition-all duration-500" style={{ width: `${waitPct}%` }} />
          </div>
          <p className="text-[11px] text-tinta-suave mt-1 truncate" title={lv.detail ?? ""}>
            {lv.detail ?? "Listo para operar"}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-humo bg-superficie p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-wider font-semibold text-tinta-suave">
            {lv.current_id ? `Último / Actual Producto en Motor: ID #${lv.current_id}` : "Estado del Navegador Remoto"}
          </p>
          <p className="text-sm font-bold text-tinta truncate">
            {lv.current_title
              ? `${lv.current_title} — $${(lv.current_price ?? 0).toLocaleString("es-CL")} CLP`
              : lv.live_frame_caption ?? "Sesión de Facebook Marketplace lista en Chrome"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowLiveScreen((v) => !v)}>
            {showLiveScreen ? "🙈 Ocultar Pantalla Chrome" : "📺 Ver Pantalla Chrome en Vivo"}
          </button>
          <button
            type="button"
            className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
            disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
            onClick={() => void sendCommand("CAPTURE_FRAME", {}, "📸 Captura en vivo solicitada a Chrome...")}
          >
            📸 Refrescar Captura
          </button>
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowConfigPanel((v) => !v)}>
            🎛️ {showConfigPanel ? "Ocultar Tiempos" : "Ajustar Tiempos / Ritmo"}
          </button>
          <button type="button" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold" onClick={() => setShowLogsPanel((v) => !v)}>
            🖥️ {showLogsPanel ? "Ocultar Consola" : "Ver Consola Debugger"}
          </button>
        </div>
      </div>

      {(showLiveScreen || showLogsPanel) && (
        <div className={`grid grid-cols-1 ${showLiveScreen && showLogsPanel ? "lg:grid-cols-2" : ""} gap-4`}>
          {showLiveScreen && (
            <div className="rounded-xl border border-humo bg-[#0b1120] text-white overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  📺 Vista en Directo · Chrome Facebook Marketplace (PC Casa)
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">
                    {lv.live_frame_at ? `Frame: ${lv.live_frame_at.split("T")[1] ?? lv.live_frame_at}` : "Auto-stream WebP"}
                  </span>
                  <button
                    type="button"
                    onClick={openFullscreenView}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2.5 py-1 text-[11px] font-bold text-white"
                  >
                    ⛶ Pantalla completa
                  </button>
                </div>
              </div>
              {frameSrc ? (
                <div
                  onClick={openFullscreenView}
                  className="group relative bg-black flex items-center justify-center min-h-[250px] max-h-[380px] cursor-zoom-in"
                >
                  <img src={frameSrc} alt="Pantalla en vivo de Chrome en Facebook Marketplace" className="w-full h-full max-h-[380px] object-contain" />
                  <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute bottom-2.5 right-2.5 rounded-lg bg-black/75 border border-white/20 px-2.5 py-1 text-[11px] font-semibold text-white">
                    ⛶ Clic para ampliar a pantalla completa
                  </span>
                </div>
              ) : (
                <div className="p-8 text-center text-xs text-slate-400 space-y-2 min-h-[240px] flex flex-col items-center justify-center">
                  <p className="text-sm font-semibold text-slate-200">Esperando primera captura de Chrome…</p>
                  <p>Apenas el bot abra Facebook Marketplace o pulses «📸 Refrescar Captura», verás aquí la ventana real del navegador.</p>
                </div>
              )}
              <div className="px-3.5 py-2 bg-slate-950/90 border-t border-slate-800 text-[11px] text-sky-300 truncate">
                {lv.live_frame_caption ?? lv.detail ?? "Monitoreando sesión de Facebook Marketplace"}
              </div>
            </div>
          )}

          {isFullscreen && (
            <div ref={fullscreenRef} className="fixed inset-0 z-[100] bg-black text-white flex flex-col justify-between select-none">
              <div className="px-4 py-2.5 bg-slate-950/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-bold text-sm">📺 Vista en Directo · PC Casa (Chrome Facebook Marketplace)</span>
                  <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px]">
                    Progreso: <b>{pubTotal} / {totalPosts}</b> · Estado: <b>{daemonState}</b>
                    {daemonAlive && waitRem > 0 ? ` (${formatWaitSeconds(waitRem)})` : ""}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={sendingCmd !== null || !pcOnline}
                    onClick={() => void sendCommand("SKIP_WAIT", {}, "⚡ Espera saltada remotamente...")}
                    className="rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    ⚡ Saltar Espera / Publicar Ahora
                  </button>
                  <button
                    type="button"
                    disabled={!pcOnline || !daemonAlive || sendingCmd !== null}
                    onClick={() => void sendCommand("CAPTURE_FRAME", {}, "📸 Refrescando captura de Chrome...")}
                    className="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-semibold px-3 py-1.5 text-xs disabled:opacity-50"
                  >
                    📸 Refrescar Captura
                  </button>
                  <button type="button" onClick={closeFullscreenView} className="rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold px-3.5 py-1.5 text-xs">
                    ✕ Salir Pantalla Completa
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0 flex items-center justify-center bg-black p-2 overflow-hidden">
                {frameSrc ? (
                  <img src={frameSrc} alt="Vista en pantalla completa de Chrome" className="max-w-full max-h-full w-auto h-auto object-contain" />
                ) : (
                  <p className="text-sm text-slate-400">Esperando señal de video WebP desde Chrome…</p>
                )}
              </div>
              <div className="px-4 py-2 bg-slate-950/95 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-sky-300 font-medium truncate">{lv.live_frame_caption ?? lv.detail ?? ""}</span>
                <span className="font-mono text-[11px] text-emerald-400 truncate max-w-2xl">
                  {(tel.log_tail ?? []).slice(-1)[0] ?? ""}
                </span>
              </div>
            </div>
          )}

          {showLogsPanel && (
            <div className="rounded-xl border border-humo bg-[#070b14] text-slate-200 overflow-hidden flex flex-col">
              <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-semibold">🖥️ Consola Debugger 9 Puntos + Selección de Grupos</span>
                <span className="text-[11px] text-slate-400">
                  {botData?.heartbeat_at ? `Latido: ${new Date(botData.heartbeat_at).toLocaleTimeString("es-CL")}` : "—"}
                </span>
              </div>
              <div className="p-3 font-mono text-[11px] leading-relaxed overflow-y-auto max-h-[380px] min-h-[250px] space-y-0.5">
                {(tel.log_tail ?? []).length === 0 ? (
                  <p className="text-slate-500">Sin registros recientes en el log actual.</p>
                ) : (
                  (tel.log_tail ?? []).slice(-45).map((ln, idx) => {
                    const color = ln.includes("[OK]")
                      ? "text-emerald-400"
                      : ln.includes("[ERR]") || ln.includes("FALTA")
                        ? "text-rose-400"
                        : ln.includes("[WARN]")
                          ? "text-amber-300"
                          : ln.includes("[GRP]")
                            ? "text-sky-300"
                            : ln.includes("[STEP]")
                              ? "text-purple-300 font-bold"
                              : "text-slate-300";
                    return (
                      <div key={idx} className={`${color} break-words`}>
                        {ln}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {showConfigPanel && (
        <div className="rounded-xl border border-humo bg-nube/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-tinta">🎛️ Perfiles de Velocidad y Seguridad Anti-Ban</h4>
            <span className="text-xs text-tinta-suave">
              Perfil actual: <b className="uppercase text-tinta">{tel.config?.perfil_activo ?? cfgForm.perfil_activo}</b>
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["conservador", "equilibrado", "rapido"] as const).map((k) => {
              const p = REMOTE_PRESETS[k];
              const active = (tel.config?.perfil_activo ?? cfgForm.perfil_activo) === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => handlePresetClick(k)}
                  disabled={!pcOnline || sendingCmd !== null}
                  className={`text-left rounded-xl border p-3 transition-all ${
                    active ? "border-[#1877F2] bg-[#1877F2]/10" : "border-humo bg-superficie hover:border-morado/50"
                  }`}
                >
                  <p className="text-xs font-bold text-tinta">{p.label}</p>
                  <p className="text-[11px] text-tinta-suave mt-0.5">{p.desc}</p>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="etiqueta-campo">Posts por tanda</label>
              <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.max_por_tanda} onChange={(e) => setCfgForm((p) => ({ ...p, max_por_tanda: Number(e.target.value) }))} />
            </div>
            <div>
              <label className="etiqueta-campo">Máximo en 24h</label>
              <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.max_por_dia_24h} onChange={(e) => setCfgForm((p) => ({ ...p, max_por_dia_24h: Number(e.target.value) }))} />
            </div>
            <div>
              <label className="etiqueta-campo">Espera entre posts Mín/Máx (s)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.espera_min} onChange={(e) => setCfgForm((p) => ({ ...p, espera_min: Number(e.target.value) }))} />
                <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.espera_max} onChange={(e) => setCfgForm((p) => ({ ...p, espera_max: Number(e.target.value) }))} />
              </div>
            </div>
            <div>
              <label className="etiqueta-campo">Descanso tandas Mín/Máx (min)</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.descanso_min} onChange={(e) => setCfgForm((p) => ({ ...p, descanso_min: Number(e.target.value) }))} />
                <input type="number" className="campo !py-1.5 !text-xs" value={cfgForm.descanso_max} onChange={(e) => setCfgForm((p) => ({ ...p, descanso_max: Number(e.target.value) }))} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs text-tinta cursor-pointer">
              <input type="checkbox" checked={cfgForm.grupos_activos} onChange={(e) => setCfgForm((p) => ({ ...p, grupos_activos: e.target.checked }))} />
              Publicar también en Grupos de Manga, Cómics y Compra/Venta ({cfgForm.grupos_min}–{cfgForm.grupos_max} grupos por ítem)
            </label>
            <button type="button" className="btn btn-primario !py-1.5 !px-4 text-xs font-semibold" disabled={!pcOnline || sendingCmd !== null} onClick={handleSaveCustomConfig}>
              💾 Guardar Parámetros Remotamente
            </button>
          </div>
        </div>
      )}

      {((tel.recent_published?.length ?? 0) > 0 || (tel.next_pending?.length ?? 0) > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
            <p className="text-xs font-bold text-tinta flex items-center justify-between">
              <span>✅ Últimos Publicados en Marketplace</span>
              <a href="https://www.facebook.com/marketplace/profile/1146411844/" target="_blank" rel="noopener noreferrer" className="text-[11px] text-[#1877F2] hover:underline">
                Ver perfil FB →
              </a>
            </p>
            <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
              {(tel.recent_published ?? []).slice(0, 6).map((item) => (
                <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>#{item.id}</b> · {item.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-exito font-semibold">
                    ${item.price.toLocaleString("es-CL")} · {item.groups_count ?? item.groups ?? 0} grp
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-humo bg-superficie p-3.5 space-y-2">
            <p className="text-xs font-bold text-tinta">⏳ Próximos en Cola Automática ({pendingTotal} restantes)</p>
            <div className="divide-y divide-humo max-h-44 overflow-y-auto text-xs">
              {(tel.next_pending ?? []).slice(0, 6).map((item) => (
                <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-tinta">
                    <b>#{item.id}</b> · {item.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-tinta-suave font-semibold">
                    ${item.price.toLocaleString("es-CL")}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
