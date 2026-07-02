/**
 * agents_api.ts — dashboard API handlers
 *
 * Wire these in index.ts:
 *   import { patchAgentHandler, deleteAgentHandler, getKeyHandler,
 *            rotateKeyHandler, getAgentTasksHandler, getTaskDetailHandler }
 *     from "./agents_api";
 *
 *   app.patch("/api/agents/:slug",              requireUser, patchAgentHandler);
 *   app.delete("/api/agents/:slug",             requireUser, deleteAgentHandler);
 *   app.get("/api/me/key",                      requireUser, getKeyHandler);
 *   app.post("/api/me/key/rotate",              requireUser, rotateKeyHandler);
 *   app.get("/api/agents/:slug/tasks",          requireUser, getAgentTasksHandler);
 *   app.get("/api/agents/:slug/task/:taskId",   requireUser, getTaskDetailHandler);
 */

import type { Context } from "hono";
import type { Env, UserRow, AgentRow, TaskRow, AgentStub } from "./types";
import { mintApiToken, mintAgentIngestKey, getUserFromCookies, getUserByToken } from "./auth";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };

// ── helpers ──────────────────────────────────────────────────────────────────

function getUser(c: Context<Ctx>): UserRow {
  return c.get("user");
}

async function resolveOwnedAgent(
  c: Context<Ctx>,
  userId: string,
  slug: string,
): Promise<AgentRow | null> {
  return c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(userId, slug)
    .first<AgentRow>();
}

function maskToken(suffix: string | null | undefined, prefix = "bk_"): string {
  if (!suffix || suffix.length < 2) return `${prefix}•••••••••••••••`;
  return `${prefix}•••••••••••${suffix}`;
}

// SSRF guard: block webhook URLs aimed at localhost, private/link-local
// ranges, and the cloud metadata IP. Literal-hostname/IP checks only — we
// have no DNS resolver in the Workers runtime to catch rebinding, but this
// stops the overwhelmingly common case of someone pointing the webhook at
// an internal service or 169.254.169.254.
function isBlockedWebhookHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "0.0.0.0") return true;

  // IPv4 literal
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [parseInt(v4[1], 10), parseInt(v4[2], 10)];
    if (a === 127) return true; // loopback
    if (a === 10) return true; // RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
    if (a === 0) return true;
    return false;
  }

  // IPv6 literal (bracketed host, e.g. "[::1]")
  const v6 = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : null;
  if (v6) {
    if (v6 === "::1" || v6 === "::") return true;
    if (v6.startsWith("fc") || v6.startsWith("fd")) return true; // fc00::/7 unique local
    if (v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb")) return true; // fe80::/10 link-local
    if (v6.startsWith("::ffff:")) return true; // IPv4-mapped literals can hide blocked IPv4 ranges
    return false;
  }

  return false;
}

export function validateWebhookUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "webhook url must be a valid URL";
  }
  if (parsed.protocol !== "https:") return "webhook url must be https";
  if (isBlockedWebhookHost(parsed.hostname)) {
    return "webhook url must not target localhost or a private/link-local address";
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = (host === "hooks.slack.com" && parsed.pathname.startsWith("/services/"))
    || ((host === "discord.com" || host === "discordapp.com")
      && parsed.pathname.startsWith("/api/webhooks/"));
  if (!allowed) return "webhook url must be a Slack or Discord webhook";
  return null;
}

// ── PATCH /api/agents/:slug ───────────────────────────────────────────────────
// Partial update: display_name, description, is_public

