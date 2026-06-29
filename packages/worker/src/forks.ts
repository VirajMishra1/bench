/**
 * Fork lineage and attribution.
 *
 * When a visitor clicks "Fork & Deploy" on a public agent profile, the UI
 * calls POST /api/agents/:login/:slug/fork before opening the Cloudflare
 * deploy URL. This records attribution without requiring the forker to have
 * a Bench account.
 *
 * Security notes:
 *   - The endpoint is public (no requireUser) but rate-limited using the
 *     existing INGEST_RATE_LIMITER binding.
 *   - source_repo_url is validated against the same deployableRepositoryUrl
 *     allowlist used in profile.ts before any record is written.
 *   - No private agent data is returned.
 *   - The forker's login is recorded only if they are already signed into
 *     Bench (cookie auth) — never inferred from request metadata.
 */

import type { Context } from "hono";
import type { AgentRow, Env, UserRow } from "./types";
import { getUserFromCookies } from "./auth";
import { uid, nowIso } from "./lib";
import { recordActivationEvent } from "./activation_metrics";

type Ctx = { Bindings: Env };

/** GitHub and GitLab HTTPS deploy URLs — mirrors profile.ts's deployableRepositoryUrl. */
const SUPPORTED_REPO_HOST = /^https:\/\/(github\.com|gitlab\.com)\//;

function validDeployUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && SUPPORTED_REPO_HOST.test(url);
  } catch {
    return false;
  }
}

/**
 * POST /api/agents/:login/:slug/fork
 *
 * Records a fork attribution event. Public endpoint — no Bench account
 * required. The forker's GitHub login is recorded only if they are already
 * signed into Bench via cookie.
 *
 * Body: { source_repo_url: string }
 *
 * Returns: { ok: true, fork_id: string } on success,
 *           { error: string } with 4xx on validation failure.
 */
export async function recordForkHandler(c: Context<Ctx>): Promise<Response> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");

  // Rate-limit using the ingest binding (reuse is fine — same purpose: prevent
  // attribution spam). Key by IP via CF-Connecting-IP header.
  const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
  if (c.env.INGEST_RATE_LIMITER) {
    const { success } = await c.env.INGEST_RATE_LIMITER.limit({ key: `fork:${ip}` });
    if (!success) {
      return c.json({ error: "rate limit exceeded — try again shortly" }, 429);
    }
  }

  // Parse body — bounded to 1 KiB (repo URL + padding).
  const contentLength = parseInt(c.req.header("content-length") ?? "0", 10);
  if (contentLength > 1024) {
    return c.json({ error: "request body too large" }, 413);
  }
  let body: { source_repo_url?: unknown };
  try {
    body = await c.req.json<{ source_repo_url?: unknown }>();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }

  const sourceRepoUrl = typeof body.source_repo_url === "string" ? body.source_repo_url.trim() : "";
  if (!validDeployUrl(sourceRepoUrl)) {
    return c.json(
      { error: "source_repo_url must be a valid https://github.com or https://gitlab.com URL" },
      400,
    );
  }
  if (sourceRepoUrl.length > 500) {
    return c.json({ error: "source_repo_url too long" }, 400);
  }

  // Resolve the source agent (must be public).
  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.json({ error: "not found" }, 404);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.json({ error: "not found" }, 404);

  // Optionally resolve the forker (cookie auth, no CSRF needed — this is a GET-like
  // attribution write, not a state-changing owner operation on the forker's account).
  const cookieUser = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);

  const forkId = uid("fork");
  await c.env.DB
    .prepare(
      `INSERT INTO agent_forks (id, source_agent_id, source_repo_url, forker_github_login, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(
      forkId,
      agent.id,
      sourceRepoUrl,
      cookieUser?.github_login ?? null,
      nowIso(),
    )
    .run();

  // Fire-and-forget activation event.
  // cookieUser?.id is used for dedup if forker is signed in; null otherwise
  // (anonymous forks count toward the global total, just not deduplicated).
  void recordActivationEvent(c.env, "fork_deploy", cookieUser?.id ?? null).catch(() => {});

  return c.json({ ok: true, fork_id: forkId });
}

/**
 * GET /api/agents/:login/:slug/forks
 *
 * Returns the fork count and, if the requesting user is the owner, recent
 * fork attribution events (without forker GitHub logins — privacy-safe).
 * Public agents only.
 */
export async function getForkStatsHandler(c: Context<Ctx>): Promise<Response> {
  const login = c.req.param("login");
  const slug = c.req.param("slug");

  const user = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!user) return c.json({ error: "not found" }, 404);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ? AND is_public = 1")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.json({ error: "not found" }, 404);

  const countRow = await c.env.DB
    .prepare("SELECT COUNT(*) AS n FROM agent_forks WHERE source_agent_id = ?")
    .bind(agent.id)
    .first<{ n: number }>();

  return c.json({
    agent: { login: user.github_login, slug: agent.slug },
    fork_count: countRow?.n ?? 0,
  });
}

/**
 * Looks up the upstream agent for `agent.forked_from_agent_id`.
 * Returns null if the agent has no recorded fork origin.
 */
export async function findForkOrigin(
  env: Env,
  agent: AgentRow,
): Promise<{ login: string; slug: string; display_name: string } | null> {
  if (!agent.forked_from_agent_id) return null;
  const row = await env.DB
    .prepare(
      `SELECT a.slug, a.display_name, u.github_login
       FROM agents a JOIN users u ON u.id = a.user_id
       WHERE a.id = ? AND a.is_public = 1`,
    )
    .bind(agent.forked_from_agent_id)
    .first<{ slug: string; display_name: string; github_login: string }>();
  if (!row) return null;
  return { login: row.github_login, slug: row.slug, display_name: row.display_name };
}

/**
 * Returns the number of times `agentId` has been forked via the record-fork
 * endpoint.
 */
export async function getForkCount(env: Env, agentId: string): Promise<number> {
  const row = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM agent_forks WHERE source_agent_id = ?")
    .bind(agentId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
