import { test } from "node:test";
import assert from "node:assert/strict";
import { redactValue, redactEvent } from "../src/redact";
import type { IngestEvent } from "../src/types";

test("redacts known secret token shapes embedded in text", () => {
  const out = redactValue("here is my key sk-ant-abcdefghijklmnopqrstuvwxyz and more text") as string;
  assert.ok(!out.includes("sk-ant-"));
  assert.ok(out.includes("[REDACTED]"));
});

test("redacts AWS access key ids", () => {
  const out = redactValue("AKIAABCDEFGHIJKLMNOP") as string;
  assert.equal(out, "[REDACTED]");
});

test("redacts emails", () => {
  const out = redactValue("contact me at jane.doe@example.com please") as string;
  assert.ok(!out.includes("jane.doe@example.com"));
  assert.ok(out.includes("[REDACTED]"));
});

test("redacts values for sensitive key names regardless of shape", () => {
  const out = redactValue({ api_key: "anything-at-all", note: "fine" }) as Record<string, unknown>;
  assert.equal(out.api_key, "[REDACTED]");
  assert.equal(out.note, "fine");
});

test("recurses through nested objects and arrays", () => {
  const out = redactValue({
    user: { email: "a@b.com", password: "hunter2" },
    logs: ["clean line", "Bearer abcdefghijklmnop"],
  }) as any;
  assert.equal(out.user.password, "[REDACTED]");
  assert.ok(!JSON.stringify(out).includes("a@b.com"));
  assert.ok(!JSON.stringify(out).includes("Bearer abcdefghijklmnop"));
});

test("leaves ordinary content untouched", () => {
  const out = redactValue({ task: "summarize the doc", count: 3 }) as any;
  assert.deepEqual(out, { task: "summarize the doc", count: 3 });
});

test("redactEvent scrubs input, output, and data independently", () => {
  const e: IngestEvent = {
    id: "e1", task_id: "t1", kind: "task.end", ts: "2026-01-01T00:00:00Z",
    input: { prompt: "my email is a@b.com" },
    output: { secret: "token" },
    data: { api_key: "sk-ant-zzzzzzzzzzzzzzzzzzzzzzzz" },
  };
  const out = redactEvent(e);
  assert.ok(!JSON.stringify(out.input).includes("a@b.com"));
  assert.equal((out.data as any).api_key, "[REDACTED]");
  assert.equal(out.id, "e1");
  assert.equal(out.kind, "task.end");
});

test("redactEvent leaves undefined fields undefined", () => {
  const e: IngestEvent = { id: "e2", kind: "task.log", ts: "2026-01-01T00:00:00Z", data: { msg: "ok" } };
  const out = redactEvent(e);
  assert.equal(out.input, undefined);
  assert.equal(out.output, undefined);
});
