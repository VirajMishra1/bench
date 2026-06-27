import type { Context } from "hono";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Env, IngestBody, IngestEvent, DOIngestMessage, AgentStub } from "./types";
import { getUserByToken, getOrCreateAgent } from "./auth";
import { nowIso, baseUrl } from "./lib";
import { recordMetrics } from "./sse_route";

/**
 * POST /ingest — receives batched events from the SDK.
 *
 * 1. Validate API token
 * 2. Resolve agent (auto-create if first call for this slug)
 * 3. Write events + tasks to D1 (durable record)
 * 4. Forward to AgentDO via RPC (ring buffer + WS fan-out)
 * 5. Bump agent.last_event_at
 *
 * Returns 204 No Content — SDK is fire-and-forget.
 */
export async function ingestHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const token = c.req.header("X-Bench-Key") ?? "";
  const user = await getUserByToken(c.env, token);
  if (!user) return c.json({ error: "invalid api key" }, 401);

  // ── Rate limit: 120 ingest requests / minute per API key ─────────
  // KV key: ratelimit:<token_hash_prefix> — TTL 60s sliding window via atomic increment
  const rlKey = `ratelimit:${token.slice(0, 20)}`;
  const current = parseInt((await c.env.CACHE.get(rlKey).catch(() => null)) ?? "0", 10);
  if (current >= 120) {
    return new Response(JSON.stringify({ error: "rate limit exceeded — 120 req/min" }), {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": "60",
        "X-RateLimit-Limit": "120",
        "X-RateLimit-Remaining": "0",
      },
    });
  }
  c.executionCtx.waitUntil(
    c.env.CACHE.put(rlKey, String(current + 1), { expirationTtl: 60 }).catch(() => {}),
  );

  // ── Body size guard ──────────────────────────────────────────────
  const cl = c.req.header("content-length");
  if (cl && parseInt(cl, 10) > 1_000_000) {
    return c.json({ error: "payload too large — 1 MB max" }, 413);
  }

  const body = await c.req.json<IngestBody>().catch(() => null);
  if (!body?.agent_slug || !Array.isArray(body.events) || !body.events.length) {
    return c.json({ error: "agent_slug and non-empty events required" }, 400);
  }
  if (body.events.length > 500) {
    return c.json({ error: "max 500 events per batch" }, 413);
  }

  // ── Validate agent_slug + event shape ──────────────────────────
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(body.agent_slug)) {
    return c.json({ error: "agent_slug must match /^[a-zA-Z0-9_-]{1,60}$/" }, 400);
  }
  for (const e of body.events) {
    if (typeof e.id !== "string" || !e.id || e.id.length > 64) {
      return c.json({ error: "each event must have a string id (max 64 chars)" }, 400);
    }
    if (typeof e.kind !== "string" || !e.kind) {
      return c.json({ error: "each event must have a string kind" }, 400);
    }
  }

  const recipe = {
    model: typeof body.model === "string" ? body.model : undefined,
    framework: typeof body.framework === "string" ? body.framework : undefined,
    architecture: typeof body.architecture === "string" ? body.architecture : undefined,
    tools: Array.isArray(body.tools) ? body.tools.filter((t: unknown) => typeof t === "string") : undefined,
  };
  const agent = await getOrCreateAgent(c.env, user.id, body.agent_slug, body.display_name, recipe);

  // ── 1. Write events + tasks to D1 ────────────────────────────────
  await persistEvents(c.env, agent.id, body.events);

  // ── 2. Forward to AgentDO for ring buffer + WS broadcast ─────────
  const doId = c.env.AGENT.idFromName(`${user.id}:${agent.slug}`);
  const stub = c.env.AGENT.get(doId) as unknown as AgentStub;
  const msg: DOIngestMessage = { type: "ingest", events: body.events };
  await stub.rpc(msg);

  // ── 3. Bump agent activity counters + timestamp ─────────────────
  const ends = body.events.filter((e) => e.kind === "task.end");
  const successDelta = ends.filter((e) => e.status === "success").length;
  const totalDelta = ends.length;
  const costDelta = ends.reduce((a, e) => a + (e.cost_usd ?? 0), 0);

  await c.env.DB
    .prepare(
      `UPDATE agents
         SET last_event_at = ?,
             total_runs    = total_runs + ?,
             success_runs  = success_runs + ?,
             total_cost_usd = total_cost_usd + ?
       WHERE id = ?`,
    )
    .bind(nowIso(), totalDelta, successDelta, costDelta, agent.id)
    .run();

  // ── 4. Report to MetricsDO (global live ticker) ──────────────────
  c.executionCtx.waitUntil(recordMetrics(c.env, { tasks: totalDelta, agentId: agent.id }));

  // ── 5. Fire failure webhook if user has one configured ──────────
  const failedTasks = body.events.filter((e) => e.kind === "task.end" && e.status === "failed");
  if (failedTasks.length) {
    c.executionCtx.waitUntil(fireWebhookIfConfigured(c.env, user.id, agent.slug, failedTasks));
  }

  // ── 5b. Milestone crossing — fire one-shot webhook + cache ───────
  if (totalDelta > 0) {
    const prevTotal = agent.total_runs;
    const newTotal = prevTotal + totalDelta;
    c.executionCtx.waitUntil(fireMilestoneIfCrossed(c.env, user.id, agent.slug, prevTotal, newTotal));
  }

  // ── 6. Schedule LLM-as-judge eval for each completed task ────────
  const completedTasks = body.events
    .filter((e) => e.kind === "task.end" && e.task_id)
    .map((e) => e.task_id!);

  for (const taskId of completedTasks) {
    try {
      await c.env.EVAL.create({
        id: `eval_${taskId}`,
        params: { task_id: taskId, agent_id: agent.id },
      });
    } catch {
      // Workflow already exists for this task — fine, idempotent
    }
  }

  return new Response(null, { status: 204 });
}

