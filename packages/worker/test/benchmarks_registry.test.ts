import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/types";
import { getBenchmarkHandler, listBenchmarksHandler, benchmarksPage } from "../src/benchmarks";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return sqlite;
}

function fakeDb(sqlite: any) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          args = values;
          return statement;
        },
        async all<T>() {
          return { results: sqlite.prepare(sql).all(...args) as T[] };
        },
      };
      return statement;
    },
  };
}

function fakeContext(
  sqlite: any,
  params: Record<string, string> = {},
) {
  let captured: { body: any; status: number } | null = null;
  const context = {
    env: { DB: fakeDb(sqlite) } as unknown as Env,
    req: {
      param(name: string) {
        return params[name];
      },
      query(name: string) {
        return params[name];
      },
    },
    json(body: unknown, status = 200) {
      captured = { body, status };
      return captured;
    },
    html(body: string, status = 200) {
      captured = { body, status };
      return captured;
    },
  };
  return { context, response: () => captured! };
}

function seedAgent(sqlite: any, opts: {
  userId: string;
  login: string;
  agentId: string;
  slug: string;
  isPublic?: 0 | 1;
}) {
  sqlite
    .prepare("INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)")
    .run(opts.userId, opts.userId, opts.login, `token_${opts.userId}`);
  sqlite
    .prepare(
      `INSERT INTO agents (id, user_id, slug, display_name, is_public)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(opts.agentId, opts.userId, opts.slug, `${opts.slug} display`, opts.isPublic ?? 1);
}

function seedVerifiedSubmission(sqlite: any, agentId: string, submissionId: string) {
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

  const latencies = [100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 1000];
  let run = 0;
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
      run++;
      const runId = `${submissionId}_run_${run}`;
      sqlite
        .prepare(
          `INSERT INTO benchmark_runs
           (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd,
            started_at, completed_at)
           VALUES (?, ?, ?, ?, 1, ?, 0.001, ?, ?)`,
        )
        .run(
          runId,
          repetitionId,
          `gr-00${caseIndex}`,
          caseIndex === 5 ? 0.5 : 1,
          latencies[run - 1],
          "2026-06-27T01:00:00.000Z",
          "2026-06-27T01:05:00.000Z",
        );
      if (run === 1) {
        sqlite
          .prepare(
            `INSERT INTO benchmark_evidence
             (id, run_id, kind, content_digest, media_type, visibility, created_at)
             VALUES (?, ?, 'grader_report', ?, 'application/json', 'public', ?)`,
          )
          .run(
            "evidence_1",
            runId,
            "a".repeat(64),
            "2026-06-27T01:06:00.000Z",
          );
      }
    }
  }
}

test("migration seeds only the Grounded Research v1 contract metadata", () => {
  const sqlite = freshDb();
  try {
    const suite = sqlite.prepare("SELECT * FROM benchmark_suites").all();
    const versions = sqlite.prepare("SELECT * FROM benchmark_suite_versions").all() as any[];
    assert.equal(suite.length, 1);
    assert.equal((suite[0] as any).id, "grounded-research");
    assert.equal(versions.length, 1);
    assert.equal(versions[0].version, "1.0.0");
    assert.equal(versions[0].case_count, 5);
    assert.equal(versions[0].required_repetitions, 3);
    assert.equal(versions[0].grader_version, "1.0.0");
    assert.equal(versions[0].grader_is_deterministic, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM benchmark_submissions").get().count, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM benchmark_runs").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("public handlers report versioned measurement coverage, cost, latency, and verification", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, {
      userId: "user_public",
      login: "alice",
      agentId: "agent_public",
      slug: "researcher",
    });
    seedVerifiedSubmission(sqlite, "agent_public", "submission_public");

    const list = fakeContext(sqlite);
    await listBenchmarksHandler(list.context as any);
    assert.equal(list.response().status, 200);
    assert.equal(list.response().body.benchmarks.length, 1);

    const benchmark = list.response().body.benchmarks[0];
    assert.equal(benchmark.version.version, "1.0.0");
    assert.equal(benchmark.version.case_count, 5);
    assert.equal(benchmark.version.required_repetitions, 3);
    assert.equal(benchmark.version.grader.deterministic, true);
    assert.equal(benchmark.submissions.length, 1);

    const submission = benchmark.submissions[0];
    assert.equal(submission.measurement.score, 0.9);
    assert.equal(submission.measurement.score_ci95.lower, 0.9);
    assert.equal(submission.measurement.score_ci95.upper, 0.9);
    assert.equal(submission.measurement.sample_size, 15);
    assert.equal(submission.measurement.distinct_cases, 5);
    assert.equal(submission.measurement.completed_repetitions, 3);
    assert.equal(submission.measurement.coverage_complete, true);
    assert.equal(submission.measurement.cost_usd, 0.015);
    assert.equal(submission.measurement.latency_ms.median, 170);
    assert.equal(submission.measurement.latency_ms.p95, 1000);
    assert.equal(submission.verification.verified_at, "2026-06-27T01:06:00.000Z");
    assert.equal(submission.evidence.public_items, 1);
    assert.doesNotMatch(JSON.stringify(list.response().body), /winner|best|rank/i);

    const detail = fakeContext(sqlite, { suiteId: "grounded-research", version: "1.0.0" });
    await getBenchmarkHandler(detail.context as any);
    assert.equal(detail.response().body.benchmark.submissions[0].id, "submission_public");
  } finally {
    sqlite.close();
  }
});

test("public measurements exclude invalid grader runs and mark coverage incomplete", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, {
      userId: "user_invalid",
      login: "invalid-grader",
      agentId: "agent_invalid",
      slug: "researcher",
    });
    seedVerifiedSubmission(sqlite, "agent_invalid", "submission_invalid");
    sqlite
      .prepare("UPDATE benchmark_runs SET grader_valid = 0 WHERE id = ?")
      .run("submission_invalid_run_1");

    const list = fakeContext(sqlite);
    await listBenchmarksHandler(list.context as any);
    const submission = list.response().body.benchmarks[0].submissions[0];

    assert.equal(submission.measurement.sample_size, 14);
    assert.equal(submission.measurement.score, 0.8929);
    assert.equal(submission.measurement.coverage_complete, false);
    assert.deepEqual(submission.measurement.score_ci95, { lower: 0.9, upper: 0.9 });
  } finally {
    sqlite.close();
  }
});

test("public handlers exclude unverified submissions and private agents", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, {
      userId: "user_private",
      login: "private-owner",
      agentId: "agent_private",
      slug: "hidden",
      isPublic: 0,
    });
    seedVerifiedSubmission(sqlite, "agent_private", "submission_private");

    seedAgent(sqlite, {
      userId: "user_unverified",
      login: "bob",
      agentId: "agent_unverified",
      slug: "pending",
    });
    sqlite
      .prepare(
        `INSERT INTO benchmark_submissions
         (id, suite_version_id, agent_id, status, submitted_at)
         VALUES (?, 'suitever_grounded_research_1_0_0', ?, 'queued', ?)`,
      )
      .run("submission_unverified", "agent_unverified", "2026-06-27T02:00:00.000Z");

    const list = fakeContext(sqlite);
    await listBenchmarksHandler(list.context as any);
    assert.deepEqual(list.response().body.benchmarks[0].submissions, []);
  } finally {
    sqlite.close();
  }
});

test("score_ci95 is null when fewer than two scored runs are present", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, {
      userId: "user_single",
      login: "carol",
      agentId: "agent_single",
      slug: "lonely",
    });
    sqlite
      .prepare(
        `INSERT INTO benchmark_submissions
         (id, suite_version_id, agent_id, status, submitted_at, completed_at,
          verified_at, verification_method, runner_version)
         VALUES ('submission_single', 'suitever_grounded_research_1_0_0', 'agent_single', 'completed',
                 '2026-06-27T01:00:00.000Z', '2026-06-27T01:05:00.000Z', '2026-06-27T01:06:00.000Z',
                 'bench-controlled-runner', '1.0.0')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO benchmark_repetitions (id, submission_id, repetition_index, status, started_at, completed_at)
         VALUES ('rep_single_1', 'submission_single', 1, 'completed', '2026-06-27T01:00:00.000Z', '2026-06-27T01:05:00.000Z')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO benchmark_runs (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd, started_at, completed_at)
         VALUES ('run_single_1', 'rep_single_1', 'gr-001', 1, 1, 100, 0.001, '2026-06-27T01:00:00.000Z', '2026-06-27T01:05:00.000Z')`,
      )
      .run();

    const ctx = fakeContext(sqlite);
    await listBenchmarksHandler(ctx.context as any);
    const submission = ctx.response().body.benchmarks[0].submissions[0];
    assert.equal(submission.measurement.score, 1);
    assert.equal(submission.measurement.score_ci95, null);
  } finally {
    sqlite.close();
  }
});

test("benchmarksPage renders published suites, methodology metadata, and verified agents", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, {
      userId: "user_page",
      login: "dana",
      agentId: "agent_page",
      slug: "pager",
    });
    seedVerifiedSubmission(sqlite, "agent_page", "submission_page");

    const ctx = fakeContext(sqlite);
    await benchmarksPage(ctx.context as any);
    const html = ctx.response().body as string;
    assert.match(html, /Grounded Research Briefs/);
    assert.match(html, /Verified benchmarks/i);
    assert.match(html, /dana/);
    assert.match(html, /90%/);
    assert.match(html, /<table/);
    assert.match(html, /id="submission-submission_page"/);
    assert.match(html, /\/@dana\/pager#verified-benchmarks/);
  } finally {
    sqlite.close();
  }
});

test("benchmarksPage filters by ?type= and shows an honest empty state for categories with no suites", async () => {
  const sqlite = freshDb();
  try {
    seedAgent(sqlite, { userId: "user_page", login: "dana", agentId: "agent_page", slug: "pager" });
    seedVerifiedSubmission(sqlite, "agent_page", "submission_page");

    // grounded-research-v1 is seeded as task_type "research" — matching filter keeps it.
    const matching = fakeContext(sqlite, { type: "research" });
    await benchmarksPage(matching.context as any);
    assert.match(matching.response().body as string, /Grounded Research Briefs/);

    // A category with zero suites gets an honest empty state, not a silent all-suites fallback.
    const nonMatching = fakeContext(sqlite, { type: "coding" });
    await benchmarksPage(nonMatching.context as any);
    const emptyHtml = nonMatching.response().body as string;
    assert.doesNotMatch(emptyHtml, /Grounded Research Briefs/);
    assert.match(emptyHtml, /No published coding benchmark suites yet/);

    // An unrecognized type value is ignored rather than crashing or leaking as raw HTML.
    const bogus = fakeContext(sqlite, { type: "<script>" });
    await benchmarksPage(bogus.context as any);
    assert.match(bogus.response().body as string, /Grounded Research Briefs/);
  } finally {
    sqlite.close();
  }
});

test("detail handler returns 404 for unknown or unpublished contracts", async () => {
  const sqlite = freshDb();
  try {
    const missing = fakeContext(sqlite, { suiteId: "missing", version: "1.0.0" });
    await getBenchmarkHandler(missing.context as any);
    assert.equal(missing.response().status, 404);

    sqlite.prepare("UPDATE benchmark_suite_versions SET published_at = NULL").run();
    const unpublished = fakeContext(sqlite, { suiteId: "grounded-research", version: "1.0.0" });
    await getBenchmarkHandler(unpublished.context as any);
    assert.equal(unpublished.response().status, 404);
  } finally {
    sqlite.close();
  }
});
