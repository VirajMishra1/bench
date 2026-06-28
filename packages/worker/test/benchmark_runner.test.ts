import assert from "node:assert/strict";
import test from "node:test";
import { postBenchmarkSubmissionHandler } from "../src/benchmark_runner";
import { getPublicBenchmarkContracts } from "../src/mcp_discovery";
import type { Env } from "../src/types";
import { baseEnv, freshDb, seedAgent, seedUser } from "./test_support";

const RUNNER_TOKEN = "test-runner-secret";

function fakeContext(env: Env, opts: { auth?: string; body?: unknown }) {
  let captured: { body: any; status: number } | null = null;
  const bodyText = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const context = {
    env,
    req: {
      raw: new Request("https://bench.example.test/api/benchmarks/submissions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(opts.auth ? { Authorization: opts.auth } : {}),
        },
        body: bodyText,
      }),
      header(name: string) {
        return name.toLowerCase() === "authorization" ? opts.auth : undefined;
      },
    },
    json(body: unknown, status = 200) {
      captured = { body, status };
      return captured;
    },
  };
  return { context, response: () => captured! };
}

function seedResearcher(sqlite: any) {
  seedUser(sqlite, { id: "user_alice", login: "alice" });
  seedAgent(sqlite, { id: "agent_research", userId: "user_alice", slug: "researcher", isPublic: 1 });
}

function runFor(caseId: string, score: number) {
  return {
    case_id: caseId,
    score,
    grader_valid: true,
    duration_ms: 900,
    cost_usd: 0.01,
    input_tokens: 300,
    output_tokens: 50,
    started_at: "2026-06-28T08:00:00.000Z",
    completed_at: "2026-06-28T08:00:01.000Z",
  };
}

function validSubmission(overrides: Partial<Record<string, unknown>> = {}) {
  const caseIds = ["gr-001", "gr-002", "gr-003", "gr-004", "gr-005"];
  return {
    suite_id: "grounded-research",
    suite_version: "1.0.0",
    agent_handle: "@alice/researcher",
    runner_version: "bench-runner/0.1.0",
    repetitions: [0, 1, 2].map(() => ({ runs: caseIds.map((id) => runFor(id, 0.9)) })),
    ...overrides,
  };
}

test("rejects when the runner secret is not configured", async () => {
  const sqlite = freshDb();
  seedResearcher(sqlite);
  const env = { ...baseEnv(sqlite) } as Env;
  const request = fakeContext(env, { auth: "Bearer anything", body: validSubmission() });
  await postBenchmarkSubmissionHandler(request.context as any);
  assert.equal(request.response().status, 503);
});

test("rejects a missing or wrong bearer token", async () => {
  const sqlite = freshDb();
  seedResearcher(sqlite);
  const env = { ...baseEnv(sqlite), BENCHMARK_RUNNER_TOKEN: RUNNER_TOKEN } as Env;

  const noAuth = fakeContext(env, { body: validSubmission() });
  await postBenchmarkSubmissionHandler(noAuth.context as any);
  assert.equal(noAuth.response().status, 401);

  const wrongAuth = fakeContext(env, { auth: "Bearer nope", body: validSubmission() });
  await postBenchmarkSubmissionHandler(wrongAuth.context as any);
  assert.equal(wrongAuth.response().status, 401);
});

