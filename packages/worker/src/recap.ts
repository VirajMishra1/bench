import type { Context } from "hono";
import type { Env, UserRow, AgentRow, TaskRow } from "./types";
import { baseUrl } from "./lib";

/**
 * GET /recap/:login — shareable weekly recap for a user.
 *
 * No email infra required — public recap page that the user can share.
 * Compares last 7 days vs previous 7 days per agent.
 */
export async function recapPage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login") ?? "";

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.html(notFound(login), 404);

  const agents = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND is_public = 1")
    .bind(user.id)
    .all<AgentRow>();

  const perAgent = await Promise.all(
    agents.results.map(async (a) => {
      const wk = await c.env.DB
        .prepare(
          `SELECT
             count(*) as runs,
             sum(case when status='success' then 1 else 0 end) as wins,
             sum(case when status='failed' then 1 else 0 end) as losses,
             coalesce(sum(cost_usd), 0) as cost,
             coalesce(avg(eval_score), 0) as avg_score
           FROM tasks
           WHERE agent_id = ? AND started_at >= datetime('now', '-7 days')`,
        )
        .bind(a.id)
        .first<{ runs: number; wins: number; losses: number; cost: number; avg_score: number }>();

      const prev = await c.env.DB
        .prepare(
          `SELECT count(*) as runs
           FROM tasks
           WHERE agent_id = ? AND started_at < datetime('now', '-7 days')
                 AND started_at >= datetime('now', '-14 days')`,
        )
        .bind(a.id)
        .first<{ runs: number }>();

      const top = await c.env.DB
        .prepare(
          `SELECT id, name, eval_score, eval_reasoning FROM tasks
           WHERE agent_id = ? AND started_at >= datetime('now', '-7 days')
                 AND eval_score IS NOT NULL
           ORDER BY eval_score DESC LIMIT 1`,
        )
        .bind(a.id)
        .first<Pick<TaskRow, "id" | "name" | "eval_score" | "eval_reasoning">>();

      const worst = await c.env.DB
        .prepare(
          `SELECT id, name, eval_score, eval_reasoning FROM tasks
           WHERE agent_id = ? AND started_at >= datetime('now', '-7 days')
                 AND status = 'failed'
           ORDER BY started_at DESC LIMIT 1`,
        )
        .bind(a.id)
        .first<Pick<TaskRow, "id" | "name" | "eval_score" | "eval_reasoning">>();

      return {
        agent: a,
        runs: wk?.runs ?? 0,
        wins: wk?.wins ?? 0,
        losses: wk?.losses ?? 0,
        cost: wk?.cost ?? 0,
        avgScore: wk?.avg_score ?? 0,
        runsDelta: (wk?.runs ?? 0) - (prev?.runs ?? 0),
        top: top
          ? { ...top, eval_reasoning: a.hide_inputs || a.hide_outputs ? null : top.eval_reasoning }
          : null,
        worst: worst
          ? { ...worst, eval_reasoning: a.hide_inputs || a.hide_outputs ? null : worst.eval_reasoning }
          : null,
      };
    }),
  );

  c.header("Cache-Control", "public, max-age=300, s-maxage=300");
  return c.html(render(c.env, user, perAgent));
}



type AgentRecap = {
  agent: AgentRow;
  runs: number;
  wins: number;
  losses: number;
  cost: number;
  avgScore: number;
  runsDelta: number;
  top: Pick<TaskRow, "id" | "name" | "eval_score" | "eval_reasoning"> | null;
  worst: Pick<TaskRow, "id" | "name" | "eval_score" | "eval_reasoning"> | null;
};

