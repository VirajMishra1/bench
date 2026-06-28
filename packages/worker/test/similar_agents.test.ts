import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { profilePage } from "../src/profile";
import { freshDb, seedUser, seedAgent, baseEnv } from "./test_support";

/**
 * Drives profilePage() directly to verify the "similar agents" card: ranked
 * by shared category/model/framework/architecture, scoped to public+listed
 * agents only, and absent when there's no honest basis for comparison.
 */

function makeFakeAgentNamespace() {
  return {
    idFromName(name: string) {
      return name;
    },
    get(_id: string) {
      return {
        async stats() {
          return { p50_latency_ms: 0, p95_latency_ms: 0, recent_events: [] } as any;
        },
      };
    },
  };
}

function envWithAgentStub(sqlite: any): Env {
  return { ...baseEnv(sqlite), AGENT: makeFakeAgentNamespace() } as unknown as Env;
}

function setRecipe(
  sqlite: any,
  agentId: string,
  recipe: { category?: string; model?: string; framework?: string; architecture?: string },
) {
  sqlite
    .prepare(
      `UPDATE agents SET category = ?, model = ?, framework = ?, architecture = ? WHERE id = ?`,
    )
    .run(
      recipe.category ?? null,
      recipe.model ?? null,
      recipe.framework ?? null,
      recipe.architecture ?? null,
      agentId,
    );
}

function makeContext(env: Env, params: Record<string, string>) {
  let captured: { body: unknown; status: number } | null = null;
  const c = {
    req: { param(name: string) { return params[name]; }, header() { return undefined; } },
    env,
    html(body: string, status?: number) {
      captured = { body, status: status ?? 200 };
      return captured;
    },
  };
  return { c, getCaptured: () => captured! };
}

test("similar agents card ranks by shared category/framework and links to compare", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  seedAgent(sqlite, { id: "agent_main", userId: "user_main", slug: "primary", isPublic: 1 });
  setRecipe(sqlite, "agent_main", { category: "research", framework: "langchain" });

  seedUser(sqlite, { id: "user_two", login: "two-owner" });
  seedAgent(sqlite, { id: "agent_two_match", userId: "user_two", slug: "two-match", isPublic: 1 });
  setRecipe(sqlite, "agent_two_match", { category: "research", framework: "langchain" });

  seedUser(sqlite, { id: "user_one", login: "one-owner" });
  seedAgent(sqlite, { id: "agent_one_match", userId: "user_one", slug: "one-match", isPublic: 1 });
  setRecipe(sqlite, "agent_one_match", { category: "research" });

  seedUser(sqlite, { id: "user_none", login: "none-owner" });
  seedAgent(sqlite, { id: "agent_no_match", userId: "user_none", slug: "no-match", isPublic: 1 });
  setRecipe(sqlite, "agent_no_match", { category: "coding", framework: "custom" });

  const env = envWithAgentStub(sqlite);
  const { c, getCaptured } = makeContext(env, { login: "main-owner", slug: "primary" });
  await profilePage(c as any);
  const html = getCaptured().body as string;

  assert.match(html, /Similar agents/);
  assert.match(html, /two-match/);
  assert.match(html, /one-match/);
  assert.doesNotMatch(html, /no-match/);

  const idxTwo = html.indexOf("two-match");
  const idxOne = html.indexOf("one-match");
  assert.ok(idxTwo < idxOne, "agent sharing 2 dimensions should rank above agent sharing 1");

  assert.match(html, /\/vs\/main-owner\/primary\/two-owner\/two-match/);
});

test("similar agents card excludes private and unlisted agents", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  seedAgent(sqlite, { id: "agent_main", userId: "user_main", slug: "primary", isPublic: 1 });
  setRecipe(sqlite, "agent_main", { category: "research" });

  seedUser(sqlite, { id: "user_priv", login: "priv-owner" });
  seedAgent(sqlite, { id: "agent_priv", userId: "user_priv", slug: "hidden-match", isPublic: 0 });
  setRecipe(sqlite, "agent_priv", { category: "research" });

  const env = envWithAgentStub(sqlite);
  const { c, getCaptured } = makeContext(env, { login: "main-owner", slug: "primary" });
  await profilePage(c as any);
  const html = getCaptured().body as string;

  assert.doesNotMatch(html, /hidden-match/);
  assert.doesNotMatch(html, /Similar agents/);
});

test("similar agents card is omitted when the agent has no category/recipe data", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_main", login: "main-owner" });
  seedAgent(sqlite, { id: "agent_main", userId: "user_main", slug: "primary", isPublic: 1 });

  seedUser(sqlite, { id: "user_two", login: "two-owner" });
  seedAgent(sqlite, { id: "agent_two", userId: "user_two", slug: "other", isPublic: 1 });

  const env = envWithAgentStub(sqlite);
  const { c, getCaptured } = makeContext(env, { login: "main-owner", slug: "primary" });
  await profilePage(c as any);
  const html = getCaptured().body as string;

  assert.doesNotMatch(html, /Similar agents/);
});
