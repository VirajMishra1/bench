import type { Context } from "hono";
import type { Env, UserRow, AgentRow, AgentStub } from "./types";
import { baseUrl } from "./lib";
import { listPublicBenchmarks } from "./benchmarks";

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
  const verifiedChallenges = await loadVerifiedChallenges(
    c.env,
    pairA.agent.id,
    pairB.agent.id,
  );

  return c.html(render({
    env: c.env,
    a: pairA,
    b: pairB,
    verdict,
    verifiedChallenges,
  }));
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

type PublicBenchmark = Awaited<ReturnType<typeof listPublicBenchmarks>>[number];
type PublicSubmission = PublicBenchmark["submissions"][number];

interface VerifiedChallenge {
  suite: {
    id: string;
    title: string;
    version: string;
  };
  a: PublicSubmission;
  b: PublicSubmission;
}

async function loadVerifiedChallenges(
  env: Env,
  agentAId: string,
  agentBId: string,
): Promise<VerifiedChallenge[]> {
  const [benchmarksA, benchmarksB] = await Promise.all([
    listPublicBenchmarks(env, { agentId: agentAId }),
    listPublicBenchmarks(env, { agentId: agentBId }),
  ]);
  const bByContract = new Map(
    benchmarksB
      .filter((benchmark) => benchmark.submissions.length > 0)
      .map((benchmark) => [
        `${benchmark.id}:${benchmark.version.version}`,
        benchmark,
      ]),
  );

  const challenges: VerifiedChallenge[] = [];
  for (const benchmarkA of benchmarksA) {
    const submissionA = benchmarkA.submissions[0];
    if (!submissionA) continue;
    const benchmarkB = bByContract.get(
      `${benchmarkA.id}:${benchmarkA.version.version}`,
    );
    const submissionB = benchmarkB?.submissions[0];
    if (!benchmarkB || !submissionB) continue;
    challenges.push({
      suite: {
        id: benchmarkA.id,
        title: benchmarkA.title,
        version: benchmarkA.version.version,
      },
      a: submissionA,
      b: submissionB,
    });
  }
  return challenges;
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
  return `Observed activity for ${a.slug} and ${b.slug}. These agents ran different owner workloads, so this is context—not a controlled benchmark or an overall verdict.`;
}

function render(p: {
  env: Env;
  a: { user: UserRow; agent: AgentRow };
  b: { user: UserRow; agent: AgentRow };
  verdict: string;
  verifiedChallenges: VerifiedChallenge[];
}): string {
  const metrics = buildMetrics(p.a.agent, p.b.agent);
  const primaryChallenge = p.verifiedChallenges[0];
  const verifiedSummary = primaryChallenge
    ? controlledSummary(primaryChallenge, p.a.agent.slug, p.b.agent.slug)
    : null;
  const tweetText = `${p.a.user.github_login}/${p.a.agent.slug} vs ${p.b.user.github_login}/${p.b.agent.slug} — ${verifiedSummary ?? p.verdict} via @bench`;
  const shareUrl = `${baseUrl(p.env)}/vs/${p.a.user.github_login}/${p.a.agent.slug}/${p.b.user.github_login}/${p.b.agent.slug}`;
  const tweetUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(shareUrl)}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(p.a.agent.slug)} vs ${escape(p.b.agent.slug)} · bench</title>
<meta name="description" content="${escape(verifiedSummary ?? p.verdict)}" />
<meta property="og:title" content="${escape(p.a.agent.slug)} vs ${escape(p.b.agent.slug)}" />
<meta property="og:description" content="${escape(verifiedSummary ?? p.verdict)}" />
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
  .verified-table { overflow-x: auto; }
  .verified-table .vs-row { grid-template-columns: minmax(0, 1fr) minmax(180px, 240px) minmax(0, 1fr); min-width: 560px; }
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
    ${renderVerifiedChallenges(
      p.verifiedChallenges,
      p.a.agent.slug,
      p.b.agent.slug,
    )}

    <div class="verdict-card">
      <span class="vlabel">context — not a benchmark verdict</span>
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
      <a href="${tweetUrl}" target="_blank" rel="noopener" class="btn btn-primary">Share comparison</a>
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

function scoreLabel(score: number | null): string {
  return score == null ? "—" : `${Math.round(score * 100)}%`;
}

function costPerRun(submission: PublicSubmission): number {
  return submission.measurement.sample_size > 0
    ? submission.measurement.cost_usd / submission.measurement.sample_size
    : 0;
}

function scoreDeltaLabel(
  scoreA: number | null,
  scoreB: number | null,
  slugA: string,
  slugB: string,
): string {
  if (scoreA == null || scoreB == null) return "delta unavailable";
  if (scoreA === scoreB) return "tie";
  const winner = scoreA > scoreB ? slugA : slugB;
  return `${winner} +${Math.round(Math.abs(scoreA - scoreB) * 100)}pp`;
}

function lowerDeltaLabel(
  valueA: number | null,
  valueB: number | null,
  slugA: string,
  slugB: string,
  unit: "cost" | "latency",
): string {
  if (valueA == null || valueB == null) return "delta unavailable";
  if (valueA === valueB) return "tie";
  const winner = valueA < valueB ? slugA : slugB;
  const delta = Math.abs(valueA - valueB);
  return unit === "cost"
    ? `${winner} ${fmtCost(delta)} lower`
    : `${winner} ${Math.round(delta)}ms faster`;
}

