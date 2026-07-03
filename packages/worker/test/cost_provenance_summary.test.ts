import assert from "node:assert/strict";
import test from "node:test";
import { summarizeCostProvenance } from "../src/profile";

// Regression context: the aggregate "cost / run" stat card on the public
// profile showed a bare dollar figure with zero provenance signal, even
// though every individual task row already carries an "est./billed/owner"
// label via formatCost(). This is the headline number a visitor actually
// looks at, so it needs the same honesty as the per-task detail view.

test("returns null when no priced tasks exist", () => {
  assert.equal(summarizeCostProvenance([], 0), null);
  assert.equal(
    summarizeCostProvenance([{ cost_usd: 0, cost_source: null }], 1),
    null,
  );
});

test("returns null for manual-only source (no provenance label shown)", () => {
  const tasks = [
    { cost_usd: 0.01, cost_source: "manual" as const },
    { cost_usd: 0.02, cost_source: "manual" as const },
  ];
  assert.equal(summarizeCostProvenance(tasks, 2), null);
});

test("labels estimated and provider-billed sources distinctly", () => {
  assert.equal(
    summarizeCostProvenance([{ cost_usd: 0.01, cost_source: "estimated" }], 1),
    "estimated",
  );
  assert.equal(
    summarizeCostProvenance([{ cost_usd: 0.01, cost_source: "provider_reported" }], 1),
    "provider-billed",
  );
});

test("flags mixed sources instead of picking one arbitrarily", () => {
  const tasks = [
    { cost_usd: 0.01, cost_source: "manual" as const },
    { cost_usd: 0.02, cost_source: "estimated" as const },
  ];
  assert.equal(summarizeCostProvenance(tasks, 2), "mixed sources");
});

test("notes when the summary is based on a partial sample (estimated source)", () => {
  const tasks = Array.from({ length: 50 }, () => ({
    cost_usd: 0.01,
    cost_source: "estimated" as const,
  }));
  assert.equal(summarizeCostProvenance(tasks, 200), "estimated of last 50");
});
