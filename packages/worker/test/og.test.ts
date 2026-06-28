import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { ogHandler } from "../src/og";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

function seedVerifiedSubmission(
  sqlite: any,
  agentId: string,
  submissionId: string,
): void {
  sqlite
    .prepare(
      `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at, completed_at,
        verified_at, verification_method, runner_version)
       VALUES (?, 'suitever_grounded_research_1_0_0', ?, 'completed', ?, ?, ?, ?, ?)`,
    )
    .run(
      submissionId,
      agentId,
      "2026-06-27T01:00:00.000Z",
      "2026-06-27T01:05:00.000Z",
      "2026-06-27T01:06:00.000Z",
      "bench-controlled-runner",
      "1.0.0",
    );

  let runIndex = 0;
  for (let repetition = 1; repetition <= 3; repetition++) {
    const repetitionId = `${submissionId}_rep_${repetition}`;
    sqlite
      .prepare(
        `INSERT INTO benchmark_repetitions
         (id, submission_id, repetition_index, status, started_at, completed_at)
         VALUES (?, ?, ?, 'completed', ?, ?)`,
      )
      .run(
        repetitionId,
        submissionId,
        repetition,
        "2026-06-27T01:00:00.000Z",
        "2026-06-27T01:05:00.000Z",
      );
    for (let caseIndex = 1; caseIndex <= 5; caseIndex++) {
      runIndex++;
      sqlite
        .prepare(
          `INSERT INTO benchmark_runs
           (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd,
            started_at, completed_at)
           VALUES (?, ?, ?, ?, 1, ?, 0.001, ?, ?)`,
        )
        .run(
          `${submissionId}_run_${runIndex}`,
          repetitionId,
          `gr-00${caseIndex}`,
          caseIndex === 5 ? 0.5 : 1,
          100 + (runIndex - 1) * 10,
          "2026-06-27T01:00:00.000Z",
          "2026-06-27T01:05:00.000Z",
        );
    }
  }
}

function withCache(env: Env, keys: string[]): Env {
  return {
    ...env,
    BASE_URL: "https://example.test",
    CACHE: {
      async get() {
        return null;
      },
      async put(key: string) {
        keys.push(key);
      },
    },
  } as unknown as Env;
}

function context(env: Env, card?: string) {
  return {
    env,
    req: {
      param(name: string) {
        if (name === "login") return "alice";
        if (name === "slug") return "researcher.png";
        return undefined;
      },
      query(name: string) {
        return name === "card" ? card : undefined;
      },
    },
  };
}

test("verified OG card uses trusted benchmark metrics and per-run cost", async () => {
  const sqlite = freshDb();
  try {
    seedUser(sqlite, { id: "user_a", login: "alice" });
    seedAgent(sqlite, {
      id: "agent_a",
      userId: "user_a",
      slug: "researcher",
      isPublic: 1,
    });
    seedVerifiedSubmission(sqlite, "agent_a", "submission_a");
    const cacheKeys: string[] = [];

    const response = await ogHandler(
      context(withCache(baseEnv(sqlite), cacheKeys), "verified") as any,
    );
    const svg = await response.text();

    assert.equal(response.status, 200);
    assert.match(svg, /verified benchmark result/);
    assert.match(svg, /Grounded Research Briefs v1\.0\.0/);
    assert.match(svg, />90%<|>90%<\/text>/);
    assert.match(svg, />15<|>15<\/text>/);
    assert.match(svg, />\$0\.0010<\/text>/);
    assert.doesNotMatch(svg, />\$0\.0150<\/text>/);
    assert.match(svg, /FULL COVERAGE/);
    assert.match(svg, /example\.test\/u\/alice\/researcher/);
    assert.deepEqual(cacheKeys, ["og:alice:researcher:verified"]);
  } finally {
    sqlite.close();
  }
});

test("verified OG card is honest when no trusted result exists", async () => {
  const sqlite = freshDb();
  try {
    seedUser(sqlite, { id: "user_a", login: "alice" });
    seedAgent(sqlite, {
      id: "agent_a",
      userId: "user_a",
      slug: "researcher",
      isPublic: 1,
    });

    const response = await ogHandler(
      context(withCache(baseEnv(sqlite), []), "verified") as any,
    );
    const svg = await response.text();

    assert.match(svg, /No verified benchmark result yet/);
    assert.match(svg, /not a controlled score/);
    assert.doesNotMatch(svg, /TOTAL COST|SUCCESS/);
  } finally {
    sqlite.close();
  }
});

test("lifetime and verified OG cards use separate cache entries", async () => {
  const sqlite = freshDb();
  try {
    seedUser(sqlite, { id: "user_a", login: "alice" });
    seedAgent(sqlite, {
      id: "agent_a",
      userId: "user_a",
      slug: "researcher",
      isPublic: 1,
    });
    const cacheKeys: string[] = [];
    const env = withCache(baseEnv(sqlite), cacheKeys);

    await ogHandler(context(env) as any);
    await ogHandler(context(env, "verified") as any);

    assert.deepEqual(cacheKeys, [
      "og:alice:researcher",
      "og:alice:researcher:verified",
    ]);
  } finally {
    sqlite.close();
  }
});
