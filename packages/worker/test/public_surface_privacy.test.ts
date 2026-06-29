import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { makeSessionCookie } from "../src/auth";
import { replayPage } from "../src/replay";
import { badgeHandler } from "../src/badge";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

function seedTask(sqlite: any, agentId: string, taskId: string): void {
  sqlite
    .prepare(
      `INSERT INTO tasks
         (id, agent_id, name, input, output, status, started_at, ended_at, eval_reasoning)
       VALUES (?, ?, 'sensitive-task', ?, ?, 'success', ?, ?, ?)`,
    )
    .run(
      taskId,
      agentId,
      JSON.stringify({ prompt: "TOP_SECRET_INPUT" }),
      JSON.stringify({ answer: "TOP_SECRET_OUTPUT" }),
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:01.000Z",
      "DERIVED_SECRET_REASONING",
    );
  sqlite
    .prepare(
      `INSERT INTO events (id, agent_id, task_id, kind, ts, data)
       VALUES (?, ?, ?, 'task.log', ?, ?)`,
    )
    .run(
      `event_${taskId}`,
      agentId,
      taskId,
      "2026-01-01T00:00:00.500Z",
      JSON.stringify({ label: "TOP_SECRET_EVENT_DATA", value: 1 }),
    );
}

function replayContext(opts: {
  env: Env;
  taskId: string;
  cookie?: string;
}) {
  let captured: { body: string; status: number } | null = null;
  return {
    c: {
      req: {
        param(name: string) {
          return name === "taskId" ? opts.taskId : undefined;
        },
        header(name: string) {
          return name.toLowerCase() === "cookie" ? opts.cookie : undefined;
        },
      },
      env: opts.env,
      html(body: string, status?: number) {
        captured = { body, status: status ?? 200 };
        return captured;
      },
    },
    result: () => captured!,
  };
}

function badgeContext(opts: {
  env: Env;
  login: string;
  slug: string;
  cookie?: string;
  card?: string;
}) {
  return {
    req: {
      param(name: string) {
        if (name === "login") return opts.login;
        if (name === "slug") return `${opts.slug}.svg`;
        return undefined;
      },
      header(name: string) {
        return name.toLowerCase() === "cookie" ? opts.cookie : undefined;
      },
      query(name: string) {
        return name === "card" ? opts.card : undefined;
      },
    },
    env: opts.env,
  };
}

function withBadgeCache(env: Env): Env {
  return {
    ...env,
    CACHE: {
      async get() {
        return null;
      },
      async put() {},
    },
  } as unknown as Env;
}

test("replay redacts hidden task input/output for owner and anonymous viewers", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "public-bot",
    isPublic: 1,
  });
  seedTask(sqlite, "agent_a", "task_a");
  const env = baseEnv(sqlite);
  const ownerCookie = await makeSessionCookie(env, "user_a");

  const anon = replayContext({ env, taskId: "task_a" });
  await replayPage(anon.c as any);
  assert.equal(anon.result().status, 200);
  assert.doesNotMatch(
    anon.result().body,
    /TOP_SECRET_INPUT|TOP_SECRET_OUTPUT|TOP_SECRET_EVENT_DATA|DERIVED_SECRET_REASONING/,
  );

  const owner = replayContext({
    env,
    taskId: "task_a",
    cookie: ownerCookie,
  });
  await replayPage(owner.c as any);
  assert.equal(owner.result().status, 200);
  assert.doesNotMatch(
    owner.result().body,
    /TOP_SECRET_INPUT|TOP_SECRET_OUTPUT|TOP_SECRET_EVENT_DATA|DERIVED_SECRET_REASONING/,
  );
});

test("replay never exposes a private agent through an owner cookie", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "private-bot",
    isPublic: 0,
  });
  seedTask(sqlite, "agent_a", "task_private");
  const env = baseEnv(sqlite);
  const ownerCookie = await makeSessionCookie(env, "user_a");

  for (const cookie of [undefined, ownerCookie]) {
    const view = replayContext({ env, taskId: "task_private", cookie });
    await replayPage(view.c as any);
    assert.equal(view.result().status, 404);
    assert.doesNotMatch(
      view.result().body,
      /TOP_SECRET_INPUT|TOP_SECRET_OUTPUT/,
    );
  }
});

test("badge renders public aggregate metrics identically for owner and anonymous viewers", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "public-bot",
    isPublic: 1,
  });
  const env = withBadgeCache(baseEnv(sqlite));
  const ownerCookie = await makeSessionCookie(env, "user_a");

  const anon = await badgeHandler(
    badgeContext({ env, login: "alice", slug: "public-bot" }) as any,
  );
  const owner = await badgeHandler(
    badgeContext({
      env,
      login: "alice",
      slug: "public-bot",
      cookie: ownerCookie,
    }) as any,
  );
  const [anonSvg, ownerSvg] = await Promise.all([anon.text(), owner.text()]);

  assert.equal(anon.status, 200);
  assert.equal(owner.status, 200);
  assert.equal(ownerSvg, anonSvg);
  assert.match(anonSvg, /public-bot/);
  assert.match(anonSvg, />12</);
});

test("badge never exposes private-agent metrics through an owner cookie", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_private",
    userId: "user_a",
    slug: "private-bot",
    isPublic: 0,
  });
  const env = withBadgeCache(baseEnv(sqlite));
  const ownerCookie = await makeSessionCookie(env, "user_a");

  for (const cookie of [undefined, ownerCookie]) {
    const response = await badgeHandler(
      badgeContext({
        env,
        login: "alice",
        slug: "private-bot",
        cookie,
      }) as any,
    );
    const svg = await response.text();
    assert.match(svg, /agent not found/);
    assert.doesNotMatch(svg, />12<|>75%<|\\$1\.25/);
  }
});

test("verified badge shows only trusted benchmark evidence", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "public-bot",
    isPublic: 1,
  });
  sqlite
    .prepare(
      `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at, completed_at,
        verified_at, verification_method, runner_version)
       VALUES (?, 'suitever_grounded_research_1_0_0', ?, 'completed', ?, ?, ?, ?, ?)`,
    )
    .run(
      "submission_a",
      "agent_a",
      "2026-06-29T10:00:00.000Z",
      "2026-06-29T10:05:00.000Z",
      "2026-06-29T10:06:00.000Z",
      "bench-controlled-runner",
      "1.0.0",
    );

  const verified = await badgeHandler(
    badgeContext({
      env: withBadgeCache(baseEnv(sqlite)),
      login: "alice",
      slug: "public-bot",
      card: "verified",
    }) as any,
  );
  const svg = await verified.text();
  assert.equal(verified.status, 200);
  assert.match(svg, /verified/);
  assert.match(svg, /Grounded Research Briefs v1\.0\.0/);
  assert.doesNotMatch(svg, /runs|success|cost/);
});
