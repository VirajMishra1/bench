import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";

/**
 * GET /og/:login/:slug.svg — 1200x630 SVG OG share card.
 *
 * KV-cached 5min. Used as og:image on profile pages.
 *
 * SVG works for Twitter / Discord / Slack unfurls. LinkedIn prefers PNG —
 * upgrade to Browser Rendering screenshot later if needed.
 */
export async function ogHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login");
  const slugRaw = c.req.param("slug") ?? "";
  const slug = slugRaw.replace(/\.(svg|png|jpg|jpeg|webp)$/, "");

  const cacheKey = `og:${login}:${slug}`;
  const cached = await c.env.CACHE.get(cacheKey).catch(() => null);
  if (cached) return svgResponse(cached);

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return svgResponse(renderError("user not found"));

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return svgResponse(renderError("agent not found"));

  const recent = await c.env.DB
    .prepare(
      `SELECT status FROM tasks WHERE agent_id = ?
       ORDER BY started_at DESC LIMIT 50`,
    )
    .bind(agent.id)
    .all<{ status: string }>();

  const svg = renderCard({ user, agent, recent: recent.results });
  await c.env.CACHE.put(cacheKey, svg, { expirationTtl: 300 });
  return svgResponse(svg);
}

function svgResponse(svg: string): Response {
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=300",
    },
  });
}

function renderCard(p: { user: UserRow; agent: AgentRow; recent: { status: string }[] }): string {
  const { user, agent, recent } = p;

  const successRate = agent.total_runs ? agent.success_runs / agent.total_runs : 0;
  const runs = formatNumber(agent.total_runs);
  const successPct = `${Math.round(successRate * 100)}%`;
  const cost = agent.total_cost_usd;
  const costStr = cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
  const scoreStr = agent.avg_eval_score ? agent.avg_eval_score.toFixed(2) : "—";

  // 50-cell heatmap (10 cols x 5 rows). Color by status.
  const dotW = 22;
  const dotH = 22;
  const gap = 6;
  const dotsStartX = 80;
  const dotsStartY = 460;

  const dotsXml = recent.slice(0, 50).map((t, i) => {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const x = dotsStartX + col * (dotW + gap);
    const y = dotsStartY + row * (dotH + gap);
    const color = t.status === "success" ? "#10b981" : t.status === "failed" ? "#ef4444" : "#f59e0b";
    return `<rect x="${x}" y="${y}" width="${dotW}" height="${dotH}" rx="3" fill="${color}" opacity="0.85"/>`;
  }).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0a0a0c"/>
      <stop offset="100%" stop-color="#111114"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#e50914"/>
      <stop offset="100%" stop-color="#b20710"/>
    </linearGradient>
  </defs>

  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="1200" height="6" fill="url(#accent)"/>

  <!-- brand -->
  <text x="80" y="98" font-size="28" font-family="ui-monospace, monospace" font-weight="bold" fill="#e50914">b</text>
  <text x="118" y="98" font-size="28" font-family="ui-sans-serif, system-ui" fill="#f4f4f5" font-weight="700">bench</text>
  <text x="190" y="98" font-size="16" font-family="ui-monospace, monospace" fill="#71717a">the home for your AI agents</text>

  <!-- agent name -->
  <text x="80" y="220" font-size="22" font-family="ui-monospace, monospace" fill="#a1a1aa">@${escape(user.github_login)} /</text>
  <text x="80" y="295" font-size="64" font-family="ui-sans-serif, system-ui" fill="#e50914" font-weight="700">${escape(agent.slug)}</text>
  <text x="80" y="335" font-size="20" font-family="ui-sans-serif, system-ui" fill="#a1a1aa">${escape(truncate(agent.display_name, 60))}</text>

  <!-- stats row -->
  <g transform="translate(80, 380)">
    ${statCell(0, "runs", runs)}
    ${statCell(220, "success", successPct, successRate >= 0.7 ? "#10b981" : "#f59e0b")}
    ${statCell(440, "avg score", scoreStr)}
    ${statCell(660, "total cost", costStr)}
    ${agent.model ? statCell(880, "model", truncate(agent.model, 20)) : ""}
  </g>

  <!-- task heatmap label -->
  <text x="80" y="450" font-size="11" font-family="ui-sans-serif, system-ui" fill="#52525b" letter-spacing="2" font-weight="600">LAST 50 TASKS</text>
  ${dotsXml}

  <!-- footer -->
  <line x1="80" y1="580" x2="1120" y2="580" stroke="#27272a" stroke-width="1"/>
  <text x="80" y="608" font-size="14" font-family="ui-monospace, monospace" fill="#71717a">bench.virajmishratakehome.workers.dev/u/${escape(user.github_login)}/${escape(agent.slug)}</text>
  <text x="1120" y="608" font-size="14" font-family="ui-sans-serif, system-ui" fill="#71717a" text-anchor="end">built on Cloudflare</text>
</svg>`;
}

function statCell(x: number, label: string, value: string, color = "#f4f4f5"): string {
  return `<g transform="translate(${x}, 0)">
    <text x="0" y="0" font-size="11" font-family="ui-sans-serif, system-ui" fill="#52525b" letter-spacing="2" font-weight="600">${escape(label.toUpperCase())}</text>
    <text x="0" y="40" font-size="38" font-family="ui-monospace, monospace" fill="${color}" font-weight="700">${escape(value)}</text>
  </g>`;
}

export async function ogLandingHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const cacheKey = "og:landing";
  const cached = await c.env.CACHE.get(cacheKey).catch(() => null);
  if (cached) return svgResponse(cached);

  const svg = renderLanding();
  await c.env.CACHE.put(cacheKey, svg, { expirationTtl: 3600 });
  return svgResponse(svg);
}

function renderLanding(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#0a0a0c"/>
  <rect x="0" y="0" width="1200" height="4" fill="#e50914"/>

  <text x="80" y="100" font-size="24" font-family="ui-monospace, monospace" fill="#e50914" font-weight="800">bench</text>

  <text x="80" y="240" font-size="72" font-family="ui-sans-serif, system-ui" fill="#f4f4f5" font-weight="800" letter-spacing="-2">Instrument your</text>
  <text x="80" y="320" font-size="72" font-family="ui-sans-serif, system-ui" fill="#71717a" font-weight="800" letter-spacing="-2">AI agents.</text>

  <text x="80" y="400" font-size="20" font-family="ui-monospace, monospace" fill="#52525b">One line of code. Live dashboard.</text>
  <text x="80" y="430" font-size="20" font-family="ui-monospace, monospace" fill="#52525b">Public profile. README badge. Free.</text>

  <line x1="80" y1="520" x2="1120" y2="520" stroke="#27272a" stroke-width="1"/>
  <text x="80" y="560" font-size="14" font-family="ui-monospace, monospace" fill="#52525b">bench.virajmishratakehome.workers.dev</text>
  <text x="1120" y="560" font-size="14" font-family="ui-monospace, monospace" fill="#52525b" text-anchor="end">open source · built on Cloudflare</text>
</svg>`;
}

function renderError(msg: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#0a0a0c"/>
<text x="600" y="315" font-size="32" font-family="ui-sans-serif, system-ui" fill="#ef4444" text-anchor="middle">${escape(msg)}</text>
</svg>`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