function render(env: Env, user: UserRow, agents: AgentRecap[]): string {
  const totalRuns = agents.reduce((s, a) => s + a.runs, 0);
  const totalWins = agents.reduce((s, a) => s + a.wins, 0);
  const totalCost = agents.reduce((s, a) => s + a.cost, 0);
  const week = weekVibe(totalRuns, totalWins);

  const shareText = `My agents had a ${week.toLowerCase()} week on Bench — ${totalRuns} runs, ${totalWins} wins, ${formatCost(totalCost)} spent.`;
  const shareUrl = `${baseUrl(env)}/recap/${enc(user.github_login)}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>@${esc(user.github_login)} — weekly recap — Bench</title>
<meta name="description" content="${esc(user.github_login)}'s agents had a ${esc(week.toLowerCase())} week — ${totalRuns} runs, ${totalWins} wins, ${formatCost(totalCost)} spent." />
<meta property="og:title" content="@${esc(user.github_login)} had a ${esc(week.toLowerCase())} week" />
<meta property="og:description" content="${totalRuns} runs · ${totalWins} wins · ${formatCost(totalCost)} this week" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
  .rc-shell { max-width: 760px; margin: 0 auto; padding: 50px 24px 80px; }
  .rc-hero { text-align: center; margin-bottom: 36px; }
  .rc-eyebrow { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-muted); margin-bottom: 12px; }
  .rc-title { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 14px; }
  .rc-vibe { color: var(--accent); }
  .rc-meta { display: flex; justify-content: center; gap: 28px; font-family: var(--mono); font-size: 13px; color: var(--text-dim); }
  .rc-meta strong { color: var(--text); font-size: 18px; display: block; margin-bottom: 2px; }
  .rc-card { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 22px 24px; margin-bottom: 14px; }
  .rc-card h3 { font-size: 16px; font-weight: 700; margin: 0 0 4px; }
  .rc-card h3 a { color: var(--text); text-decoration: none; }
  .rc-card h3 a:hover { color: var(--accent); }
  .rc-row { display: flex; gap: 22px; font-family: var(--mono); font-size: 12px; color: var(--text-dim); margin: 14px 0; flex-wrap: wrap; }
  .rc-row span strong { color: var(--text); }
  .rc-moment { border-left: 2px solid var(--green); padding: 8px 0 8px 12px; margin: 10px 0; font-size: 13px; color: var(--text-muted); }
  .rc-moment.loss { border-color: var(--red); }
  .rc-moment-label { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-faint); margin-bottom: 4px; }
  .rc-share { display: flex; gap: 10px; justify-content: center; margin-top: 30px; }
  .delta-up { color: var(--green); }
  .delta-down { color: var(--red); }
  .delta-flat { color: var(--text-faint); }
</style>
</head>
<body class="theme-dark">
<div class="rc-shell">

  <header style="display:flex;justify-content:space-between;align-items:center;margin-bottom:40px">
    <a href="/" class="brand">bench</a>
    <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
      <a href="/u/${enc(user.github_login)}" class="link-muted">@${esc(user.github_login)}</a>
      <a href="/leaderboard" class="link-muted">leaderboard</a>
    </nav>
  </header>

  <div class="rc-hero">
    <div class="rc-eyebrow">Weekly recap · last 7 days</div>
    <h1 class="rc-title">@${esc(user.github_login)} had a <span class="rc-vibe">${esc(week.toLowerCase())}</span> week</h1>
    <div class="rc-meta">
      <span><strong>${fmt(totalRuns)}</strong>runs</span>
      <span><strong>${fmt(totalWins)}</strong>wins</span>
      <span><strong>${formatCost(totalCost)}</strong>spent</span>
      <span><strong>${agents.length}</strong>agent${agents.length !== 1 ? "s" : ""}</span>
    </div>
  </div>

  ${agents.map((r) => renderAgentCard(r, user.github_login)).join("") || `<div style="padding:48px;text-align:center;color:var(--text-muted)">No public agents to recap.</div>`}

  <div class="rc-share">
    <a class="btn btn-primary" href="https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener">Share on X</a>
    <a class="btn" href="/u/${enc(user.github_login)}">View profile →</a>
  </div>

  <footer style="margin-top:50px;text-align:center;color:var(--text-faint);font-size:12px">
    bench · weekly recap · <a href="/" class="link-muted">bench.virajmishratakehome.workers.dev</a>
  </footer>

</div>
<script src="/visuals.js" type="module"></script>
</body>
</html>`;
}

function renderAgentCard(r: AgentRecap, login: string): string {
  const successPct = r.runs ? Math.round((r.wins / r.runs) * 100) : 0;
  const deltaLabel = r.runsDelta === 0
    ? `<span class="delta-flat">±0</span>`
    : r.runsDelta > 0
      ? `<span class="delta-up">▲ ${r.runsDelta}</span>`
      : `<span class="delta-down">▼ ${Math.abs(r.runsDelta)}</span>`;

  return `<div class="rc-card">
  <h3><a href="/u/${enc(login)}/${enc(r.agent.slug)}">${esc(r.agent.slug)}</a></h3>
  ${r.agent.description ? `<p style="font-size:13px;color:var(--text-muted);margin:0">${esc(r.agent.description)}</p>` : ""}
  <div class="rc-row">
    <span><strong>${fmt(r.runs)}</strong> runs ${deltaLabel} vs prev week</span>
    <span><strong>${successPct}%</strong> success</span>
    <span><strong>${formatCost(r.cost)}</strong> cost</span>
    <span><strong>${r.avgScore ? r.avgScore.toFixed(2) : "—"}</strong> avg score</span>
  </div>
  ${r.top ? `<div class="rc-moment">
    <div class="rc-moment-label">Top moment</div>
    <a href="/replay/${enc(r.top.id)}" style="color:inherit;text-decoration:none"><strong style="color:var(--text)">${esc(r.top.name)}</strong>${r.top.eval_score != null ? ` — scored ${r.top.eval_score.toFixed(2)}` : ""}</a>
    ${r.top.eval_reasoning ? `<div style="margin-top:4px;font-size:12px">${esc(r.top.eval_reasoning)}</div>` : ""}
  </div>` : ""}
  ${r.worst ? `<div class="rc-moment loss">
    <div class="rc-moment-label">Worst failure</div>
    <a href="/replay/${enc(r.worst.id)}" style="color:inherit;text-decoration:none"><strong style="color:var(--text)">${esc(r.worst.name)}</strong></a>
    ${r.worst.eval_reasoning ? `<div style="margin-top:4px;font-size:12px">${esc(r.worst.eval_reasoning)}</div>` : ""}
  </div>` : ""}
</div>`;
}

function weekVibe(runs: number, wins: number): string {
  if (runs === 0) return "Quiet";
  const rate = wins / runs;
  if (runs >= 1000) return "Wild";
  if (rate >= 0.9) return "Strong";
  if (rate >= 0.7) return "Solid";
  if (rate >= 0.4) return "Mixed";
  return "Rough";
}

function notFound(login: string): string {
  return `<!DOCTYPE html><html><head><title>Not found — Bench</title><link rel="stylesheet" href="/styles.css"/></head>
<body class="theme-dark" style="display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:12px">
<a href="/" class="brand" style="margin-bottom:20px">bench</a>
<div style="font-size:22px;font-weight:700">@${esc(login)} not found</div>
<a href="/" class="link-muted" style="font-size:13px;margin-top:8px">← back to bench</a>
</body></html>`;
}

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function enc(s: string): string { return encodeURIComponent(s); }
function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}
function formatCost(usd: number): string {
  if (!usd) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
