import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { cliAuthApproveHandler, cliAuthPage } from "../src/cli_auth";
import { makeSessionCookie } from "../src/auth";
import { baseEnv, freshDb, seedUser } from "./test_support";

function pageContext(env: Env, query: Record<string, string>, cookie?: string) {
  let captured: { body: string; status: number } | null = null;
  const c = {
    env,
    req: {
      query(name: string) { return query[name]; },
      header(name: string) { return name.toLowerCase() === "cookie" ? cookie : undefined; },
    },
    html(body: string, status = 200) {
      captured = { body, status };
      return captured;
    },
  };
  return { c, getCaptured: () => captured! };
}

function approveContext(env: Env, user: any, body: Record<string, string>) {
  let json: { body: unknown; status: number } | null = null;
  const c = {
    env,
    get(key: string) { return key === "user" ? user : undefined; },
    req: {
      async parseBody() { return body; },
    },
    json(b: unknown, status = 200) {
      json = { body: b, status };
      return json;
    },
  };
  return { c, getJson: () => json! };
}

async function cookieFor(env: Env, userId: string): Promise<string> {
  const setCookie = await makeSessionCookie(env, userId);
  return setCookie.split(";")[0];
}

test("cli-auth page rejects malformed state/port/slug", async () => {
  const env = baseEnv(freshDb());
  const { c, getCaptured } = pageContext(env, { state: "x", port: "abc", slug: "ok" });
  await cliAuthPage(c as any);
  assert.equal(getCaptured().status, 400);
  assert.match(getCaptured().body, /malformed/);
});

test("cli-auth page prompts sign-in for anonymous visitors", async () => {
  const env = baseEnv(freshDb());
  const { c, getCaptured } = pageContext(env, {
    state: "abcdefgh12345678",
    port: "54321",
    slug: "my-agent",
  });
  await cliAuthPage(c as any);
  assert.equal(getCaptured().status, 200);
  assert.match(getCaptured().body, /Sign in with GitHub/);
});

test("cli-auth page shows approval form for signed-in users", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  const env = baseEnv(sqlite);
  const cookie = await cookieFor(env, "user_main");

  const { c, getCaptured } = pageContext(
    env,
    { state: "abcdefgh12345678", port: "54321", slug: "my-agent" },
    cookie,
  );
  await cliAuthPage(c as any);
  assert.equal(getCaptured().status, 200);
  assert.match(getCaptured().body, /Connect Bench CLI/);
  assert.match(getCaptured().body, /my-agent/);
  assert.match(getCaptured().body, /@main-owner/);
});

test("approve handler rejects malformed parameters", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  const env = baseEnv(sqlite);
  const { c, getJson } = approveContext(env, { id: "user_main" }, {
    state: "short",
    port: "999999",
    slug: "ok",
  });
  await cliAuthApproveHandler(c as any);
  assert.equal(getJson().status, 400);
});

test("approve handler mints a key and redirects to a hardcoded loopback host only", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  const env = baseEnv(sqlite);
  const { c } = approveContext(env, { id: "user_main" }, {
    state: "abcdefgh12345678",
    port: "54321",
    slug: "brand-new-agent",
    display_name: "Brand New Agent",
  });

  const response = (await cliAuthApproveHandler(c as any)) as Response;
  assert.equal(response.status, 302);
  const location = response.headers.get("Location")!;
  assert.match(location, /^http:\/\/127\.0\.0\.1:54321\/callback\?/);
  assert.match(location, /state=abcdefgh12345678/);
  assert.match(location, /key=bka_/);
  assert.match(location, /slug=brand-new-agent/);

  const agent = sqlite
    .prepare("SELECT * FROM agents WHERE slug = 'brand-new-agent' AND user_id = 'user_main'")
    .get() as any;
  assert.ok(agent, "agent should be created on first approval");
  assert.ok(agent.ingest_key_hash, "ingest key should be minted");
  assert.equal(agent.ingest_key_revoked_at, null);
});
