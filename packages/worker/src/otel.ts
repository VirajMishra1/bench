import type { Context } from "hono";
import type { Env, UserRow, AgentRow, TaskRow, EventRow } from "./types";
import { getUserByToken } from "./auth";

/**
 * GET /api/agents/:login/:slug/otel
 *
 * Exports the agent's last N tasks as OTLP/JSON spans.
 * Drop into Datadog / Honeycomb / Grafana / any OTLP-compatible collector.
 *
 * Auth: X-Bench-Key header (owner's API token). Public agents don't bypass —
 * OTLP export is owner-only because it includes inputs/outputs.
 *
 * Query: ?limit=100 (max 1000), ?since=<iso> (default: last 24h)
 */
export async function otelExportHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  const login = c.req.param("login") ?? "";
  const slug = c.req.param("slug") ?? "";

  const token = c.req.header("x-bench-key") ?? c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const user = await getUserByToken(c.env, token);
  if (!user) return c.json({ error: "missing or invalid X-Bench-Key" }, 401);

  const owner = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_login = ?")
    .bind(login)
    .first<UserRow>();
  if (!owner || owner.id !== user.id) return c.json({ error: "forbidden" }, 403);

  const agent = await c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(user.id, slug)
    .first<AgentRow>();
  if (!agent) return c.json({ error: "agent not found" }, 404);

  const limit = Math.min(parseInt(c.req.query("limit") ?? "100", 10) || 100, 1000);
  const since = c.req.query("since") ?? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const tasks = await c.env.DB
    .prepare(
      `SELECT * FROM tasks
       WHERE agent_id = ? AND started_at >= ?
       ORDER BY started_at DESC LIMIT ?`,
    )
    .bind(agent.id, since, limit)
    .all<TaskRow>();

  if (tasks.results.length === 0) {
    return c.json(emptyOtlp(login, slug));
  }

  const taskIds = tasks.results.map((t) => t.id);
  const placeholders = taskIds.map(() => "?").join(",");
  const events = await c.env.DB
    .prepare(
      `SELECT * FROM events WHERE task_id IN (${placeholders}) ORDER BY ts ASC`,
    )
    .bind(...taskIds)
    .all<EventRow>();

  const eventsByTask = new Map<string, EventRow[]>();
  for (const e of events.results) {
    if (!e.task_id) continue;
    const arr = eventsByTask.get(e.task_id) ?? [];
    arr.push(e);
    eventsByTask.set(e.task_id, arr);
  }

  const spans = tasks.results.map((t) => taskToSpan(t, eventsByTask.get(t.id) ?? []));

  const otlp = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            kv("service.name", `bench.${login}.${slug}`),
            kv("service.namespace", "bench"),
            kv("bench.agent.id", agent.id),
            kv("bench.agent.slug", agent.slug),
            kv("bench.user.login", login),
          ],
        },
        scopeSpans: [
          {
            scope: { name: "@virajmishra1/bench-sdk", version: "0.1.0" },
            spans,
          },
        ],
      },
    ],
  };

  return c.json(otlp, 200, {
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json",
  });
}

function taskToSpan(t: TaskRow, events: EventRow[]) {
  const start = isoToNanos(t.started_at);
  const end = t.ended_at ? isoToNanos(t.ended_at) : start + (t.duration_ms ?? 0) * 1_000_000;

  const attributes = [
    kv("bench.task.name", t.name),
    kv("bench.task.status", t.status),
    kv("bench.task.cost_usd", t.cost_usd),
  ];
  if (t.eval_score != null) attributes.push(kv("bench.eval.score", t.eval_score));
  if (t.eval_reasoning) attributes.push(kv("bench.eval.reasoning", t.eval_reasoning));
  if (t.input) attributes.push(kv("bench.task.input", truncate(t.input, 4000)));
  if (t.output) attributes.push(kv("bench.task.output", truncate(t.output, 4000)));

  const statusCode = t.status === "success" ? 1 : t.status === "failed" ? 2 : 0;

  return {
    traceId: idToHex(t.id, 32),
    spanId: idToHex(t.id, 16),
    parentSpanId: t.parent_task_id ? idToHex(t.parent_task_id, 16) : undefined,
    name: t.name,
    kind: 1,
    startTimeUnixNano: String(start),
    endTimeUnixNano: String(end),
    attributes,
    status: { code: statusCode },
    events: events.map((e) => ({
      timeUnixNano: String(isoToNanos(e.ts)),
      name: e.kind,
      attributes: e.data ? [kv("data", truncate(e.data, 2000))] : [],
    })),
  };
}

function kv(key: string, value: string | number) {
  if (typeof value === "number") {
    return { key, value: { doubleValue: value } };
  }
  return { key, value: { stringValue: String(value) } };
}

function isoToNanos(iso: string): number {
  return new Date(iso).getTime() * 1_000_000;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/**
 * Deterministic hex id from a Bench string id. Pads / truncates to `chars`.
 * OTLP requires 16-hex spanId, 32-hex traceId.
 */
function idToHex(id: string, chars: number): string {
  let hex = "";
  for (let i = 0; i < id.length && hex.length < chars; i++) {
    hex += id.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return (hex + "0".repeat(chars)).slice(0, chars);
}

function emptyOtlp(login: string, slug: string) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            kv("service.name", `bench.${login}.${slug}`),
            kv("bench.agent.slug", slug),
          ],
        },
        scopeSpans: [{ scope: { name: "@virajmishra1/bench-sdk", version: "0.1.0" }, spans: [] }],
      },
    ],
  };
}
