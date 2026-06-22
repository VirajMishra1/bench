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
import type { Env, UserRow, AgentRow, TaskRow } from "./types";
import { mintApiToken } from "./auth";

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

function maskToken(suffix: string | null | undefined): string {
  if (!suffix || suffix.length < 2) return "bk_•••••••••••••••";
  return `bk_•••••••••••${suffix}`;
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

  const { token, hash } = await mintApiToken();
  const suffix = token.slice(-4); // last 4 chars of "bk_<32hex>"

  await c.env.DB
    .prepare("UPDATE users SET api_token = ?, api_token_suffix = ? WHERE id = ?")
    .bind(hash, suffix, user.id)
    .run();

  // Invalidate token KV cache — old hash is now stale
  // (getUserByToken caches by hash; old hash won't match new rows, so just let TTL expire)

  return c.json({ token });
}

// ── GET /api/me/settings ─────────────────────────────────────────────────────
// Returns user-level notification settings.

export async function getSettingsHandler(c: Context<Ctx>) {
  const user = getUser(c);
  const row = await c.env.DB
    .prepare("SELECT notify_webhook_url FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ notify_webhook_url: string | null }>();
  return c.json({ notify_webhook_url: row?.notify_webhook_url ?? null });
}

// ── PATCH /api/me/settings ────────────────────────────────────────────────────
// Save notification webhook URL (Slack / Discord / any HTTP webhook).
// Pass null to clear.

export async function saveSettingsHandler(c: Context<Ctx>) {
  const user = getUser(c);
  let body: { notify_webhook_url?: string | null };
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid JSON" }, 400); }

  const url = body.notify_webhook_url ?? null;
  if (url !== null) {
    if (typeof url !== "string" || url.length > 500) return c.json({ error: "invalid webhook url" }, 400);
    try { new URL(url); } catch { return c.json({ error: "webhook url must be a valid URL" }, 400); }
    if (!url.startsWith("https://")) return c.json({ error: "webhook url must be https" }, 400);
  }

  await c.env.DB
    .prepare("UPDATE users SET notify_webhook_url = ? WHERE id = ?")
    .bind(url, user.id)
    .run();

  return c.json({ notify_webhook_url: url });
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
