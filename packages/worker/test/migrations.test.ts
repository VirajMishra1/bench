import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "migrations");

function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

test("every migration applies in order to a blank database", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of migrationFiles()) {
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      assert.doesNotThrow(() => db.exec(sql), `${file} failed to apply`);
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row: any) => row.name);
    for (const expected of ["users", "agents", "tasks", "events", "follows"]) {
      assert.ok(tables.includes(expected), `missing table ${expected}`);
    }

    const agentColumns = db
      .prepare("PRAGMA table_info(agents)")
      .all()
      .map((row: any) => row.name);
    for (const expected of [
      "repo_url",
      "hide_inputs",
      "hide_outputs",
      "hide_event_data",
      "model",
      "framework",
      "architecture",
      "tools",
      "category",
      "follower_count",
      "is_listed",
    ]) {
      assert.ok(agentColumns.includes(expected), `agents missing column ${expected}`);
    }

    const taskColumns = db
      .prepare("PRAGMA table_info(tasks)")
      .all()
      .map((row: any) => row.name);
    for (const expected of ["cost_source", "cost_breakdown"]) {
      assert.ok(taskColumns.includes(expected), `tasks missing column ${expected}`);
    }
  } finally {
    db.close();
  }
});
