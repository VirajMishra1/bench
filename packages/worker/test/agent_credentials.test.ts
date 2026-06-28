import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/types";
import { ingestHandler } from "../src/ingest";
import { mintAgentIngestKey } from "../src/auth";
import { resolveAuthedUser, csrfOk } from "../src/request_auth";

/**
 * Drives ingestHandler() directly against a fake D1 + fake AGENT/CACHE/
 * INGEST_RATE_LIMITER bindings to prove per-agent (bka_) ingest keys are
 * scoped to exactly one agent and stop working once revoked, alongside
 * the account-wide (bk_) token path they sit next to. Also covers the
 * resolveAuthedUser/csrfOk helpers requireUser is built on (index.ts can't
 * be imported under plain tsx — it pulls in cloudflare:workers via
 * `export { AgentDO } from "./do/agent"`).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  return sqlite;
}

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
    async batch(stmts: Array<{ sql: string; bind: (...a: unknown[]) => any }>) {
      // persistEvents() builds statements via prepare(sql).bind(...) without
      // calling .run() itself — batch() receives those bound statements.
      return (stmts as any[]).map((s) => s._run());
    },
  };
}

// persistEvents calls env.DB.batch(all) where `all` are the *return values*
// of prepare().bind(...) — i.e. the `stmt` objects above. Give them a way
// for batch() to actually execute against sqlite.
function makeFakeDBForIngest(sqlite: any) {
  return {
    prepare(sql: string) {
      let boundArgs: unknown[] = [];
      const stmt: any = {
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
        _run() {
          const info = sqlite.prepare(sql).run(...boundArgs);
          return { meta: { changes: info.changes } };
        },
      };
      return stmt;
    },
    async batch(stmts: any[]) {
      return stmts.map((s) => s._run());
    },
  };
}

function seedUserAndAgent(
  sqlite: any,
  opts: { userId: string; login: string; agentId: string; slug: string },
) {
  const existing = sqlite.prepare(`SELECT id FROM users WHERE id = ?`).get(opts.userId);
  if (!existing) {
    sqlite
      .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
      .run(opts.userId, opts.userId, opts.login, `tok_${opts.userId}`);
  }
  sqlite
    .prepare(
      `INSERT INTO agents (id, user_id, slug, display_name, is_public, hide_inputs, hide_outputs)
       VALUES (?, ?, ?, ?, 1, 1, 1)`,
    )
    .run(opts.agentId, opts.userId, opts.slug, opts.slug);
}

function makeEnv(sqlite: any): Env {
  return {
    DB: makeFakeDBForIngest(sqlite),
    AGENT: {
      idFromName(name: string) {
        return name;
      },
      get(_id: string) {
        return { async rpc() {} };
      },
    },
    CACHE: {
      async get() {
        return null;
      },
      async put() {},
    },
    INGEST_RATE_LIMITER: {
      async limit() {
        return { success: true };
      },
    },
    EVAL_RATE_LIMITER: {
      async limit() {
        return { success: true };
      },
    },
  } as unknown as Env;
}

function makeIngestContext(opts: { env: Env; headers: Record<string, string>; body: unknown }) {
  let captured: { body: unknown; status: number } | null = null;
  const raw = new Request("https://bench.example/ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...opts.headers },
    body: JSON.stringify(opts.body),
  });
  const c = {
    req: {
      raw,
      header(name: string) {
        const key = Object.keys(opts.headers).find((h) => h.toLowerCase() === name.toLowerCase());
        return key ? opts.headers[key] : undefined;
      },
      async json() {
        return opts.body;
      },
    },
    env: opts.env,
    executionCtx: { waitUntil(_p: Promise<unknown>) {} },
    json(body: unknown, status?: number) {
      captured = { body, status: status ?? 200 };
      return captured;
    },
  };
  return { c, response: () => captured, status: () => captured?.status ?? 204 };
}

async function callIngest(env: Env, headers: Record<string, string>, body: unknown) {
  const { c } = makeIngestContext({ env, headers, body });
  const res = await ingestHandler(c as any);
  return res;
}

test("a per-agent ingest key writes events for the agent it was minted for", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot" });
  const { token, hash, suffix } = await mintAgentIngestKey();
  sqlite
    .prepare("UPDATE agents SET ingest_key_hash = ?, ingest_key_suffix = ? WHERE id = ?")
    .run(hash, suffix, "agent_a");
  const env = makeEnv(sqlite);

  const res = await callIngest(
    env,
    { "X-Bench-Key": token },
    { agent_slug: "bot", events: [{ id: "evt-1", kind: "task.start", task_id: "t1", ts: "2026-06-27T00:00:00.000Z" }] },
  );
  assert.equal(res.status, 204);

  const event = sqlite.prepare("SELECT * FROM events WHERE id = ?").get("evt-1") as any;
  assert.ok(event, "event should have been persisted under agent_a");
  assert.equal(event.agent_id, "agent_a");
});

test("a per-agent ingest key is rejected for any other agent_slug", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot" });
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_b", slug: "other-bot" });
  const { token, hash, suffix } = await mintAgentIngestKey();
  sqlite
    .prepare("UPDATE agents SET ingest_key_hash = ?, ingest_key_suffix = ? WHERE id = ?")
    .run(hash, suffix, "agent_a");
  const env = makeEnv(sqlite);

  const { c, status, response } = makeIngestContext({
    env,
    headers: { "X-Bench-Key": token },
    body: { agent_slug: "other-bot", events: [{ id: "evt-2", kind: "task.start", task_id: "t2", ts: "2026-06-27T00:00:00.000Z" }] },
  });
  await ingestHandler(c as any);
  assert.equal(status(), 403);
  assert.match((response()!.body as any).error, /scoped to a different agent/);
});

test("a revoked per-agent ingest key is rejected outright", async () => {
  const sqlite = freshDb();
  seedUserAndAgent(sqlite, { userId: "user_a", login: "alice", agentId: "agent_a", slug: "bot" });
  const { token, hash, suffix } = await mintAgentIngestKey();
  sqlite
    .prepare(
      "UPDATE agents SET ingest_key_hash = ?, ingest_key_suffix = ?, ingest_key_revoked_at = ? WHERE id = ?",
    )
    .run(hash, suffix, "2026-06-27T00:00:00.000Z", "agent_a");
  const env = makeEnv(sqlite);

  const { c, status } = makeIngestContext({
    env,
    headers: { "X-Bench-Key": token },
    body: { agent_slug: "bot", events: [{ id: "evt-3", kind: "task.start", task_id: "t3", ts: "2026-06-27T00:00:00.000Z" }] },
  });
  await ingestHandler(c as any);
  assert.equal(status(), 401);
});

test("an account bk_ token still auto-creates agents (unaffected by agent-key path)", async () => {
  const sqlite = freshDb();
  sqlite
    .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
    .run("user_a", "user_a", "alice", "acct-token-hash");
  // getUserByToken hashes the raw token and compares — seed the hash of a
  // known raw token so we can present that raw token in the header.
  const { sha256 } = await import("../src/auth");
  const rawToken = "bk_testaccounttoken";
  const hash = await sha256(rawToken);
  sqlite.prepare("UPDATE users SET api_token = ? WHERE id = ?").run(hash, "user_a");
  const env = makeEnv(sqlite);

  const res = await callIngest(
    env,
    { "X-Bench-Key": rawToken },
    { agent_slug: "brand-new-agent", events: [{ id: "evt-4", kind: "task.start", task_id: "t4", ts: "2026-06-27T00:00:00.000Z" }] },
  );
  assert.equal(res.status, 204);

  const agent = sqlite.prepare("SELECT * FROM agents WHERE slug = ?").get("brand-new-agent") as any;
  assert.ok(agent, "account token should still auto-create a new agent");
  assert.equal(agent.user_id, "user_a");
});

test("resolveAuthedUser prefers cookie over token, and falls back to token", async () => {
  const sqlite = freshDb();
  sqlite
    .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
    .run("user_a", "user_a", "alice", "irrelevant");
  const { sha256, makeSessionCookie } = await import("../src/auth");
  const env = { DB: makeFakeDBForIngest(sqlite), SESSION_SECRET: "test-secret" } as unknown as Env;

  const rawToken = "bk_sometoken";
  const hash = await sha256(rawToken);
  sqlite.prepare("UPDATE users SET api_token = ? WHERE id = ?").run(hash, "user_a");
  (env as any).CACHE = { async get() { return null; }, async put() {} };

  const cookie = await makeSessionCookie(env, "user_a");
  const viaCookie = await resolveAuthedUser(env, `bench_session=${cookie.split("bench_session=")[1].split(";")[0]}`, null);
  assert.equal(viaCookie?.viaCookie, true);

  const viaToken = await resolveAuthedUser(env, null, rawToken);
  assert.equal(viaToken?.viaCookie, false);
  assert.equal(viaToken?.user.id, "user_a");

  const viaNeither = await resolveAuthedUser(env, null, null);
  assert.equal(viaNeither, null);
});

test("session cookies expire server-side and reject tampered signatures", async () => {
  const sqlite = freshDb();
  sqlite
    .prepare(`INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)`)
    .run("user_a", "user_a", "alice", "irrelevant");
  const { getUserFromCookies, makeSessionCookie } = await import("../src/auth");
  const env = { DB: makeFakeDBForIngest(sqlite), SESSION_SECRET: "test-secret" } as unknown as Env;
  const originalNow = Date.now;

  try {
    const issuedAt = Date.UTC(2026, 5, 28);
    Date.now = () => issuedAt;
    const cookie = await makeSessionCookie(env, "user_a");
    const value = cookie.split("bench_session=")[1].split(";")[0];
    const tamperedValue = `${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}`;

    assert.equal((await getUserFromCookies(env, `bench_session=${value}`))?.id, "user_a");
    assert.equal(await getUserFromCookies(env, `bench_session=${tamperedValue}`), null);

    Date.now = () => issuedAt + (31 * 24 * 60 * 60 * 1000);
    assert.equal(await getUserFromCookies(env, `bench_session=${value}`), null);
  } finally {
    Date.now = originalNow;
    sqlite.close();
  }
});

test("csrfOk requires a matching Origin on mutating verbs for cookie auth, exempts GET", () => {
  assert.equal(csrfOk("GET", undefined, "https://bench.example"), true, "GET is never CSRF-checked");
  assert.equal(csrfOk("POST", "https://bench.example", "https://bench.example"), true);
  assert.equal(csrfOk("POST", "https://evil.example", "https://bench.example"), false);
  assert.equal(csrfOk("PATCH", undefined, "https://bench.example"), false, "missing Origin must fail closed");
  assert.equal(csrfOk("DELETE", "https://evil.example", "https://bench.example"), false);
});
