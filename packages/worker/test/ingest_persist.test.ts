import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import type { CostLineItem, Env, IngestEvent } from "../src/types";
import { normalizeCostEvidence, persistEvents } from "../src/ingest";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

/**
 * Minimal D1Database shim backed by node:sqlite, covering only the surface
 * persistEvents() uses: prepare().bind() builds a deferred statement, and
 * batch() runs them all in order and reports D1-style change counts.
 */
function makeFakeDB(sqlite: any) {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return { sql, args };
        },
      };
    },
    async batch(stmts: Array<{ sql: string; args: unknown[] }>) {
      return stmts.map((stmt) => {
        const info = sqlite.prepare(stmt.sql).run(...stmt.args);
        return { meta: { changes: info.changes } };
      });
    },
  };
}

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return sqlite;
}

function seedAgent(sqlite: any, agentId: string, userId: string, slug: string) {
  sqlite
    .prepare(
      `INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`,
    )
    .run(userId, userId, userId, `tok_${userId}`);
  sqlite
    .prepare(
      `INSERT INTO agents (id, user_id, slug, display_name, is_public, hide_inputs, hide_outputs)
       VALUES (?, ?, ?, ?, 1, 1, 1)`,
    )
    .run(agentId, userId, slug, slug);
}

function agentRow(sqlite: any, agentId: string): any {
  return sqlite.prepare("SELECT * FROM agents WHERE id = ?").get(agentId);
}

function taskEnd(
  taskId: string,
  status: "success" | "failed",
  costUsd: number,
  costBreakdown?: CostLineItem[],
  durationMs?: number,
): IngestEvent {
  return {
    id: `evt-end-${taskId}-${Math.random()}`,
    task_id: taskId,
    kind: "task.end",
    ts: "2026-06-27T00:00:00.000Z",
    status,
    cost_usd: costUsd,
    cost_breakdown: costBreakdown,
    duration_ms: durationMs,
  };
}

function taskStart(taskId: string): IngestEvent {
  return {
    id: `evt-start-${taskId}-${Math.random()}`,
    task_id: taskId,
    kind: "task.start",
    ts: "2026-06-27T00:00:00.000Z",
    name: "task",
  };
}

test("replaying an identical ingest batch does not double-count cost or runs", async () => {
  const sqlite = freshDb();
  seedAgent(sqlite, "agent_a", "user_a", "agent-a");
  const env = { DB: makeFakeDB(sqlite) } as unknown as Env;

  const batch = [taskStart("task-1"), taskEnd("task-1", "success", 5)];

  const first = await persistEvents(env, "agent_a", batch);
  assert.equal(first.completedEvents.length, 1, "first application should count the completion");

  // Simulate the SDK retrying the exact same batch (network blip, etc).
  const second = await persistEvents(env, "agent_a", batch);
  assert.equal(second.completedEvents.length, 0, "replay must not re-apply the completion");

  const agent = agentRow(sqlite, "agent_a");
  assert.equal(agent.total_runs, 1);
  assert.equal(agent.total_cost_usd, 5);
});

test("p50/p95 latency aggregates are recomputed from task durations on ingest", async () => {
  const sqlite = freshDb();
  seedAgent(sqlite, "agent_a", "user_a", "agent-a");
  const env = { DB: makeFakeDB(sqlite) } as unknown as Env;

  const durations = [10, 20, 30, 40, 100];
  const batch = durations.flatMap((ms, i) => [
    taskStart(`task-${i}`),
    taskEnd(`task-${i}`, "success", 0, undefined, ms),
  ]);
  await persistEvents(env, "agent_a", batch);

  const agent = agentRow(sqlite, "agent_a");
  // Matches lib.ts's percentile(): idx = min(n-1, floor(p/100 * n)) over sorted durations.
  assert.equal(agent.p50_latency_ms, 30, "p50 of [10,20,30,40,100] at n=5 is index 2");
  assert.equal(agent.p95_latency_ms, 100, "p95 of [10,20,30,40,100] at n=5 is index 4");
});

test("a reused task id from another agent cannot update the original owner's task", async () => {
  const sqlite = freshDb();
  seedAgent(sqlite, "agent_a", "user_a", "agent-a");
  seedAgent(sqlite, "agent_b", "user_b", "agent-b");
  const env = { DB: makeFakeDB(sqlite) } as unknown as Env;

  // agent_a legitimately owns "shared-id" first.
  await persistEvents(env, "agent_a", [taskStart("shared-id"), taskEnd("shared-id", "success", 5)]);

  // agent_b's SDK independently generates the same task id and tries to
  // start + finish a task under it.
  const collision = await persistEvents(env, "agent_b", [
    taskStart("shared-id"),
    taskEnd("shared-id", "failed", 999),
  ]);

  // agent_b's completion must not be counted — the row is owned by agent_a.
  assert.equal(collision.completedEvents.length, 0);

  const ownerAgent = agentRow(sqlite, "agent_a");
  const collidingAgent = agentRow(sqlite, "agent_b");

  // agent_a's task/cost must be untouched by agent_b's collision.
  assert.equal(ownerAgent.total_runs, 1);
  assert.equal(ownerAgent.total_cost_usd, 5);

  // agent_b must not have been credited with a run it never actually owned.
  assert.equal(collidingAgent.total_runs, 0);
  assert.equal(collidingAgent.total_cost_usd, 0);

  const task = sqlite.prepare("SELECT * FROM tasks WHERE id = ?").get("shared-id") as any;
  assert.equal(task.agent_id, "agent_a", "task row must remain owned by its original creator");
});

test("cost provenance distinguishes manual values from versioned estimates", async () => {
  const sqlite = freshDb();
  seedAgent(sqlite, "agent_a", "user_a", "agent-a");
  const env = { DB: makeFakeDB(sqlite) } as unknown as Env;

  await persistEvents(env, "agent_a", [
    taskStart("manual-task"),
    taskEnd("manual-task", "success", 0.25),
  ]);
  const manual = sqlite
    .prepare("SELECT cost_source, cost_breakdown FROM tasks WHERE id = ?")
    .get("manual-task") as any;
  assert.equal(manual.cost_source, "manual");
  assert.equal(manual.cost_breakdown, null);

  const estimate: CostLineItem = {
    source: "estimated",
    amount_usd: 0.021,
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    pricing_version: "anthropic-api-standard-global-2026-06-28",
    pricing_url: "https://platform.claude.com/docs/en/about-claude/pricing",
    input_tokens: 2_000,
    output_tokens: 1_000,
  };
  await persistEvents(env, "agent_a", [
    taskStart("estimated-task"),
    taskEnd("estimated-task", "success", estimate.amount_usd, [estimate]),
  ]);
  const estimated = sqlite
    .prepare("SELECT cost_source, cost_breakdown FROM tasks WHERE id = ?")
    .get("estimated-task") as any;
  assert.equal(estimated.cost_source, "estimated");
  assert.deepEqual(JSON.parse(estimated.cost_breakdown), [estimate]);
});

test("cost provenance rejects mismatched totals and unsafe pricing metadata", () => {
  assert.equal(
    normalizeCostEvidence(1, [{ source: "estimated", amount_usd: 0.5 }]),
    null,
  );
  assert.equal(
    normalizeCostEvidence(1, [{
      source: "estimated",
      amount_usd: 1,
      pricing_url: "http://pricing.example.test",
    }]),
    null,
  );
});
