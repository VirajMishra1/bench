import assert from "node:assert/strict";
import test from "node:test";
import { followHandler, unfollowHandler } from "../src/follow";
import type { Env, UserRow } from "../src/types";
import { baseEnv, freshDb, seedAgent, seedUser } from "./test_support";

function context(env: Env, user: UserRow, login: string, slug: string) {
  let result: { body: any; status: number } | null = null;
  return {
    c: {
      env,
      get(name: string) {
        return name === "user" ? user : undefined;
      },
      req: {
        param(name: string) {
          return name === "login" ? login : name === "slug" ? slug : undefined;
        },
      },
      json(body: unknown, status = 200) {
        result = { body, status };
        return result;
      },
    },
    result: () => result!,
  };
}

function user(id: string, login: string): UserRow {
  return {
    id,
    github_id: id,
    github_login: login,
    avatar_url: null,
    api_token: `token_${id}`,
    created_at: "2026-06-27T00:00:00.000Z",
  };
}

test("owner cannot follow their own agent", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_owner", login: "owner" });
  seedAgent(sqlite, { id: "agent_a", userId: "user_owner", slug: "bot", isPublic: 1 });
  const ctx = context(baseEnv(sqlite), user("user_owner", "owner"), "owner", "bot");
  await followHandler(ctx.c as any);
  assert.equal(ctx.result().status, 400);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM follows").get().n, 0);
});

test("following is idempotent and increments count exactly once", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_owner", login: "owner" });
  seedUser(sqlite, { id: "user_fan", login: "fan" });
  seedAgent(sqlite, { id: "agent_a", userId: "user_owner", slug: "bot", isPublic: 1 });
  sqlite.prepare("UPDATE agents SET follower_count = 0 WHERE id = ?").run("agent_a");
  const env = baseEnv(sqlite);

  for (let i = 0; i < 2; i++) {
    const ctx = context(env, user("user_fan", "fan"), "owner", "bot");
    await followHandler(ctx.c as any);
    assert.equal(ctx.result().body.following, true);
  }

  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM follows").get().n, 1);
  assert.equal(
    sqlite.prepare("SELECT follower_count FROM agents WHERE id = ?").get("agent_a").follower_count,
    1,
  );
});

test("unfollow decrements once and never goes negative", async () => {
  const sqlite = freshDb();
  seedUser(sqlite, { id: "user_owner", login: "owner" });
  seedUser(sqlite, { id: "user_fan", login: "fan" });
  seedAgent(sqlite, { id: "agent_a", userId: "user_owner", slug: "bot", isPublic: 1 });
  sqlite.prepare("UPDATE agents SET follower_count = 0 WHERE id = ?").run("agent_a");
  const env = baseEnv(sqlite);
  const fan = user("user_fan", "fan");

  await followHandler(context(env, fan, "owner", "bot").c as any);
  await unfollowHandler(context(env, fan, "owner", "bot").c as any);
  await unfollowHandler(context(env, fan, "owner", "bot").c as any);

  assert.equal(
    sqlite.prepare("SELECT follower_count FROM agents WHERE id = ?").get("agent_a").follower_count,
    0,
  );
});
