import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/types";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

export function freshDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  return sqlite;
}

export function makeFakeDB(sqlite: any) {
  return {
    prepare(sql: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        sql,
        get args() { return boundArgs; },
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
    async batch(stmts: Array<{ sql: string; args: unknown[] }>) {
      return stmts.map((stmt) => {
        const info = sqlite.prepare(stmt.sql).run(...stmt.args);
        return { meta: { changes: info.changes } };
      });
    },
  };
}

export function seedUser(
  sqlite: any,
  opts: { id: string; login: string },
): void {
  sqlite
    .prepare(
      `INSERT INTO users (id, github_id, github_login, api_token)
       VALUES (?, ?, ?, ?)`,
    )
    .run(opts.id, opts.id, opts.login, `token_${opts.id}`);
}

export function seedAgent(
  sqlite: any,
  opts: {
    id: string;
    userId: string;
    slug: string;
    isPublic: 0 | 1;
    hideInputs?: 0 | 1;
    hideOutputs?: 0 | 1;
    hideEventData?: 0 | 1;
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO agents
         (id, user_id, slug, display_name, is_public, hide_inputs, hide_outputs,
          hide_event_data,
          total_runs, success_runs, total_cost_usd, avg_eval_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 12, 9, 1.25, 0.75)`,
    )
    .run(
      opts.id,
      opts.userId,
      opts.slug,
      opts.slug,
      opts.isPublic,
      opts.hideInputs ?? 1,
      opts.hideOutputs ?? 1,
      opts.hideEventData ?? 1,
    );
}

export function baseEnv(sqlite: any): Env {
  return {
    DB: makeFakeDB(sqlite),
    SESSION_SECRET: "test-secret",
    BADGE_CACHE_TTL: "60",
  } as unknown as Env;
}
