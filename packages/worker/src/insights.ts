import type { Context } from "hono";
import type { Env, UserRow, AgentRow } from "./types";
import { getUserFromCookies } from "./auth";

export interface ClusterRow {
  id: string;
  agent_id: string;
  description: string;
  failure_count: number;
  example_task_ids: string;
  detected_at: string;
}

/**
 * GET /api/agents/:login/:slug/insights
 *
 * Returns the failure-cluster insights for a public agent (or any
 * owner-authed agent). Read-only.
 */
export async function getInsights(c: Context<{ Bindings: Env }>): Promise<Response> {
  const { user, agent } = await resolveAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const rows = await c.env.DB
    .prepare(
      `SELECT id, agent_id, description, failure_count, example_task_ids, detected_at
       FROM failure_clusters WHERE agent_id = ?
       ORDER BY failure_count DESC, detected_at DESC`,
    )
    .bind(agent.id)
    .all<ClusterRow>();

  const failureRow = await c.env.DB
    .prepare("SELECT COUNT(*) AS c FROM tasks WHERE agent_id = ? AND status = 'failed'")
    .bind(agent.id)
    .first<{ c: number }>();

  const derivedDataHidden = !!agent.hide_inputs || !!agent.hide_outputs;
  return c.json({
    agent_id: agent.id,
    owner_login: user?.github_login,
    total_failures: failureRow?.c ?? 0,
    clusters: derivedDataHidden
      ? []
      : rows.results.map((r) => ({
        ...r,
        example_task_ids: safeJsonArr(r.example_task_ids),
      })),
    derived_data_hidden: derivedDataHidden,
  });
}

/**
 * POST /api/agents/:login/:slug/insights/recompute
 *
 * Owner-only. Triggers a new ClusterWorkflow run.
 */
export async function recomputeInsights(c: Context<{ Bindings: Env }>): Promise<Response> {
  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  if (!cookieUser) return c.json({ error: "sign in required" }, 401);

  const { user, agent } = await resolveAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  if (!user || user.id !== cookieUser.id) {
    return c.json({ error: "only the owner can recompute" }, 403);
  }

  try {
    await c.env.CLUSTER.create({
      id: `cluster_${agent.id}_${Date.now()}`,
      params: { agent_id: agent.id },
    });
  } catch (e) {
    return c.json({ error: "failed to schedule", detail: String(e) }, 500);
  }

  return c.json({ scheduled: true, agent_id: agent.id });
}

async function resolveAgent(c: Context<{ Bindings: Env }>): Promise<{ user: UserRow | null; agent: AgentRow | null }> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");
  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return { user: null, agent: null };

  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  const agent = await c.env.DB
    .prepare(
      cookieUser
        ? `SELECT * FROM agents WHERE user_id = ? AND slug = ? AND (is_public = 1 OR user_id = ?)`
        : `SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1`,
    )
    .bind(...(cookieUser ? [user.id, slug, cookieUser.id] : [user.id, slug]))
    .first<AgentRow>();

  return { user, agent };
}

function safeJsonArr(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
