import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/types";
import { makeSessionCookie } from "../src/auth";
import { profilePage } from "../src/profile";
import { getAgentStatsHandler } from "../src/agents_api";

/**
 * Drives profilePage() / getAgentStatsHandler() directly (no Hono app.fetch,
 * no Workers runtime) to prove the owner-vs-anonymous boundary holds at the
 * actual route handlers, not just the pure filterEvent/redact helpers.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  return sqlite;
}

// Minimal D1Database shim covering prepare().bind().first()/.all()/.run().
function makeFakeDB(sqlite: any) {
  return {
    prepare(sql: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          boundArgs = args;
          return stmt;
        },
        async first<T>(): Promise<T | null> {
          return (sqlite.prepare(sql).get(...boundArgs) ?? null) as T | null;
        },
        async all<T>(): Promise<{ results: T[] }> {
          return { results: sqlite.prepare(sql).all(...boundArgs) as T[] };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...boundArgs);
          return { meta: { changes: info.changes } };
        },
      };
      return stmt;
    },
  };
}

// Fake AgentStub — stats() echoes back whatever privacy filters the
// caller passed, so tests can assert on what the handler decided to request.
function makeFakeAgentNamespace() {
  return {
    idFromName(name: string) {
      return name;
    },
    get(_id: string) {
      return {
        async stats(filter?: {
          hideInputs?: boolean;
          hideOutputs?: boolean;
          hideEventData?: boolean;
        }) {
          return {
            p50_latency_ms: 0,
            p95_latency_ms: 0,
            recent_events: [],
            _requestedHideInputs: !!filter?.hideInputs,
            _requestedHideOutputs: !!filter?.hideOutputs,
            _requestedHideEventData: !!filter?.hideEventData,
          } as any;
        },
      };
    },
  };
}

function seedUserAndAgent(
  sqlite: any,
  opts: { userId: string; login: string; agentId: string; slug: string; isPublic: 1 | 0 },
) {
  sqlite
    .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
    .run(opts.userId, opts.userId, opts.login, `tok_${opts.userId}`);
  sqlite
    .prepare(
      `INSERT INTO agents (id, user_id, slug, display_name, is_public, hide_inputs, hide_outputs)
       VALUES (?, ?, ?, ?, ?, 1, 1)`,
    )
    .run(opts.agentId, opts.userId, opts.slug, opts.slug, opts.isPublic);
}

function makeEnv(sqlite: any): Env {
  return {
    DB: makeFakeDB(sqlite),
    AGENT: makeFakeAgentNamespace(),
    SESSION_SECRET: "test-secret",
  } as unknown as Env;
}

// Fake Hono Context covering only what profilePage()/getAgentStatsHandler()
// touch: req.param, req.header, env, html/json.
function makeContext(opts: { env: Env; params: Record<string, string>; cookie?: string }) {
  let captured: { body: unknown; status: number } | null = null;
  const c = {
    req: {
      param(name: string) {
        return opts.params[name];
      },
      header(name: string) {
        if (name.toLowerCase() === "cookie") return opts.cookie;
        return undefined;
      },
    },
    env: opts.env,
    html(body: string, status?: number) {
      captured = { body, status: status ?? 200 };
      return captured;
    },
    json(body: unknown, status?: number) {
      captured = { body, status: status ?? 200 };
      return captured;
    },
  };
  return { c, getCaptured: () => captured! };
}

test("anonymous viewer cannot load a private agent's profile", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 0 });
  const env = makeEnv(sqlite);

  const { c, getCaptured } = makeContext({ env, params: { login: "alice", slug: "bot" } });
  await profilePage(c as any);
  assert.equal(getCaptured().status, 404);
});

test("owner can preview their own private agent's profile and sees the preview banner", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 0 });
  const env = makeEnv(sqlite);
  const cookie = await makeSessionCookie(env, "user_a");

  const { c, getCaptured } = makeContext({ env, params: { login: "alice", slug: "bot" }, cookie });
  await profilePage(c as any);
  const result = getCaptured();
  assert.equal(result.status, 200);
  assert.match(result.body as string, /Private preview/);
});

test("a different signed-in user still cannot preview someone else's private agent", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 0 });
  seedUserAndAgent(sqlite, { userId: "user_b", login: "bob", agentId: "agent_b", slug: "other", isPublic: 1 });
  const env = makeEnv(sqlite);
  const cookie = await makeSessionCookie(env, "user_b");

  const { c, getCaptured } = makeContext({ env, params: { login: "alice", slug: "bot" }, cookie });
  await profilePage(c as any);
  assert.equal(getCaptured().status, 404);
});

test("public agent profile shows no preview banner for owner or anonymous viewers", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 1 });
  const env = makeEnv(sqlite);
  const ownerCookie = await makeSessionCookie(env, "user_a");

  const anon = makeContext({ env, params: { login: "alice", slug: "bot" } });
  await profilePage(anon.c as any);
  assert.doesNotMatch(anon.getCaptured().body as string, /Private preview/);

  const owner = makeContext({ env, params: { login: "alice", slug: "bot" }, cookie: ownerCookie });
  await profilePage(owner.c as any);
  assert.doesNotMatch(owner.getCaptured().body as string, /Private preview/);
});

test("public profile selects the verified share card when a trusted result exists", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, {
    userId: "user_a",
    login: "alice",
    agentId: "agent_a",
    slug: "bot",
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
      "2026-06-27T01:00:00.000Z",
      "2026-06-27T01:05:00.000Z",
      "2026-06-27T01:06:00.000Z",
      "bench-controlled-runner",
      "1.0.0",
    );
  const env = makeEnv(sqlite);

  const view = makeContext({
    env,
    params: { login: "alice", slug: "bot" },
  });
  await profilePage(view.c as any);
  const html = view.getCaptured().body as string;

  assert.match(html, /og\/alice\/bot\.png\?card=verified/);
  assert.match(html, /badge\/alice\/bot\.svg\?card=verified/);
  assert.match(html, /#verified-benchmarks/);
  assert.match(html, /Verified result card/);
  assert.match(html, /independently verified 2026-06-27/);
  assert.match(html, /result evidence →/);
  assert.match(html, /rerun recipe/);
  assert.match(html, /BENCH_RUNNER_TOKEN=…/);
  assert.match(html, /Canonical submission requires the trusted-runner token/);
});

test("public profile renders honest marketplace actions and safe deploy links", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, {
    userId: "user_a",
    login: "alice",
    agentId: "agent_a",
    slug: "bot",
    isPublic: 1,
  });
  seedUserAndAgent(sqlite, {
    userId: "user_b",
    login: "bob",
    agentId: "agent_b",
    slug: "rival",
    isPublic: 1,
  });
  sqlite
    .prepare("UPDATE agents SET repo_url = ? WHERE id = ?")
    .run("https://github.com/alice/bot.git?ignored=1", "agent_a");
  const env = makeEnv(sqlite);

  const view = makeContext({
    env,
    params: { login: "alice", slug: "bot" },
  });
  await profilePage(view.c as any);
  const html = view.getCaptured().body as string;

  assert.match(html, />Try<\/span>/);
  assert.match(html, /Use from Codex/);
  assert.match(html, /Use from Claude/);
  assert.match(
    html,
    /deploy\.workers\.cloudflare\.com\/\?url=https%3A%2F%2Fgithub\.com%2Falice%2Fbot/,
  );
  assert.match(html, />Fork &amp; Deploy<\/a>/);
  assert.match(html, /\/vs\/alice\/bot\/[^/"]+\/[^/"]+/);
  assert.match(html, />Challenge<\/a>/);
});

test("public profile never creates a deploy link from an unsafe repository URL", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, {
    userId: "user_a",
    login: "alice",
    agentId: "agent_a",
    slug: "bot",
    isPublic: 1,
  });
  sqlite
    .prepare("UPDATE agents SET repo_url = ? WHERE id = ?")
    .run("javascript:alert(1)", "agent_a");
  const env = makeEnv(sqlite);

  const view = makeContext({
    env,
    params: { login: "alice", slug: "bot" },
  });
  await profilePage(view.c as any);
  const html = view.getCaptured().body as string;

  assert.doesNotMatch(html, /deploy\.workers\.cloudflare\.com/);
  assert.doesNotMatch(html, /javascript:alert/);
  assert.match(html, />Fork &amp; Deploy<\/span>/);
});

test("stats endpoint requests filtered output for anonymous viewers, raw for the owner", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 1 });
  const env = makeEnv(sqlite);
  const ownerCookie = await makeSessionCookie(env, "user_a");

  const anon = makeContext({ env, params: { login: "alice", slug: "bot" } });
  await getAgentStatsHandler(anon.c as any);
  const anonBody = anon.getCaptured().body as { stats: any };
  assert.equal(anonBody.stats._requestedHideInputs, true);
  assert.equal(anonBody.stats._requestedHideOutputs, true);
  assert.equal(anonBody.stats._requestedHideEventData, true);

  const owner = makeContext({ env, params: { login: "alice", slug: "bot" }, cookie: ownerCookie });
  await getAgentStatsHandler(owner.c as any);
  const ownerBody = owner.getCaptured().body as { stats: any };
  assert.equal(ownerBody.stats._requestedHideInputs, false);
  assert.equal(ownerBody.stats._requestedHideOutputs, false);
  assert.equal(ownerBody.stats._requestedHideEventData, false);
});

test("stats endpoint hides a private agent from anonymous viewers entirely", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot", isPublic: 0 });
  const env = makeEnv(sqlite);

  const anon = makeContext({ env, params: { login: "alice", slug: "bot" } });
  await getAgentStatsHandler(anon.c as any);
  assert.equal(anon.getCaptured().status, 404);
});
