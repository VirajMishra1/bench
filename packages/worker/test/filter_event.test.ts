import { test } from "node:test";
import assert from "node:assert/strict";
import { filterEvent } from "../src/do/agent_logic";
import type { IngestEvent } from "../src/types";

const taskStart: IngestEvent = {
  id: "e1", task_id: "t1", kind: "task.start", ts: "2026-01-01T00:00:00Z",
  name: "task", input: { secret: "prompt" },
};
const taskEnd: IngestEvent = {
  id: "e2", task_id: "t1", kind: "task.end", ts: "2026-01-01T00:00:01Z",
  name: "task", status: "success", output: { secret: "completion" }, data: { eval_score: 0.9 },
};

test("no filter passes events through untouched", () => {
  assert.deepEqual(filterEvent(taskStart, undefined), taskStart);
  assert.deepEqual(filterEvent(taskEnd, {}), taskEnd);
});

test("hideInputs scrubs input but leaves output/data intact", () => {
  const filtered = filterEvent(taskStart, { hideInputs: true });
  assert.equal(filtered.input, undefined);
  const filteredEnd = filterEvent(taskEnd, { hideInputs: true });
  assert.deepEqual(filteredEnd.output, { secret: "completion" });
  assert.deepEqual(filteredEnd.data, { eval_score: 0.9 });
});

test("hideOutputs scrubs output but leaves input/data intact", () => {
  const filtered = filterEvent(taskEnd, { hideOutputs: true });
  assert.equal(filtered.output, undefined);
  assert.deepEqual(filtered.data, { eval_score: 0.9 });
  const filteredStart = filterEvent(taskStart, { hideOutputs: true });
  assert.deepEqual(filteredStart.input, { secret: "prompt" });
});

test("both flags scrub both fields", () => {
  const filtered = filterEvent(taskEnd, { hideInputs: true, hideOutputs: true });
  assert.equal(filtered.output, undefined);
  assert.deepEqual(filtered.data, { eval_score: 0.9 });
});
