import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env, UserRow, AgentRow } from "./types";
import { ingestHandler } from "./ingest";
import {
  getUserFromCookies,
  makeSessionCookie,
  clearSessionCookie,
  mintApiToken,
} from "./auth";
import { uid, nowIso } from "./lib";

export { AgentDO } from "./do/agent";
export { EvalWorkflow } from "./workflows/eval";

const app = new Hono<{ Bindings: Env; Variables: { user: UserRow } }>();

app.use("/api/*", cors());
app.use("/ingest", cors());

// ── Health ───────────────────────────────────────────────────────────
app.get("/api/health", (c) =>
  c.json({ ok: true, service: "bench", ts: nowIso() }),
);

// ── Ingest (SDK posts events here) ───────────────────────────────────
app.post("/ingest", ingestHandler);

// ── TEMP dev signup — replace with GitHub OAuth in Phase D ──────────
// POST /api/dev/signup { handle: "viraj" } → { user, token }
// Gated: only works while no SESSION_SECRET is set in production.
app.post("/api/dev/signup", async (c) => {
  const body = await c.req.json<{ handle?: string }>().catch(() => ({}));
  const handle = (body.handle ?? "").trim();
  if (!handle || !/^[a-zA-Z0-9_-]{2,30}$/.test(handle)) {
    return c.json({ error: "handle must match /^[a-zA-Z0-9_-]{2,30}$/" }, 400);
  }

  const existing = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(handle)
    .first<UserRow>();

  if (existing) {
    return c.json({ error: "handle taken — Phase D OAuth will replace this flow" }, 409);
  }

  const { token, hash } = await mintApiToken();
  const id = uid("user");
  const githubId = `dev_${id}`;

  await c.env.DB
    .prepare(
      `INSERT INTO users (id, github_id, github_login, api_token)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(id, githubId, handle, hash)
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

// ── Auth middleware for /api routes that need a user ────────────────
async function requireUser(c: any, next: any) {
  const user = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  if (!user) return c.json({ error: "not signed in" }, 401);
  c.set("user", user);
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

// ── Agents: list user's agents ──────────────────────────────────────
app.get("/api/agents", requireUser, async (c) => {
  const u = c.get("user");
  const rows = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ? ORDER BY (last_event_at IS NULL), last_event_at DESC, created_at DESC`,
    )
    .bind(u.id)
    .all<AgentRow>();
  return c.json(rows.results);
});

// ── Agent stats (via AgentDO) ───────────────────────────────────────
app.get("/api/agents/:slug/stats", async (c) => {
  const slug = c.req.param("slug");
  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);

  // Public stats: anyone can view if agent is_public
  const agent = await c.env.DB
    .prepare(`SELECT * FROM agents WHERE slug = ? AND ${
      cookieUser ? "(is_public = 1 OR user_id = ?)" : "is_public = 1"
    }`)
    .bind(...(cookieUser ? [slug, cookieUser.id] : [slug]))
    .first<AgentRow>();

  if (!agent) return c.json({ error: "agent not found" }, 404);

  const doId = c.env.AGENT.idFromName(`${agent.user_id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId);
  const stats = await stub.stats();
  return c.json({ agent, stats });
});

// ── Static assets fallback ──────────────────────────────────────────
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default { fetch: app.fetch };
