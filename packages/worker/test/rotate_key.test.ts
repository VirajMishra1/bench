import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import { rotateKeyHandler } from "../src/agents_api";
import type { Env, UserRow } from "../src/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), "utf8");
    sqlite.exec(sql);
  }
  return sqlite;
}

function makeFakeDB(sqlite: any) {
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              const info = sqlite.prepare(sql).run(...args);
              return { meta: { changes: info.changes } };
            },
            async first<T>() {
              return (sqlite.prepare(sql).get(...args) ?? null) as T | null;
            },
          };
        },
      };
    },
  };
}

// A leaked-and-recently-used account token stays valid for up to
// TOKEN_CACHE_TTL after "rotation" unless the rotate handler proactively
// evicts the old hash's cache entry — this test drives the real handler
// against a fake KV that records delete() calls, so a regression here (e.g.
// someone reverting to the old "let TTL expire" behavior) fails loudly.
test("rotateKeyHandler proactively evicts the old token's cache entry", async () => {
  const sqlite = freshDb();
  const oldHash = "old_token_hash_abc123";
  sqlite
    .prepare("INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)")
    .run("user_1", "1", "viraj", oldHash);

  const deletedKeys: string[] = [];
  const env = {
    DB: makeFakeDB(sqlite),
    CACHE: {
      async delete(key: string) {
        deletedKeys.push(key);
      },
    },
  } as unknown as Env;

  const user = { id: "user_1", api_token: oldHash } as UserRow;
  let captured: { body: any; status: number } | null = null;
  const c = {
    env,
    get(name: string) {
      return name === "user" ? user : undefined;
    },
    json(body: unknown, status = 200) {
      captured = { body, status };
      return captured;
    },
  };

  await rotateKeyHandler(c as any);

  assert.equal(captured!.status, 200);
  assert.match((captured!.body as { token: string }).token, /^bk_[0-9a-f]{32}$/);
  assert.deepEqual(deletedKeys, [`token:${oldHash}`]);

  const row = sqlite.prepare("SELECT api_token FROM users WHERE id = ?").get("user_1") as {
    api_token: string;
  };
  assert.notEqual(row.api_token, oldHash);
});
