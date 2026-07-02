import type { Context } from "hono";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type {
  Env,
  IngestBody,
  IngestEvent,
  DOIngestMessage,
  AgentStub,
  UserRow,
  CostLineItem,
} from "./types";
import { getUserByToken, getAgentByIngestKey, getOrCreateAgent, sha256 } from "./auth";
import { baseUrl } from "./lib";
import { recordMetrics } from "./sse_route";
import { selectAppliedTaskEnds, summarizeCompletions } from "./ingest_logic";
import { redactEvent } from "./redact";
import { validateWebhookUrl } from "./agents_api";
import { readBoundedJsonRequest } from "./remote_invocation";
import { recordActivationEvent } from "./activation_metrics";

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

  // Two credential shapes: account-wide `bk_` token (any agent_slug,
  // auto-creates) or a per-agent `bka_` ingest key (locked to the one
  // agent it was minted for — checked once body.agent_slug is parsed below).
  let user: UserRow;
  let scopedAgentSlug: string | null = null;
  if (token.startsWith("bka_")) {
    const resolved = await getAgentByIngestKey(c.env, token);
    if (!resolved) return c.json({ error: "invalid api key" }, 401);
    user = resolved.owner;
    scopedAgentSlug = resolved.agent.slug;
  } else {
    const found = await getUserByToken(c.env, token);
    if (!found) return c.json({ error: "invalid api key" }, 401);
    user = found;
  }

  // ── Rate limit: 120 ingest requests / minute per API key ─────────
  // Cloudflare's RateLimit binding is atomic (unlike a KV get-then-put
  // counter, which races under concurrent requests from the same key).
  const tokenHash = await sha256(token);
  const { success } = await c.env.INGEST_RATE_LIMITER.limit({ key: tokenHash });
  if (!success) {
    return new Response(JSON.stringify({ error: "rate limit exceeded — 120 req/min" }), {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": "60",
        "X-RateLimit-Limit": "120",
      },
    });
  }

  // Bound streamed/chunked bodies as they are read; Content-Length alone can
  // be absent or dishonest.
  const parsedBody = await readBoundedJsonRequest(c.req.raw, 1_000_000);
  if (!parsedBody.ok) {
    return c.json({ error: parsedBody.error }, parsedBody.status);
  }
  const body = parsedBody.value as IngestBody | null;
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
  if (scopedAgentSlug !== null && body.agent_slug !== scopedAgentSlug) {
    return c.json({ error: "this ingest key is scoped to a different agent" }, 403);
  }
  for (const e of body.events) {
    if (typeof e.id !== "string" || !e.id || e.id.length > 64) {
      return c.json({ error: "each event must have a string id (max 64 chars)" }, 400);
    }
    if (typeof e.kind !== "string" || !e.kind) {
      return c.json({ error: "each event must have a string kind" }, 400);
    }
    if (
      e.cost_usd !== undefined
      && (
        typeof e.cost_usd !== "number"
        || !Number.isFinite(e.cost_usd)
        || e.cost_usd < 0
        || e.cost_usd > 1_000_000
      )
    ) {
      return c.json({ error: "cost_usd must be a finite non-negative number" }, 400);
    }
    if (
      e.cost_breakdown !== undefined
      && normalizeCostEvidence(e.cost_usd ?? 0, e.cost_breakdown) === null
    ) {
      return c.json({ error: "cost_breakdown is invalid or does not match cost_usd" }, 400);
    }
  }

  // Scrub secrets/PII from input/output/data before anything is written —
  // every downstream reader (D1, DO ring buffer, replay, profile, stats, WS)
  // only ever sees the redacted version from here on.
  body.events = body.events.map(redactEvent);

  const recipe = {
    model: typeof body.model === "string" ? body.model : undefined,
    framework: typeof body.framework === "string" ? body.framework : undefined,
    architecture: typeof body.architecture === "string" ? body.architecture : undefined,
    tools: Array.isArray(body.tools) ? body.tools.filter((t: unknown) => typeof t === "string") : undefined,
  };
  const agent = await getOrCreateAgent(c.env, user.id, body.agent_slug, body.display_name, recipe);
  // Capture before persistence so we can detect a brand-new agent.
  const isNewAgent = agent.total_runs === 0;
  const agent_id = agent.id;

  // ── Activation: first_ingest (new agent created for this user) ──
  if (isNewAgent) {
    c.executionCtx.waitUntil(
      recordActivationEvent(c.env, "first_ingest", user.id).catch(() => {}),
    );
  }

  // ── 1. Write events + tasks to D1 ────────────────────────────────
  const persisted = await persistEvents(c.env, agent_id, body.events);

  // ── 2. Forward to AgentDO for ring buffer + WS broadcast ─────────
  if (persisted.acceptedEvents.length) {
    const doId = c.env.AGENT.idFromName(`${user.id}:${agent.slug}`);
    const stub = c.env.AGENT.get(doId) as unknown as AgentStub;
    const msg: DOIngestMessage = { type: "ingest", events: persisted.acceptedEvents };
    await stub.rpc(msg);
  }

  // ── 3. Summarize newly applied task completions ─────────────────
  // Durable aggregate counters were recomputed in the same D1 batch as the
  // task updates, so retries cannot inflate them and crashes cannot undercount.
  const completion = summarizeCompletions(persisted.completedEvents);

  // ── 4. Report to MetricsDO (global live ticker) ──────────────────
  if (completion.total > 0) {
    c.executionCtx.waitUntil(
      recordMetrics(c.env, { tasks: completion.total, agentId: agent_id }),
    );
    // Activation: first_task_end (first completed task for this user's agent).
    if (isNewAgent) {
      c.executionCtx.waitUntil(
        recordActivationEvent(c.env, "first_task_end", user.id).catch(() => {}),
      );
    }
  }

  // ── 5. Fire failure webhook if user has one configured ──────────
  if (completion.failures.length) {
    c.executionCtx.waitUntil(
      fireWebhookIfConfigured(c.env, user.id, agent.slug, completion.failures),
    );
  }

  // ── 5b. Milestone crossing — fire one-shot webhook + cache ───────
  if (completion.total > 0) {
    const prevTotal = agent.total_runs;
    const newTotal = prevTotal + completion.total;
    c.executionCtx.waitUntil(fireMilestoneIfCrossed(c.env, user.id, agent.slug, prevTotal, newTotal));
  }

  // ── 6. Schedule LLM-as-judge eval for each completed task ────────
  for (const taskId of completion.taskIds) {
    const evalBudget = await c.env.EVAL_RATE_LIMITER.limit({ key: tokenHash });
    if (!evalBudget.success) break;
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
    if (!url || validateWebhookUrl(url)) return;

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

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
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
    if (!url || validateWebhookUrl(url)) return;

    const label = crossed >= 1000 ? `${crossed / 1000}k` : String(crossed);
    const text = `*${agentSlug}* just hit *${label} runs* on Bench!`;
    const cardUrl = `${baseUrl(env)}/milestone/${row.github_login}/${agentSlug}/${crossed}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `${text} ${cardUrl}`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text } },
          { type: "section", text: { type: "mrkdwn", text: `<${cardUrl}|Share card>` } },
        ],
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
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
export async function persistEvents(
  env: Env,
  agentId: string,
  events: IngestEvent[],
): Promise<{ acceptedEvents: IngestEvent[]; completedEvents: IngestEvent[] }> {
  const taskInserts: D1PreparedStatement[] = [];
  const taskUpdates: D1PreparedStatement[] = [];
  const eventInserts: D1PreparedStatement[] = [];
  const taskEnds: IngestEvent[] = [];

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
      const costEvidence = normalizeCostEvidence(e.cost_usd ?? 0, e.cost_breakdown);
      taskEnds.push(e);
      taskUpdates.push(
        env.DB.prepare(
          `UPDATE tasks
             SET status = ?,
                 output = ?,
                 ended_at = ?,
                 duration_ms = ?,
                 cost_usd = ?,
                 cost_source = ?,
                 cost_breakdown = ?
           WHERE id = ? AND agent_id = ? AND ended_at IS NULL`,
        ).bind(
          e.status ?? "success",
          e.output != null ? JSON.stringify(e.output) : null,
          e.ts,
          e.duration_ms ?? null,
          e.cost_usd ?? 0,
          costEvidence?.source ?? ((e.cost_usd ?? 0) > 0 ? "manual" : null),
          costEvidence?.json ?? null,
          e.task_id,
          agentId,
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

  // Recompute durable aggregates inside the same transaction as task updates.
  // This is intentionally source-of-truth accounting from tasks; MetricsDO is
  // only the approximate live ticker.
  // Nearest-rank percentile via ORDER BY + OFFSET, matching the offset math
  // in lib.ts's percentile() (idx = min(n-1, floor(p/100 * n))) so the D1
  // aggregate agrees with AgentDO's live ring-buffer computation.
  const percentileSubquery = (pct: number) => `COALESCE((
             SELECT duration_ms FROM tasks
             WHERE agent_id = ? AND ended_at IS NOT NULL AND duration_ms IS NOT NULL
             ORDER BY duration_ms
             LIMIT 1 OFFSET MIN(
               MAX((SELECT COUNT(*) FROM tasks WHERE agent_id = ? AND ended_at IS NOT NULL AND duration_ms IS NOT NULL) - 1, 0),
               ((SELECT COUNT(*) FROM tasks WHERE agent_id = ? AND ended_at IS NOT NULL AND duration_ms IS NOT NULL) * ${pct}) / 100
             )
           ), 0)`;

  const aggregateUpdate = env.DB.prepare(
    `UPDATE agents
       SET total_runs = (
             SELECT COUNT(*) FROM tasks
             WHERE agent_id = ? AND ended_at IS NOT NULL
           ),
           success_runs = (
             SELECT COUNT(*) FROM tasks
             WHERE agent_id = ? AND ended_at IS NOT NULL AND status = 'success'
           ),
           total_cost_usd = COALESCE((
             SELECT SUM(cost_usd) FROM tasks
             WHERE agent_id = ? AND ended_at IS NOT NULL
           ), 0),
           p50_latency_ms = ${percentileSubquery(50)},
           p95_latency_ms = ${percentileSubquery(95)},
           last_event_at = COALESCE((
             SELECT MAX(ts) FROM events WHERE agent_id = ?
           ), last_event_at)
     WHERE id = ?`,
  ).bind(
    agentId, agentId, agentId,
    agentId, agentId, agentId,
    agentId, agentId, agentId,
    agentId, agentId,
  );

  // Run inserts first so updates can find their tasks, then store events and
  // recompute aggregates. D1 batch executes these statements transactionally.
  const all = [...taskInserts, ...taskUpdates, ...eventInserts, aggregateUpdate];
  if (!all.length) return { acceptedEvents: [], completedEvents: [] };

  const results = await env.DB.batch(all);
  const taskUpdateOffset = taskInserts.length;
  const eventInsertOffset = taskInserts.length + taskUpdates.length;
  const completedEvents = selectAppliedTaskEnds(
    taskEnds,
    taskUpdates.map((_, index) => results[taskUpdateOffset + index]?.meta.changes ?? 0),
  );
  const completedEventIds = new Set(completedEvents.map((event) => event.id));
  const acceptedEvents = events.filter(
    (event, index) =>
      (results[eventInsertOffset + index]?.meta.changes ?? 0) > 0
      && (event.kind !== "task.end" || completedEventIds.has(event.id)),
  );

  return { acceptedEvents, completedEvents };
}

interface NormalizedCostEvidence {
  source: CostLineItem["source"] | "mixed" | null;
  json: string | null;
}

const TOKEN_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_write_5m_input_tokens",
  "cache_write_1h_input_tokens",
] as const;

/**
 * Accept only a compact, auditable cost schema. Unknown fields are discarded,
 * token counts are bounded integers, and line-item amounts must reconcile with
 * the task total so public labels cannot contradict the displayed number.
 */
export function normalizeCostEvidence(
  totalCostUsd: number,
  breakdown: CostLineItem[] | undefined,
): NormalizedCostEvidence | null {
  if (breakdown === undefined) {
    return {
      source: totalCostUsd > 0 ? "manual" : null,
      json: null,
    };
  }
  if (!Array.isArray(breakdown) || breakdown.length < 1 || breakdown.length > 100) {
    return null;
  }

  const normalized: CostLineItem[] = [];
  for (const raw of breakdown) {
    if (!raw || typeof raw !== "object") return null;
    if (!["manual", "estimated", "provider_reported"].includes(raw.source)) return null;
    if (
      typeof raw.amount_usd !== "number"
      || !Number.isFinite(raw.amount_usd)
      || raw.amount_usd < 0
      || raw.amount_usd > 1_000_000
    ) {
      return null;
    }

    const item: CostLineItem = {
      source: raw.source,
      amount_usd: raw.amount_usd,
    };
    for (const field of ["provider", "model", "pricing_version"] as const) {
      const value = raw[field];
      if (value !== undefined) {
        if (typeof value !== "string" || !value || value.length > 120) return null;
        item[field] = value;
      }
    }
    if (raw.pricing_url !== undefined) {
      if (typeof raw.pricing_url !== "string" || raw.pricing_url.length > 500) return null;
      try {
        if (new URL(raw.pricing_url).protocol !== "https:") return null;
      } catch {
        return null;
      }
      item.pricing_url = raw.pricing_url;
    }
    for (const field of TOKEN_FIELDS) {
      const value = raw[field];
      if (value !== undefined) {
        if (!Number.isSafeInteger(value) || value < 0) return null;
        item[field] = value;
      }
    }
    normalized.push(item);
  }

  const lineItemTotal = normalized.reduce((sum, item) => sum + item.amount_usd, 0);
  const tolerance = Math.max(1e-9, Math.abs(totalCostUsd) * 1e-6);
  if (Math.abs(lineItemTotal - totalCostUsd) > tolerance) return null;
  const sources = new Set(normalized.map((item) => item.source));
  return {
    source: sources.size === 1 ? normalized[0].source : "mixed",
    json: JSON.stringify(normalized),
  };
}
