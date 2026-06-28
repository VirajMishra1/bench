import assert from "node:assert/strict";
import test from "node:test";
import { mapOtlpTraces } from "../src/otlp_ingest";

const attr = (key: string, value: unknown) => ({
  key,
  value: typeof value === "string"
    ? { stringValue: value }
    : { intValue: String(value) },
});

test("maps OTLP GenAI invoke spans into idempotent Bench task events", () => {
  const payload = {
    resourceSpans: [{
      resource: {
        attributes: [
          attr("service.name", "Research Service"),
          attr("gen_ai.agent.name", "Research Agent"),
        ],
      },
      scopeSpans: [{
        scope: { name: "openai-agents" },
        spans: [{
          traceId: "a".repeat(32),
          spanId: "b".repeat(16),
          name: "invoke_agent Research Agent",
          startTimeUnixNano: "1751025600000000000",
          endTimeUnixNano: "1751025600250000000",
          status: { code: 1 },
          attributes: [
            attr("gen_ai.operation.name", "invoke_agent"),
            attr("gen_ai.request.model", "gpt-5"),
            attr("gen_ai.input.messages", "secret@example.com"),
            attr("gen_ai.output.messages", "done"),
          ],
        }],
      }],
    }],
  };
  const result = mapOtlpTraces(payload);
  assert.equal(result.rejectedSpans, 0);
  assert.equal(result.body?.agent_slug, "research-agent");
  assert.equal(result.body?.model, "gpt-5");
  assert.equal(result.body?.framework, "Research Service");
  assert.equal(result.body?.events.length, 2);
  assert.equal(result.body?.events[1].duration_ms, 250);
  assert.equal(result.body?.events[1].status, "success");
  assert.equal(result.body?.events[0].task_id, `${"a".repeat(32)}:${"b".repeat(16)}`);
  assert.equal(result.body?.events[0].id, `otlp:${"a".repeat(32)}:${"b".repeat(16)}:start`);
  assert.equal(result.body?.events[1].id, `otlp:${"a".repeat(32)}:${"b".repeat(16)}:end`);
});

test("rejects non-GenAI or malformed spans without inventing events", () => {
  const result = mapOtlpTraces({
    resourceSpans: [{
      scopeSpans: [{
        spans: [
          { spanId: "short", attributes: [attr("gen_ai.operation.name", "invoke_agent")] },
          { spanId: "c".repeat(16), attributes: [attr("http.request.method", "GET")] },
        ],
      }],
    }],
  }, "fallback");
  assert.equal(result.body, null);
  assert.equal(result.rejectedSpans, 2);
});
