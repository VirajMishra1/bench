import type { Context } from "hono";
import type { Env, UserRow } from "./types";
import { getUserFromCookies } from "./auth";
import { nowIso } from "./lib";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };

export async function followHandler(c: Context<Ctx>): Promise<Response> {
  const user = c.get("user");
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";

  const target = await c.env.DB
    .prepare(
      `SELECT a.id FROM agents a JOIN users u ON u.id = a.user_id
       WHERE u.github_login = ? AND a.slug = ? AND a.is_public = 1`,
    )
    .bind(login, slug)
    .first<{ id: string }>();
  if (!target) return c.json({ error: "agent not found" }, 404);
  if (target.id === user.id) return c.json({ error: "cannot follow own agent" }, 400);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO follows (follower_id, agent_id, created_at) VALUES (?, ?, ?)`,
    ).bind(user.id, target.id, nowIso()),
    c.env.DB.prepare(
      `UPDATE agents SET follower_count = follower_count + 1 WHERE id = ? AND NOT EXISTS (
         SELECT 1 FROM follows WHERE follower_id = ? AND agent_id = ?)`,
    ).bind(target.id, user.id, target.id),
  ]);

  const count = await c.env.DB
    .prepare("SELECT follower_count FROM agents WHERE id = ?")
    .bind(target.id)
    .first<{ follower_count: number }>();

  return c.json({ following: true, follower_count: count?.follower_count ?? 0 });
}

export async function unfollowHandler(c: Context<Ctx>): Promise<Response> {
  const user = c.get("user");
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";

  const target = await c.env.DB
    .prepare(
      `SELECT a.id FROM agents a JOIN users u ON u.id = a.user_id
       WHERE u.github_login = ? AND a.slug = ? AND a.is_public = 1`,
    )
    .bind(login, slug)
    .first<{ id: string }>();
  if (!target) return c.json({ error: "agent not found" }, 404);

  const existed = await c.env.DB
    .prepare("DELETE FROM follows WHERE follower_id = ? AND agent_id = ?")
    .bind(user.id, target.id)
    .run();

  if (existed.meta.changes > 0) {
    await c.env.DB
      .prepare("UPDATE agents SET follower_count = MAX(0, follower_count - 1) WHERE id = ?")
      .bind(target.id)
      .run();
  }

  const count = await c.env.DB
    .prepare("SELECT follower_count FROM agents WHERE id = ?")
    .bind(target.id)
    .first<{ follower_count: number }>();

  return c.json({ following: false, follower_count: count?.follower_count ?? 0 });
}

export async function followStatusHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const cookieHeader = c.req.header("cookie") ?? null;
  const user = await getUserFromCookies(c.env, cookieHeader);
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";

  const target = await c.env.DB
    .prepare(
      `SELECT a.id, a.follower_count FROM agents a JOIN users u ON u.id = a.user_id
       WHERE u.github_login = ? AND a.slug = ? AND a.is_public = 1`,
    )
    .bind(login, slug)
    .first<{ id: string; follower_count: number }>();
  if (!target) return c.json({ error: "agent not found" }, 404);

  let following = false;
  if (user) {
    const row = await c.env.DB
      .prepare("SELECT 1 FROM follows WHERE follower_id = ? AND agent_id = ?")
      .bind(user.id, target.id)
      .first();
    following = !!row;
  }

  return c.json({ following, follower_count: target.follower_count });
}

export async function feedHandler(c: Context<Ctx>): Promise<Response> {
  const user = c.get("user");

  const rows = await c.env.DB
    .prepare(
      `SELECT t.id, t.name, t.status, t.eval_score, t.started_at, t.duration_ms, t.cost_usd,
              a.slug, a.display_name, u.github_login, u.avatar_url
       FROM follows f
       JOIN agents a ON a.id = f.agent_id
       JOIN users u ON u.id = a.user_id
       JOIN tasks t ON t.agent_id = a.id
       WHERE f.follower_id = ?
         AND t.started_at >= datetime('now', '-24 hours')
         AND t.status IN ('success', 'failed')
       ORDER BY t.started_at DESC
       LIMIT 50`,
    )
    .bind(user.id)
    .all<any>();

  return c.json(rows.results);
}
