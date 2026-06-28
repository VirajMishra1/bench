import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../src/types";
import { leaderboardPage } from "../src/leaderboard";
import { baseEnv, freshDb, seedAgent, seedUser } from "./test_support";

function context(env: Env, query: Record<string, string>) {
  let captured: { body: string; status: number } | null = null;
  return {
    value: {
      env,
      req: {
        query(name: string) { return query[name]; },
        param() { return undefined; },
      },
      html(body: string, status = 200) {
        captured = { body, status };
        return captured;
      },
    },
    response: () => captured!,
  };
}

test("directory search queries all public recipe and latest capability metadata", async () => {
  const sqlite = freshDb();
  try {
    seedUser(sqlite, { id: "user_target", login: "alice" });
    seedAgent(sqlite, {
      id: "agent_target",
      userId: "user_target",
      slug: "specialist",
      isPublic: 1,
    });
    sqlite
      .prepare("UPDATE agents SET framework = 'langchain' WHERE id = 'agent_target'")
      .run();
    sqlite
      .prepare(
        `INSERT INTO agent_capability_manifests
           (id, agent_id, version, schema_version, manifest_json, created_at)
         VALUES (?, ?, ?, '1', ?, ?)`,
      )
      .run(
        "manifest_target",
        "agent_target",
        1,
        JSON.stringify({
          schema_version: "1",
          description: "Drafts and reviews commercial contracts",
          skills: [{ id: "legal", name: "Legal drafting", description: "Contract review" }],
          interfaces: [],
        }),
        "2026-06-28T00:00:00.000Z",
      );

    seedUser(sqlite, { id: "user_other", login: "bob" });
    seedAgent(sqlite, {
      id: "agent_other",
      userId: "user_other",
      slug: "generic",
      isPublic: 1,
    });

    const byCapability = context(baseEnv(sqlite), { q: "legal drafting" });
    await leaderboardPage(byCapability.value as any);
    assert.match(byCapability.response().body, /specialist/);
    assert.doesNotMatch(byCapability.response().body, /generic/);

    const byRecipe = context(baseEnv(sqlite), { q: "langchain" });
    await leaderboardPage(byRecipe.value as any);
    assert.match(byRecipe.response().body, /specialist/);
    assert.doesNotMatch(byRecipe.response().body, /generic/);
  } finally {
    sqlite.close();
  }
});