async function fireWebhookIfConfigured(
  env: Env,
  userId: string,
  agentSlug: string,
  failures: IngestEvent[],
): Promise<void> {
  try {
    const row = await env.DB
      .prepare("SELECT notify_webhook_url FROM users WHERE id = ?")
      .bind(userId)
      .first<{ notify_webhook_url: string | null }>();
    const url = row?.notify_webhook_url;
    if (!url) return;

    const count = failures.length;
    const names = failures.map((e) => e.name ?? "task").slice(0, 3).join(", ");
    const text = `${count} task${count > 1 ? "s" : ""} failed on *${agentSlug}*: ${names}`;

    // Slack-compatible payload (also accepted by Discord with "content" fallback)
    const payload = {
      text,
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text },
        },
      ],
    };

    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Never let webhook errors affect ingest
  }
}

const MILESTONES = [100, 500, 1000, 5000, 10000, 50000, 100000, 1000000];

async function fireMilestoneIfCrossed(
  env: Env,
  userId: string,
  agentSlug: string,
  prevTotal: number,
  newTotal: number,
): Promise<void> {
  const crossed = MILESTONES.find((m) => prevTotal < m && newTotal >= m);
  if (!crossed) return;
  try {
    const row = await env.DB
      .prepare("SELECT github_login, notify_webhook_url FROM users WHERE id = ?")
      .bind(userId)
      .first<{ github_login: string; notify_webhook_url: string | null }>();
    if (!row) return;

    // Cache the milestone so the share card route can render the "just hit" badge
    await env.CACHE.put(
      `milestone:${row.github_login}:${agentSlug}:${crossed}`,
      String(Date.now()),
      { expirationTtl: 60 * 60 * 24 * 30 },
    ).catch(() => {});

    const url = row.notify_webhook_url;
    if (!url) return;

    const label = crossed >= 1000 ? `${crossed / 1000}k` : String(crossed);
    const text = `*${agentSlug}* just hit *${label} runs* on Bench!`;
    const cardUrl = `${baseUrl(env)}/milestone/${row.github_login}/${agentSlug}/${crossed}`;
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `${text} ${cardUrl}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text } },
          { type: "section", text: { type: "mrkdwn", text: `<${cardUrl}|Share card>` } },
        ],
      }),
    });
  } catch {
    // Never let milestone webhook errors affect ingest
  }
}

/**
 * Map SDK events → D1 tasks + events.
 *
 * - task.start  → INSERT tasks (status='running')
 * - task.end    → UPDATE tasks (status, output, duration, cost)
 * - all events  → INSERT events
 */
async function persistEvents(
  env: Env,
  agentId: string,
  events: IngestEvent[],
): Promise<void> {
  const taskInserts: D1PreparedStatement[] = [];
  const taskUpdates: D1PreparedStatement[] = [];
  const eventInserts: D1PreparedStatement[] = [];

  for (const e of events) {
    if (e.kind === "task.start" && e.task_id) {
      taskInserts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO tasks
             (id, agent_id, parent_task_id, name, input, status, started_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?)`,
        ).bind(
          e.task_id,
          agentId,
          e.parent_task_id ?? null,
          e.name ?? "task",
          e.input != null ? JSON.stringify(e.input) : null,
          e.ts,
        ),
      );
    }

    if (e.kind === "task.end" && e.task_id) {
      taskUpdates.push(
        env.DB.prepare(
          `UPDATE tasks
             SET status = ?,
                 output = ?,
                 ended_at = ?,
                 duration_ms = ?,
                 cost_usd = COALESCE(cost_usd, 0) + ?
           WHERE id = ?`,
        ).bind(
          e.status ?? "success",
          e.output != null ? JSON.stringify(e.output) : null,
          e.ts,
          e.duration_ms ?? null,
          e.cost_usd ?? 0,
          e.task_id,
        ),
      );
    }

    eventInserts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO events (id, agent_id, task_id, kind, ts, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        e.id,
        agentId,
        e.task_id ?? null,
        e.kind,
        e.ts,
        e.data != null ? JSON.stringify(e.data) : null,
      ),
    );
  }

  // Run inserts first (so updates can find their tasks), then updates, then events
  const all = [...taskInserts, ...taskUpdates, ...eventInserts];
  if (all.length) await env.DB.batch(all);
}
