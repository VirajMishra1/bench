import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";
import { listPublicBenchmarks } from "./benchmarks";
import { recordActivationEvent } from "./activation_metrics";

/**
 * GET /badge/@:login/:slug.svg — animated README badge.
 *
 * Cached 60s in KV. GitHub camo-friendly (cache headers tuned).
 */
export async function badgeHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login");
  const slugWithExt = c.req.param("slug") ?? "";
  const slug = slugWithExt.replace(/\.svg$/, "");
  if (!login || !slug) return svgResponse(renderError("invalid url"), 30);
  const verified = (c.req as { query?: (name: string) => string | undefined })
    .query?.("card") === "verified";
  const ttl = parseInt(c.env.BADGE_CACHE_TTL, 10) || 60;

  const cacheKey = `badge:${login}:${slug}${verified ? ":verified" : ""}`;
  const cached = await c.env.CACHE.get(cacheKey).catch(() => null);
  if (cached) return svgResponse(cached, ttl);

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return svgResponse(renderError("user not found"), 30);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return svgResponse(renderError("agent not found"), 30);

  if (verified) {
    const latest = (await listPublicBenchmarks(c.env, { agentId: agent.id }))
      .flatMap((benchmark) =>
        benchmark.submissions.map((submission) => ({ benchmark, submission })))
      .sort((a, b) =>
        b.submission.verification.verified_at.localeCompare(
          a.submission.verification.verified_at,
        ))[0];
    if (!latest) return svgResponse(renderError("no verified result"), 30);

    const svg = renderVerifiedBadge({
      name: agent.slug,
      score: latest.submission.measurement.score,
      suite: latest.benchmark.title,
      version: latest.benchmark.version.version,
    });
    await c.env.CACHE.put(cacheKey, svg, { expirationTtl: ttl });
    return svgResponse(svg, ttl);
  }

  // Lifetime stats from D1 (DO ring buffer only has last 1000 events)
  const svg = renderBadge({
    name: agent.slug,
    runs: agent.total_runs,
    successRate: agent.total_runs ? agent.success_runs / agent.total_runs : 0,
    avgScore: agent.avg_eval_score,
    cost: agent.total_cost_usd,
    model: agent.model,
  });

  // Badge_install activation: fire-and-forget on first-ever generation.
  // The KV dedup key in recordActivationEvent ensures once-per-user counting.
  void recordActivationEvent(c.env, "badge_install", user.id).catch(() => {});

  await c.env.CACHE.put(cacheKey, svg, { expirationTtl: ttl });
  return svgResponse(svg, ttl);
}

function svgResponse(svg: string, ttl: number): Response {
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": `public, max-age=${ttl}, s-maxage=${ttl}`,
    },
  });
}

interface BadgeData {
  name: string;
  runs: number;
  successRate: number;
  avgScore: number;
  cost: number;
  model?: string | null;
}

/**
 * Render the badge as an inline SVG.
 * Style: dark, single line, GitHub-readable. ~480x36.
 */
function renderBadge(d: BadgeData): string {
  const rateStr = `${Math.round(d.successRate * 100)}%`;
  const scoreStr = d.avgScore ? d.avgScore.toFixed(2) : "—";
  const runsStr = formatNumber(d.runs);
  const costStr = d.cost < 0.01 ? `$${d.cost.toFixed(4)}` : `$${d.cost.toFixed(2)}`;

  const segments = [
    { label: "name", value: d.name, color: "#e50914" },
    ...(d.model ? [{ label: "model", value: d.model }] : []),
    { label: "runs", value: runsStr },
    { label: "success", value: rateStr, color: rateStr >= "70" ? "#10b981" : "#f59e0b" },
    { label: "score", value: scoreStr },
    { label: "cost", value: costStr },
  ];

  let x = 12;
  const parts: string[] = [];

  parts.push(
    `<text x="${x}" y="22" font-size="12" font-family="monospace" font-weight="bold" fill="#e50914">b</text>`,
  );
  x += 24;

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const labelW = approxTextWidth(s.label, 10) + 4;
    const valueW = approxTextWidth(s.value, 11, true) + 4;

    parts.push(
      `<text x="${x}" y="14" font-size="9" fill="#6b7280" font-family="ui-monospace, monospace">${escape(s.label)}</text>`,
    );
    parts.push(
      `<text x="${x}" y="28" font-size="11" fill="${s.color ?? "#e5e7eb"}" font-family="ui-monospace, monospace" font-weight="700">${escape(s.value)}</text>`,
    );

    x += Math.max(labelW, valueW) + 14;
  }

  const w = Math.max(x + 8, 400);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="36" viewBox="0 0 ${w} 36">
<rect width="${w}" height="36" rx="6" fill="#0a0a0c" stroke="#1f1f23"/>
${parts.join("\n")}
</svg>`;
}

function renderVerifiedBadge(d: {
  name: string;
  score: number | null;
  suite: string;
  version: string;
}): string {
  const score = d.score == null ? "—" : `${Math.round(d.score * 100)}%`;
  const segments = [
    { label: "agent", value: d.name, color: "#e50914" },
    { label: "verified", value: score, color: "#10b981" },
    { label: "suite", value: `${d.suite} v${d.version}` },
  ];
  let x = 12;
  const parts = [
    `<text x="${x}" y="22" font-size="12" font-family="monospace" font-weight="bold" fill="#e50914">b</text>`,
  ];
  x += 24;
  for (const segment of segments) {
    const labelW = approxTextWidth(segment.label, 10) + 4;
    const valueW = approxTextWidth(segment.value, 11, true) + 4;
    parts.push(
      `<text x="${x}" y="14" font-size="9" fill="#6b7280" font-family="ui-monospace, monospace">${escape(segment.label)}</text>`,
      `<text x="${x}" y="28" font-size="11" fill="${segment.color ?? "#e5e7eb"}" font-family="ui-monospace, monospace" font-weight="700">${escape(segment.value)}</text>`,
    );
    x += Math.max(labelW, valueW) + 14;
  }
  const width = Math.max(x + 8, 400);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="36" viewBox="0 0 ${width} 36">
<rect width="${width}" height="36" rx="6" fill="#0a0a0c" stroke="#14532d"/>
${parts.join("\n")}
</svg>`;
}

function renderError(msg: string): string {
  const text = escape(msg);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="36" viewBox="0 0 220 36">
<rect width="220" height="36" rx="6" fill="#0a0a0c" stroke="#7f1d1d"/>
<text x="12" y="22" font-size="12" font-family="monospace" font-weight="bold" fill="#e50914">b</text>
<text x="32" y="22" font-size="12" fill="#ef4444" font-family="ui-monospace, monospace">${text}</text>
</svg>`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function approxTextWidth(text: string, fontSize: number, bold = false): number {
  return text.length * fontSize * (bold ? 0.62 : 0.58);
}

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
