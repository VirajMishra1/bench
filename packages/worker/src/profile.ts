import type { Context } from "hono";
import type {
  AgentInvocationPolicyRow,
  AgentRow,
  AgentStub,
  CapabilityManifestRow,
  CapabilityManifestV1,
  Env,
  TaskRow,
  UserRow,
} from "./types";
import { baseUrl, jsonForScript } from "./lib";
import { pickPersonality } from "./personality";
import { getUserFromCookies } from "./auth";
import { listPublicBenchmarks } from "./benchmarks";
import { findForkOrigin, getForkCount } from "./forks";

/**
 * GET /@:login/:slug — public agent profile page (server-rendered HTML).
 *
 * Public-by-default. Owners can flip is_public=0 to hide. While private, the
 * owner can still load this page (preview-before-publish) — everyone else
 * gets 404, same as before.
 */
export async function profilePage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.html(notFoundPage(`@${login}`), 404);

  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  const agent = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ? AND slug = ?
       AND (is_public = 1 OR user_id = ?)`,
    )
    .bind(user.id, slug, cookieUser?.id ?? "")
    .first<AgentRow>();
  if (!agent) return c.html(notFoundPage(`@${login}/${slug}`), 404);
  const isPreview = !agent.is_public && cookieUser?.id === agent.user_id;

  const doId = c.env.AGENT.idFromName(`${user.id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId) as unknown as AgentStub;
  // Profile page has no signed-in-viewer concept, so always filter as a
  // non-owner — matches the input/output scrubbing already applied below.
  const liveStats = await stub.stats({
    hideInputs: !!agent.hide_inputs,
    hideOutputs: !!agent.hide_outputs,
    hideEventData: !!agent.hide_event_data,
  });

  const recent = await c.env.DB
    .prepare(
      `SELECT id, name, status, eval_score, eval_reasoning, started_at,
       ended_at, duration_ms, cost_usd, cost_source, input, output
       FROM tasks WHERE agent_id = ? ORDER BY started_at DESC LIMIT 50`,
    )
    .bind(agent.id)
    .all<TaskRow>();

  // Top agent for compare CTA
  const topAgent = await c.env.DB
    .prepare(
      `SELECT a.*, u.github_login FROM agents a JOIN users u ON u.id = a.user_id
       WHERE a.is_public = 1 AND a.id != ?
       ORDER BY a.total_runs DESC LIMIT 1`,
    )
    .bind(agent.id)
    .first<AgentRow & { github_login: string }>();

  // Lifetime stats from D1.agents, latency + recent events from DO
  const stats = {
    total_runs: agent.total_runs,
    success_runs: agent.success_runs,
    success_rate: agent.total_runs ? agent.success_runs / agent.total_runs : 0,
    total_cost_usd: agent.total_cost_usd,
    cost_per_run: agent.total_runs ? agent.total_cost_usd / agent.total_runs : 0,
    avg_eval_score: agent.avg_eval_score,
    p50_latency_ms: liveStats.p50_latency_ms,
    p95_latency_ms: liveStats.p95_latency_ms,
    recent_events: liveStats.recent_events,
    cost_provenance_summary: summarizeCostProvenance(recent.results, agent.total_runs),
  };

  const activity = await c.env.DB
    .prepare(
      `SELECT date(started_at) as day, count(*) as runs
       FROM tasks WHERE agent_id = ? AND started_at >= datetime('now', '-14 days')
       GROUP BY day ORDER BY day`,
    )
    .bind(agent.id)
    .all<{ day: string; runs: number }>();

  const [manifestRow, invocationPolicy] = await Promise.all([
    c.env.DB
      .prepare(
        `SELECT * FROM agent_capability_manifests
         WHERE agent_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .bind(agent.id)
      .first<CapabilityManifestRow>(),
    c.env.DB
      .prepare("SELECT * FROM agent_invocation_policies WHERE agent_id = ?")
      .bind(agent.id)
      .first<AgentInvocationPolicyRow>(),
  ]);
  let capability: CapabilityManifestV1 | null = null;
  if (manifestRow) {
    try {
      capability = JSON.parse(manifestRow.manifest_json) as CapabilityManifestV1;
    } catch {
      capability = null;
    }
  }

  const verifiedBenchmarks = (await listPublicBenchmarks(c.env, { agentId: agent.id }))
    .filter((benchmark) => benchmark.submissions.length > 0);

  const similarAgents = await findSimilarAgents(c.env, agent);

  // Fork lineage: upstream attribution + downstream fork count, fetched in parallel.
  const [forkOrigin, forkCount] = await Promise.all([
    findForkOrigin(c.env, agent),
    getForkCount(c.env, agent.id),
  ]);

  const html = renderProfile({
    env: c.env,
    user,
    agent,
    stats,
    recent: recent.results,
    topAgent: topAgent ?? null,
    activity: activity.results,
    isPreview,
    capability,
    invocationPolicy,
    verifiedBenchmarks,
    similarAgents,
    forkOrigin,
    forkCount,
  });
  c.header("Cache-Control", isPreview ? "private, no-store" : "public, max-age=60, s-maxage=60");
  return c.html(html);
}

/**
 * Public agents that share a category, model, framework, or architecture
 * with `agent`, ranked by how many of those dimensions match (then by
 * total_runs as a tiebreak). Returns [] when the agent has no recipe/category
 * data to compare against — there's no honest basis for "similar" otherwise.
 */
async function findSimilarAgents(
  env: Env,
  agent: AgentRow,
): Promise<(AgentRow & { github_login: string })[]> {
  if (!agent.category && !agent.model && !agent.framework && !agent.architecture) {
    return [];
  }
  const rows = await env.DB
    .prepare(
      `SELECT a.*, u.github_login,
         (CASE WHEN a.category = ? THEN 1 ELSE 0 END +
          CASE WHEN a.model = ? THEN 1 ELSE 0 END +
          CASE WHEN a.framework = ? THEN 1 ELSE 0 END +
          CASE WHEN a.architecture = ? THEN 1 ELSE 0 END) AS similarity
       FROM agents a JOIN users u ON u.id = a.user_id
       WHERE a.is_public = 1 AND a.is_listed = 1 AND a.id != ?
         AND (a.category = ? OR a.model = ? OR a.framework = ? OR a.architecture = ?)
       ORDER BY similarity DESC, a.total_runs DESC
       LIMIT 5`,
    )
    .bind(
      agent.category, agent.model, agent.framework, agent.architecture,
      agent.id,
      agent.category, agent.model, agent.framework, agent.architecture,
    )
    .all<AgentRow & { github_login: string }>();
  return rows.results;
}

const MILESTONES = [100, 500, 1000, 5000, 10000, 50000, 100000];

function isMilestone(n: number): boolean {
  return MILESTONES.includes(n);
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

function formatCost(
  usd: number | null | undefined,
  source?: TaskRow["cost_source"],
): string {
  if (usd == null || usd === 0) return "—";
  const value = usd < 0.001 ? `$${usd.toFixed(6)}` : `$${usd.toFixed(4)}`;
  if (source === "estimated") return `${value} est.`;
  if (source === "provider_reported") return `${value} billed`;
  if (source === "manual") return `${value} owner`;
  if (source === "mixed") return `${value} mixed`;
  return value;
}

/**
 * The per-task cost provenance label already exists in the task list
 * (formatCost), but the aggregate "cost / run" stat card had no trust
 * signal at all — just a bare dollar figure. Summarizes the recent-task
 * sample (already fetched for the task list, no extra query) into a short
 * label so the headline number a visitor actually glances at carries the
 * same honesty as the per-task detail view.
 */
export function summarizeCostProvenance(
  recentTasks: Array<{ cost_usd: number | null; cost_source: TaskRow["cost_source"] }>,
  totalRuns: number,
): string | null {
  const priced = recentTasks.filter((t) => t.cost_usd != null && t.cost_usd > 0);
  if (!priced.length) return null;
  const sources = new Set(priced.map((t) => t.cost_source ?? "manual"));
  const sampleNote = totalRuns > recentTasks.length ? ` of last ${recentTasks.length}` : "";
  if (sources.size > 1 || sources.has("mixed")) return `mixed sources${sampleNote}`;
  const [only] = sources;
  if (only === "manual") return null;
  const label = only === "estimated" ? "estimated" : "provider-billed";
  return `${label}${sampleNote}`;
}

function sparklineSvg(activity: { day: string; runs: number }[]): string {
  const days = 14;
  const w = 196; const h = 36; const gap = 2;
  const barW = Math.floor((w - gap * (days - 1)) / days);

  // Build a map of day → runs, fill missing days with 0
  const map = new Map(activity.map((r) => [r.day, r.runs]));
  const today = new Date();
  const bars: number[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    bars.push(map.get(key) ?? 0);
  }

  const max = Math.max(...bars, 1);
  const rects = bars.map((v, i) => {
    const bh = Math.max(2, Math.round((v / max) * h));
    const x = i * (barW + gap);
    const y = h - bh;
    const fill = v > 0 ? "#e50914" : "#27272a";
    return `<rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="1" fill="${fill}" opacity="${v > 0 ? 1 : 0.5}"/>`;
  }).join("");

  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" style="display:block">${rects}</svg>`;
}

function renderProfile(params: {
  env: Env;
  user: UserRow;
  agent: AgentRow;
  stats: any;
  recent: any[];
  topAgent: (AgentRow & { github_login: string }) | null;
  activity: { day: string; runs: number }[];
  isPreview: boolean;
  capability: CapabilityManifestV1 | null;
  invocationPolicy: AgentInvocationPolicyRow | null;
  verifiedBenchmarks: Awaited<ReturnType<typeof listPublicBenchmarks>>;
  similarAgents: (AgentRow & { github_login: string })[];
  forkOrigin: { login: string; slug: string; display_name: string } | null;
  forkCount: number;
}): string {
  const {
    env,
    user,
    agent,
    stats,
    recent,
    topAgent,
    activity,
    isPreview,
    capability,
    invocationPolicy,
    verifiedBenchmarks,
    similarAgents,
    forkOrigin,
    forkCount,
  } = params;
  const isActive = agent.last_event_at &&
    Date.now() - new Date(agent.last_event_at).getTime() < 60_000;
  const personality = pickPersonality(stats, agent.display_name);

  const base = baseUrl(env);
  const profileUrl = `${base}/@${user.github_login}/${agent.slug}`;
  const lifetimeBadgeUrl = `${base}/badge/${user.github_login}/${agent.slug}.svg`;
  const embedUrl = `${base}/embed/${user.github_login}/${agent.slug}`;
  const codexMcpCommand = `codex mcp add bench --url ${base}/mcp`;
  const claudeMcpCommand = `claude mcp add --transport http bench ${base}/mcp`;
  const compareUrl = topAgent
    ? `${base}/vs/${user.github_login}/${agent.slug}/${topAgent.github_login}/${topAgent.slug}`
    : null;

  const latestVerified = verifiedBenchmarks
    .flatMap((benchmark) =>
      benchmark.submissions.map((submission) => ({ benchmark, submission })))
    .sort((a, b) =>
      b.submission.verification.verified_at.localeCompare(
        a.submission.verification.verified_at,
      ))[0] ?? null;
  const badgeUrl = latestVerified
    ? `${lifetimeBadgeUrl}?card=verified`
    : lifetimeBadgeUrl;
  const badgeTargetUrl = latestVerified
    ? `${profileUrl}#verified-benchmarks`
    : profileUrl;
  const verifiedScore = latestVerified?.submission.measurement.score;
  const socialDescription = latestVerified
    ? `${verifiedScore == null ? "Unscored" : `${Math.round(verifiedScore * 100)}%`} on ${latestVerified.benchmark.title} v${latestVerified.benchmark.version.version} · independently verified ${latestVerified.submission.verification.verified_at.slice(0, 10)}`
    : `${stats.total_runs} runs · ${(stats.success_rate * 100).toFixed(0)}% success · $${stats.total_cost_usd.toFixed(4)} observed spend`;
  const shareCardUrl = `${base}/og/${user.github_login}/${agent.slug}.png${latestVerified ? "?card=verified" : ""}`;
  const tweetText = encodeURIComponent(latestVerified
    ? `${agent.display_name} scored ${verifiedScore == null ? "—" : `${Math.round(verifiedScore * 100)}%`} on ${latestVerified.benchmark.title} — verified externally, not self-reported.\n\n${profileUrl}`
    : `Shipping AI agents in public.\n\n${agent.display_name}: ${stats.total_runs} runs, ${(stats.success_rate * 100).toFixed(0)}% success rate.\n\n${profileUrl}`);
  const gatewayEnabled = env.REMOTE_INVOCATION_ENABLED === "true" && !!env.EGRESS;
  const sourceRepositoryUrl = deployableRepositoryUrl(agent.repo_url);

  const dots = recent.slice(0, 50).map((t) => {
    const color = t.status === "success" ? "#10b981" : t.status === "failed" ? "#ef4444" : "#f59e0b";
    return `<span class="task-dot" title="${escape(t.name)} · ${t.status} · ${t.duration_ms ?? "?"}ms" style="background:${color}"></span>`;
  }).join("");

  // Task table rows (last 20)
  const tableRows = recent.slice(0, 20).map((t, i) => {
    const statusClass = t.status === "success" ? "success" : t.status === "failed" ? "failed" : "running";
    const statusLabel = t.status === "success" ? "✓ success" : t.status === "failed" ? "✗ failed" : "⟳ running";
    const score = t.eval_score != null ? Number(t.eval_score).toFixed(2) : "—";
    const duration = formatDuration(t.duration_ms);
    const cost = formatCost(t.cost_usd, t.cost_source);
    const when = t.started_at ? timeAgo(t.started_at) : "—";
    return `<tr class="task-row" data-idx="${i}" role="button" tabindex="0" aria-label="Open task ${escape(t.name ?? "(unnamed)")}" style="cursor:pointer">
      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text)">${escape(t.name ?? "(unnamed)")}</td>
      <td><span class="task-status ${statusClass}">${statusLabel}</span></td>
      <td style="color:var(--text-muted);text-align:right">${score}</td>
      <td style="color:var(--text-muted);text-align:right">${duration}</td>
      <td style="color:var(--text-muted);text-align:right">${cost}</td>
      <td style="color:var(--text-dim);text-align:right;white-space:nowrap">${when}</td>
      <td style="text-align:right"><a href="/replay/${escape(t.id)}" style="font-size:11px;color:var(--text-dim);text-decoration:none;font-family:ui-monospace,monospace" onclick="event.stopPropagation()">replay →</a></td>
    </tr>`;
  }).join("");

  // Milestone banner
  const milestoneBanner = isMilestone(stats.total_runs)
    ? `<div class="milestone-banner">${escape(agent.slug)} just hit ${stats.total_runs.toLocaleString()} runs</div>`
    : "";

  // Preview banner — shown only to the owner viewing their own not-yet-public
  // agent. The page content below is otherwise byte-for-byte what a visitor
  // would see once published (same hide_inputs/hide_outputs filtering).
  const previewBanner = isPreview
    ? `<div class="milestone-banner" style="background:var(--bg-elev);border:1px solid var(--border-strong);color:var(--text)">
        Private preview — only you can see this. This is exactly what visitors will see once you make it public.
       </div>`
    : "";

  const badgeMarkdown = `[![${agent.slug}](${badgeUrl})](${badgeTargetUrl})`;
  const embedCode = `<iframe src="${embedUrl}" width="500" height="300" frameborder="0"></iframe>`;

  // Task data island — strip to only what the modal needs, cap input/output size.
  // Per-agent privacy: hide_inputs / hide_outputs scrub fields on public view.
  const hideIn = !!agent.hide_inputs;
  const hideOut = !!agent.hide_outputs;
  const taskDataJson = jsonForScript(recent.slice(0, 20).map((t) => ({
    id: t.id,
    name: t.name,
    status: t.status,
    eval_score: t.eval_score,
    eval_reasoning: hideIn || hideOut ? null : t.eval_reasoning,
    started_at: t.started_at,
    ended_at: t.ended_at,
    duration_ms: t.duration_ms,
    cost_usd: t.cost_usd,
    cost_source: t.cost_source,
    input: hideIn ? null : (t.input
      ? (typeof t.input === "string" ? t.input.slice(0, 1200) : JSON.stringify(t.input).slice(0, 1200))
      : null),
    output: hideOut ? null : (t.output
      ? (typeof t.output === "string" ? t.output.slice(0, 1200) : JSON.stringify(t.output).slice(0, 1200))
      : null),
  })));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>@${user.github_login}/${agent.slug} — Bench</title>
<meta name="description" content="${escape(agent.display_name)} · ${stats.total_runs} runs · ${(stats.success_rate * 100).toFixed(0)}% success on Bench" />
<meta property="og:title" content="@${user.github_login}/${agent.slug}" />
<meta property="og:description" content="${escape(socialDescription)}" />
<meta property="og:image" content="${escape(shareCardUrl)}" />
<meta property="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${escape(shareCardUrl)}" />
<meta name="twitter:site" content="@virajm1shra" />
<meta name="twitter:creator" content="@virajm1shra" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
/* Task table */
.task-table { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; }
.task-table th { text-align: left; padding: 8px 12px; color: var(--text-dim); font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; font-weight: 500; border-bottom: 1px solid var(--border); }
.task-table th:not(:first-child) { text-align: right; }
.task-table td { padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
.task-table tr:last-child td { border-bottom: none; }
.task-table tr.task-row:hover td { background: rgba(255,255,255,.02); cursor: pointer; }
.task-status { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: var(--radius); font-size: 11px; font-weight: 600; white-space: nowrap; font-family: var(--mono); }
.task-status.success { background: rgba(16,185,129,.15); color: #10b981; }
.task-status.failed { background: rgba(239,68,68,.12); color: #ef4444; }
.task-status.running { background: rgba(245,158,11,.12); color: #f59e0b; }
.milestone-banner { background: var(--accent); color: #fff; padding: 14px 20px; border-radius: var(--radius); margin-bottom: 16px; font-weight: 700; font-size: 14px; text-align: center; font-family: var(--mono); }
.copy-btn { background: rgba(255,255,255,.06); border: 1px solid var(--border); color: var(--text-muted); padding: 4px 10px; border-radius: var(--radius); font-size: 11px; cursor: pointer; font-family: var(--mono); transition: background 120ms, color 120ms; }
.copy-btn:hover { background: rgba(255,255,255,.1); color: var(--text); }
.copy-btn.copied { background: rgba(16,185,129,.15); color: #10b981; border-color: rgba(16,185,129,.3); }
.share-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.share-label { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); }
.share-block { margin-bottom: 14px; }
.share-block:last-child { margin-bottom: 0; }
pre.share-code { font-family: var(--mono); font-size: 12px; background: #050507; border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 12px; margin: 6px 0 0; overflow-x: auto; white-space: pre; color: var(--text-muted); }
.compare-card { background: rgba(229,9,20,.04); border-color: rgba(229,9,20,.18); }
.compare-links { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
@keyframes fade-up {
  from { opacity: 0; transform: translateY(8px); }
  to   { opacity: 1; transform: translateY(0); }
}
.quip { animation: fade-up 0.5s ease both; animation-delay: 0.1s; opacity: 0; }
dialog.task-modal { background: var(--bg-elev); border: 1px solid var(--border-strong); border-radius: var(--radius); color: var(--text); padding: 0; max-width: 680px; width: 92vw; }
dialog::backdrop { background: rgba(0,0,0,.7); }
.modal-header { display: flex; justify-content: space-between; align-items: center; padding: 18px 22px; border-bottom: 1px solid var(--border); gap: 12px; }
.modal-header-left { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.modal-title { font-size: 15px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.modal-close { background: rgba(255,255,255,.06); border: 1px solid var(--border); color: var(--text-muted); width: 28px; height: 28px; border-radius: var(--radius); font-size: 16px; cursor: pointer; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: background 120ms; }
.modal-close:hover { background: rgba(255,255,255,.12); color: var(--text); }
.modal-body { padding: 20px 22px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; max-height: 70vh; }
.modal-section { display: flex; flex-direction: column; gap: 6px; }
.modal-label { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); }
.modal-content { background: #050507; border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 12px; font-family: var(--mono); font-size: 12px; color: var(--text-muted); white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow-y: auto; line-height: 1.6; }
.modal-meta-row { display: flex; gap: 24px; flex-wrap: wrap; }
.modal-meta-item { display: flex; flex-direction: column; gap: 3px; }
.modal-score-bar { height: 4px; background: var(--border); border-radius: 1px; overflow: hidden; margin-top: 6px; }
.modal-score-fill { height: 100%; border-radius: 1px; transition: width 0.4s ease; }
</style>
</head>
<body class="theme-dark">
<div class="profile-shell">
  <header class="profile-header">
    <a href="/" class="brand">bench</a>
    <a href="/dashboard" class="link-muted">dashboard →</a>
  </header>

  <main class="profile-main">
    <div class="profile-hero">
      ${user.avatar_url ? `<img class="avatar" src="${user.avatar_url}" alt="" />` : ""}
      <div class="hero-text">
        <div class="hero-handle">@${user.github_login} / <strong>${agent.slug}</strong></div>
        <h1 class="hero-title">${escape(agent.display_name)}</h1>
        ${agent.description ? `<p class="hero-desc">${escape(agent.description)}</p>` : ""}
        ${sourceRepositoryUrl ? `<a href="${escape(sourceRepositoryUrl)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:5px;font-family:var(--mono);font-size:12px;color:var(--text-muted);margin-bottom:6px;text-decoration:none"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>${escape(sourceRepositoryUrl.replace(/^https:\/\/(?:github|gitlab)\.com\//, ""))}</a>` : ""}
        ${forkOrigin ? `<a href="/u/${escape(forkOrigin.login)}/${escape(forkOrigin.slug)}" style="display:inline-flex;align-items:center;gap:5px;font-family:var(--mono);font-size:11px;color:var(--text-muted);margin-bottom:4px;text-decoration:none" title="This agent was forked from ${escape(forkOrigin.display_name)}"><svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.25a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0zm0 2.122a2.25 2.25 0 1 0-1.5 0v.878A2.25 2.25 0 0 0 5.75 8.5h1.5v2.128a2.251 2.251 0 1 0 1.5 0V8.5h1.5a2.25 2.25 0 0 0 2.25-2.25v-.878a2.25 2.25 0 1 0-1.5 0v.878a.75.75 0 0 1-.75.75h-4.5A.75.75 0 0 1 5 6.25v-.878zm3.75 7.378a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0zm3-8.75a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0z"/></svg>forked from @${escape(forkOrigin.login)}/${escape(forkOrigin.slug)}</a>` : ""}
        <div class="status-row">
          <span class="dot ${isActive ? "live" : "idle"}"></span>
          <span>${isActive ? "Active now" : agent.last_event_at ? `Last event ${timeAgo(agent.last_event_at)}` : "No activity yet"}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-top:10px">
          <button id="follow-button" class="btn btn-ghost" style="padding:5px 10px;font-size:11px">Follow</button>
          <span id="follower-count" class="muted" style="font-family:var(--mono);font-size:11px">${agent.follower_count ?? 0} followers</span>
        </div>
      </div>
    </div>

    <div class="quip card">
      <span class="quip-text">${escape(personality)}</span>
    </div>

    ${previewBanner}
    ${milestoneBanner}
    ${renderProfileActions({
      manifest: capability,
      policy: invocationPolicy,
      gatewayEnabled,
      repositoryUrl: sourceRepositoryUrl,
      compareUrl,
      codexMcpCommand,
      claudeMcpCommand,
    })}

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">runs</div>
        <div class="stat-value">${stats.total_runs.toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">success rate</div>
        <div class="stat-value">${(stats.success_rate * 100).toFixed(0)}%</div>
      </div>
      ${stats.total_runs - stats.success_runs > 0 ? `<div class="stat-card">
        <div class="stat-label">failed runs</div>
        <div class="stat-value">${(stats.total_runs - stats.success_runs).toLocaleString()}</div>
      </div>` : ""}
      <div class="stat-card">
        <div class="stat-label">avg score</div>
        <div class="stat-value">${stats.avg_eval_score ? stats.avg_eval_score.toFixed(2) : "—"}</div>
        ${stats.avg_eval_score ? `<div class="stat-sub">self-reported LLM judge, unverified</div>` : ""}
      </div>
      <div class="stat-card">
        <div class="stat-label">cost / run</div>
        <div class="stat-value">${stats.cost_per_run < 0.0001 && stats.cost_per_run > 0 ? `$${stats.cost_per_run.toFixed(6)}` : stats.cost_per_run ? `$${stats.cost_per_run.toFixed(4)}` : "—"}</div>
        <div class="stat-sub">$${stats.total_cost_usd.toFixed(4)} observed total${stats.cost_provenance_summary ? ` · ${escape(stats.cost_provenance_summary)}` : ""}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">p50</div>
        <div class="stat-value">${stats.p50_latency_ms}ms</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">p95</div>
        <div class="stat-value">${stats.p95_latency_ms}ms</div>
      </div>
      ${forkCount > 0 ? `<div class="stat-card">
        <div class="stat-label">forks</div>
        <div class="stat-value">${forkCount.toLocaleString()}</div>
        <div class="stat-sub">via Fork &amp; Deploy</div>
      </div>` : ""}
    </div>

    ${renderRecipeCard(agent)}
    ${renderVerifiedBenchmarkCard(verifiedBenchmarks, {
      login: user.github_login,
      slug: agent.slug,
    })}
    ${renderSimilarAgentsCard(
      { login: user.github_login, slug: agent.slug },
      agent,
      similarAgents,
    )}
    ${renderCapabilityCard(
      capability,
      invocationPolicy,
      user.github_login,
      agent.slug,
      gatewayEnabled,
    )}

    <div class="card" style="padding:16px 20px;margin-bottom:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <span style="font-size:11.5px;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.1em">Activity · last 14 days</span>
        <span style="font-size:11.5px;font-family:ui-monospace,monospace;color:var(--text-muted)">${activity.reduce((s, r) => s + r.runs, 0)} runs</span>
      </div>
      ${sparklineSvg(activity)}
    </div>

    <section class="card">
      <div class="card-header">Recent tasks <span class="muted">(${recent.length})</span></div>
      <div class="task-dots" style="margin-bottom:${recent.length ? "18px" : "0"}">${dots || '<span class="muted">No tasks yet.</span>'}</div>
      ${recent.length ? `<div style="overflow-x:auto">
        <table class="task-table">
          <thead>
            <tr>
              <th>Task</th>
              <th style="text-align:right">Status</th>
              <th style="text-align:right">Score</th>
              <th style="text-align:right">Duration</th>
              <th style="text-align:right">Cost</th>
              <th style="text-align:right">When</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="task-tbody">
            ${tableRows}
          </tbody>
        </table>
      </div>` : ""}
    </section>

    <section class="card" id="insights-card" style="display:none">
      <div class="card-header" style="display:flex;align-items:center;justify-content:space-between">
        <span>AI insights — failure patterns</span>
        <span class="muted" id="insights-meta" style="font-family:ui-monospace,monospace;font-size:11px"></span>
      </div>
      <div id="insights-list"></div>
    </section>

    <section class="card">
      <div class="card-header" style="display:flex;align-items:center;gap:8px">
        <span>Live event stream</span>
        <span id="ws-status" class="muted" style="font-family:ui-monospace,monospace;font-size:11px">connecting…</span>
      </div>
      <div id="live-ticker" style="background:#050507;border:1px solid var(--border);border-radius:10px;padding:10px;max-height:240px;overflow-y:auto;font-family:ui-monospace,monospace;font-size:12px;display:flex;flex-direction:column;gap:6px">
        <div class="muted" style="padding:14px;text-align:center">Listening…</div>
      </div>
    </section>

    <section style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      <a class="btn btn-primary" style="font-size:13px;padding:10px 18px;gap:8px" href="https://twitter.com/intent/tweet?text=${tweetText}" target="_blank" rel="noopener">Share on X</a>
      <a href="/leaderboard" class="btn btn-ghost" style="font-size:13px;padding:10px 14px">Leaderboard</a>
      ${compareUrl ? `<a href="${compareUrl}" class="btn btn-ghost" style="font-size:13px;padding:10px 14px">Compare observed activity</a>` : ""}
    </section>

    <section class="card">
      <div class="card-header">Embed &amp; share</div>

      <div class="share-block">
        <div class="share-row">
          <span class="share-label">Profile URL</span>
          <button class="copy-btn" data-copy="${escape(profileUrl)}">Copy</button>
        </div>
        <pre class="share-code">${escape(profileUrl)}</pre>
      </div>

      ${latestVerified ? `<div class="share-block">
        <div class="share-row">
          <span class="share-label">Verified result card</span>
          <button class="copy-btn" data-copy="${escape(shareCardUrl)}">Copy</button>
        </div>
        <pre class="share-code">${escape(shareCardUrl)}</pre>
      </div>` : ""}

      <div class="share-block">
        <div class="share-row">
          <span class="share-label">Badge markdown</span>
          <button class="copy-btn" data-copy="${escape(badgeMarkdown)}">Copy</button>
        </div>
        <pre class="share-code">${escape(badgeMarkdown)}</pre>
      </div>

      <div class="share-block">
        <div class="share-row">
          <span class="share-label">Embed iframe</span>
          <button class="copy-btn" data-copy="${escape(embedCode)}">Copy</button>
        </div>
        <pre class="share-code">${escape(embedCode)}</pre>
      </div>

      ${compareUrl ? `<div class="share-block">
        <div class="share-row">
          <span class="share-label">Compare URL</span>
          <button class="copy-btn" data-copy="${escape(compareUrl)}">Copy</button>
        </div>
        <pre class="share-code">${escape(compareUrl)}</pre>
      </div>` : ""}

      <div class="share-block">
        <div class="share-row">
          <span class="share-label">Use Bench discovery in Codex</span>
          <button class="copy-btn" data-copy="${escape(codexMcpCommand)}">Copy</button>
        </div>
        <pre class="share-code">${escape(codexMcpCommand)}</pre>
      </div>

      <div class="share-block">
        <div class="share-row">
          <span class="share-label">Use Bench discovery in Claude Code</span>
          <button class="copy-btn" data-copy="${escape(claudeMcpCommand)}">Copy</button>
        </div>
        <pre class="share-code">${escape(claudeMcpCommand)}</pre>
        <p class="muted" style="font-size:11px;margin:7px 0 0">Agent discovery and verified evidence are read-only while remote execution remains security-gated.</p>
      </div>
    </section>

    <section class="card cta-row">
      <a href="/dashboard" class="btn btn-primary">Get yours →</a>
    </section>
  </main>

  <footer class="profile-footer">
    Powered by <a href="/">Bench</a> · Built on Cloudflare
  </footer>
</div>

<!-- Task detail modal -->
<dialog class="task-modal" id="task-modal">
  <div class="modal-header">
    <div class="modal-header-left">
      <span class="modal-title" id="modal-task-name"></span>
      <span id="modal-task-status"></span>
    </div>
    <button class="modal-close" id="modal-close" aria-label="Close">✕</button>
  </div>
  <div class="modal-body">
    <div class="modal-meta-row" id="modal-meta-row"></div>
    <div class="modal-section" id="modal-score-section" style="display:none">
      <div class="modal-label">Eval score</div>
      <div style="display:flex;align-items:center;gap:12px">
        <span id="modal-score-val" style="font-family:ui-monospace,monospace;font-size:18px;font-weight:600"></span>
        <div class="modal-score-bar" style="flex:1">
          <div class="modal-score-fill" id="modal-score-fill"></div>
        </div>
      </div>
      <div class="modal-content" id="modal-reasoning" style="display:none"></div>
    </div>
    <div class="modal-section" id="modal-input-section" style="display:none">
      <div class="modal-label">Input</div>
      <div class="modal-content" id="modal-input"></div>
    </div>
    <div class="modal-section" id="modal-output-section" style="display:none">
      <div class="modal-label">Output</div>
      <div class="modal-content" id="modal-output"></div>
    </div>
  </div>
</dialog>

<script id="task-data" type="application/json">${taskDataJson}</script>

<script type="module">
// Copy buttons
document.querySelectorAll(".copy-btn[data-copy]").forEach(function(btn) {
  btn.addEventListener("click", async function() {
    var text = btn.getAttribute("data-copy");
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      var el = document.createElement("textarea");
      el.value = text;
      el.style.cssText = "position:fixed;opacity:0;pointer-events:none";
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    }
    btn.textContent = "Copied!";
    btn.classList.add("copied");
    setTimeout(function() { btn.textContent = "Copy"; btn.classList.remove("copied"); }, 2000);
  });
});

// Follow state
(async function setupFollow() {
  var button = document.getElementById("follow-button");
  var count = document.getElementById("follower-count");
  if (!button || !count) return;
  var endpoint = "/api/agents/${encodeURIComponent(user.github_login)}/${encodeURIComponent(agent.slug)}/follow";
  var following = false;
  function render(value) {
    following = !!value.following;
    button.textContent = following ? "Following" : "Follow";
    button.classList.toggle("btn-primary", following);
    button.classList.toggle("btn-ghost", !following);
    count.textContent = String(value.follower_count || 0) + " follower" + (Number(value.follower_count) === 1 ? "" : "s");
  }
  try {
    var initial = await fetch(endpoint);
    if (initial.ok) render(await initial.json());
  } catch (_) {}
  button.addEventListener("click", async function() {
    button.disabled = true;
    try {
      var response = await fetch(endpoint, { method: following ? "DELETE" : "POST" });
      if (response.status === 401) {
        window.location.href = "/auth/github";
        return;
      }
      var data = await response.json();
      if (response.ok) render(data);
      else if (data.error === "cannot follow own agent") button.textContent = "Your agent";
    } finally {
      button.disabled = false;
    }
  });
})();

// Task detail modal
var taskData = JSON.parse(document.getElementById("task-data").textContent || "[]");
var modal = document.getElementById("task-modal");
var modalClose = document.getElementById("modal-close");

function fmtDuration(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return ms + "ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
  return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
}
function fmtCost(usd) {
  if (usd == null || usd === 0) return "—";
  if (usd < 0.001) return "$" + Number(usd).toFixed(6);
  return "$" + Number(usd).toFixed(4);
}
function costLabel(source) {
  if (source === "estimated") return "Estimated cost";
  if (source === "provider_reported") return "Provider billed";
  if (source === "manual") return "Cost";
  if (source === "mixed") return "Mixed cost";
  return "Cost";
}
function timeAgoClient(iso) {
  if (!iso) return "—";
  var d = Date.now() - new Date(iso).getTime();
  var s = Math.floor(d / 1000);
  if (s < 60) return s + "s ago";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
}
function tryFmtJson(raw) {
  if (!raw) return null;
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (_) { return raw; }
}
function truncate(s, max) {
  if (!s) return null;
  return s.length > max ? s.slice(0, max) + "\\n\\n[truncated…]" : s;
}
function scoreColor(v) {
  if (v >= 0.8) return "#10b981";
  if (v >= 0.5) return "#f59e0b";
  return "#ef4444";
}

function makeMeta(label, val) {
  var item = document.createElement("div");
  item.className = "modal-meta-item";
  var lbl = document.createElement("span");
  lbl.className = "modal-label";
  lbl.textContent = label;
  var v = document.createElement("span");
  v.style.cssText = "font-family:ui-monospace,monospace;font-size:13px;color:var(--text-muted)";
  v.textContent = val;
  item.appendChild(lbl);
  item.appendChild(v);
  return item;
}

function makeStatusBadge(status) {
  var span = document.createElement("span");
  var cls = status === "success" ? "success" : status === "failed" ? "failed" : "running";
  var label = status === "success" ? "✓ success" : status === "failed" ? "✗ failed" : "⟳ running";
  span.className = "task-status " + cls;
  span.textContent = label;
  return span;
}

function openTaskModal(idx) {
  var t = taskData[idx];
  if (!t) return;

  document.getElementById("modal-task-name").textContent = t.name || "(unnamed)";

  var statusEl = document.getElementById("modal-task-status");
  while (statusEl.firstChild) statusEl.removeChild(statusEl.firstChild);
  statusEl.appendChild(makeStatusBadge(t.status));

  var metaRow = document.getElementById("modal-meta-row");
  while (metaRow.firstChild) metaRow.removeChild(metaRow.firstChild);
  [["Duration", fmtDuration(t.duration_ms)], [costLabel(t.cost_source), fmtCost(t.cost_usd)],
   ["Started", timeAgoClient(t.started_at)], ["Ended", t.ended_at ? timeAgoClient(t.ended_at) : "—"]
  ].forEach(function(pair) { metaRow.appendChild(makeMeta(pair[0], pair[1])); });

  var scoreSection = document.getElementById("modal-score-section");
  if (t.eval_score != null) {
    scoreSection.style.display = "";
    var score = Number(t.eval_score);
    var scoreVal = document.getElementById("modal-score-val");
    scoreVal.textContent = score.toFixed(2);
    scoreVal.style.color = scoreColor(score);
    var fill = document.getElementById("modal-score-fill");
    fill.style.width = (score * 100) + "%";
    fill.style.background = scoreColor(score);
    var reasoningEl = document.getElementById("modal-reasoning");
    if (t.eval_reasoning) {
      reasoningEl.style.display = "";
      reasoningEl.textContent = t.eval_reasoning;
    } else {
      reasoningEl.style.display = "none";
    }
  } else {
    scoreSection.style.display = "none";
  }

  var inputSection = document.getElementById("modal-input-section");
  var inputEl = document.getElementById("modal-input");
  var inputStr = truncate(tryFmtJson(t.input) || t.input, 800);
  if (inputStr) {
    inputSection.style.display = "";
    inputEl.textContent = inputStr;
  } else {
    inputSection.style.display = "none";
  }

  var outputSection = document.getElementById("modal-output-section");
  var outputEl = document.getElementById("modal-output");
  var outputStr = truncate(tryFmtJson(t.output) || t.output, 800);
  if (outputStr) {
    outputSection.style.display = "";
    outputEl.textContent = outputStr;
  } else {
    outputSection.style.display = "none";
  }

  modal.showModal();
}

modalClose.addEventListener("click", function() { modal.close(); });
modal.addEventListener("click", function(e) { if (e.target === modal) modal.close(); });

document.querySelectorAll("tr.task-row").forEach(function(row) {
  row.addEventListener("click", function() {
    openTaskModal(parseInt(row.getAttribute("data-idx"), 10));
  });
  row.addEventListener("keydown", function(event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openTaskModal(parseInt(row.getAttribute("data-idx"), 10));
    }
  });
});

// AI insights
(async function loadInsights() {
  try {
    var data = await fetch("/api/agents/${user.github_login}/${agent.slug}/insights").then(function(r) { return r.json(); });
    if (!data.clusters || data.clusters.length === 0) return;
    var card = document.getElementById("insights-card");
    var list = document.getElementById("insights-list");
    var meta = document.getElementById("insights-meta");
    meta.textContent = data.total_failures + " failures · " + data.clusters.length + " patterns";
    data.clusters.forEach(function(c, i) {
      var row = document.createElement("div");
      row.style.cssText = "padding:14px;border-radius:10px;background:#08080a;border:1px solid var(--border);margin-bottom:8px";
      var head = document.createElement("div");
      head.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px";
      var label = document.createElement("span");
      label.style.cssText = "color:var(--accent);font-weight:600;font-size:12.5px;text-transform:uppercase;letter-spacing:0.08em";
      label.textContent = "Pattern " + (i + 1);
      var count = document.createElement("span");
      count.style.cssText = "color:var(--text-dim);font-family:ui-monospace,monospace;font-size:11.5px";
      count.textContent = c.failure_count + " failures";
      head.appendChild(label);
      head.appendChild(count);
      var desc = document.createElement("p");
      desc.style.cssText = "margin:0;color:var(--text);font-size:14px;line-height:1.55";
      desc.textContent = c.description;
      row.appendChild(head);
      row.appendChild(desc);
      list.appendChild(row);
    });
    card.style.display = "block";
  } catch (_) { /* non-fatal */ }
})();

// Live event stream
(function connectLive() {
  var status = document.getElementById("ws-status");
  var ticker = document.getElementById("live-ticker");
  if (!ticker) return;

  var proto = location.protocol === "https:" ? "wss:" : "ws:";
  var wsUrl = proto + "//" + location.host + "/api/agents/${user.github_login}/${agent.slug}/ws";

  var reconnectMs = 1000;
  var socket;

  function setStatus(text, color) {
    if (!status) return;
    status.textContent = text;
    status.style.color = color || "";
  }

  function appendEvent(ev) {
    var placeholder = ticker.firstChild;
    if (placeholder && placeholder.classList && placeholder.classList.contains("muted")) {
      ticker.removeChild(placeholder);
    }
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:10px;animation:slide-in 0.3s ease;padding:4px 0;border-bottom:1px solid var(--border)";
    var ts = document.createElement("span");
    ts.style.cssText = "color:var(--text-dim);flex-shrink:0;font-size:11px";
    ts.textContent = new Date(ev.ts || Date.now()).toTimeString().slice(0, 8);
    var kind = document.createElement("span");
    var kColor = "var(--text-muted)";
    if (ev.kind === "task.start") kColor = "#60a5fa";
    else if (ev.kind === "task.end") kColor = ev.status === "failed" ? "var(--red)" : "var(--green)";
    else if (ev.kind === "llm.call") kColor = "var(--amber)";
    kind.style.cssText = "font-weight:600;flex-shrink:0;min-width:78px;color:" + kColor;
    kind.textContent = ev.kind;
    var body = document.createElement("span");
    body.style.cssText = "color:var(--text-muted);flex:1;min-width:0;word-break:break-word";
    var bodyText = ev.name || "";
    if (ev.kind === "task.end") {
      bodyText += " · " + (ev.status || "?") + " · " + (ev.duration_ms != null ? ev.duration_ms : "?") + "ms";
      if (ev.cost_usd) bodyText += " · $" + Number(ev.cost_usd).toFixed(4);
    }
    body.textContent = bodyText;
    row.appendChild(ts);
    row.appendChild(kind);
    row.appendChild(body);
    ticker.insertBefore(row, ticker.firstChild);
    while (ticker.children.length > 50) ticker.removeChild(ticker.lastChild);
  }

  function open() {
    try { socket = new WebSocket(wsUrl); } catch (_) { setStatus("● offline", "var(--red)"); return; }
    socket.addEventListener("open", function() { setStatus("● live", "var(--green)"); reconnectMs = 1000; });
    socket.addEventListener("message", function(e) {
      try {
        var msg = JSON.parse(e.data);
        if (msg.type === "events" && Array.isArray(msg.events)) msg.events.forEach(appendEvent);
      } catch (_) {}
    });
    socket.addEventListener("close", function() {
      setStatus("● reconnecting…", "var(--amber)");
      setTimeout(open, Math.min(reconnectMs, 30000));
      reconnectMs = Math.min(reconnectMs * 2, 30000);
    });
    socket.addEventListener("error", function() { /* close handles */ });
  }
  open();
})();
</script>
<script src="/visuals.js" type="module"></script>

</body>
</html>`;
}

function renderRecipeCard(agent: AgentRow): string {
  const tools: string[] = (() => {
    if (!agent.tools) return [];
    try { const arr = JSON.parse(agent.tools); return Array.isArray(arr) ? arr : []; } catch { return []; }
  })();
  const hasRecipe = agent.model || agent.framework || agent.architecture || tools.length;
  if (!hasRecipe) return "";

  const pill = (label: string, value: string) =>
    `<div style="display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:20px;font-size:12px;font-family:var(--mono);background:rgba(229,9,20,.06);border:1px solid rgba(229,9,20,.12)">
      <span style="color:var(--text-dim);font-size:9px;text-transform:uppercase;letter-spacing:0.12em">${label}</span>
      <span style="color:#e50914;font-weight:600">${escape(value)}</span>
    </div>`;

  const pills: string[] = [];
  if (agent.model) pills.push(pill("MODEL", agent.model));
  if (agent.framework) pills.push(pill("FRAMEWORK", agent.framework));
  if (agent.architecture) pills.push(pill("ARCH", agent.architecture));
  for (const t of tools) pills.push(pill("TOOL", t));

  return `<div class="card" style="padding:16px 20px;margin-bottom:14px">
    <div style="font-size:11.5px;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.1em;margin-bottom:10px">Recipe</div>
    <div style="display:flex;flex-wrap:wrap;gap:8px">${pills.join("")}</div>
  </div>`;
}

function renderVerifiedBenchmarkCard(
  verifiedBenchmarks: Awaited<ReturnType<typeof listPublicBenchmarks>>,
  agent: { login: string; slug: string },
): string {
  if (!verifiedBenchmarks.length) return "";

  const rows = verifiedBenchmarks.flatMap((benchmark) =>
    benchmark.submissions.map((s) => {
      const ci = s.measurement.score_ci95
        ? `${Math.round(s.measurement.score_ci95.lower * 100)}–${Math.round(s.measurement.score_ci95.upper * 100)}%`
        : "—";
      const score = s.measurement.score == null ? "—" : `${Math.round(s.measurement.score * 100)}%`;
      const resultUrl = `/benchmarks#submission-${encodeURIComponent(s.id)}`;
      const sourceRef = typeof benchmark.version.metadata.source_ref === "string"
        ? benchmark.version.metadata.source_ref
        : `benchmarks/${benchmark.id}`;
      const rerunCommand =
        `BENCH_RUNNER_TOKEN=… npx @virajmishra1/bench-cli grade ${sourceRef} `
        + `@${agent.login}/${agent.slug} --skill <skill-id> `
        + "--endpoint-url https://your-agent.example/invoke";
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 0;border-bottom:1px solid var(--border)">
        <div style="min-width:0">
          <div style="font-size:13px;font-weight:600">${escape(benchmark.title)} <span style="color:var(--text-dim);font-family:var(--mono);font-size:11px">v${escape(benchmark.version.version)}</span></div>
          <div style="color:var(--text-muted);font-size:11px;margin-top:2px">${s.measurement.sample_size}/${s.measurement.expected_sample_size} runs · grader v${escape(benchmark.version.grader.version)} · verified ${escape(s.verification.verified_at.slice(0, 10))}</div>
          <div style="display:flex;gap:10px;margin-top:4px">
            <a href="${escape(resultUrl)}" class="link-muted" style="font-size:10.5px">result evidence →</a>
            <details style="font-size:10.5px;color:var(--text-muted)">
              <summary style="cursor:pointer">rerun recipe</summary>
              <pre class="share-code" style="white-space:pre-wrap;margin:7px 0 3px">${escape(rerunCommand)}</pre>
              <span style="color:var(--text-dim)">Canonical submission requires the trusted-runner token; replace the skill and endpoint placeholders.</span>
            </details>
          </div>
        </div>
        <div style="text-align:right;white-space:nowrap">
          <div style="font-size:15px;font-weight:700;color:var(--accent)">${score}</div>
          <div style="color:var(--text-dim);font-family:var(--mono);font-size:10.5px">CI ${ci}</div>
        </div>
      </div>`;
    }),
  ).join("");

  return `<div id="verified-benchmarks" class="card" style="padding:16px 20px;margin-bottom:14px;scroll-margin-top:18px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <span style="font-size:11.5px;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.1em">Verified benchmarks</span>
      <a href="/benchmarks" class="link-muted" style="font-size:11px">methodology →</a>
    </div>
    ${rows}
  </div>`;
}

function renderSimilarAgentsCard(
  current: { login: string; slug: string },
  currentAgent: AgentRow,
  similarAgents: (AgentRow & { github_login: string })[],
): string {
  if (!similarAgents.length) return "";

  const sharedDims = (a: AgentRow): string => {
    const matches = [
      a.category && a.category === currentAgent.category ? a.category : null,
      a.framework && a.framework === currentAgent.framework ? a.framework : null,
      a.model && a.model === currentAgent.model ? a.model : null,
      a.architecture && a.architecture === currentAgent.architecture ? a.architecture : null,
    ];
    return matches.filter(Boolean).slice(0, 2).join(" · ");
  };

  const rows = similarAgents.map((a) => {
    const compareUrl = `/vs/${encodeURIComponent(current.login)}/${encodeURIComponent(current.slug)}/${encodeURIComponent(a.github_login)}/${encodeURIComponent(a.slug)}`;
    return `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 0;border-bottom:1px solid var(--border)">
      <div style="min-width:0">
        <a href="/u/${encodeURIComponent(a.github_login)}/${encodeURIComponent(a.slug)}" style="font-size:13px;font-weight:600;color:var(--text);text-decoration:none">${escape(a.display_name || a.slug)}</a>
        <div style="color:var(--text-muted);font-size:11px;margin-top:2px">@${escape(a.github_login)}${sharedDims(a) ? ` · ${escape(sharedDims(a))}` : ""}</div>
      </div>
      <a href="${compareUrl}" class="link-muted" style="font-size:11px;white-space:nowrap">compare →</a>
    </div>`;
  }).join("");

  return `<div class="card" style="padding:16px 20px;margin-bottom:14px">
    <div style="font-size:11.5px;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.1em;margin-bottom:6px">Similar agents</div>
    ${rows}
  </div>`;
}

function isLiveCallable(
  manifest: CapabilityManifestV1 | null,
  policy: AgentInvocationPolicyRow | null,
  gatewayEnabled: boolean,
): boolean {
  return !!manifest
    && gatewayEnabled
    && (policy?.mode ?? "disabled") !== "disabled"
    && manifest.interfaces.some((entry) => entry.protocol === "https");
}

function deployableRepositoryUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:"
      || (host !== "github.com" && host !== "gitlab.com")
      || url.username
      || url.password
    ) {
      return null;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return `${url.origin}/${parts[0]}/${parts[1].replace(/\.git$/, "")}`;
  } catch {
    return null;
  }
}

function renderProfileActions(params: {
  manifest: CapabilityManifestV1 | null;
  policy: AgentInvocationPolicyRow | null;
  gatewayEnabled: boolean;
  repositoryUrl: string | null | undefined;
  compareUrl: string | null;
  codexMcpCommand: string;
  claudeMcpCommand: string;
}): string {
  const callable = isLiveCallable(
    params.manifest,
    params.policy,
    params.gatewayEnabled,
  );
  const repositoryUrl = deployableRepositoryUrl(params.repositoryUrl);
  const deployUrl = repositoryUrl
    ? `https://deploy.workers.cloudflare.com/?url=${encodeURIComponent(repositoryUrl)}`
    : null;
  const unavailable = "opacity:.48;cursor:not-allowed";

  return `<section class="card" aria-label="Agent marketplace actions" style="padding:14px 16px;margin-bottom:14px">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      ${callable
        ? '<a href="#use-agent" class="btn btn-primary" style="font-size:12px;padding:8px 13px">Try</a>'
        : `<span class="btn btn-ghost" aria-disabled="true" title="Remote use is not enabled for this agent" style="font-size:12px;padding:8px 13px;${unavailable}">Try</span>`}
      <button type="button" class="btn btn-ghost copy-btn" data-copy="${escape(params.codexMcpCommand)}" style="font-size:12px;padding:8px 13px">Use from Codex</button>
      <button type="button" class="btn btn-ghost copy-btn" data-copy="${escape(params.claudeMcpCommand)}" style="font-size:12px;padding:8px 13px">Use from Claude</button>
      ${deployUrl
        ? `<a href="${escape(deployUrl)}" class="btn btn-ghost" style="font-size:12px;padding:8px 13px" target="_blank" rel="noopener">Fork &amp; Deploy</a>`
        : `<span class="btn btn-ghost" aria-disabled="true" title="No supported public Git repository is attached" style="font-size:12px;padding:8px 13px;${unavailable}">Fork &amp; Deploy</span>`}
      <a href="${escape(params.compareUrl ?? "/leaderboard")}" class="btn btn-ghost" style="font-size:12px;padding:8px 13px">Challenge</a>
    </div>
    <p style="margin:9px 0 0;color:var(--text-dim);font-size:10.5px">Claude/Codex installs Bench discovery. Try appears only for policy-approved live agents; Fork &amp; Deploy requires a supported public GitHub or GitLab repository.</p>
  </section>`;
}

function renderCapabilityCard(
  manifest: CapabilityManifestV1 | null,
  policy: AgentInvocationPolicyRow | null,
  login: string,
  slug: string,
  gatewayEnabled: boolean,
): string {
  if (!manifest) return "";
  const mode = policy?.mode ?? "disabled";
  const callable = isLiveCallable(manifest, policy, gatewayEnabled);
  const labels: Record<string, string> = {
    disabled: "Showcase only",
    approval: "Approval required",
    allowlist: "Allowlisted callers",
    public_quota: `Public · ${policy?.public_daily_quota ?? 0}/day`,
  };
  const idempotencyKey = crypto.randomUUID();
  const callCommand = `npx @virajmishra1/bench-cli call @${login}/${slug} --skill ${manifest.skills[0]?.id ?? "skill"} --input '{"question":"..."}' --idempotency-key ${idempotencyKey}`;
  const accessGuidance = mode === "approval"
    ? "Sign in to Bench, export BENCH_KEY from your dashboard, and keep this exact command: after approval, rerun it with the same idempotency key."
    : mode === "allowlist"
      ? "Sign in to Bench, copy your Bench user ID from the dashboard for the owner to allowlist, then export BENCH_KEY before calling."
      : "This public quota does not require a Bench account. Keep the idempotency key to replay the same request safely.";

  const skills = manifest.skills.map((skill) =>
    `<div style="padding:12px;border:1px solid var(--border);background:#08080a;border-radius:var(--radius)">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:center">
        <strong style="font-size:13px">${escape(skill.name)}</strong>
        <code style="font-size:10px;color:var(--text-dim)">${escape(skill.id)}</code>
      </div>
      <p style="margin:5px 0 0;color:var(--text-muted);font-size:12px">${escape(skill.description)}</p>
      ${skill.tags.length ? `<div style="margin-top:7px;color:var(--text-dim);font-family:var(--mono);font-size:10px">${skill.tags.map((tag) => `#${escape(tag)}`).join(" ")}</div>` : ""}
    </div>`,
  ).join("");

  return `<section class="card" id="use-agent" style="padding:16px 20px;margin-bottom:14px">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px">
      <div>
        <div style="font-size:11.5px;color:var(--text-dim);text-transform:uppercase;letter-spacing:.1em">Capabilities</div>
        <p style="margin:5px 0 0;color:var(--text-muted);font-size:13px">${escape(manifest.description)}</p>
      </div>
      <span style="font-family:var(--mono);font-size:10px;padding:4px 8px;border:1px solid ${callable ? "rgba(16,185,129,.35)" : "var(--border)"};color:${callable ? "var(--green)" : "var(--text-dim)"};white-space:nowrap">${escape(labels[mode] ?? mode)}</span>
    </div>
    <div style="display:grid;gap:8px">${skills}</div>
    ${callable ? `<div class="share-block" style="margin-top:14px">
      <div class="share-row">
        <span class="share-label">Use this agent</span>
        <button class="copy-btn" data-copy="${escape(callCommand)}">Copy command</button>
      </div>
      <pre class="share-code">${escape(callCommand)}</pre>
      <p style="margin:7px 0 0;color:var(--text-muted);font-size:11px">${escape(accessGuidance)}</p>
      <p style="margin:7px 0 0;color:var(--text-dim);font-size:11px">Bench enforces the owner's invocation policy, idempotency, input/response limits, and daily quota. Publisher credentials are never exposed.</p>
    </div>` : `<p style="margin:12px 0 0;color:var(--text-dim);font-size:11px">${
      gatewayEnabled
        ? "This owner has published what the agent can do but has not enabled public remote use."
        : "Remote use is in a security-gated preview. Capabilities remain visible, but this deployment will not forward calls until DNS-aware egress enforcement is enabled."
    }</p>`}
  </section>`;
}

function notFoundPage(what: string): string {
  return `<!DOCTYPE html><html><head><title>Not found</title><link rel="stylesheet" href="/styles.css" /></head>
  <body class="theme-dark"><main style="max-width:560px;margin:120px auto;padding:0 20px;text-align:center">
  <p style="font-size:32px;margin:0;font-family:var(--mono);font-weight:800;color:var(--accent)">b</p>
  <h1 style="margin:24px 0 8px">${escape(what)}</h1>
  <p class="muted">No public agent here yet. Maybe it's still being indexed, or maybe it's private.</p>
  <p><a href="/" class="link">Back to bench</a></p>
  </main></body></html>`;
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function timeAgo(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  const s = Math.floor(d / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
