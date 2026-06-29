/**
 * Activation funnel metrics (P4 — PLAN.md line 464).
 *
 * Tracks the key moments in a user's journey from discovery to verified
 * benchmark run. Uses the CACHE KV namespace for best-effort counters
 * (acceptable for analytics — D1 is authoritative for all billing/security
 * state). Counters are deduplicated by userId where appropriate so that
 * a single user triggering the same event twice doesn't inflate the funnel.
 *
 * Funnel steps:
 *   1. signup          — GitHub OAuth callback creates a new user row.
 *   2. first_ingest    — First successful /ingest call for a user.
 *   3. first_task_end  — First task.end event received for a user's agent.
 *   4. badge_install   — First badge SVG request for a user's agent (proxy
 *                        for README/docs installation).
 *   5. first_verified_run — First benchmark submission marked verified.
 *   6. fork_deploy     — Fork & Deploy button clicked (recorded in agent_forks).
 *
 * Deduplication: each per-user event uses a KV key like
 * `activation:dedup:{step}:{userId}` with a very long TTL (90 days).
 * Incrementing the global counter only happens on first occurrence.
 *
 * Admin endpoint:
 *   GET /api/admin/activation-metrics
 *   Requires: X-Admin-Token header matching env.ADMIN_TOKEN.
 *   Returns: JSON with cumulative counts, D1 snapshot totals, and
 *            a 7-day approximation from D1.
 */

import type { Context } from "hono";
import type { Env } from "./types";

// KV key prefixes — all live in the CACHE namespace.
const PREFIX = "activation:counter";
const DEDUP_PREFIX = "activation:dedup";

// Dedup window: 90 days. After this a user who churns and returns will be
// counted again — which is actually useful for understanding re-activation.
const DEDUP_TTL_SEC = 60 * 60 * 24 * 90;

// ── Activation step names ────────────────────────────────────────────────────

export type ActivationStep =
  | "signup"
  | "first_ingest"
  | "first_task_end"
  | "badge_install"
  | "first_verified_run"
  | "fork_deploy";

const ALL_STEPS: ActivationStep[] = [
  "signup",
  "first_ingest",
  "first_task_end",
  "badge_install",
  "first_verified_run",
  "fork_deploy",
];

// ── Counter helpers ─────────────────────────────────────────────────────────

/** Read the current counter value for a step. Returns 0 on miss. */
async function readCounter(env: Env, step: ActivationStep): Promise<number> {
  const raw = await env.CACHE.get(`${PREFIX}:${step}`).catch(() => null);
  return raw ? parseInt(raw, 10) || 0 : 0;
}

/** Increment the counter for a step by 1. Best-effort — ignores KV errors. */
async function incrementCounter(env: Env, step: ActivationStep): Promise<void> {
  const key = `${PREFIX}:${step}`;
  const current = await env.CACHE.get(key).catch(() => null);
  const next = (current ? parseInt(current, 10) || 0 : 0) + 1;
  // No TTL: these counters should never expire.
  await env.CACHE.put(key, String(next)).catch(() => {});
}

/**
 * Record an activation event for a user.
 *
 * If `userId` is provided the event is deduplicated so a single user's
 * repeated actions don't inflate the funnel. Pass `userId = null` for
 * anonymous steps (e.g. fork_deploy from non-authed visitors).
 *
 * Returns true if the global counter was incremented (first occurrence).
 */
export async function recordActivationEvent(
  env: Env,
  step: ActivationStep,
  userId: string | null,
): Promise<boolean> {
  if (userId) {
    const dedupKey = `${DEDUP_PREFIX}:${step}:${userId}`;
    const already = await env.CACHE.get(dedupKey).catch(() => null);
    if (already) return false; // already counted for this user

    // Mark as seen first (optimistic, not transactional — acceptable).
    await env.CACHE.put(dedupKey, "1", { expirationTtl: DEDUP_TTL_SEC }).catch(() => {});
  }

  await incrementCounter(env, step);
  return true;
}

// ── Admin endpoint ───────────────────────────────────────────────────────────

/**
 * GET /api/admin/activation-metrics
 *
 * Returns KV-based funnel counters alongside a real-time D1 snapshot so
 * operators can cross-check them. Gated by X-Admin-Token header or
 * ?token= query param matching the ADMIN_TOKEN env var.
 *
 * Security: ADMIN_TOKEN is never logged and is compared in constant time
 * via timingSafeEqual to prevent timing oracles.
 *
 * If ADMIN_TOKEN is not set the endpoint returns 404 to avoid leaking
 * that it exists at all.
 */
export async function activationMetricsHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const adminToken: string | undefined = (c.env as any).ADMIN_TOKEN;
  if (!adminToken) {
    // Endpoint does not exist if no token is configured.
    return c.json({ error: "not found" }, 404);
  }

  const provided =
    c.req.header("X-Admin-Token") ??
    new URL(c.req.url).searchParams.get("token") ??
    "";

  // Constant-time comparison to prevent timing side-channels.
  if (!timingSafeEqual(provided, adminToken)) {
    return c.json({ error: "forbidden" }, 403);
  }

  // Fetch KV counters + D1 snapshot in parallel.
  const [kvCounts, d1Snapshot] = await Promise.all([
    readAllCounters(c.env),
    readD1Snapshot(c.env),
  ]);

  return c.json({
    generated_at: new Date().toISOString(),
    funnel: kvCounts,
    d1_snapshot: d1Snapshot,
  });
}

async function readAllCounters(
  env: Env,
): Promise<Record<ActivationStep, number>> {
  const entries = await Promise.all(
    ALL_STEPS.map(async (step) => [step, await readCounter(env, step)] as const),
  );
  return Object.fromEntries(entries) as Record<ActivationStep, number>;
}

async function readD1Snapshot(env: Env): Promise<Record<string, number>> {
  const [users, agents, tasks, forks, benchmarkSubs] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM agents").first<{ n: number }>(),
    env.DB
      .prepare("SELECT COUNT(*) AS n FROM tasks WHERE status != 'running'")
      .first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM agent_forks").first<{ n: number }>(),
    env.DB
      .prepare(
        `SELECT COUNT(*) AS n FROM benchmark_submissions
         WHERE status = 'completed' AND verified_at IS NOT NULL`,
      )
      .first<{ n: number }>(),
  ]);

  // 7-day cohort: users who joined in the last week and already have ≥1 run.
  const weekActivation = await env.DB
    .prepare(
      `SELECT COUNT(DISTINCT u.id) AS n
       FROM users u
       JOIN agents a ON a.user_id = u.id
       JOIN tasks t ON t.agent_id = a.id
       WHERE u.created_at >= datetime('now', '-7 days')
         AND t.ended_at IS NOT NULL`,
    )
    .first<{ n: number }>();

  return {
    total_users: users?.n ?? 0,
    total_agents: agents?.n ?? 0,
    total_completed_tasks: tasks?.n ?? 0,
    total_fork_deploy_clicks: forks?.n ?? 0,
    total_verified_benchmark_submissions: benchmarkSubs?.n ?? 0,
    week_users_with_first_run: weekActivation?.n ?? 0,
  };
}

/**
 * Constant-time string comparison (prevents timing oracle on admin token).
 * Falls back gracefully if TextEncoder is unavailable in test environments.
 */
function timingSafeEqual(a: string, b: string): boolean {
  try {
    const enc = new TextEncoder();
    const ab = enc.encode(a);
    const bb = enc.encode(b);
    if (ab.length !== bb.length) return false;
    let diff = 0;
    for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
    return diff === 0;
  } catch {
    // Last resort: plain equality (only reached in unusual test envs).
    return a === b;
  }
}
