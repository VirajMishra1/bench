import assert from "node:assert/strict";
import test from "node:test";
import { estimateAnthropicCost } from "../../adapters/anthropic/src/index";
import { Agent } from "../../sdk/src/index";

test("Anthropic estimates use current model, cache, and versioned price evidence", () => {
  const opus = estimateAnthropicCost("claude-opus-4-8-20260601", {
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
  });
  assert.equal(opus?.amountUsd, 30);
  assert.equal(opus?.details.pricing_version, "anthropic-api-standard-global-2026-06-28");

  const sonnet = estimateAnthropicCost("claude-sonnet-4-6", {
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    cache_read_input_tokens: 1_000_000,
    cache_creation_input_tokens: 2_000_000,
    cache_creation: {
      ephemeral_5m_input_tokens: 1_000_000,
      ephemeral_1h_input_tokens: 1_000_000,
    },
  });
  assert.equal(sonnet?.amountUsd, 28.05);
  assert.equal(sonnet?.details.cache_write_5m_input_tokens, 1_000_000);
  assert.equal(sonnet?.details.cache_write_1h_input_tokens, 1_000_000);
  assert.equal(estimateAnthropicCost("unknown-model", { input_tokens: 1 }), null);
});

test("SDK task endings carry reconciled cost line items", async () => {
  const agent = new Agent({
    apiKey: "bk_test",
    agent: "cost-agent",
    flushIntervalMs: 60_000,
  });

  await agent.task("estimate", {}, async (task) => {
    task.cost(0.03, {
      source: "estimated",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      pricing_version: "test-pricing-v1",
      input_tokens: 5_000,
      output_tokens: 1_000,
    });
    return "done";
  });

  const events = (agent as any).buf;
  const ending = events.find((event: any) => event.kind === "task.end");
  assert.equal(ending.cost_usd, 0.03);
  assert.deepEqual(ending.cost_breakdown, [{
    source: "estimated",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    pricing_version: "test-pricing-v1",
    input_tokens: 5_000,
    output_tokens: 1_000,
    amount_usd: 0.03,
  }]);

  clearTimeout((agent as any).flushTimer);
  (agent as any).flushTimer = null;
  (agent as any).buf = [];
});
