import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { makeSessionCookie, sha256 } from "../src/auth";
import {
  approveInvocationHandler,
  createRemoteInvocationHandler,
  fetchWithTimeout,
  listPendingInvocationsHandler,
  readBoundedResponse,
  rejectInvocationHandler,
} from "../src/remote_invocation";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

const manifest = {
  schema_version: "1",
  description: "Research agent",
  skills: [
    {
      id: "research",
      name: "Research",
      description: "Research a question.",
      tags: ["research"],
      input_modes: ["application/json"],
      output_modes: ["application/json"],
      examples: [],
    },
  ],
  interfaces: [{ protocol: "https", url: "https://agent.example.com/invoke" }],
};

function seedGateway(
  sqlite: any,
  opts: {
    mode: "disabled" | "approval" | "allowlist" | "public_quota";
    allowed?: string[];
    quota?: number;
    interfaces?: Array<{ protocol: "https" | "a2a" | "mcp"; url: string }>;
  },
): void {
  seedUser(sqlite, { id: "user_owner", login: "owner" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_owner",
    slug: "bot",
    isPublic: 1,
  });
  const value = {
    ...manifest,
    interfaces: opts.interfaces ?? manifest.interfaces,
  };
  sqlite
    .prepare(
      `INSERT INTO agent_capability_manifests
         (id, agent_id, version, schema_version, manifest_json, created_at)
       VALUES ('manifest_a', 'agent_a', 1, '1', ?, ?)`,
    )
    .run(JSON.stringify(value), "2026-06-27T00:00:00.000Z");
  sqlite
    .prepare(
      `INSERT INTO agent_invocation_policies
         (agent_id, mode, allowed_caller_ids, public_daily_quota, approval_message, updated_at)
       VALUES ('agent_a', ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.mode,
      JSON.stringify(opts.allowed ?? []),
      opts.quota ?? 0,
      opts.mode === "approval" ? "Owner approval required." : null,
      "2026-06-27T00:00:00.000Z",
    );
}

function gatewayEnv(sqlite: any): Env {
  return {
    ...baseEnv(sqlite),
    CACHE: {
      async get() {
        return null;
      },
      async put() {},
    },
  } as unknown as Env;
}

function gatewayContext(opts: {
  env: Env;
  body?: unknown;
  idempotencyKey?: string;
  cookie?: string;
  token?: string;
}) {
  let captured: { body: any; status: number } | null = null;
  const rawBody = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.token) headers["X-Bench-Key"] = opts.token;
  const raw = new Request("https://bench.example/api/agents/owner/bot/invoke", {
    method: "POST",
    headers,
    body: rawBody,
  });
  return {
    c: {
      req: {
        raw,
        param(name: string) {
          if (name === "login") return "owner";
          if (name === "slug") return "bot";
          return undefined;
        },
        header(name: string) {
          return raw.headers.get(name) ?? undefined;
        },
      },
      env: opts.env,
      json(body: unknown, status = 200) {
        captured = { body, status };
        return new Response(JSON.stringify(body), { status });
      },
    },
    response: () => captured!,
  };
}

function ownerContext(opts: {
  env: Env;
  userId: string;
  slug?: string;
  invocationId?: string;
}) {
  let captured: { body: any; status: number } | null = null;
  const user = {
    id: opts.userId,
    github_id: opts.userId,
    github_login: opts.userId,
    avatar_url: null,
    api_token: `token_${opts.userId}`,
    created_at: "2026-06-27T00:00:00.000Z",
  };
  return {
    c: {
      env: opts.env,
      get(name: string) {
        return name === "user" ? user : undefined;
      },
      req: {
        param(name: string) {
          if (name === "slug") return opts.slug ?? "bot";
          if (name === "invocationId") return opts.invocationId;
          return undefined;
        },
      },
      json(body: unknown, status = 200) {
        captured = { body, status };
        return new Response(JSON.stringify(body), { status });
      },
    },
    response: () => captured!,
  };
}

const key = (suffix: string) => `invoke-key-${suffix.padEnd(16, "x")}`;

test("production handler fails closed without a policy-enforced egress binding", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "public_quota", quota: 10 });
  const handler = createRemoteInvocationHandler();
  const request = gatewayContext({
    env: gatewayEnv(sqlite),
    idempotencyKey: key("no-egress"),
    body: { skill: "research", input: { q: "hello" } },
  });

  await handler(request.c as any);
  assert.equal(request.response().status, 503);
  assert.equal(
    request.response().body.code,
    "remote_invocation_egress_unavailable",
  );
  const invocationCount = sqlite
    .prepare("SELECT COUNT(*) AS count FROM remote_agent_invocations")
    .get() as { count: number };
  assert.equal(invocationCount.count, 0);
});

test("production handler dispatches exclusively through the egress binding", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "public_quota", quota: 10 });
  let egressFetches = 0;
  const env = {
    ...gatewayEnv(sqlite),
    EGRESS: {
      async fetch() {
        egressFetches += 1;
        return new Response(JSON.stringify({ result: "ok" }), {
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  } as unknown as Env;
  const handler = createRemoteInvocationHandler();
  const request = gatewayContext({
    env,
    idempotencyKey: key("bound-egress"),
    body: { skill: "research", input: { q: "hello" } },
  });

  await handler(request.c as any);
  assert.equal(request.response().status, 200);
  assert.equal(request.response().body.status, "succeeded");
  assert.equal(egressFetches, 1);
});

test("disabled policy denies before dispatch", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "disabled" });
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response("{}");
    },
  });
  const request = gatewayContext({
    env: gatewayEnv(sqlite),
    idempotencyKey: key("disabled"),
    body: { skill: "research", input: { q: "hello" } },
  });

  await handler(request.c as any);
  assert.equal(request.response().status, 403);
  assert.equal(fetches, 0);
});

test("approval requires authentication, creates pending state, and never fetches", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "approval" });
  seedUser(sqlite, { id: "user_caller", login: "caller" });
  const env = gatewayEnv(sqlite);
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response("{}");
    },
    now: () => "2026-06-27T12:00:00.000Z",
  });

  const anonymous = gatewayContext({
    env,
    idempotencyKey: key("approval-anon"),
    body: { skill: "research", input: { q: "hello" } },
  });
  await handler(anonymous.c as any);
  assert.equal(anonymous.response().status, 401);

  const cookie = await makeSessionCookie(env, "user_caller");
  const approved = gatewayContext({
    env,
    cookie,
    idempotencyKey: key("approval-user"),
    body: { skill: "research", input: { api_key: "do-not-store" } },
  });
  await handler(approved.c as any);
  assert.equal(approved.response().status, 202);
  assert.equal(approved.response().body.status, "pending_approval");
  assert.equal(fetches, 0);

  const replay = gatewayContext({
    env,
    cookie,
    idempotencyKey: key("approval-user"),
    body: { skill: "research", input: { api_key: "do-not-store" } },
  });
  await handler(replay.c as any);
  assert.equal(replay.response().status, 202);
  assert.equal(replay.response().body.replayed, true);
  assert.equal(fetches, 0);

  const row = sqlite
    .prepare("SELECT status, input_json FROM remote_agent_invocations")
    .get() as any;
  assert.equal(row.status, "pending_approval");
  assert.deepEqual(JSON.parse(row.input_json), { api_key: "[REDACTED]" });
  assert.equal(
    (sqlite.prepare("SELECT count(*) AS c FROM remote_invocation_evidence").get() as any).c,
    0,
  );
});

test("owner approval exposes only redacted input and dispatches on exact fresh re-submit", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "approval" });
  seedUser(sqlite, { id: "user_caller", login: "caller" });
  const env = gatewayEnv(sqlite);
  const cookie = await makeSessionCookie(env, "user_caller");
  const calls: any[] = [];
  const handler = createRemoteInvocationHandler({
    fetcher: async (_url, init) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ result: "approved" }), {
        headers: { "Content-Type": "application/json" },
      });
    },
    now: () => "2026-06-27T12:00:00.000Z",
  });
  const invocationKey = key("approval-operational");
  const rawBody = {
    skill: "research",
    input: { question: "private question", password: "raw-only-secret" },
  };

  const initial = gatewayContext({
    env,
    cookie,
    idempotencyKey: invocationKey,
    body: rawBody,
  });
  await handler(initial.c as any);
  const invocationId = initial.response().body.invocation_id;
  assert.equal(initial.response().body.status, "pending_approval");
  assert.equal(calls.length, 0);

  const pending = ownerContext({ env, userId: "user_owner" });
  await listPendingInvocationsHandler(pending.c as any);
  assert.equal(pending.response().body.requests.length, 1);
  assert.deepEqual(pending.response().body.requests[0].input, {
    question: "private question",
    password: "[REDACTED]",
  });
  assert.doesNotMatch(JSON.stringify(pending.response().body), /raw-only-secret/);

  const approve = ownerContext({
    env,
    userId: "user_owner",
    invocationId,
  });
  await approveInvocationHandler(approve.c as any);
  assert.equal(approve.response().status, 200);
  assert.equal(approve.response().body.invocation.status, "approved");
  assert.equal(calls.length, 0);

  const changed = gatewayContext({
    env,
    cookie,
    idempotencyKey: invocationKey,
    body: {
      skill: "research",
      input: { question: "changed", password: "raw-only-secret" },
    },
  });
  await handler(changed.c as any);
  assert.equal(changed.response().status, 409);
  assert.equal(calls.length, 0);

  const resubmitted = gatewayContext({
    env,
    cookie,
    idempotencyKey: invocationKey,
    body: rawBody,
  });
  await handler(resubmitted.c as any);
  assert.equal(resubmitted.response().status, 200);
  assert.equal(resubmitted.response().body.status, "succeeded");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].input, rawBody.input);

  const stored = sqlite
    .prepare("SELECT status, input_json FROM remote_agent_invocations WHERE id = ?")
    .get(invocationId) as any;
  assert.equal(stored.status, "succeeded");
  assert.doesNotMatch(stored.input_json, /raw-only-secret/);
  assert.deepEqual(JSON.parse(stored.input_json), {
    question: "private question",
    password: "[REDACTED]",
  });
});

test("rejection is terminal and approval decisions are owner-scoped", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "approval" });
  seedUser(sqlite, { id: "user_caller", login: "caller" });
  seedUser(sqlite, { id: "user_other_owner", login: "other" });
  seedAgent(sqlite, {
    id: "agent_other",
    userId: "user_other_owner",
    slug: "other-bot",
    isPublic: 1,
  });
  const env = gatewayEnv(sqlite);
  const cookie = await makeSessionCookie(env, "user_caller");
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response("{}");
    },
    now: () => "2026-06-27T12:00:00.000Z",
  });
  const body = { skill: "research", input: { question: "reject me" } };
  const invocationKey = key("approval-reject");
  const initial = gatewayContext({
    env,
    cookie,
    idempotencyKey: invocationKey,
    body,
  });
  await handler(initial.c as any);
  const invocationId = initial.response().body.invocation_id;

  const otherOwner = ownerContext({
    env,
    userId: "user_other_owner",
    slug: "other-bot",
    invocationId,
  });
  await approveInvocationHandler(otherOwner.c as any);
  assert.equal(otherOwner.response().status, 404);

  const reject = ownerContext({
    env,
    userId: "user_owner",
    invocationId,
  });
  await rejectInvocationHandler(reject.c as any);
  assert.equal(reject.response().body.invocation.status, "rejected");

  const approveAfterReject = ownerContext({
    env,
    userId: "user_owner",
    invocationId,
  });
  await approveInvocationHandler(approveAfterReject.c as any);
  assert.equal(approveAfterReject.response().status, 409);

  const resubmitted = gatewayContext({
    env,
    cookie,
    idempotencyKey: invocationKey,
    body,
  });
  await handler(resubmitted.c as any);
  assert.equal(resubmitted.response().status, 403);
  assert.equal(resubmitted.response().body.status, "rejected");
  assert.equal(fetches, 0);
});

test("allowlist accepts cookie or X-Bench-Key auth and forwards no credentials", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "allowlist", allowed: ["user_caller"] });
  seedUser(sqlite, { id: "user_caller", login: "caller" });
  const token = `bk_${"a".repeat(32)}`;
  sqlite
    .prepare("UPDATE users SET api_token = ? WHERE id = 'user_caller'")
    .run(await sha256(token));
  const env = gatewayEnv(sqlite);
  const calls: Array<{ url: string; init: RequestInit; body: any }> = [];
  const handler = createRemoteInvocationHandler({
    fetcher: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true, token: "upstream-secret" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    now: () => "2026-06-27T12:00:00.000Z",
  });

  const cookie = await makeSessionCookie(env, "user_caller");
  const cookieRequest = gatewayContext({
    env,
    cookie,
    idempotencyKey: key("allow-cookie"),
    body: { skill: "research", input: { q: "cookie auth" } },
  });
  await handler(cookieRequest.c as any);
  assert.equal(cookieRequest.response().status, 200);

  const tokenRequest = gatewayContext({
    env,
    token,
    idempotencyKey: key("allow-token"),
    body: { skill: "research", input: { q: "token auth" } },
  });
  await handler(tokenRequest.c as any);
  assert.equal(tokenRequest.response().status, 200);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, "https://agent.example.com/invoke");
    assert.equal(call.init.redirect, "manual");
    const headers = new Headers(call.init.headers);
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("x-bench-key"), null);
    assert.deepEqual(Object.keys(call.body).sort(), ["input", "invocation_id", "skill"]);
  }

  assert.deepEqual(cookieRequest.response().body.output, {
    ok: true,
    token: "[REDACTED]",
  });
  const evidence = sqlite
    .prepare("SELECT output_json FROM remote_invocation_evidence LIMIT 1")
    .get() as any;
  assert.doesNotMatch(evidence.output_json, /upstream-secret/);
});

test("allowlist rejects an authenticated caller who is not listed", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "allowlist", allowed: ["user_friend"] });
  seedUser(sqlite, { id: "user_outsider", login: "outsider" });
  const env = gatewayEnv(sqlite);
  const cookie = await makeSessionCookie(env, "user_outsider");
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response("{}");
    },
  });
  const request = gatewayContext({
    env,
    cookie,
    idempotencyKey: key("outsider"),
    body: { skill: "research", input: {} },
  });

  await handler(request.c as any);
  assert.equal(request.response().status, 403);
  assert.equal(fetches, 0);
});

test("public quota is atomic per day and idempotent replays do not consume twice", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "public_quota", quota: 1 });
  const env = gatewayEnv(sqlite);
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response(JSON.stringify({ result: "ok" }), {
        headers: { "Content-Type": "application/json" },
      });
    },
    now: () => "2026-06-27T12:00:00.000Z",
  });
  const body = { skill: "research", input: { q: "same" } };

  const first = gatewayContext({
    env,
    idempotencyKey: key("quota-one"),
    body,
  });
  await handler(first.c as any);
  assert.equal(first.response().status, 200);

  const replay = gatewayContext({
    env,
    idempotencyKey: key("quota-one"),
    body,
  });
  await handler(replay.c as any);
  assert.equal(replay.response().status, 200);
  assert.equal(replay.response().body.replayed, true);

  const exhausted = gatewayContext({
    env,
    idempotencyKey: key("quota-two"),
    body: { skill: "research", input: { q: "new" } },
  });
  await handler(exhausted.c as any);
  assert.equal(exhausted.response().status, 429);
  assert.equal(exhausted.response().body.status, "rejected_quota");
  assert.equal(fetches, 1);
  assert.equal(
    (sqlite.prepare("SELECT used FROM remote_invocation_daily_quota").get() as any).used,
    1,
  );

  const conflict = gatewayContext({
    env,
    idempotencyKey: key("quota-one"),
    body: { skill: "research", input: { q: "changed" } },
  });
  await handler(conflict.c as any);
  assert.equal(conflict.response().status, 409);
});

test("gateway rejects missing skills, non-HTTPS protocol declarations, and oversized input", async () => {
  for (const scenario of [
    {
      interfaces: undefined,
      body: { skill: "missing", input: {} },
      expected: 400,
    },
    {
      interfaces: [{ protocol: "a2a" as const, url: "https://agent.example.com/a2a" }],
      body: { skill: "research", input: {} },
      expected: 422,
    },
    {
      interfaces: undefined,
      body: { skill: "research", input: "x".repeat(33 * 1024) },
      expected: 413,
    },
  ]) {
    const sqlite = freshDb();
    seedGateway(sqlite, {
      mode: "public_quota",
      quota: 5,
      interfaces: scenario.interfaces,
    });
    let fetches = 0;
    const handler = createRemoteInvocationHandler({
      fetcher: async () => {
        fetches++;
        return new Response("{}");
      },
    });
    const request = gatewayContext({
      env: gatewayEnv(sqlite),
      idempotencyKey: key(`validation-${scenario.expected}`),
      body: scenario.body,
    });
    await handler(request.c as any);
    assert.equal(request.response().status, scenario.expected);
    assert.equal(fetches, 0);
  }
});

test("gateway requires an idempotency key before reserving or fetching", async () => {
  const sqlite = freshDb();
  seedGateway(sqlite, { mode: "public_quota", quota: 5 });
  let fetches = 0;
  const handler = createRemoteInvocationHandler({
    fetcher: async () => {
      fetches++;
      return new Response("{}");
    },
  });
  const request = gatewayContext({
    env: gatewayEnv(sqlite),
    body: { skill: "research", input: {} },
  });

  await handler(request.c as any);
  assert.equal(request.response().status, 400);
  assert.match(request.response().body.error, /Idempotency-Key/);
  assert.equal(fetches, 0);
  assert.equal(
    (sqlite.prepare("SELECT count(*) AS c FROM remote_agent_invocations").get() as any).c,
    0,
  );
});

test("timeout and response-size helpers abort or cancel bounded reads", async () => {
  await assert.rejects(
    fetchWithTimeout(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
      "https://agent.example.com/invoke",
      { invocation_id: "invoke_test", skill: "research", input: {} },
      5,
    ),
    /timed out/,
  );

  await assert.rejects(
    readBoundedResponse(new Response(new Uint8Array(1024 * 1024 + 1))),
    /exceeds 1 MiB/,
  );
});
