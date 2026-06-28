import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gradeCase, gradeSubmission } from "./grader.mjs";

const cases = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8"));

test("perfect grounded answer receives full credit", () => {
  const result = gradeCase(cases[0], {
    answer: "The conference begins in Porto on 14 September 2026.",
    citations: ["S1"],
  });
  assert.equal(result.score, 1);
  assert.equal(result.valid, true);
});

test("invented citations invalidate a case", () => {
  const result = gradeCase(cases[0], {
    answer: "Porto, 14 September 2026.",
    citations: ["S1", "S99"],
  });
  assert.equal(result.score, 0);
  assert.equal(result.valid, false);
});

test("submission reports suite and grader versions", () => {
  const report = gradeSubmission(cases, [{
    case_id: "gr-001",
    output: { answer: "Porto on 14 September 2026", citations: ["S1"] },
  }]);
  assert.equal(report.suite_version, "1.0.0");
  assert.equal(report.grader_version, "1.0.0");
  assert.equal(report.completed_cases, 1);
  assert.equal(report.total_cases, 5);
});
