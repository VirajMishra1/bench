import type { Context } from "hono";
import type { Env, UserRow, AgentRow, TaskRow } from "./types";
import { pickPersonality } from "./personality";

/**
 * GET /@:login/:slug — public agent profile page (server-rendered HTML).
 *
 * Public-by-default. Owners can flip is_public=0 to hide.
 */
export async function profilePage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.html(notFoundPage(`@${login}`), 404);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.html(notFoundPage(`@${login}/${slug}`), 404);

  const doId = c.env.AGENT.idFromName(`${user.id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId);
  const liveStats = await stub.stats();

  const recent = await c.env.DB
    .prepare(
      `SELECT id, name, status, eval_score, started_at, duration_ms, cost_usd
       FROM tasks WHERE agent_id = ? ORDER BY started_at DESC LIMIT 50`,
    )
    .bind(agent.id)
    .all<Pick<TaskRow, "id" | "name" | "status" | "eval_score" | "started_at" | "duration_ms" | "cost_usd">>();

  // Lifetime stats from D1.agents, latency + recent events from DO
  const stats = {
    total_runs: agent.total_runs,
    success_runs: agent.success_runs,
    success_rate: agent.total_runs ? agent.success_runs / agent.total_runs : 0,
    total_cost_usd: agent.total_cost_usd,
    avg_eval_score: agent.avg_eval_score,
    p50_latency_ms: liveStats.p50_latency_ms,
    p95_latency_ms: liveStats.p95_latency_ms,
    recent_events: liveStats.recent_events,
  };

  const html = renderProfile({ user, agent, stats, recent: recent.results });
  return c.html(html);
}

function renderProfile(params: {
  user: UserRow;
  agent: AgentRow;
  stats: any;
  recent: any[];
}): string {
  const { user, agent, stats, recent } = params;
  const isActive = agent.last_event_at &&
    Date.now() - new Date(agent.last_event_at).getTime() < 60_000;
  const personality = pickPersonality(stats, agent.display_name);

  const mcpUrl = `https://bench.virajmishratakehome.workers.dev/u/${user.github_login}/${agent.slug}`;
  const badgeUrl = `https://bench.virajmishratakehome.workers.dev/badge/${user.github_login}/${agent.slug}.svg`;
  const embedUrl = `https://bench.virajmishratakehome.workers.dev/embed/${user.github_login}/${agent.slug}`;

  const dots = recent.slice(0, 50).map((t) => {
    const color = t.status === "success" ? "#10b981" : t.status === "failed" ? "#ef4444" : "#f59e0b";
    return `<span class="task-dot" title="${escape(t.name)} · ${t.status} · ${t.duration_ms ?? "?"}ms" style="background:${color}"></span>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>@${user.github_login}/${agent.slug} — Bench</title>
<meta name="description" content="${escape(agent.display_name)} · ${stats.total_runs} runs · ${(stats.success_rate * 100).toFixed(0)}% success on Bench" />
<meta property="og:title" content="@${user.github_login}/${agent.slug}" />
<meta property="og:description" content="${stats.total_runs} runs · ${(stats.success_rate * 100).toFixed(0)}% success · $${stats.total_cost_usd.toFixed(4)} cost" />
<meta property="og:image" content="https://bench.virajmishratakehome.workers.dev/og/${user.github_login}/${agent.slug}.png" />
<meta property="twitter:card" content="summary_large_image" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ctext y='28' font-size='28'%3E🎯%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
</head>
<body class="theme-dark">
<div class="profile-shell">
  <header class="profile-header">
    <a href="/" class="brand">🎯 <span>bench</span></a>
    <a href="/dashboard" class="link-muted">dashboard →</a>
  </header>

  <main class="profile-main">
    <div class="profile-hero">
      ${user.avatar_url ? `<img class="avatar" src="${user.avatar_url}" alt="" />` : ""}
      <div class="hero-text">
        <div class="hero-handle">@${user.github_login} / <strong>${agent.slug}</strong></div>
        <h1 class="hero-title">${escape(agent.display_name)}</h1>
        ${agent.description ? `<p class="hero-desc">${escape(agent.description)}</p>` : ""}
        <div class="status-row">
          <span class="dot ${isActive ? "live" : "idle"}"></span>
          <span>${isActive ? "Active now" : agent.last_event_at ? `Last event ${timeAgo(agent.last_event_at)}` : "No activity yet"}</span>
        </div>
      </div>
    </div>

    <div class="quip card">
      <span class="quip-text">${escape(personality)}</span>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">runs</div>
        <div class="stat-value">${stats.total_runs.toLocaleString()}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">success rate</div>
        <div class="stat-value">${(stats.success_rate * 100).toFixed(0)}%</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">avg score</div>
        <div class="stat-value">${stats.avg_eval_score ? stats.avg_eval_score.toFixed(2) : "—"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">total cost</div>
        <div class="stat-value">$${stats.total_cost_usd.toFixed(4)}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">p50</div>
        <div class="stat-value">${stats.p50_latency_ms}ms</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">p95</div>
        <div class="stat-value">${stats.p95_latency_ms}ms</div>
      </div>
    </div>

    <section class="card">
      <div class="card-header">Recent tasks <span class="muted">(${recent.length})</span></div>
      <div class="task-dots">${dots || '<span class="muted">No tasks yet.</span>'}</div>
    </section>

    <section class="card">
      <div class="card-header">Embed</div>
      <p class="muted">Drop a live badge in any README:</p>
      <pre class="code"><code>![${agent.slug}](${badgeUrl})</code></pre>
      <p class="muted">Or embed a mini-dashboard:</p>
      <pre class="code"><code>&lt;iframe src="${embedUrl}" width="500" height="300"&gt;&lt;/iframe&gt;</code></pre>
    </section>

    <section class="card cta-row">
      <a href="/dashboard" class="btn btn-primary">Get yours →</a>
      <a class="btn btn-ghost" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(`Check out @${user.github_login}/${agent.slug} on Bench: ${stats.total_runs} runs · ${(stats.success_rate*100).toFixed(0)}% success · ${mcpUrl}`)}" target="_blank" rel="noopener">Share on X</a>
    </section>
  </main>

  <footer class="profile-footer">
    Powered by <a href="/">Bench</a> · Built on Cloudflare
  </footer>
</div>
</body>
</html>`;
}

function notFoundPage(what: string): string {
  return `<!DOCTYPE html><html><head><title>Not found</title><link rel="stylesheet" href="/styles.css" /></head>
  <body class="theme-dark"><main style="max-width:560px;margin:120px auto;padding:0 20px;text-align:center">
  <p style="font-size:48px;margin:0">🎯</p>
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
