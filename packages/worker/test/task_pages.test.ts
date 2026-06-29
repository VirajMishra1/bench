import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { taskAgentsPage, taskSitemapSlugs } from "../src/task_pages";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

function context(env: Env, task: string) {
  let response: {
    body: string;
    status: number;
    headers?: Record<string, string>;
  } | null = null;
  return {
    value: {
      env: { ...env, BASE_URL: "https://example.test" },
      req: {
        param(name: string) {
          return name === "task" ? task : undefined;
        },
      },
      html(
        body: string,
        status = 200,
        headers?: Record<string, string>,
      ) {
        response = { body, status, headers };
        return response;
      },
    },
    response: () => response!,
  };
}

function seedVerifiedResult(sqlite: any): void {
  sqlite
    .prepare(
      `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at, completed_at,
        verified_at, verification_method, runner_version)
       VALUES (
         'submission_research', 'suitever_grounded_research_1_0_0',
         'agent_research', 'completed', ?, ?, ?, 'bench-controlled-runner', '1.0.0'
       )`,
    )
    .run(
      "2026-06-29T10:00:00.000Z",
      "2026-06-29T10:05:00.000Z",
      "2026-06-29T10:06:00.000Z",
    );
  sqlite
    .prepare(
      `INSERT INTO benchmark_repetitions
       (id, submission_id, repetition_index, status, started_at, completed_at)
       VALUES ('rep_research', 'submission_research', 1, 'completed', ?, ?)`,
    )
    .run("2026-06-29T10:00:00.000Z", "2026-06-29T10:05:00.000Z");
  sqlite
    .prepare(
      `INSERT INTO benchmark_runs
       (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd,
        started_at, completed_at)
       VALUES ('run_research', 'rep_research', 'gr-001', 0.8, 1, 120, 0.003, ?, ?)`,
    )
    .run("2026-06-29T10:00:00.000Z", "2026-06-29T10:05:00.000Z");
}

test("research page separates verified evidence from owner telemetry", async () => {
  const sqlite = freshDb();
  try {
    seedUser(sqlite, { id: "user_research", login: "alice" });
    seedAgent(sqlite, {
      id: "agent_research",
      userId: "user_research",
      slug: "researcher",
      isPublic: 1,
    });
    sqlite
      .prepare(
        `UPDATE agents
         SET category = 'research', model = 'model-r', framework = 'custom',
             description = 'Grounded research specialist'
         WHERE id = 'agent_research'`,
      )
      .run();

    seedUser(sqlite, { id: "user_coding", login: "bob" });
    seedAgent(sqlite, {
      id: "agent_coding",
      userId: "user_coding",
      slug: "coder",
      isPublic: 1,
    });
    sqlite
      .prepare("UPDATE agents SET category = 'coding' WHERE id = 'agent_coding'")
      .run();
    seedVerifiedResult(sqlite);

    const page = context(baseEnv(sqlite), "research");
    await taskAgentsPage(page.value as any);
    const { body, status, headers } = page.response();

    assert.equal(status, 200);
    assert.equal(headers?.["Cache-Control"], "public, max-age=300");
    assert.match(body, /<link rel="canonical" href="https:\/\/example\.test\/agents\/research"/);
    assert.match(body, /application\/ld\+json/);
    assert.match(body, /Grounded Research Briefs v1\.0\.0/);
    assert.match(body, /Controlled result/);
    assert.match(body, />80%<\/strong>/);
    assert.match(body, /Owner telemetry · context only/);
    assert.match(body, /@alice\/researcher/);
    assert.doesNotMatch(body, /@bob\/coder/);
    assert.doesNotMatch(body, /name="robots" content="noindex/);
    assert.doesNotMatch(body, /overall winner|best agent/i);
  } finally {
    sqlite.close();
  }
});

test("empty task pages are useful but noindex until supply or a contract exists", async () => {
  const sqlite = freshDb();
  try {
    const page = context(baseEnv(sqlite), "travel");
    await taskAgentsPage(page.value as any);
    const { body, status } = page.response();

    assert.equal(status, 200);
    assert.match(body, /name="robots" content="noindex,follow"/);
    assert.match(body, /has not published a controlled travel benchmark contract/);
    assert.match(body, /No listed travel agent profiles yet/);
  } finally {
    sqlite.close();
  }
});

test("unknown task pages return a noindex 404", async () => {
  const sqlite = freshDb();
  try {
    const page = context(baseEnv(sqlite), "anything-goes");
    await taskAgentsPage(page.value as any);
    assert.equal(page.response().status, 404);
    assert.match(page.response().body, /name="robots" content="noindex"/);
  } finally {
    sqlite.close();
  }
});

test("sitemap includes benchmark-backed tasks and categories with public supply", () => {
  assert.deepEqual(taskSitemapSlugs([]), []);
  assert.deepEqual(taskSitemapSlugs([], ["grounded-research"]), ["research"]);
  assert.deepEqual(
    taskSitemapSlugs(["coding", "travel", "coding"]),
    ["coding", "travel"],
  );
});
