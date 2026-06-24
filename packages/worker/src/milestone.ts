import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";

/**
 * GET /milestone/:login/:slug/:kind
 *
 * Shareable 1200x630 SVG card for a milestone crossing (e.g. 1k runs).
 * `kind` is a numeric threshold (100, 1000, 10000, …) — the same set
 * the ingest path checks against.
 *
 * Cached 1h. Owner can share to X straight from a profile link.
 */
const ALLOWED = new Set([100, 500, 1000, 5000, 10000, 50000, 100000, 1000000]);

export async function milestoneCard(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";
  const kind = parseInt(c.req.param("kind") ?? "0", 10);

  if (!ALLOWED.has(kind)) {
    return c.text("invalid milestone", 400);
  }

  const cacheKey = `milestone-card:${login}:${slug}:${kind}`;
  const cached = await c.env.CACHE.get(cacheKey).catch(() => null);
  if (cached) {
    return new Response(cached, {
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.text("user not found", 404);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.text("agent not found", 404);

  const successPct = agent.total_runs ? Math.round((agent.success_runs / agent.total_runs) * 100) : 0;
  const svg = renderCard({
    login,
    slug,
    kind,
    successPct,
    avgScore: agent.avg_eval_score,
    totalRuns: agent.total_runs,
  });

  await c.env.CACHE.put(cacheKey, svg, { expirationTtl: 3600 }).catch(() => {});

  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

function renderCard(opts: {
  login: string;
  slug: string;
  kind: number;
  successPct: number;
  avgScore: number;
  totalRuns: number;
}): string {
  const label = opts.kind >= 1_000_000
    ? `${(opts.kind / 1_000_000).toFixed(0)}M`
    : opts.kind >= 1000
      ? `${opts.kind / 1000}k`
      : String(opts.kind);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a0a0a"/>
      <stop offset="100%" stop-color="#1a1a1a"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#fb923c"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
  </defs>

  <rect width="1200" height="630" fill="url(#bg)"/>

  <!-- Grid pattern -->
  <g opacity="0.04" stroke="#fff" stroke-width="1">
    ${Array.from({ length: 12 }, (_, i) => `<line x1="${i * 100}" y1="0" x2="${i * 100}" y2="630"/>`).join("")}
    ${Array.from({ length: 7 }, (_, i) => `<line x1="0" y1="${i * 100}" x2="1200" y2="${i * 100}"/>`).join("")}
  </g>

  <!-- Bench brand -->
  <g transform="translate(80, 80)">
    <text font-family="ui-monospace, 'SF Mono', monospace" font-size="28" fill="#fff" font-weight="600">🎯 bench</text>
    <text x="0" y="32" font-family="ui-monospace, monospace" font-size="13" fill="#666" letter-spacing="0.2em">MILESTONE</text>
  </g>

  <!-- Headline number -->
  <g transform="translate(80, 280)">
    <text font-family="-apple-system, system-ui, sans-serif" font-size="180" font-weight="900" fill="url(#accent)" letter-spacing="-0.04em">${esc(label)}</text>
    <text y="60" font-family="-apple-system, system-ui, sans-serif" font-size="34" font-weight="600" fill="#fff" letter-spacing="-0.01em">tasks shipped</text>
  </g>

  <!-- Agent identity -->
  <g transform="translate(80, 470)">
    <text font-family="ui-monospace, 'SF Mono', monospace" font-size="32" fill="#fff" font-weight="700">${esc(opts.slug)}</text>
    <text y="32" font-family="ui-monospace, monospace" font-size="20" fill="#999">@${esc(opts.login)}</text>
  </g>

  <!-- Stats sidebar -->
  <g transform="translate(820, 200)">
    <rect width="300" height="280" rx="16" fill="#fff" fill-opacity="0.03" stroke="#fff" stroke-opacity="0.08" stroke-width="1"/>

    <g transform="translate(28, 50)">
      <text font-family="ui-monospace, monospace" font-size="12" fill="#666" letter-spacing="0.18em">SUCCESS RATE</text>
      <text y="40" font-family="-apple-system, sans-serif" font-size="42" font-weight="800" fill="${opts.successPct >= 80 ? "#22c55e" : opts.successPct >= 50 ? "#fbbf24" : "#ef4444"}">${opts.successPct}%</text>
    </g>

    <g transform="translate(28, 130)">
      <text font-family="ui-monospace, monospace" font-size="12" fill="#666" letter-spacing="0.18em">AVG EVAL SCORE</text>
      <text y="40" font-family="-apple-system, sans-serif" font-size="42" font-weight="800" fill="#fb923c">${opts.avgScore ? opts.avgScore.toFixed(2) : "—"}</text>
    </g>

    <g transform="translate(28, 210)">
      <text font-family="ui-monospace, monospace" font-size="12" fill="#666" letter-spacing="0.18em">TOTAL RUNS</text>
      <text y="32" font-family="ui-monospace, monospace" font-size="22" font-weight="700" fill="#fff">${opts.totalRuns.toLocaleString()}</text>
    </g>
  </g>

  <!-- Footer -->
  <text x="80" y="588" font-family="ui-monospace, monospace" font-size="14" fill="#555">bench.virajmishratakehome.workers.dev/u/${esc(opts.login)}/${esc(opts.slug)}</text>
</svg>`;
}

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
