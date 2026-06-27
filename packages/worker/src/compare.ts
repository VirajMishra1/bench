import type { Context } from "hono";
import type { Env, UserRow, AgentRow, AgentStub } from "./types";
import { baseUrl } from "./lib";

/**
 * GET /vs/:loginA/:slugA/:loginB/:slugB — side-by-side comparison page.
 *
 * Public agents only. Server-rendered for SEO + share unfurl.
 */
export async function comparePage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const loginA = c.req.param("loginA") ?? "";
  const slugA = c.req.param("slugA") ?? "";
  const loginB = c.req.param("loginB") ?? "";
  const slugB = c.req.param("slugB") ?? "";

  const [pairA, pairB] = await Promise.all([
    loadAgent(c.env, loginA, slugA),
    loadAgent(c.env, loginB, slugB),
  ]);

  if (!pairA) return c.html(notFound(`@${loginA}/${slugA}`), 404);
  if (!pairB) return c.html(notFound(`@${loginB}/${slugB}`), 404);

  const verdict = buildVerdict(pairA.agent, pairB.agent);

  return c.html(render({ env: c.env, a: pairA, b: pairB, verdict }));
}

async function loadAgent(env: Env, login: string, slug: string): Promise<{ user: UserRow; agent: AgentRow } | null> {
  const user = await env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return null;

  const agent = await env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return null;

  // Enrich with live latency from the DO (D1 columns are not updated on ingest)
  try {
    const doId = env.AGENT.idFromName(`${user.id}:${agent.slug}`);
    const stub = env.AGENT.get(doId) as unknown as AgentStub;
    const liveStats = await stub.stats();
    agent.p50_latency_ms = liveStats.p50_latency_ms;
    agent.p95_latency_ms = liveStats.p95_latency_ms;
  } catch {
    // Non-fatal: compare still works with zeroed latency
  }

  return { user, agent };
}

interface MetricRow {
  label: string;
  vA: number | string;
  vB: number | string;
  winner: "a" | "b" | "tie";
  higherIsBetter: boolean;
}

function buildMetrics(a: AgentRow, b: AgentRow): MetricRow[] {
  const successA = a.total_runs ? a.success_runs / a.total_runs : 0;
  const successB = b.total_runs ? b.success_runs / b.total_runs : 0;
  const cpRunA = a.total_runs ? a.total_cost_usd / a.total_runs : 0;
  const cpRunB = b.total_runs ? b.total_cost_usd / b.total_runs : 0;

  return [
    { label: "runs",            vA: a.total_runs,     vB: b.total_runs,     winner: cmp(a.total_runs, b.total_runs, true), higherIsBetter: true },
    { label: "success rate",    vA: pct(successA),    vB: pct(successB),    winner: cmp(successA, successB, true),         higherIsBetter: true },
    { label: "avg eval score",  vA: a.avg_eval_score ? a.avg_eval_score.toFixed(2) : "—",
                                vB: b.avg_eval_score ? b.avg_eval_score.toFixed(2) : "—",
                                winner: cmp(a.avg_eval_score, b.avg_eval_score, true), higherIsBetter: true },
    { label: "p50 latency",     vA: `${a.p50_latency_ms}ms`, vB: `${b.p50_latency_ms}ms`, winner: cmp(a.p50_latency_ms, b.p50_latency_ms, false), higherIsBetter: false },
    { label: "p95 latency",     vA: `${a.p95_latency_ms}ms`, vB: `${b.p95_latency_ms}ms`, winner: cmp(a.p95_latency_ms, b.p95_latency_ms, false), higherIsBetter: false },
    { label: "cost / run",      vA: fmtCost(cpRunA),  vB: fmtCost(cpRunB),  winner: cmp(cpRunA, cpRunB, false), higherIsBetter: false },
    { label: "total cost",      vA: fmtCost(a.total_cost_usd), vB: fmtCost(b.total_cost_usd), winner: "tie", higherIsBetter: false },
  ];
}

