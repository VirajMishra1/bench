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
import { oauthStart, oauthCallback } from "./oauth";
import { profilePage } from "./profile";
import { badgeHandler } from "./badge";
import { embedHandler } from "./embed";
import { leaderboardPage } from "./leaderboard";
import { uid, nowIso } from "./lib";

export { AgentDO } from "./do/agent";
export { EvalWorkflow } from "./workflows/eval";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };
const app = new Hono<Ctx>();

app.use("/api/*", cors());
app.use("/ingest", cors());

// ── Health ───────────────────────────────────────────────────────────
app.get("/api/health", (c) =>
  c.json({ ok: true, service: "bench", ts: nowIso() }),
);

// ── Ingest (SDK posts events here) ───────────────────────────────────
app.post("/ingest", ingestHandler);

// ── GitHub OAuth ────────────────────────────────────────────────────
app.get("/auth/github", oauthStart);
app.get("/auth/github/callback", oauthCallback);

// ── TEMP dev signup — used until OAuth credentials are set ───────────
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
      `SELECT * FROM agents WHERE user_id = ?
       ORDER BY (last_event_at IS NULL), last_event_at DESC, created_at DESC`,
    )
    .bind(u.id)
    .all<AgentRow>();
  return c.json(rows.results);
});

// ── Agent stats (mixed auth — owner sees private; everyone sees public) ──
app.get("/api/agents/:slug/stats", async (c) => {
  const slug = c.req.param("slug");
  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);

  const agent = await c.env.DB
    .prepare(
      cookieUser
        ? `SELECT * FROM agents WHERE slug = ? AND (is_public = 1 OR user_id = ?)`
        : `SELECT * FROM agents WHERE slug = ? AND is_public = 1`,
    )
    .bind(...(cookieUser ? [slug, cookieUser.id] : [slug]))
    .first<AgentRow>();

  if (!agent) return c.json({ error: "agent not found" }, 404);

  const doId = c.env.AGENT.idFromName(`${agent.user_id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId);
  const stats = await stub.stats();
  return c.json({ agent, stats });
});

// ── Recent activity globally (drives landing-page ticker) ───────────
app.get("/api/recent", async (c) => {
  const rows = await c.env.DB
    .prepare(
      `SELECT a.id, a.slug, a.display_name, u.github_login, u.avatar_url,
              a.total_runs, a.success_runs, a.last_event_at
       FROM agents a JOIN users u ON u.id = a.user_id
       WHERE a.is_public = 1 AND a.last_event_at IS NOT NULL
       ORDER BY a.last_event_at DESC LIMIT 12`,
    )
    .all<any>();
  return c.json(rows.results);
});

// ── Public profile (server-rendered HTML) ───────────────────────────
// Canonical: /u/:login/:slug   Vanity: /@:login/:slug → redirect to /u/...
app.get("/u/:login/:slug", profilePage);
app.get("/@:login/:slug", (c) => c.redirect(`/u/${c.req.param("login")}/${c.req.param("slug")}`, 301));

// ── README badge ────────────────────────────────────────────────────
// Canonical: /badge/:login/:slug(.svg)   Vanity: /badge/@:login/:slug → redirect
app.get("/badge/:login/:slug", badgeHandler);
app.get("/badge/@:login/:slug", (c) => c.redirect(`/badge/${c.req.param("login")}/${c.req.param("slug")}`, 301));

// ── Embeddable iframe widget ────────────────────────────────────────
app.get("/embed/:login/:slug", embedHandler);
app.get("/embed/@:login/:slug", (c) => c.redirect(`/embed/${c.req.param("login")}/${c.req.param("slug")}`, 301));

// ── Leaderboard ─────────────────────────────────────────────────────
app.get("/leaderboard", leaderboardPage);

// ── Static .html routes (Hono → assets bridge) ──────────────────────
async function serveHtml(c: any, name: string) {
  const url = new URL(c.req.raw.url);
  url.pathname = `/${name}.html`;
  return c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
}
app.get("/dashboard", (c) => serveHtml(c, "dashboard"));
app.get("/try", (c) => serveHtml(c, "try"));

// ── Static assets fallback ──────────────────────────────────────────
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default { fetch: app.fetch };
