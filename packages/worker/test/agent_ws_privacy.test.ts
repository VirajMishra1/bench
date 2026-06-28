import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { makeSessionCookie } from "../src/auth";
import { agentWebSocketHandler } from "../src/agent_ws";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

function wsEnv(sqlite: any) {
  let forwardedUrl: string | null = null;
  const env = {
    ...baseEnv(sqlite),
    AGENT: {
      idFromName(name: string) {
        return name;
      },
      get() {
        return {
          async fetch(request: Request) {
            forwardedUrl = request.url;
            return new Response("upstream");
          },
        };
      },
    },
  } as unknown as Env;
  return { env, forwardedUrl: () => forwardedUrl };
}

function wsContext(opts: {
  env: Env;
  login: string;
  slug: string;
  cookie?: string;
  upgrade?: string;
}) {
  let jsonResult: { body: unknown; status: number } | null = null;
  const raw = new Request(
    `https://bench.example/api/agents/${opts.login}/${opts.slug}/ws?client=1`,
    {
      headers: {
        ...(opts.cookie ? { Cookie: opts.cookie } : {}),
        ...(opts.upgrade === undefined
          ? { Upgrade: "websocket" }
          : opts.upgrade
            ? { Upgrade: opts.upgrade }
            : {}),
      },
    },
  );
  return {
    c: {
      req: {
        raw,
        param(name: string) {
          if (name === "login") return opts.login;
          if (name === "slug") return opts.slug;
          return undefined;
        },
        header(name: string) {
          return raw.headers.get(name) ?? undefined;
        },
      },
      env: opts.env,
      json(body: unknown, status?: number) {
        jsonResult = { body, status: status ?? 200 };
        return new Response(JSON.stringify(body), { status: status ?? 200 });
      },
    },
    jsonResult: () => jsonResult,
  };
}

test("public WebSocket filters hidden fields for anonymous viewers but not owner", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "bot",
    isPublic: 1,
    hideInputs: 1,
    hideOutputs: 1,
  });
  const anonEnv = wsEnv(sqlite);

  await agentWebSocketHandler(
    wsContext({
      env: anonEnv.env,
      login: "alice",
      slug: "bot",
    }).c as any,
  );
  const anonUrl = new URL(anonEnv.forwardedUrl()!);
  assert.equal(anonUrl.pathname, "/ws");
  assert.equal(anonUrl.searchParams.get("hideInputs"), "1");
  assert.equal(anonUrl.searchParams.get("hideOutputs"), "1");
  assert.equal(anonUrl.searchParams.get("hideEventData"), "1");

  const ownerEnv = wsEnv(sqlite);
  const ownerCookie = await makeSessionCookie(ownerEnv.env, "user_a");
  await agentWebSocketHandler(
    wsContext({
      env: ownerEnv.env,
      login: "alice",
      slug: "bot",
      cookie: ownerCookie,
    }).c as any,
  );
  const ownerUrl = new URL(ownerEnv.forwardedUrl()!);
  assert.equal(ownerUrl.searchParams.get("hideInputs"), "0");
  assert.equal(ownerUrl.searchParams.get("hideOutputs"), "0");
  assert.equal(ownerUrl.searchParams.get("hideEventData"), "0");
});

test("private WebSocket is owner-only and owner receives an unfiltered stream", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_a", login: "alice" });
  seedAgent(sqlite, {
    id: "agent_a",
    userId: "user_a",
    slug: "private-bot",
    isPublic: 0,
  });

  const anonEnv = wsEnv(sqlite);
  const anon = wsContext({
    env: anonEnv.env,
    login: "alice",
    slug: "private-bot",
  });
  const anonResponse = await agentWebSocketHandler(anon.c as any);
  assert.equal(anonResponse.status, 404);
  assert.equal(anonEnv.forwardedUrl(), null);

  const ownerEnv = wsEnv(sqlite);
  const ownerCookie = await makeSessionCookie(ownerEnv.env, "user_a");
  await agentWebSocketHandler(
    wsContext({
      env: ownerEnv.env,
      login: "alice",
      slug: "private-bot",
      cookie: ownerCookie,
    }).c as any,
  );
  const ownerUrl = new URL(ownerEnv.forwardedUrl()!);
  assert.equal(ownerUrl.searchParams.get("hideInputs"), "0");
  assert.equal(ownerUrl.searchParams.get("hideOutputs"), "0");
  assert.equal(ownerUrl.searchParams.get("hideEventData"), "0");
});

test("WebSocket route rejects non-upgrade requests before agent lookup", async () => {
  const sqlite = freshDb();
  const { env, forwardedUrl } = wsEnv(sqlite);
  const context = wsContext({
    env,
    login: "alice",
    slug: "bot",
    upgrade: "",
  });

  const response = await agentWebSocketHandler(context.c as any);
  assert.equal(response.status, 426);
  assert.equal(forwardedUrl(), null);
  assert.deepEqual(context.jsonResult()?.body, {
    error: "expected websocket upgrade",
  });
});
