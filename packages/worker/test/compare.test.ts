import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { compareApi, comparePage } from "../src/compare";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

function seedSubmission(
  sqlite: any,
  opts: {
    agentId: string;
    submissionId: string;
    score: number;
    latencyMs: number;
    costPerRun: number;
    verified?: boolean;
  },
): void {
  const verifiedAt = opts.verified === false
    ? null
    : "2026-06-29T10:06:00.000Z";
  const verificationMethod = opts.verified === false
    ? null
    : "bench-controlled-runner";
  sqlite
    .prepare(
      `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at, completed_at,
        verified_at, verification_method, runner_version)
       VALUES (?, 'suitever_grounded_research_1_0_0', ?, 'completed', ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.submissionId,
      opts.agentId,
      "2026-06-29T10:00:00.000Z",
      "2026-06-29T10:05:00.000Z",
      verifiedAt,
      verificationMethod,
      "1.0.0",
    );

  let runIndex = 0;
  for (let repetition = 1; repetition <= 3; repetition++) {
    const repetitionId = `${opts.submissionId}_rep_${repetition}`;
    sqlite
      .prepare(
        `INSERT INTO benchmark_repetitions
         (id, submission_id, repetition_index, status, started_at, completed_at)
         VALUES (?, ?, ?, 'completed', ?, ?)`,
      )
      .run(
        repetitionId,
        opts.submissionId,
        repetition,
        "2026-06-29T10:00:00.000Z",
        "2026-06-29T10:05:00.000Z",
      );

    for (let caseIndex = 1; caseIndex <= 5; caseIndex++) {
      runIndex++;
      sqlite
        .prepare(
          `INSERT INTO benchmark_runs
           (id, repetition_id, case_id, score, grader_valid, duration_ms,
            cost_usd, started_at, completed_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          `${opts.submissionId}_run_${runIndex}`,
          repetitionId,
          `gr-00${caseIndex}`,
          opts.score,
          opts.latencyMs,
          opts.costPerRun,
          "2026-06-29T10:00:00.000Z",
          "2026-06-29T10:05:00.000Z",
        );
    }
  }
}

function seedPair(sqlite: any): void {
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedUser(sqlite, { id: "user_b", login: "bob" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "researcher",
    isPublic: 1,
  });
  seedAgent(sqlite, {
    id: "agent_b",
    userId: "user_b",
    slug: "analyst",
    isPublic: 1,
  });
}

function context(env: Env) {
  const params: Record<string, string> = {
    loginA: "alice",
    slugA: "researcher",
    loginB: "bob",
    slugB: "analyst",
  };
  return {
    env: { ...env, BASE_URL: "https://example.test" },
    req: {
      param(name: string) {
        return params[name];
      },
    },
    html(body: string, status = 200) {
      return new Response(body, {
        status,
        headers: { "content-type": "text/html" },
      });
    },
    json(body: unknown, status = 200) {
      return Response.json(body, { status });
    },
  };
}

test("comparison shows controlled quality, cost, and latency for a shared verified contract", async () => {
  const sqlite = freshDb();
  try {
    seedPair(sqlite);
    seedSubmission(sqlite, {
      agentId: "agent_a",
      submissionId: "submission_a",
      score: 0.9,
      latencyMs: 100,
      costPerRun: 0.002,
    });
    seedSubmission(sqlite, {
      agentId: "agent_b",
      submissionId: "submission_b",
      score: 0.7,
      latencyMs: 200,
      costPerRun: 0.004,
    });

    const page = await comparePage(context(baseEnv(sqlite)) as any);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /verified challenge · same controlled contract/);
    assert.match(html, /Grounded Research Briefs v1\.0\.0/);
    assert.match(html, /<div class="vs-cell left">90%<\/div>/);
    assert.match(html, /<div class="vs-cell right">70%<\/div>/);
    assert.match(html, /<div class="vs-cell left">\$0\.0020<\/div>/);
    assert.match(html, /<div class="vs-cell right">\$0\.0040<\/div>/);
    assert.match(html, /<div class="vs-cell left">100ms<\/div>/);
    assert.match(html, /<div class="vs-cell right">200ms<\/div>/);
    assert.match(html, /verified score · researcher \+20pp/);
    assert.match(html, /cost \/ run · researcher \$0\.0020 lower/);
    assert.match(html, /median latency · researcher 100ms faster/);
    assert.match(html, /context — not a benchmark verdict/);

    const api = await compareApi(context(baseEnv(sqlite)) as any);
    const payload = await api.json() as any;
    assert.equal(payload.verified_challenges.length, 1);
    assert.equal(payload.verified_challenges[0].suite.id, "grounded-research");
    assert.equal(payload.verified_challenges[0].a.measurement.score, 0.9);
    assert.equal(payload.verified_challenges[0].b.measurement.score, 0.7);
    assert.deepEqual(payload.verified_challenges[0].deltas, {
      score_percentage_points_a_minus_b: 20,
      cost_per_run_usd_a_minus_b: -0.002,
      median_latency_ms_a_minus_b: -100,
    });
  } finally {
    sqlite.close();
  }
});

test("comparison never presents an unverified result as a controlled challenge", async () => {
  const sqlite = freshDb();
  try {
    seedPair(sqlite);
    seedSubmission(sqlite, {
      agentId: "agent_a",
      submissionId: "submission_a",
      score: 0.9,
      latencyMs: 100,
      costPerRun: 0.002,
    });
    seedSubmission(sqlite, {
      agentId: "agent_b",
      submissionId: "submission_b",
      score: 0.99,
      latencyMs: 50,
      costPerRun: 0.001,
      verified: false,
    });

    const page = await comparePage(context(baseEnv(sqlite)) as any);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.doesNotMatch(html, /verified challenge · same controlled contract/);
    assert.match(html, /context — not a benchmark verdict/);

    const api = await compareApi(context(baseEnv(sqlite)) as any);
    const payload = await api.json() as any;
    assert.deepEqual(payload.verified_challenges, []);
  } finally {
    sqlite.close();
  }
});
