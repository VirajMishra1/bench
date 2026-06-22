import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types";

/**
 * MetricsDO — global singleton Durable Object.
 *
 * Identity: env.METRICS.idFromName("global")
 *
 * Tracks:
 *   tasks_today  — task.end events today (resets at midnight UTC)
 *   tasks_total  — all-time tasks
 *   agents_live  — distinct agentIds that pinged in the last 5min
 *   agents_total — approximate count (refreshed via D1 on each stats() call)
 *
 * AgentDOs ping via recordMetrics() in sse_route.ts after every ingest batch.
 * The /sse endpoint streams stats every 5s to the landing-page ticker.
 */
export class MetricsDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      const sql = this.ctx.storage.sql;
      sql["exec"](`
        CREATE TABLE IF NOT EXISTS stats (
          k TEXT PRIMARY KEY,
          v INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS hourly (
          ts   TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS pings (
          agent_id TEXT PRIMARY KEY,
          last_ping TEXT NOT NULL
        );
      `);
      this.ensureDayReset();
    });
  }

  // ── Day-key reset ──────────────────────────────────────────────────
  private todayKey(): string {
    return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
  }

  private ensureDayReset(): void {
    const sql = this.ctx.storage.sql;
    const today = this.todayKey();
    const row = sql["exec"]<{ v: string }>(
      "SELECT v FROM stats WHERE k = 'day_key'",
    ).toArray()[0];

    if (!row) {
      sql["exec"]("INSERT OR IGNORE INTO stats (k, v) VALUES ('day_key', 0)");
      // Store day_key as a separate row with TEXT — reuse the stats table but cast v to string via JSON trick
      // Actually: store day_key in a dedicated way. Use k='day_key_str' with v=0 as sentinel,
      // and rely on a separate KV-style lookup using the storage API.
      this.ctx.storage.put("day_key", today);
      sql["exec"]("INSERT OR IGNORE INTO stats (k, v) VALUES ('tasks_today', 0)");
      sql["exec"]("INSERT OR IGNORE INTO stats (k, v) VALUES ('tasks_total', 0)");
    }
    // Async day check happens in record() and stats() — can't await here.
  }

  private async checkDayRollover(): Promise<void> {
    const today = this.todayKey();
    const stored = (await this.ctx.storage.get<string>("day_key")) ?? "";
    if (stored !== today) {
      await this.ctx.storage.put("day_key", today);
      this.ctx.storage.sql["exec"](
        "INSERT OR REPLACE INTO stats (k, v) VALUES ('tasks_today', 0)",
      );
    }
  }

  // ── RPC: called from ingest path after each batch ──────────────────
  async record(delta: { tasks: number; agentId: string }): Promise<void> {
    await this.checkDayRollover();
    const sql = this.ctx.storage.sql;

    sql["exec"](
      `INSERT INTO stats (k, v) VALUES ('tasks_today', ?)
         ON CONFLICT(k) DO UPDATE SET v = v + excluded.v`,
      delta.tasks,
    );
    sql["exec"](
      `INSERT INTO stats (k, v) VALUES ('tasks_total', ?)
         ON CONFLICT(k) DO UPDATE SET v = v + excluded.v`,
      delta.tasks,
    );

    if (delta.agentId) {
      const now = new Date().toISOString();
      sql["exec"](
        `INSERT INTO pings (agent_id, last_ping) VALUES (?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET last_ping = excluded.last_ping`,
        delta.agentId, now,
      );
    }

    // Hourly bucket (for future charts)
    const hourBucket = new Date().toISOString().slice(0, 13); // "YYYY-MM-DDTHH"
    sql["exec"](
      `INSERT INTO hourly (ts, count) VALUES (?, ?)
         ON CONFLICT(ts) DO UPDATE SET count = count + excluded.count`,
      hourBucket, delta.tasks,
    );
  }

  // ── RPC: returns current aggregate stats ───────────────────────────
  async stats(): Promise<{
    tasks_today: number;
    tasks_total: number;
    agents_live: number;
    agents_total: number;
  }> {
    await this.checkDayRollover();
    const sql = this.ctx.storage.sql;

    const statRows = sql["exec"]<{ k: string; v: number }>(
      "SELECT k, v FROM stats WHERE k IN ('tasks_today', 'tasks_total')",
    ).toArray();

    const statMap: Record<string, number> = {};
    for (const row of statRows) statMap[row.k] = row.v;

    // agents_live: distinct pings in last 5 minutes
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const liveRow = sql["exec"]<{ c: number }>(
      "SELECT COUNT(*) AS c FROM pings WHERE last_ping >= ?",
      fiveMinAgo,
    ).one();

    // agents_total: approximate from D1 (best-effort; never fail stats on D1 error)
    let agentsTotal = 0;
    try {
      const row = await this.env.DB
        .prepare("SELECT COUNT(*) AS c FROM agents")
        .first<{ c: number }>();
      agentsTotal = row?.c ?? 0;
    } catch {
      // D1 unavailable — return 0, ticker still works
    }

    return {
      tasks_today: statMap["tasks_today"] ?? 0,
      tasks_total: statMap["tasks_total"] ?? 0,
      agents_live: liveRow.c,
      agents_total: agentsTotal,
    };
  }

  // ── SSE + fetch routing ────────────────────────────────────────────
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/sse") {
      return this.handleSSE();
    }
    if (url.pathname === "/stats") {
      return Response.json(await this.stats());
    }
    return new Response("not found", { status: 404 });
  }

  private handleSSE(): Response {
    const self = this;
    const stream = new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        const send = (data: object) => {
          controller.enqueue(
            enc.encode(`data: ${JSON.stringify(data)}\n\n`),
          );
        };

        // Flush headers immediately with a comment ping
        controller.enqueue(enc.encode(": ping\n\n"));

        try {
          send(await self.stats());
        } catch {
          controller.close();
          return;
        }

        // Stream every 5s, up to 50 updates (~250s).
        // DOs don't support truly infinite streams without WebSocket hibernation;
        // the client reconnects on close (standard SSE reconnect).
        for (let i = 0; i < 50; i++) {
          await new Promise<void>((r) => setTimeout(r, 5000));
          try {
            send(await self.stats());
          } catch {
            break;
          }
        }
        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "Access-Control-Allow-Origin": "*",
        "X-Accel-Buffering": "no",
      },
    });
  }
}