export async function patchAgentHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON" }, 400);
  }

  const setClauses: string[] = [];
  const bindings: unknown[] = [];

  if ("display_name" in body) {
    const dn = String(body.display_name ?? "").trim();
    if (!dn || dn.length > 100) return c.json({ error: "display_name must be 1–100 chars" }, 400);
    setClauses.push("display_name = ?");
    bindings.push(dn);
  }

  if ("description" in body) {
    const desc = body.description == null ? null : String(body.description).trim().slice(0, 500) || null;
    setClauses.push("description = ?");
    bindings.push(desc);
  }

  if ("is_public" in body) {
    // JSON boolean → SQLite integer
    const pub = body.is_public ? 1 : 0;
    setClauses.push("is_public = ?");
    bindings.push(pub);
  }

  if ("is_listed" in body) {
    // Discovery (leaderboard/recent/sitemap/user directory) vs. reachability
    // (is_public) are separate permissions — see PLAN.md P0.3.
    setClauses.push("is_listed = ?");
    bindings.push(body.is_listed ? 1 : 0);
  }

  if ("hide_inputs" in body) {
    setClauses.push("hide_inputs = ?");
    bindings.push(body.hide_inputs ? 1 : 0);
  }

  if ("hide_outputs" in body) {
    setClauses.push("hide_outputs = ?");
    bindings.push(body.hide_outputs ? 1 : 0);
  }
  if ("hide_event_data" in body) {
    setClauses.push("hide_event_data = ?");
    bindings.push(body.hide_event_data ? 1 : 0);
  }

  if ("category" in body) {
    const cat = body.category == null ? null : String(body.category).trim().toLowerCase().slice(0, 32) || null;
    setClauses.push("category = ?");
    bindings.push(cat);
  }

  if ("repo_url" in body) {
    const url = body.repo_url == null ? null : String(body.repo_url).trim().slice(0, 200) || null;
    if (url && !/^https:\/\/github\.com\/[^\s]+$/.test(url)) {
      return c.json({ error: "repo_url must be a GitHub URL" }, 400);
    }
    setClauses.push("repo_url = ?");
    bindings.push(url);
  }

  if ("model" in body) {
    const m = body.model == null ? null : String(body.model).trim().slice(0, 60) || null;
    setClauses.push("model = ?");
    bindings.push(m);
  }

  if ("framework" in body) {
    const fw = body.framework == null ? null : String(body.framework).trim().slice(0, 60) || null;
    setClauses.push("framework = ?");
    bindings.push(fw);
  }

  if ("architecture" in body) {
    const arch = body.architecture == null ? null : String(body.architecture).trim().slice(0, 100) || null;
    setClauses.push("architecture = ?");
    bindings.push(arch);
  }

  if ("tools" in body) {
    let toolsJson: string | null = null;
    if (Array.isArray(body.tools)) {
      const cleaned = (body.tools as unknown[])
        .filter((t): t is string => typeof t === "string")
        .slice(0, 20)
        .map((t) => t.trim().slice(0, 60));
      toolsJson = cleaned.length ? JSON.stringify(cleaned) : null;
    }
    setClauses.push("tools = ?");
    bindings.push(toolsJson);
  }

  if (!setClauses.length) return c.json({ error: "nothing to update" }, 400);

  bindings.push(user.id, slug);
  await c.env.DB
    .prepare(`UPDATE agents SET ${setClauses.join(", ")} WHERE user_id = ? AND slug = ?`)
    .bind(...bindings)
    .run();

  const updated = await resolveOwnedAgent(c, user.id, slug);
  return c.json({ agent: updated });
}

// ── DELETE /api/agents/:slug ──────────────────────────────────────────────────

export async function deleteAgentHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  await c.env.DB
    .prepare("DELETE FROM agents WHERE user_id = ? AND slug = ?")
    .bind(user.id, slug)
    .run();

  return new Response(null, { status: 204 });
}

// ── GET /api/me/key ───────────────────────────────────────────────────────────
// Returns masked version of the stored API key.
// api_token_suffix (last 4 chars of raw token) populated after first rotation.

export async function getKeyHandler(c: Context<Ctx>) {
  const user = getUser(c);

  // Re-fetch to pick up api_token_suffix (not on the cached UserRow shape)
  const row = await c.env.DB
    .prepare("SELECT api_token_suffix FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ api_token_suffix: string | null }>();

  const masked = maskToken(row?.api_token_suffix);
  return c.json({ masked });
}

// ── POST /api/me/key/rotate ───────────────────────────────────────────────────
// Mints a new token, stores hash + last-4-suffix, returns raw token ONCE.

export async function rotateKeyHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const oldTokenHash = user.api_token;

  const { token, hash } = await mintApiToken();
  const suffix = token.slice(-4); // last 4 chars of "bk_<32hex>"

  await c.env.DB
    .prepare("UPDATE users SET api_token = ?, api_token_suffix = ? WHERE id = ?")
    .bind(hash, suffix, user.id)
    .run();

  // Proactively evict the old hash's cache entry. A leaked-and-recently-used
  // token would otherwise stay valid for up to TOKEN_CACHE_TTL after
  // "rotation" — rotation should mean immediate revocation, not eventual.
  await c.env.CACHE.delete(`token:${oldTokenHash}`).catch(() => {});

  return c.json({ token });
}

