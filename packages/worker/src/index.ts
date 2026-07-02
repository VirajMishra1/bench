import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env, UserRow, AgentRow } from "./types";
import { ingestHandler } from "./ingest";
import {
  makeSessionCookie,
  clearSessionCookie,
  mintApiToken,
} from "./auth";
import { resolveAuthedUser, csrfOk } from "./request_auth";
import { oauthStart, oauthCallback } from "./oauth";
import { cliAuthPage, cliAuthApproveHandler } from "./cli_auth";
import {
  getGithubBadgePrStatusHandler,
  githubAppSetupPage,
  postGithubBadgePrHandler,
} from "./github_badge_pr";
import { profilePage } from "./profile";
import { badgeHandler } from "./badge";
import { embedHandler } from "./embed";
import { leaderboardPage, leaderboardApi } from "./leaderboard";
import { taskAgentsPage, taskSitemapSlugs } from "./task_pages";
import { comparePage, compareApi } from "./compare";
import { ogHandler, ogLandingHandler } from "./og";
import { userProfilePage } from "./user_profile";
import { replayPage } from "./replay";
import { recapPage } from "./recap";
import { otelExportHandler } from "./otel";
import { milestoneCard } from "./milestone";
import { followHandler, unfollowHandler, followStatusHandler, feedHandler } from "./follow";
import { recordForkHandler, getForkStatsHandler } from "./forks";
import { activationMetricsHandler } from "./activation_metrics";
import { getInsights, recomputeInsights } from "./insights";
import { sseHandler } from "./sse_route";
import { statsHandler } from "./stats";
import { agentWebSocketHandler } from "./agent_ws";
import {
  getPublicCapabilityHandler,
  getOwnerCapabilityHandler,
  putOwnerCapabilityManifestHandler,
  putOwnerInvocationPolicyHandler,
  postImportManifestHandler,
  postVerifyRepoHandler,
  postVerifyEndpointHandler,
} from "./capabilities";
import {
  approveInvocationHandler,
  listPendingInvocationsHandler,
  rejectInvocationHandler,
  remoteInvocationHandler,
} from "./remote_invocation";
import { listBenchmarksHandler, getBenchmarkHandler, benchmarksPage } from "./benchmarks";
import { postBenchmarkSubmissionHandler } from "./benchmark_runner";
import { benchMcpHandler } from "./mcp";
import { otlpTraceIngestHandler } from "./otlp_ingest";
import {
  patchAgentHandler,
  deleteAgentHandler,
  getKeyHandler,
  rotateKeyHandler,
  getAgentTasksHandler,
  getTaskDetailHandler,
  getSettingsHandler,
  saveSettingsHandler,
  testWebhookHandler,
  getAgentStatsHandler,
  getAgentKeyHandler,
  rotateAgentKeyHandler,
  revokeAgentKeyHandler,
} from "./agents_api";
import { uid, nowIso, baseUrl, vanityHandleRedirect } from "./lib";

export { AgentDO } from "./do/agent";
export { MetricsDO } from "./do/metrics";
export { EvalWorkflow } from "./workflows/eval";
export { ClusterWorkflow } from "./workflows/cluster";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };
const app = new Hono<Ctx>();

// Handles /@login, /@login/slug, /badge/@login/slug, /embed/@login/slug, and
// /og/@login/slug in one place — see vanityHandleRedirect()'s doc comment
// for why this can't be done with Hono route patterns.
app.get("*", async (c, next) => {
  const target = vanityHandleRedirect(c.req.path);
  if (target) return c.redirect(target, 301);
  await next();
});

app.use("/api/*", cors());
app.use("/ingest", cors());
app.use("/mcp", cors({
  origin: "*",
  allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowHeaders: [
    "Content-Type",
    "Accept",
    "Mcp-Session-Id",
    "Mcp-Protocol-Version",
    "Last-Event-ID",
  ],
  exposeHeaders: ["Mcp-Session-Id", "Mcp-Protocol-Version"],
}));

