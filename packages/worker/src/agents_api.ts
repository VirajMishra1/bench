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
import { mintApiToken, getUserFromCookies } from "./auth";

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
      try { new URL(url); } catch { return c.json({ error: "webhook url must be a valid URL" }, 400); }
      if (!url.startsWith("https://")) return c.json({ error: "webhook url must be https" }, 400);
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
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      return c.json({ error: "webhook returned non-2xx", status: resp.status, body }, 502);
    }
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

// ── GET /api/agents/:slug/stats ───────────────────────────────────────────────
// Mixed auth: owner sees raw input/output through the DO stats, everyone
// else gets the hide_inputs/hide_outputs-filtered view. Extracted out of
// index.ts (rather than left inline) so the owner-vs-anonymous boundary can
// be driven directly in tests without a Workers runtime.

export async function getAgentStatsHandler(c: Context<{ Bindings: Env }>) {
  const slug = c.req.param("slug") ?? "";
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

  const isOwner = cookieUser?.id === agent.user_id;
  const doId = c.env.AGENT.idFromName(`${agent.user_id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId) as unknown as AgentStub;
  const stats = await stub.stats({
    hideInputs: !isOwner && !!agent.hide_inputs,
    hideOutputs: !isOwner && !!agent.hide_outputs,
  });
  return c.json({ agent, stats });
}
