import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { Aviso } from "../../components/ui";
import { mensajeError } from "./comun";

interface LocalGitStatus {
  last_action?: string;
  action_ok?: boolean;
  action_message?: string;
  branch?: string;
  remote_url?: string;
  dirty_count?: number;
  changed_files?: string[];
  last_commit_sha?: string;
  last_commit_msg?: string;
  last_commit_date?: string;
  updated_at?: string;
}

interface GitHubStatus {
  account_username: string;
  repo_name: string;
  default_branch: string;
  repo_url: string;
  has_token: boolean;
  token_masked: string | null;
  auto_deploy_vercel: boolean;
  auto_deploy_render: boolean;
  vercel_url: string;
  render_url: string;
  git_author_name: string;
  git_author_email: string;
  is_connected: boolean;
  pc_online: boolean;
  last_test_ok: boolean | null;
  last_test_detail: Record<string, unknown> | null;
  last_local_status: LocalGitStatus | null;
  last_local_sync_at: string | null;
}

interface GitHubStats {
  repo: {
    full_name: string;
    private: boolean;
    description: string | null;
    stargazers_count: number;
    forks_count: number;
    open_issues_count: number;
    size_kb: number;
    language: string | null;
    default_branch: string;
    pushed_at: string | null;
    html_url: string;
  } | null;
  commits: Array<{
    sha: string;
    message: string;
    author: string;
    date: string | null;
    url: string;
  }>;
  branches: string[];
  actions_runs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    branch: string;
    created_at: string;
    url: string;
  }>;
  traffic: {
    views_14d: number;
    views_uniques: number;
    clones_14d: number;
    clones_uniques: number;
  } | null;
  account_repos: Array<{
    full_name: string;
    name: string;
    owner: string;
    private: boolean;
    default_branch: string;
    pushed_at: string | null;
  }>;
  error: string | null;
}