// ── Public MCP discovery (read-only, stateless Streamable HTTP) ─────
app.all("/mcp", (c) => benchMcpHandler(c.req.raw, c.env));

// ── Health ───────────────────────────────────────────────────────────
app.get("/api/health", (c) =>
  c.json({ ok: true, service: "bench", ts: nowIso() }),
);

// ── Global stats + SSE live ticker ──────────────────────────────────
app.get("/api/stats", statsHandler);
app.get("/api/sse", sseHandler);

// ── Activation funnel metrics (admin-only, gated by ADMIN_TOKEN) ─────
app.get("/api/admin/activation-metrics", activationMetricsHandler);

// ── Ingest (SDK posts events here) ───────────────────────────────────
app.post("/ingest", ingestHandler);
app.post("/v1/traces", otlpTraceIngestHandler);

// ── GitHub OAuth ────────────────────────────────────────────────────
app.get("/auth/github", oauthStart);
app.get("/auth/github/callback", oauthCallback);

// ── CLI device-link login ("bench login") ───────────────────────────
// Page checks cookie auth itself (anonymous visitors see a sign-in prompt
// instead of a bare 401), the approve POST is requireUser-gated below.
app.get("/cli-auth", cliAuthPage);
app.get("/github-app/setup", githubAppSetupPage);

// ── TEMP dev signup — used until OAuth credentials are set ───────────
app.post("/api/dev/signup", async (c) => {
  const oauthId = c.env.GITHUB_OAUTH_CLIENT_ID ?? "";
  if (oauthId && !oauthId.startsWith("FILL_")) {
    return c.json({ error: "dev signup disabled — use GitHub OAuth" }, 404);
  }

  const body = await c.req.json<{ handle?: string }>().catch(() => ({} as { handle?: string }));
  const handle = (body.handle ?? "").trim();
  if (!handle || !/^[a-zA-Z0-9_-]{2,30}$/.test(handle)) {
    return c.json({ error: "handle must match /^[a-zA-Z0-9_-]{2,30}$/" }, 400);
  }

  const existing = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(handle)
    .first<UserRow>();
  if (existing) {
    return c.json({ error: "handle taken — use GitHub OAuth instead once configured" }, 409);
  }

  const { token, hash } = await mintApiToken();
  const id = uid("user");
  await c.env.DB
    .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
    .bind(id, `dev_${id}`, handle, hash)
    .run();

  const cookie = await makeSessionCookie(c.env, id);
  return new Response(
    JSON.stringify({
      user: { id, handle, github_login: handle },
      token,
      note: "Save the token — it will only be shown once.",
    }),
    {
      status: 201,
      headers: { "Content-Type": "application/json", "Set-Cookie": cookie },
    },
  );
});

// ── Auth middleware ─────────────────────────────────────────────────
// See request_auth.ts for the cookie/token resolution and CSRF check.
async function requireUser(c: any, next: any) {
  const resolved = await resolveAuthedUser(
    c.env,
    c.req.header("cookie") ?? null,
    c.req.header("X-Bench-Key") ?? null,
  );
  if (!resolved) return c.json({ error: "not signed in" }, 401);

  if (resolved.viaCookie && !csrfOk(c.req.method, c.req.header("Origin"), new URL(c.req.url).origin)) {
    return c.json({ error: "CSRF check failed — missing or mismatched Origin header" }, 403);
  }

  c.set("user", resolved.user);
  await next();
}

// ── Authed user info ────────────────────────────────────────────────
app.get("/api/me", requireUser, (c) => {
  const u = c.get("user");
  return c.json({
    id: u.id,
    login: u.github_login,
    avatar_url: u.avatar_url,
    created_at: u.created_at,
  });
});

// ── Signout ─────────────────────────────────────────────────────────
app.post("/auth/signout", (c) =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Set-Cookie": clearSessionCookie() },
  }),
);