function controlledSummary(
  challenge: VerifiedChallenge,
  slugA: string,
  slugB: string,
): string {
  return `Controlled ${challenge.suite.title} v${challenge.suite.version}: ${slugA} ${scoreLabel(challenge.a.measurement.score)} vs ${slugB} ${scoreLabel(challenge.b.measurement.score)}. Same suite and grader contract; verified results, not owner telemetry.`;
}

function renderVerifiedChallenges(
  challenges: VerifiedChallenge[],
  slugA: string,
  slugB: string,
): string {
  if (!challenges.length) return "";
  return challenges.map((challenge) => {
    const scoreA = challenge.a.measurement.score;
    const scoreB = challenge.b.measurement.score;
    const costA = costPerRun(challenge.a);
    const costB = costPerRun(challenge.b);
    const latencyA = challenge.a.measurement.latency_ms.median;
    const latencyB = challenge.b.measurement.latency_ms.median;
    const metrics: MetricRow[] = [
      {
        label: `verified score · ${scoreDeltaLabel(scoreA, scoreB, slugA, slugB)}`,
        vA: scoreLabel(scoreA),
        vB: scoreLabel(scoreB),
        winner: scoreA == null || scoreB == null ? "tie" : cmp(scoreA, scoreB, true),
        higherIsBetter: true,
      },
      {
        label: `cost / run · ${lowerDeltaLabel(costA, costB, slugA, slugB, "cost")}`,
        vA: fmtCost(costA),
        vB: fmtCost(costB),
        winner: cmp(costA, costB, false),
        higherIsBetter: false,
      },
      {
        label: `median latency · ${lowerDeltaLabel(latencyA, latencyB, slugA, slugB, "latency")}`,
        vA: latencyA == null ? "—" : `${latencyA}ms`,
        vB: latencyB == null ? "—" : `${latencyB}ms`,
        winner: latencyA == null || latencyB == null
          ? "tie"
          : cmp(latencyA, latencyB, false),
        higherIsBetter: false,
      },
      {
        label: "sample size",
        vA: challenge.a.measurement.sample_size,
        vB: challenge.b.measurement.sample_size,
        winner: "tie",
        higherIsBetter: true,
      },
    ];
    return `<section class="verdict-card" style="border-color:rgba(16,185,129,.35)">
      <span class="vlabel" style="color:var(--green)">verified challenge · same controlled contract</span>
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:12px">
        <div>
          <strong>${escape(challenge.suite.title)} v${escape(challenge.suite.version)}</strong>
          <div style="color:var(--text-muted);font-size:11px;margin-top:3px">${escape(controlledSummary(challenge, slugA, slugB))}</div>
        </div>
        <a href="/benchmarks" class="link-muted" style="font-size:11px;white-space:nowrap">methodology →</a>
      </div>
      <div class="vs-table verified-table">
        <div class="vs-row head">
          <div class="vs-cell left">${escape(slugA)}</div>
          <div class="vs-label">controlled metric</div>
          <div class="vs-cell right">${escape(slugB)}</div>
        </div>
        ${metrics.map((metric) => row(metric)).join("")}
      </div>
      <div style="color:var(--text-dim);font-size:10.5px;margin-top:10px">Verified ${escape(challenge.a.verification.verified_at.slice(0, 10))} and ${escape(challenge.b.verification.verified_at.slice(0, 10))}. Coverage: ${challenge.a.measurement.coverage_complete ? "full" : "partial"} / ${challenge.b.measurement.coverage_complete ? "full" : "partial"}.</div>
    </section>`;
  }).join("");
}

function row(m: MetricRow): string {
  return `<div class="vs-row">
    <div class="vs-cell left">${escape(String(m.vA))}</div>
    <div class="vs-label">${escape(m.label)}</div>
    <div class="vs-cell right">${escape(String(m.vB))}</div>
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
  const verifiedChallenges = await loadVerifiedChallenges(
    c.env,
    pairA.agent.id,
    pairB.agent.id,
  );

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
      verified_challenges: verifiedChallenges.map((challenge) => ({
        ...challenge,
        deltas: {
          score_percentage_points_a_minus_b:
            challenge.a.measurement.score == null
              || challenge.b.measurement.score == null
              ? null
              : Math.round(
                (challenge.a.measurement.score - challenge.b.measurement.score)
                * 10_000,
              ) / 100,
          cost_per_run_usd_a_minus_b:
            Math.round(
              (costPerRun(challenge.a) - costPerRun(challenge.b)) * 1_000_000,
            ) / 1_000_000,
          median_latency_ms_a_minus_b:
            challenge.a.measurement.latency_ms.median == null
              || challenge.b.measurement.latency_ms.median == null
              ? null
              : challenge.a.measurement.latency_ms.median
                - challenge.b.measurement.latency_ms.median,
        },
      })),
      verdict,
      url: `${baseUrl(c.env)}/vs/${loginA}/${slugA}/${loginB}/${slugB}`,
    },
    200,
    { "Cache-Control": "public, max-age=60" },
  );
}
