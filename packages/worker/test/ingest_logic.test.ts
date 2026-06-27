import assert from "node:assert/strict";
import test from "node:test";
import type { IngestEvent } from "../src/types";
import { selectAppliedTaskEnds, summarizeCompletions } from "../src/ingest_logic";

function taskEnd(
  id: string,
  status: "success" | "failed",
  costUsd: number,
): IngestEvent {
  return {
    id: `event-${id}`,
    task_id: id,
    kind: "task.end",
    ts: "2026-06-27T00:00:00.000Z",
    status,
    cost_usd: costUsd,
  };
}

test("replayed task completions are excluded from accounting", () => {
  const events = [
    taskEnd("new-success", "success", 0.01),
    taskEnd("duplicate", "success", 99),
    taskEnd("new-failure", "failed", 0.02),
  ];

  const applied = selectAppliedTaskEnds(events, [1, 0, 1]);
  assert.deepEqual(applied.map((event) => event.task_id), [
    "new-success",
    "new-failure",
  ]);

  assert.deepEqual(summarizeCompletions(applied), {
    total: 2,
    successes: 1,
    costUsd: 0.03,
    failures: [events[2]],
    taskIds: ["new-success", "new-failure"],
  });
});

test("missing D1 results fail closed", () => {
  const events = [taskEnd("task-1", "success", 0.01)];
  assert.deepEqual(selectAppliedTaskEnds(events, []), []);
});