// ── Agent CRUD (authed) ─────────────────────────────────────────────
app.patch("/api/agents/:slug", requireUser, patchAgentHandler);
app.delete("/api/agents/:slug", requireUser, deleteAgentHandler);
app.get("/api/agents/:slug/tasks", requireUser, getAgentTasksHandler);
app.get("/api/agents/:slug/task/:taskId", requireUser, getTaskDetailHandler);
app.get("/api/agents/:slug/capability", requireUser, getOwnerCapabilityHandler);
app.put("/api/agents/:slug/capability/manifest", requireUser, putOwnerCapabilityManifestHandler);
app.post("/api/agents/:slug/capability/manifest/import", requireUser, postImportManifestHandler);
app.post("/api/agents/:slug/capability/manifest/:version/verify/repo", requireUser, postVerifyRepoHandler);
app.post("/api/agents/:slug/capability/manifest/:version/verify/endpoint", requireUser, postVerifyEndpointHandler);
app.put("/api/agents/:slug/capability/policy", requireUser, putOwnerInvocationPolicyHandler);
app.get("/api/agents/:slug/invocations/pending", requireUser, listPendingInvocationsHandler);
app.post("/api/agents/:slug/invocations/:invocationId/approve", requireUser, approveInvocationHandler);
app.post("/api/agents/:slug/invocations/:invocationId/reject", requireUser, rejectInvocationHandler);

// ── API key management ──────────────────────────────────────────────
app.get("/api/me/key", requireUser, getKeyHandler);
app.post("/api/me/key/rotate", requireUser, rotateKeyHandler);

// ── Per-agent ingest key management ──────────────────────────────────
app.get("/api/agents/:slug/key", requireUser, getAgentKeyHandler);
app.post("/api/agents/:slug/key/rotate", requireUser, rotateAgentKeyHandler);
app.post("/api/agents/:slug/key/revoke", requireUser, revokeAgentKeyHandler);
app.get("/api/agents/:slug/github-badge-pr", requireUser, getGithubBadgePrStatusHandler);
app.post("/api/agents/:slug/github-badge-pr", requireUser, postGithubBadgePrHandler);
app.post("/api/cli-auth/approve", requireUser, cliAuthApproveHandler);

// ── Notification settings ───────────────────────────────────────────
app.get("/api/me/settings", requireUser, getSettingsHandler);
app.patch("/api/me/settings", requireUser, saveSettingsHandler);
app.post("/api/me/settings/test-webhook", requireUser, testWebhookHandler);