export function GitHubIntegrationCard({
  onNotify,
}: {
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  const { data } = useQuery({
    queryKey: ["admin-github-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/github/status")).data as GitHubStatus,
    refetchInterval: 20000,
  });

  const pcOnline = Boolean(data?.pc_online);
  const dirty = data?.last_local_status?.dirty_count;

  return (
    <>
      <div className="panel p-6 flex flex-col justify-between transition-all duration-200 hover:shadow-levanta">
        <div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#111827] text-white text-2xl shadow-xs">
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold text-tinta">GitHub</h3>
                <p className="text-xs text-tinta-suave truncate">
                  {data ? `${data.account_username}/${data.repo_name} · ${data.default_branch}` : "Petucode/Alpacachino_Store"}
                </p>
              </div>
            </div>

            <span
              className={`insignia ${
                pcOnline ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"
              }`}
            >
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${pcOnline ? "bg-exito" : "bg-tinta-suave/60"}`} />
              {pcOnline ? "PC Online" : "PC Offline"}
            </span>
          </div>

          <p className="mt-3 text-sm text-tinta-suave leading-relaxed">
            Controla a qué cuenta y repo se suben tus cambios, revisa estadísticas y haz <b>commit / push / pull remoto</b> sin abrir GitHub Desktop.
          </p>

          <div className="mt-4 flex flex-wrap gap-2 text-[11px] font-semibold">
            <span className={`rounded-full px-2.5 py-1 ${data?.has_token ? "bg-exito-tenue text-exito" : "bg-nube-hondo text-tinta-suave"}`}>
              {data?.has_token ? "🔑 PAT conectado" : "🌐 Repo público"}
            </span>
            {dirty !== undefined && (
              <span className={`rounded-full px-2.5 py-1 ${dirty > 0 ? "bg-amber-500/15 text-amber-700" : "bg-exito-tenue text-exito"}`}>
                {dirty > 0 ? `📝 ${dirty} archivo(s) sin subir` : "✓ Repo limpio"}
              </span>
            )}
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-humo/60 flex flex-wrap justify-between items-center gap-2">
          <a
            href={data?.repo_url || "https://github.com/Petucode/Alpacachino_Store"}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-semibold text-morado-texto hover:underline"
          >
            Abrir repo ↗
          </a>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="btn btn-primario !py-2 !px-4 text-xs font-semibold"
          >
            🐙 Control y Estadísticas
          </button>
        </div>
      </div>

      {modalOpen && (
        <GitHubModal onClose={() => setModalOpen(false)} onNotify={onNotify} />
      )}
    </>
  );
}

type ModalTab = "stats" | "remote" | "config";

function GitHubModal({
  onClose,
  onNotify,
}: {
  onClose: () => void;
  onNotify?: (tono: "ok" | "error", texto: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<ModalTab>("stats");
  const [msg, setMsg] = useState<{ tono: "ok" | "error" | "atencion"; texto: string } | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [pollingFast, setPollingFast] = useState(false);

  const { data: status } = useQuery({
    queryKey: ["admin-github-status"],
    queryFn: async () =>
      (await api.get("/admin/integrations/github/status")).data as GitHubStatus,
    refetchInterval: pollingFast ? 3000 : 15000,
  });

  const { data: stats, isLoading: loadingStats, refetch: refetchStats } = useQuery({
    queryKey: ["admin-github-stats", status?.account_username, status?.repo_name],
    queryFn: async () =>
      (await api.get("/admin/integrations/github/stats")).data as GitHubStats,
  });

  const [owner, setOwner] = useState(status?.account_username ?? "Petucode");
  const [repo, setRepo] = useState(status?.repo_name ?? "Alpacachino_Store");
  const [branch, setBranch] = useState(status?.default_branch ?? "main");
  const [pat, setPat] = useState("");
  const [authorName, setAuthorName] = useState(status?.git_author_name ?? "Petucode");
  const [authorEmail, setAuthorEmail] = useState(status?.git_author_email ?? "alpacachino.store@gmail.com");
  const [vercelUrl, setVercelUrl] = useState(status?.vercel_url ?? "https://alpacachino-store.vercel.app");
  const [renderUrl, setRenderUrl] = useState(status?.render_url ?? "https://alpacachino-store-api.onrender.com");

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ["admin-github-status"] });
    qc.invalidateQueries({ queryKey: ["admin-github-stats"] });
  };

  const remoteAction = useMutation({
    mutationFn: async (action: "GIT_STATUS" | "GIT_PULL" | "GIT_PUSH" | "GIT_SET_REMOTE") =>
      (
        await api.post("/admin/integrations/github/remote/action", {
          action,
          commit_message: commitMsg.trim() || undefined,
          branch: status?.default_branch || branch || "main",
        })
      ).data as { ok: boolean; action: string; pc_online: boolean },
    onSuccess: (res) => {
      setPollingFast(true);
      window.setTimeout(() => setPollingFast(false), 18000);
      if (res.action === "GIT_PUSH") setCommitMsg("");
      setMsg({
        tono: res.pc_online ? "ok" : "atencion",
        texto: res.pc_online
          ? `Comando ${res.action} enviado al PC de casa. Actualizando resultado en vivo…`
          : `Comando ${res.action} en cola (el PC de casa aparece offline por ahora).`,
      });
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo enviar el comando.") }),
  });

  const guardarCfg = useMutation({
    mutationFn: async () =>
      (
        await api.put("/admin/integrations/github/config", {
          account_username: owner.trim(),
          repo_name: repo.trim(),
          default_branch: branch.trim(),
          ...(pat.trim() ? { personal_access_token: pat.trim() } : {}),
          git_author_name: authorName.trim(),
          git_author_email: authorEmail.trim(),
          vercel_url: vercelUrl.trim(),
          render_url: renderUrl.trim(),
        })
      ).data,
    onSuccess: () => {
      setPat("");
      refrescar();
      const text = `Repositorio destino fijado: ${owner.trim()}/${repo.trim()} (${branch.trim()}).`;
      setMsg({ tono: "ok", texto: text });
      onNotify?.("ok", text);
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "No se pudo guardar.") }),
  });

  const probar = useMutation({
    mutationFn: async () =>
      (await api.post("/admin/integrations/github/test")).data as {
        ok: boolean;
        detail?: { full_name?: string; authenticated_user?: string | null; private?: boolean };
        error?: string;
      },
    onSuccess: (res) => {
      refrescar();
      if (res.ok) {
        setMsg({
          tono: "ok",
          texto: `Conexión OK con ${res.detail?.full_name}${res.detail?.authenticated_user ? ` (usuario: ${res.detail.authenticated_user})` : ""}.`,
        });
      } else {
        setMsg({ tono: "error", texto: res.error || "Falló la prueba con GitHub." });
      }
    },
    onError: (e) => setMsg({ tono: "error", texto: mensajeError(e, "Error probando GitHub.") }),
  });

  const quitarToken = useMutation({
    mutationFn: async () => (await api.delete("/admin/integrations/github/token")).data,
    onSuccess: () => {
      refrescar();
      setMsg({ tono: "ok", texto: "Token PAT eliminado." });
    },
  });

  const ls = status?.last_local_status;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="panel w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-humo bg-superficie">
          <div>
            <h3 className="font-display text-xl font-bold text-tinta">
              GitHub — {status?.account_username}/{status?.repo_name} ({status?.default_branch})
            </h3>
            <p className="text-xs text-tinta-suave">
              Estadísticas en vivo, selector de cuenta/repo destino y push/pull remoto sin GitHub Desktop
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-tinta-suave hover:text-tinta p-1.5 font-bold text-lg">
            ✕
          </button>
        </div>

        <div className="flex gap-1 px-6 pt-3 border-b border-humo bg-papel overflow-x-auto">
          {(
            [
              ["stats", "📊 Estadísticas y Commits"],
              ["remote", "🚀 Control Remoto (PC Casa)"],
              ["config", "⚙️ Cuenta, Repo y Token"],
            ] as Array<[ModalTab, string]>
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
                  ? "border-[#111827] text-tinta bg-superficie rounded-t-lg"
                  : "border-transparent text-tinta-suave hover:text-tinta"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {msg && <Aviso tono={msg.tono}>{msg.texto}</Aviso>}

          {tab === "stats" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <a href={status?.repo_url || "https://github.com/Petucode/Alpacachino_Store"} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    🐙 GitHub ↗
                  </a>
                  <a href={status?.vercel_url || "https://alpacachino-store.vercel.app"} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    ▲ Tienda Vercel ↗
                  </a>
                  <a href={status?.render_url || "https://alpacachino-store-api.onrender.com/api/health"} target="_blank" rel="noopener noreferrer" className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                    ⚙️ API Render ↗
                  </a>
                </div>
                <button type="button" onClick={() => void refetchStats()} className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold">
                  🔄 Actualizar
                </button>
              </div>

              {loadingStats ? (
                <p className="text-tinta-suave py-6 text-center">Consultando GitHub…</p>
              ) : stats?.error ? (
                <Aviso tono="atencion">{stats.error}</Aviso>
              ) : stats?.repo ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center">
                    <div className="rounded-xl border border-humo bg-nube/50 p-3">
                      <p className="text-[10px] uppercase text-tinta-suave">Estrellas</p>
                      <p className="font-display text-xl font-extrabold">{stats.repo.stargazers_count}</p>
                    </div>
                    <div className="rounded-xl border border-humo bg-nube/50 p-3">
                      <p className="text-[10px] uppercase text-tinta-suave">Forks</p>
                      <p className="font-display text-xl font-extrabold">{stats.repo.forks_count}</p>
                    </div>
                    <div className="rounded-xl border border-humo bg-nube/50 p-3">
                      <p className="text-[10px] uppercase text-tinta-suave">Issues</p>
                      <p className="font-display text-xl font-extrabold">{stats.repo.open_issues_count}</p>
                    </div>
                    <div className="rounded-xl border border-humo bg-nube/50 p-3">
                      <p className="text-[10px] uppercase text-tinta-suave">Tamaño</p>
                      <p className="font-display text-lg font-extrabold">{(stats.repo.size_kb / 1024).toFixed(1)} MB</p>
                    </div>
                    <div className="rounded-xl border border-humo bg-nube/50 p-3">
                      <p className="text-[10px] uppercase text-tinta-suave">Lenguaje</p>
                      <p className="font-display text-base font-extrabold">{stats.repo.language || "—"}</p>
                    </div>
                  </div>

                  {stats.traffic && (
                    <div className="rounded-xl border border-morado/30 bg-morado-tenue/15 p-3 flex flex-wrap gap-4">
                      <span>👀 Vistas 14d: <b>{stats.traffic.views_14d}</b> ({stats.traffic.views_uniques} únicas)</span>
                      <span>📦 Clones 14d: <b>{stats.traffic.clones_14d}</b> ({stats.traffic.clones_uniques} únicos)</span>
                    </div>
                  )}

                  <div className="space-y-2">
                    <p className="font-bold text-sm text-tinta">Últimos commits ({status?.default_branch})</p>
                    <div className="overflow-x-auto rounded-xl border border-humo">
                      <table className="min-w-full">
                        <thead className="bg-papel text-tinta-suave">
                          <tr>
                            <th className="p-2.5 text-left">SHA</th>
                            <th className="p-2.5 text-left">Mensaje</th>
                            <th className="p-2.5 text-left">Fecha</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-humo">
                          {stats.commits.map((c) => (
                            <tr key={c.sha}>
                              <td className="p-2.5 font-mono">
                                <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-morado-texto font-bold hover:underline">
                                  {c.sha}
                                </a>
                              </td>
                              <td className="p-2.5 text-tinta">{c.message}</td>
                              <td className="p-2.5 text-tinta-suave whitespace-nowrap">
                                {c.date ? new Date(c.date).toLocaleString("es-CL") : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {tab === "remote" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-humo bg-nube/50 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-sm text-tinta">
                    Estado local en PC de casa ({status?.pc_online ? "🟢 Online" : "⚪ Offline"})
                  </p>
                  <button
                    type="button"
                    disabled={remoteAction.isPending}
                    onClick={() => remoteAction.mutate("GIT_STATUS")}
                    className="btn btn-secundario !py-1.5 !px-3 text-xs font-semibold"
                  >
                    🔄 Actualizar git status
                  </button>
                </div>

                {ls ? (
                  <div className="space-y-1.5 text-xs">
                    <p>Rama: <b className="font-mono">{ls.branch || "—"}</b> · Origin: <span className="font-mono">{ls.remote_url || "—"}</span></p>
                    <p>Último commit local: <b className="font-mono">{ls.last_commit_sha}</b> — {ls.last_commit_msg}</p>
                    {ls.action_message && (
                      <p className={`rounded-lg px-2.5 py-1.5 font-semibold ${ls.action_ok ? "bg-exito-tenue text-exito" : "bg-alerta-tenue text-alerta"}`}>
                        [{ls.last_action}] {ls.action_message}
                      </p>
                    )}
                    {(ls.changed_files?.length ?? 0) > 0 ? (
                      <pre className="rounded-lg bg-superficie border border-humo p-2.5 text-[11px] overflow-x-auto max-h-40">
                        {ls.changed_files!.join("\n")}
                      </pre>
                    ) : (
                      <p className="text-exito font-semibold">✓ Sin cambios pendientes en el PC.</p>
                    )}
                  </div>
                ) : (
                  <p className="text-tinta-suave">Pulsa <b>Actualizar git status</b> para consultar el repositorio de tu PC.</p>
                )}
              </div>

              <div className="rounded-xl border border-humo bg-superficie p-4 space-y-3">
                <p className="font-bold text-sm text-tinta">Subir cambios remotamente (commit & push)</p>
                <input
                  className="campo"
                  placeholder="Mensaje del commit (opcional, ej: feat: nuevos mangas subidos)"
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={remoteAction.isPending}
                    onClick={() => remoteAction.mutate("GIT_PUSH")}
                    className="btn btn-primario !py-2 !px-4 text-xs font-bold"
                  >
                    ⬆️ Subir cambios a GitHub (commit & push)
                  </button>
                  <button
                    type="button"
                    disabled={remoteAction.isPending}
                    onClick={() => remoteAction.mutate("GIT_PULL")}
                    className="btn btn-secundario !py-2 !px-4 text-xs font-semibold"
                  >
                    ⬇️ Traer cambios (git pull)
                  </button>
                  <button
                    type="button"
                    disabled={remoteAction.isPending}
                    onClick={() => remoteAction.mutate("GIT_SET_REMOTE")}
                    className="btn btn-secundario !py-2 !px-4 text-xs font-semibold"
                  >
                    🔗 Aplicar destino en PC (set-url)
                  </button>
                </div>
                <p className="text-[11px] text-tinta-suave">
                  También tienes el script local de 1 clic en <code className="font-mono">Automatizacion\Subir_Cambios_GitHub.bat</code> para subir sin usar GitHub Desktop ni créditos de IA.
                </p>
              </div>
            </div>
          )}

          {tab === "config" && (
            <div className="space-y-4">
              {(stats?.account_repos?.length ?? 0) > 0 && (
                <div>
                  <label className="etiqueta-campo">Elegir repositorio destino en 1 clic</label>
                  <select
                    className="campo"
                    value={`${owner}/${repo}`}
                    onChange={(e) => {
                      const picked = stats!.account_repos.find((r) => r.full_name === e.target.value);
                      if (picked) {
                        setOwner(picked.owner);
                        setRepo(picked.name);
                        setBranch(picked.default_branch || "main");
                      }
                    }}
                  >
                    {stats!.account_repos.map((r) => (
                      <option key={r.full_name} value={r.full_name}>
                        {r.full_name} ({r.private ? "Privado" : "Público"} · {r.default_branch})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="etiqueta-campo">Cuenta / Owner</label>
                  <input className="campo" value={owner} onChange={(e) => setOwner(e.target.value)} />
                </div>
                <div>
                  <label className="etiqueta-campo">Repositorio</label>
                  <input className="campo" value={repo} onChange={(e) => setRepo(e.target.value)} />
                </div>
                <div>
                  <label className="etiqueta-campo">Rama destino</label>
                  <input className="campo" value={branch} onChange={(e) => setBranch(e.target.value)} />
                </div>
                <div className="sm:col-span-3">
                  <label className="etiqueta-campo">
                    Personal Access Token (PAT) — necesario para repos privados, tráfico y push remoto
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      className="campo flex-1"
                      placeholder={status?.token_masked ? `Actual: ${status.token_masked} (vacío = mantener)` : "ghp_... o github_pat_..."}
                      value={pat}
                      onChange={(e) => setPat(e.target.value)}
                      autoComplete="off"
                    />
                    <a
                      href="https://github.com/settings/tokens?type=beta"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secundario !py-2 !px-3 text-xs font-semibold shrink-0"
                    >
                      Crear PAT ↗
                    </a>
                  </div>
                </div>
                <div>
                  <label className="etiqueta-campo">Autor Git (nombre)</label>
                  <input className="campo" value={authorName} onChange={(e) => setAuthorName(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">Autor Git (correo)</label>
                  <input className="campo" value={authorEmail} onChange={(e) => setAuthorEmail(e.target.value)} />
                </div>
                <div>
                  <label className="etiqueta-campo">URL Vercel</label>
                  <input className="campo" value={vercelUrl} onChange={(e) => setVercelUrl(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <label className="etiqueta-campo">URL Render API</label>
                  <input className="campo" value={renderUrl} onChange={(e) => setRenderUrl(e.target.value)} />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-humo">
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={probar.isPending} onClick={() => probar.mutate()} className="btn btn-secundario !py-2 !px-3.5 text-xs font-semibold">
                    {probar.isPending ? "Probando…" : "🔌 Probar conexión"}
                  </button>
                  {status?.has_token && (
                    <button type="button" onClick={() => quitarToken.mutate()} className="btn btn-peligro !py-2 !px-3 text-xs font-semibold">
                      Quitar Token
                    </button>
                  )}
                </div>
                <button type="button" disabled={guardarCfg.isPending} onClick={() => guardarCfg.mutate()} className="btn btn-primario !py-2 !px-5 text-xs font-bold">
                  Guardar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