function cmp(a: number, b: number, higherWins: boolean): "a" | "b" | "tie" {
  if (a === b) return "tie";
  if (higherWins) return a > b ? "a" : "b";
  return a < b ? "a" : "b";
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function fmtCost(n: number): string {
  if (!n) return "$0.00";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function buildVerdict(a: AgentRow, b: AgentRow): string {
  const successA = a.total_runs ? a.success_runs / a.total_runs : 0;
  const successB = b.total_runs ? b.success_runs / b.total_runs : 0;
  const cpRunA = a.total_runs ? a.total_cost_usd / a.total_runs : 0;
  const cpRunB = b.total_runs ? b.total_cost_usd / b.total_runs : 0;

  const aWins: string[] = [];
  const bWins: string[] = [];

  if (successA > successB + 0.02) aWins.push(`higher success (+${Math.round((successA - successB) * 100)}pp)`);
  else if (successB > successA + 0.02) bWins.push(`higher success (+${Math.round((successB - successA) * 100)}pp)`);

  if (a.p50_latency_ms < b.p50_latency_ms * 0.85) aWins.push(`faster p50 (-${b.p50_latency_ms - a.p50_latency_ms}ms)`);
  else if (b.p50_latency_ms < a.p50_latency_ms * 0.85) bWins.push(`faster p50 (-${a.p50_latency_ms - b.p50_latency_ms}ms)`);

  if (cpRunA && cpRunB) {
    if (cpRunA < cpRunB * 0.7) aWins.push(`cheaper per run (${fmtCost(cpRunA)} vs ${fmtCost(cpRunB)})`);
    else if (cpRunB < cpRunA * 0.7) bWins.push(`cheaper per run (${fmtCost(cpRunB)} vs ${fmtCost(cpRunA)})`);
  }

  if (a.avg_eval_score > b.avg_eval_score + 0.05) aWins.push(`smarter (avg score ${a.avg_eval_score.toFixed(2)} vs ${b.avg_eval_score.toFixed(2)})`);
  else if (b.avg_eval_score > a.avg_eval_score + 0.05) bWins.push(`smarter (avg score ${b.avg_eval_score.toFixed(2)} vs ${a.avg_eval_score.toFixed(2)})`);

  if (!aWins.length && !bWins.length) return "These two are basically twins. Pick by vibes.";
  if (aWins.length > bWins.length) return `${a.slug} wins overall — ${aWins.join(", ")}.`;
  if (bWins.length > aWins.length) return `${b.slug} wins overall — ${bWins.join(", ")}.`;
  return `Split — ${a.slug}: ${aWins.join(", ")}. ${b.slug}: ${bWins.join(", ")}.`;
}

function render(p: {
  env: Env;
  a: { user: UserRow; agent: AgentRow };
  b: { user: UserRow; agent: AgentRow };
  verdict: string;
}): string {
  const metrics = buildMetrics(p.a.agent, p.b.agent);
  const tweetText = `${p.a.user.github_login}/${p.a.agent.slug} vs ${p.b.user.github_login}/${p.b.agent.slug} — ${p.verdict} via @bench`;
  const shareUrl = `${baseUrl(p.env)}/vs/${p.a.user.github_login}/${p.a.agent.slug}/${p.b.user.github_login}/${p.b.agent.slug}`;
  const tweetUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(shareUrl)}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(p.a.agent.slug)} vs ${escape(p.b.agent.slug)} · bench</title>
<meta name="description" content="${escape(p.verdict)}" />
<meta property="og:title" content="${escape(p.a.agent.slug)} vs ${escape(p.b.agent.slug)}" />
<meta property="og:description" content="${escape(p.verdict)}" />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
  .vs-shell { max-width: 860px; margin: 0 auto; padding: 36px 24px 80px; }
  .vs-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 36px; }
  .vs-grid { display: grid; grid-template-columns: 1fr auto 1fr; gap: 18px; align-items: stretch; margin-bottom: 24px; }
  .vs-side { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 22px; display: flex; flex-direction: column; gap: 6px; }
  .vs-side .handle { color: var(--text-muted); font-family: var(--mono); font-size: 12px; }
  .vs-side .slug   { font-size: 22px; font-weight: 800; letter-spacing: -0.03em; }
  .vs-side .desc   { color: var(--text-muted); font-size: 13px; margin-top: 4px; min-height: 36px; }
  .vs-side a       { color: var(--accent); font-size: 12px; text-decoration: none; margin-top: 6px; font-family: var(--mono); }
  .vs-side a:hover { color: var(--accent-hover); }
  .vs-vs { display: flex; align-items: center; justify-content: center; font-family: var(--mono); font-size: 18px; font-weight: 700; color: var(--text-dim); padding: 0 4px; }
  .verdict-card { background: var(--bg-elev); border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 18px 22px; margin-bottom: 18px; font-size: 14px; color: var(--text); }
  .verdict-card .vlabel { display: block; font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); margin-bottom: 6px; }
  .vs-table { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
  .vs-row { display: grid; grid-template-columns: 1fr 140px 1fr; align-items: center; padding: 14px 22px; border-bottom: 1px solid var(--border); font-family: var(--mono); font-size: 13px; gap: 16px; }
  .vs-row:last-child { border-bottom: none; }
  .vs-row.head    { background: #08080a; font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; color: var(--text-dim); }
  .vs-cell        { font-weight: 600; }
  .vs-cell.win    { color: var(--green); }
  .vs-cell.lose   { color: var(--text-dim); }
  .vs-cell.right  { text-align: right; }
  .vs-cell.left   { text-align: left; }
  .vs-label       { text-align: center; color: var(--text-muted); font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.16em; font-weight: 500; }
  .vs-actions     { display: flex; gap: 8px; margin-top: 22px; flex-wrap: wrap; }
</style>
</head>
<body class="theme-dark">
  <div class="vs-shell">

    <header class="vs-header">
      <a href="/" class="brand">bench</a>
      <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
        <a href="/leaderboard" class="link-muted">leaderboard</a>
        <a href="/auth/github" class="btn btn-primary" style="padding:6px 12px;font-size:13px">Sign in</a>
      </nav>
    </header>

    <div class="muted" style="font-size:11.5px;letter-spacing:0.14em;text-transform:uppercase;margin-bottom:6px">head to head</div>
    <h1 style="font-size:28px;margin:0 0 22px;letter-spacing:-0.02em">${escape(p.a.agent.slug)} <span class="muted" style="margin:0 6px">vs</span> ${escape(p.b.agent.slug)}</h1>

    <div class="vs-grid">
      <div class="vs-side">
        <span class="handle">@${escape(p.a.user.github_login)} /</span>
        <span class="slug">${escape(p.a.agent.slug)}</span>
        <span class="desc">${escape(p.a.agent.description || "")}</span>
        <a href="/u/${encode(p.a.user.github_login)}/${encode(p.a.agent.slug)}">view profile →</a>
      </div>
      <div class="vs-vs">VS</div>
      <div class="vs-side">
        <span class="handle">@${escape(p.b.user.github_login)} /</span>
        <span class="slug">${escape(p.b.agent.slug)}</span>
        <span class="desc">${escape(p.b.agent.description || "")}</span>
        <a href="/u/${encode(p.b.user.github_login)}/${encode(p.b.agent.slug)}">view profile →</a>
      </div>
    </div>

    ${renderRecipeComparison(p.a.agent, p.b.agent)}

    <div class="verdict-card">
      <span class="vlabel">verdict</span>
      ${escape(p.verdict)}
    </div>

    <div class="vs-table">
      <div class="vs-row head">
        <div class="vs-cell left">${escape(p.a.agent.slug)}</div>
        <div class="vs-label">metric</div>
        <div class="vs-cell right">${escape(p.b.agent.slug)}</div>
      </div>
      ${metrics.map((m) => row(m)).join("")}
    </div>

    <div class="vs-actions">
      <a href="${tweetUrl}" target="_blank" rel="noopener" class="btn btn-primary">Share verdict on X</a>
      <a href="/leaderboard" class="btn btn-ghost">Browse leaderboard</a>
    </div>

    <footer style="margin-top:50px;text-align:center;color:var(--text-faint);font-size:12px">
      bench · <a href="https://github.com/VirajMishra1/bench" class="link-muted">open source</a>
    </footer>

  </div>
<script src="/visuals.js" type="module"></script>
</body>
</html>`;
}

function row(m: MetricRow): string {
  const aWin = m.winner === "a";
  const bWin = m.winner === "b";
  return `<div class="vs-row">
    <div class="vs-cell left ${aWin ? "win" : (bWin ? "lose" : "")}">${escape(String(m.vA))}</div>
    <div class="vs-label">${escape(m.label)}</div>
    <div class="vs-cell right ${bWin ? "win" : (aWin ? "lose" : "")}">${escape(String(m.vB))}</div>
  </div>`;
}

function renderRecipeComparison(a: AgentRow, b: AgentRow): string {
  const toolsA: string[] = (() => { try { return JSON.parse(a.tools || "[]"); } catch { return []; } })();
  const toolsB: string[] = (() => { try { return JSON.parse(b.tools || "[]"); } catch { return []; } })();
  const hasRecipe = a.model || b.model || a.framework || b.framework || a.architecture || b.architecture || toolsA.length || toolsB.length;
  if (!hasRecipe) return "";

  const recipeRow = (label: string, vA: string, vB: string) =>
    `<div class="vs-row">
      <div class="vs-cell left" style="font-size:12px">${escape(vA || "—")}</div>
      <div class="vs-label">${escape(label)}</div>
      <div class="vs-cell right" style="font-size:12px">${escape(vB || "—")}</div>
    </div>`;

  return `<div class="vs-table" style="margin-bottom:18px">
    <div class="vs-row head">
      <div class="vs-cell left">${escape(a.slug)}</div>
      <div class="vs-label">recipe</div>
      <div class="vs-cell right">${escape(b.slug)}</div>
    </div>
    ${recipeRow("model", a.model || "", b.model || "")}
    ${recipeRow("framework", a.framework || "", b.framework || "")}
    ${recipeRow("architecture", a.architecture || "", b.architecture || "")}
    ${recipeRow("tools", toolsA.join(", "), toolsB.join(", "))}
  </div>`;
}

function notFound(what: string): string {
  return `<!DOCTYPE html><html><head><title>Not found</title><link rel="stylesheet" href="/styles.css" /></head>
  <body class="theme-dark"><main style="max-width:560px;margin:120px auto;padding:0 20px;text-align:center">
  <p style="font-size:32px;margin:0;font-family:var(--mono);font-weight:800;color:var(--accent)">b</p>
  <h1>${escape(what)} not found</h1>
  <p class="muted">Both agents must exist and be public.</p>
  <p><a href="/leaderboard" class="link">browse public agents →</a></p>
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

function encode(s: string): string {
  return encodeURIComponent(s);
}

export async function compareApi(c: Context<{ Bindings: Env }>): Promise<Response> {
  const loginA = c.req.param("loginA") ?? "";
  const slugA = c.req.param("slugA") ?? "";
  const loginB = c.req.param("loginB") ?? "";
  const slugB = c.req.param("slugB") ?? "";

  const [pairA, pairB] = await Promise.all([
    loadAgent(c.env, loginA, slugA),
    loadAgent(c.env, loginB, slugB),
  ]);

  if (!pairA) return c.json({ error: `agent @${loginA}/${slugA} not found` }, 404);
  if (!pairB) return c.json({ error: `agent @${loginB}/${slugB} not found` }, 404);

  const metrics = buildMetrics(pairA.agent, pairB.agent);
  const verdict = buildVerdict(pairA.agent, pairB.agent);

  return c.json(
    {
      a: {
        login: pairA.user.github_login,
        slug: pairA.agent.slug,
        display_name: pairA.agent.display_name,
        total_runs: pairA.agent.total_runs,
        success_runs: pairA.agent.success_runs,
        avg_eval_score: pairA.agent.avg_eval_score,
        p50_latency_ms: pairA.agent.p50_latency_ms,
        p95_latency_ms: pairA.agent.p95_latency_ms,
        total_cost_usd: pairA.agent.total_cost_usd,
      },
      b: {
        login: pairB.user.github_login,
        slug: pairB.agent.slug,
        display_name: pairB.agent.display_name,
        total_runs: pairB.agent.total_runs,
        success_runs: pairB.agent.success_runs,
        avg_eval_score: pairB.agent.avg_eval_score,
        p50_latency_ms: pairB.agent.p50_latency_ms,
        p95_latency_ms: pairB.agent.p95_latency_ms,
        total_cost_usd: pairB.agent.total_cost_usd,
      },
      metrics: metrics.map((m) => ({
        label: m.label,
        value_a: m.vA,
        value_b: m.vB,
        winner: m.winner,
      })),
      verdict,
      url: `${baseUrl(c.env)}/vs/${loginA}/${slugA}/${loginB}/${slugB}`,
    },
    200,
    { "Cache-Control": "public, max-age=60" },
  );
}