// ── Agents: list user's agents ──────────────────────────────────────
app.get("/api/agents", requireUser, async (c) => {
  const u = c.get("user");
  const rows = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ?
       ORDER BY (last_event_at IS NULL), last_event_at DESC, created_at DESC`,
    )
    .bind(u.id)
    .all<AgentRow>();
  return c.json(rows.results);
});

// ── Live event stream — WebSocket forwarded to AgentDO ──────────────
// GET /api/agents/:login/:slug/ws  (path-scoped so public agents work)
app.get("/api/agents/:login/:slug/ws", agentWebSocketHandler);

// ── Agent stats (mixed auth — owner sees private; everyone sees public) ──
// Path-scoped by :login — see getAgentStatsHandler for why a slug-only
// route would be ambiguous across users.
app.get("/api/agents/:login/:slug/stats", getAgentStatsHandler);
app.get("/api/agents/:login/:slug/capability", getPublicCapabilityHandler);
app.post("/api/agents/:login/:slug/invoke", (c) => {
  if (c.env.REMOTE_INVOCATION_ENABLED !== "true") {
    return c.json({
      error: "remote invocation is not enabled on this deployment",
      code: "remote_invocation_unavailable",
    }, 503);
  }
  // The gateway resolves its own optional caller auth and intentionally does
  // not consume the dashboard's required `user` context variable.
  return remoteInvocationHandler(c);
});

// ── Verified benchmark registry (read-only; trusted runner writes) ──
app.get("/benchmarks", benchmarksPage);
app.get("/api/benchmarks", listBenchmarksHandler);
app.get("/api/benchmarks/:suiteId", getBenchmarkHandler);
app.get("/api/benchmarks/:suiteId/:version", getBenchmarkHandler);
app.post("/api/benchmarks/submissions", postBenchmarkSubmissionHandler);

// ── Recent activity globally (drives landing-page ticker) ───────────
app.get("/api/recent", async (c) => {
  const rows = await c.env.DB
    .prepare(
      `SELECT a.id, a.slug, a.display_name, u.github_login, u.avatar_url,
              a.total_runs, a.success_runs, a.last_event_at
       FROM agents a JOIN users u ON u.id = a.user_id
       WHERE a.is_public = 1 AND a.is_listed = 1 AND a.last_event_at IS NOT NULL
       ORDER BY a.last_event_at DESC LIMIT 12`,
    )
    .all<any>();
  return c.json(rows.results);
});

// ── User profile page (all public agents for a user) ────────────────
// Vanity /@login form is handled by the vanityHandleRedirect middleware above.
app.get("/u/:login", userProfilePage);

// ── Public profile (server-rendered HTML) ───────────────────────────
// Canonical: /u/:login/:slug   Vanity: /@:login/:slug → handled above
app.get("/u/:login/:slug", profilePage);

// ── README badge ────────────────────────────────────────────────────
// Canonical: /badge/:login/:slug(.svg)   Vanity: /badge/@:login/:slug → handled above
app.get("/badge/:login/:slug", badgeHandler);

// ── Embeddable iframe widget ────────────────────────────────────────
app.get("/embed/:login/:slug", embedHandler);
// Vanity /embed/@login/:slug form is handled by the middleware above.

// ── Leaderboard ─────────────────────────────────────────────────────
app.get("/leaderboard", leaderboardPage);
app.get("/leaderboard/:category", leaderboardPage);
app.get("/api/leaderboard", leaderboardApi);
app.get("/agents/:task", taskAgentsPage);

// ── Compare two agents head-to-head ─────────────────────────────────
app.get("/vs/:loginA/:slugA/:loginB/:slugB", comparePage);
app.get("/api/compare/:loginA/:slugA/:loginB/:slugB", compareApi);

// ── AI failure-cluster insights ─────────────────────────────────────
app.get("/api/agents/:login/:slug/insights", getInsights);
app.post("/api/agents/:login/:slug/insights/recompute", recomputeInsights);

// ── Fork attribution (public — no account required) ────────────────
// Records a Fork & Deploy click so upstream agents can show their fork count
// and forked agents can display attribution. Rate-limited, validated.
app.post("/api/agents/:login/:slug/fork", recordForkHandler);
app.get("/api/agents/:login/:slug/forks", getForkStatsHandler);

// ── Follow / unfollow (authed) ───────────────────────────────────────
app.post("/api/agents/:login/:slug/follow", requireUser, followHandler);
app.delete("/api/agents/:login/:slug/follow", requireUser, unfollowHandler);
app.get("/api/agents/:login/:slug/follow", followStatusHandler);
app.get("/api/feed", requireUser, feedHandler);

// ── Task replay player ───────────────────────────────────────────────
app.get("/replay/:taskId", replayPage);

// ── Weekly recap (shareable, no email required) ──────────────────────
app.get("/recap/:login", recapPage);

// ── OTLP export — Datadog / Honeycomb / Grafana integration ──────────
app.get("/api/agents/:login/:slug/otel", otelExportHandler);

// ── Milestone share card (SVG) ───────────────────────────────────────
app.get("/milestone/:login/:slug/:kind", milestoneCard);

// ── OG share card (SVG, KV-cached) ──────────────────────────────────
app.get("/og/landing.png", ogLandingHandler);
app.get("/og/:login/:slug", ogHandler);
// Vanity /og/@login/:slug form is handled by the middleware above.

// ── SEO: sitemap.xml + robots.txt ───────────────────────────────────
app.get("/sitemap.xml", async (c) => {
  const base = baseUrl(c.env);
  const [agents, verifiedSuites] = await Promise.all([
    c.env.DB
      .prepare(
        `SELECT a.slug, a.category, u.github_login, a.last_event_at
         FROM agents a JOIN users u ON u.id = a.user_id
         WHERE a.is_public = 1 AND a.is_listed = 1 AND a.total_runs > 0
         ORDER BY a.last_event_at DESC LIMIT 500`,
      )
      .all<{ slug: string; category: string | null; github_login: string; last_event_at: string | null }>(),
    c.env.DB
      .prepare(
        `SELECT DISTINCT version.suite_id
         FROM benchmark_submissions submission
         JOIN benchmark_suite_versions version
           ON version.id = submission.suite_version_id
         JOIN agents agent ON agent.id = submission.agent_id
         WHERE submission.status = 'completed'
           AND submission.verified_at IS NOT NULL
           AND agent.is_public = 1`,
      )
      .all<{ suite_id: string }>(),
  ]);
  const taskSlugs = taskSitemapSlugs(
    agents.results
      .map((agent) => agent.category)
      .filter((category): category is string => !!category),
    verifiedSuites.results.map((suite) => suite.suite_id),
  );

  const urls = [
    `<url><loc>${base}/</loc><priority>1.0</priority></url>`,
    `<url><loc>${base}/leaderboard</loc><changefreq>hourly</changefreq><priority>0.9</priority></url>`,
    `<url><loc>${base}/benchmarks</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`,
    `<url><loc>${base}/try</loc><priority>0.7</priority></url>`,
    ...taskSlugs.map((slug) =>
      `<url><loc>${base}/agents/${encodeURIComponent(slug)}</loc><changefreq>daily</changefreq><priority>0.7</priority></url>`),
    ...agents.results.map((a) => {
      const lastmod = a.last_event_at ? `<lastmod>${a.last_event_at.split("T")[0]}</lastmod>` : "";
      return `<url><loc>${base}/u/${encodeURIComponent(a.github_login)}/${encodeURIComponent(a.slug)}</loc>${lastmod}<priority>0.6</priority></url>`;
    }),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;

  return new Response(xml, {
    headers: { "Content-Type": "application/xml", "Cache-Control": "public, max-age=3600" },
  });
});

app.get("/robots.txt", (c) => {
  const body = `User-agent: *
Allow: /
Sitemap: ${baseUrl(c.env)}/sitemap.xml

User-agent: GPTBot
Disallow: /api/
`;
  return new Response(body, {
    headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=86400" },
  });
});

// ── Static .html routes (Hono → assets bridge) ──────────────────────
async function serveHtml(c: any, name: string) {
  const url = new URL(c.req.raw.url);
  url.pathname = `/${name}`;
  return c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
}
app.get("/dashboard", (c) => serveHtml(c, "dashboard"));
app.get("/try", (c) => serveHtml(c, "try"));

// ── Static assets fallback ──────────────────────────────────────────
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

/**
 * Hourly cron — re-cluster failure patterns for agents that have been
 * active in the last 24h. Skips agents under the cluster floor; the
 * workflow itself handles that gate.
 */
async function scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  const active = await env.DB
    .prepare(
      `SELECT id FROM agents
       WHERE last_event_at >= datetime('now', '-24 hours')
       ORDER BY last_event_at DESC LIMIT 200`,
    )
    .all<{ id: string }>();

  for (const row of active.results) {
    ctx.waitUntil(
      env.CLUSTER.create({
        id: `cluster_${row.id}_${Math.floor(Date.now() / 3_600_000)}`,
        params: { agent_id: row.id },
      }).catch(() => {
        // Workflow already exists for this hour bucket — idempotent skip.
      }),
    );
  }
}

export default { fetch: app.fetch, scheduled };