test("rejects an unpublished suite, an unknown agent, and a malformed contract", async () => {
  const sqlite = freshDb();
  seedResearcher(sqlite);
  const env = { ...baseEnv(sqlite), BENCHMARK_RUNNER_TOKEN: RUNNER_TOKEN } as Env;
  const auth = `Bearer ${RUNNER_TOKEN}`;

  const badSuite = fakeContext(env, { auth, body: validSubmission({ suite_id: "nope" }) });
  await postBenchmarkSubmissionHandler(badSuite.context as any);
  assert.equal(badSuite.response().status, 404);

  const badAgent = fakeContext(env, { auth, body: validSubmission({ agent_handle: "@nobody/ghost" }) });
  await postBenchmarkSubmissionHandler(badAgent.context as any);
  assert.equal(badAgent.response().status, 404);

  const tooFewRepetitions = fakeContext(env, {
    auth,
    body: validSubmission({ repetitions: [{ runs: [runFor("gr-001", 1)] }] }),
  });
  await postBenchmarkSubmissionHandler(tooFewRepetitions.context as any);
  assert.equal(tooFewRepetitions.response().status, 400);
  assert.match(tooFewRepetitions.response().body.error, /exactly 3 entries/);
});

test("rejects an oversized body and a malformed evidence item", async () => {
  const sqlite = freshDb();
  seedResearcher(sqlite);
  const env = { ...baseEnv(sqlite), BENCHMARK_RUNNER_TOKEN: RUNNER_TOKEN } as Env;
  const auth = `Bearer ${RUNNER_TOKEN}`;

  const tooBig = fakeContext(env, {
    auth,
    body: validSubmission({ runner_version: "x".repeat(3_000_000) }),
  });
  await postBenchmarkSubmissionHandler(tooBig.context as any);
  assert.equal(tooBig.response().status, 413);

  const badEvidence = fakeContext(env, {
    auth,
    body: validSubmission({
      evidence: [{ case_id: "gr-001", repetition_index: 1, kind: "not-a-kind", media_type: "text/plain", content: "x" }],
    }),
  });
  await postBenchmarkSubmissionHandler(badEvidence.context as any);
  assert.equal(badEvidence.response().status, 400);
  assert.match(badEvidence.response().body.error, /evidence\.kind/);
});

test("accepts a valid submission, records tokens, and the score becomes publicly visible", async () => {
  const sqlite = freshDb();
  seedResearcher(sqlite);
  const env = { ...baseEnv(sqlite), BENCHMARK_RUNNER_TOKEN: RUNNER_TOKEN } as Env;

  const submission = validSubmission({
    evidence: [{
      case_id: "gr-001",
      repetition_index: 1,
      kind: "trace",
      media_type: "text/plain",
      content: "agent reasoning trace",
    }],
  });
  const request = fakeContext(env, { auth: `Bearer ${RUNNER_TOKEN}`, body: submission });
  await postBenchmarkSubmissionHandler(request.context as any);
  assert.equal(request.response().status, 201);
  const submissionId = request.response().body.submission_id;

  const tokenRow = sqlite
    .prepare(
      `SELECT r.input_tokens, r.output_tokens FROM benchmark_runs r
         JOIN benchmark_repetitions rep ON rep.id = r.repetition_id
        WHERE rep.submission_id = ? AND r.case_id = 'gr-001' AND rep.repetition_index = 1`,
    )
    .get(submissionId);
  assert.equal(tokenRow.input_tokens, 300);
  assert.equal(tokenRow.output_tokens, 50);

  const evidenceRow = sqlite
    .prepare(
      `SELECT e.content_digest, e.storage_ref FROM benchmark_evidence e
         JOIN benchmark_runs r ON r.id = e.run_id
         JOIN benchmark_repetitions rep ON rep.id = r.repetition_id
        WHERE rep.submission_id = ? AND r.case_id = 'gr-001' AND rep.repetition_index = 1`,
    )
    .get(submissionId);
  assert.equal(evidenceRow.content_digest.length, 64);
  assert.equal(evidenceRow.storage_ref, null); // no ARCHIVE binding configured in this test env

  const contracts = await getPublicBenchmarkContracts(env);
  const measurement = contracts.benchmarks[0].submissions.find((s: any) => s.id === submissionId);
  assert.ok(measurement, "submission should be publicly visible once verified");
  assert.equal(measurement.measurement.coverage_complete, true);
  assert.equal(measurement.measurement.sample_size, 15);
  assert.equal(measurement.measurement.score, 0.9);
});