// ── GET /api/agents/:slug/key — per-agent ingest key (masked) ───────────────

export async function getAgentKeyHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  return c.json({
    masked: agent.ingest_key_hash ? maskToken(agent.ingest_key_suffix, "bka_") : null,
    revoked: !!agent.ingest_key_revoked_at,
  });
}

// ── POST /api/agents/:slug/key/rotate ────────────────────────────────────────
// Mints a new agent-scoped ingest key, returns the raw token ONCE.

export async function rotateAgentKeyHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const { token, hash, suffix } = await mintAgentIngestKey();
  await c.env.DB
    .prepare(
      `UPDATE agents SET ingest_key_hash = ?, ingest_key_suffix = ?, ingest_key_revoked_at = NULL
       WHERE id = ?`,
    )
    .bind(hash, suffix, agent.id)
    .run();

  return c.json({ token });
}

// ── POST /api/agents/:slug/key/revoke ────────────────────────────────────────
// Keeps the hash on file (audit trail) but rejects it at ingest from now on.

export async function revokeAgentKeyHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  if (!agent.ingest_key_hash) return c.json({ error: "no ingest key to revoke" }, 400);

  await c.env.DB
    .prepare(`UPDATE agents SET ingest_key_revoked_at = ? WHERE id = ?`)
    .bind(new Date().toISOString(), agent.id)
    .run();

  return c.json({ ok: true });
}

// ── GET /api/me/settings ─────────────────────────────────────────────────────
// Returns user-level notification settings.

export async function getSettingsHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const row = await c.env.DB
    .prepare("SELECT notify_webhook_url, private_by_default, bio, x_handle FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ notify_webhook_url: string | null; private_by_default: number | null; bio: string | null; x_handle: string | null }>();
  return c.json({
    notify_webhook_url: row?.notify_webhook_url ?? null,
    private_by_default: !!row?.private_by_default,
    bio: row?.bio ?? null,
    x_handle: row?.x_handle ?? null,
  });
}

// ── PATCH /api/me/settings ────────────────────────────────────────────────────
// Save notification webhook URL (Slack / Discord / any HTTP webhook).
// Pass null to clear.

export async function saveSettingsHandler(c: Context<Ctx>) {
  const user = getUser(c);
  let body: { notify_webhook_url?: string | null; private_by_default?: boolean; bio?: string | null; x_handle?: string | null };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid JSON" }, 400); }

  const setClauses: string[] = [];
  const bindings: unknown[] = [];

  if ("notify_webhook_url" in body) {
    const url = body.notify_webhook_url ?? null;
    if (url !== null) {
      if (typeof url !== "string" || url.length > 500) return c.json({ error: "invalid webhook url" }, 400);
      const error = validateWebhookUrl(url);
      if (error) return c.json({ error }, 400);
    }
    setClauses.push("notify_webhook_url = ?");
    bindings.push(url);
  }

  if ("private_by_default" in body) {
    setClauses.push("private_by_default = ?");
    bindings.push(body.private_by_default ? 1 : 0);
  }

  if ("bio" in body) {
    const bio = body.bio == null ? null : String(body.bio).trim().slice(0, 280) || null;
    setClauses.push("bio = ?");
    bindings.push(bio);
  }

  if ("x_handle" in body) {
    const handle = body.x_handle == null ? null : String(body.x_handle).trim().replace(/^@/, "").slice(0, 30) || null;
    setClauses.push("x_handle = ?");
    bindings.push(handle);
  }

  if (!setClauses.length) return c.json({ error: "nothing to update" }, 400);

  bindings.push(user.id);
  await c.env.DB
    .prepare(`UPDATE users SET ${setClauses.join(", ")} WHERE id = ?`)
    .bind(...bindings)
    .run();

  return getSettingsHandler(c);
}

