import assert from "node:assert/strict";
import test from "node:test";
import { observe, type BenchEvent } from "../src/index";

function taskEnds(agent: unknown): BenchEvent[] {
  return ((agent as { buf: BenchEvent[] }).buf).filter((e) => e.kind === "task.end");
}

// Cancel the pending flush setTimeout so tests do not wait out flushIntervalMs
// and do not fire a real (harmless, but wasteful) network request on exit.
function stopFlushTimer(agent: unknown): void {
  const timer = (agent as { flushTimer: ReturnType<typeof setTimeout> | null }).flushTimer;
  if (timer) clearTimeout(timer);
}

test("cost_breakdown is omitted, not sent as an empty array, when .cost() is never called", async () => {
  // Regression: the server rejects a *present* cost_breakdown array with
  // fewer than 1 item (400 "cost_breakdown is invalid or does not match
  // cost_usd"). JSON.stringify drops keys whose value is `undefined`, so
  // the field must be set to `undefined` (not `[]`) to be genuinely absent
  // on the wire — this was previously always `[]`, silently rejecting the
  // entire batch for any agent that never tracks cost.
  const agent = observe({ apiKey: "bk_test", agent: "no-cost-agent", flushIntervalMs: 60_000 });

  await agent.task("plain", {}, async (t) => {
    t.log("did work", true);
    return "ok";
  });

  const [end] = taskEnds(agent);
  assert.ok(end, "expected a task.end event");
  assert.equal(end.cost_breakdown, undefined);
  assert.equal(end.cost_usd, 0);

  // JSON.stringify must actually drop the key, not serialize it as null.
  const serialized = JSON.parse(JSON.stringify(end));
  assert.equal("cost_breakdown" in serialized, false);

  stopFlushTimer(agent);
});

test("cost_breakdown is present and populated when .cost() is called", async () => {
  const agent = observe({ apiKey: "bk_test", agent: "cost-agent", flushIntervalMs: 60_000 });

  await agent.task("priced", {}, async (t) => {
    t.cost(0.02, { source: "estimated" });
    return "ok";
  });

  const [end] = taskEnds(agent);
  assert.ok(end.cost_breakdown && end.cost_breakdown.length === 1);
  assert.equal(end.cost_breakdown[0].amount_usd, 0.02);

  stopFlushTimer(agent);
});

test("subtask cost_breakdown is also omitted when empty", async () => {
  const agent = observe({ apiKey: "bk_test", agent: "nested-agent", flushIntervalMs: 60_000 });

  await agent.task("parent", {}, async (t) => {
    await t.subtask("child", {}, async () => "child-result");
    return "ok";
  });

  const ends = taskEnds(agent);
  const child = ends.find((e) => e.name === "child");
  assert.ok(child, "expected a child task.end event");
  assert.equal(child!.cost_breakdown, undefined);

  stopFlushTimer(agent);
});