// ── POST /api/me/settings/test-webhook ────────────────────────────────────────

export async function testWebhookHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const row = await c.env.DB
    .prepare("SELECT notify_webhook_url FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ notify_webhook_url: string | null }>();

  const url = row?.notify_webhook_url;
  if (!url) return c.json({ error: "no webhook URL configured" }, 400);
  const error = validateWebhookUrl(url);
  if (error) return c.json({ error }, 400);

  const payload = {
    text: "Bench test notification — your webhook is working!",
    username: "Bench",
    icon_emoji: ":dart:",
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*Bench — Test Notification*\nYour webhook is connected and working. You'll receive alerts here when tasks fail or milestones are hit.",
        },
      },
    ],
  };

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      await resp.body?.cancel();
      return c.json({ error: "webhook returned non-2xx", status: resp.status }, 502);
    }
    await resp.body?.cancel();
    return c.json({ ok: true, message: "test notification sent" });
  } catch (err: any) {
    return c.json({ error: "webhook request failed", detail: err?.message ?? "unknown" }, 502);
  }
}

// ── GET /api/agents/:slug/tasks ───────────────────────────────────────────────
// Last 50 tasks for an agent the authenticated user owns.

export async function getAgentTasksHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const rows = await c.env.DB
    .prepare(
      `SELECT * FROM tasks WHERE agent_id = ?
       ORDER BY started_at DESC LIMIT 50`,
    )
    .bind(agent.id)
    .all<TaskRow>();

  return c.json(rows.results);
}

// ── GET /api/agents/:slug/task/:taskId ───────────────────────────────────────
// Single task detail; owner check via agent ownership.

export async function getTaskDetailHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const slug = c.req.param("slug") ?? "";
  const taskId = c.req.param("taskId") ?? "";

  const agent = await resolveOwnedAgent(c, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const task = await c.env.DB
    .prepare("SELECT * FROM tasks WHERE id = ? AND agent_id = ?")
    .bind(taskId, agent.id)
    .first<TaskRow>();

  if (!task) return c.json({ error: "task not found" }, 404);
  return c.json(task);
}

// ── GET /api/agents/:login/:slug/stats ────────────────────────────────────────
// Mixed auth: owner sees raw input/output through the DO stats, everyone
// else gets the hide_inputs/hide_outputs-filtered view. Extracted out of
// index.ts (rather than left inline) so the owner-vs-anonymous boundary can
// be driven directly in tests without a Workers runtime.
//
// Path-scoped by :login (not slug-only) — slugs are only unique per owner,
// so a bare ?slug= lookup across all users would resolve to whichever row
// D1 happened to return first on a collision. Same shape as the /ws route.
// Accepts cookie OR account X-Bench-Key (lets the GitHub Action and other
// server-to-server callers authenticate without a browser session).

export async function getAgentStatsHandler(c: Context<{ Bindings: Env }>) {
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";

  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  let authedUser: UserRow | null = cookieUser;
  if (!authedUser) {
    const token = c.req.header("X-Bench-Key");
    if (token) authedUser = await getUserByToken(c.env, token);
  }

  const owner = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!owner) return c.json({ error: "agent not found" }, 404);

  const agent = await c.env.DB
    .prepare(
      `SELECT * FROM agents WHERE user_id = ? AND slug = ?
       AND (is_public = 1 OR user_id = ?)`,
    )
    .bind(owner.id, slug, authedUser?.id ?? "")
    .first<AgentRow>();
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const isOwner = authedUser?.id === agent.user_id;
  const doId = c.env.AGENT.idFromName(`${agent.user_id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId) as unknown as AgentStub;
  const stats = await stub.stats({
    hideInputs: !isOwner && !!agent.hide_inputs,
    hideOutputs: !isOwner && !!agent.hide_outputs,
    hideEventData: !isOwner && !!agent.hide_event_data,
  });
  return c.json({ agent, stats });
}
