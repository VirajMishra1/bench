import { DurableObject } from "cloudflare:workers";
import type { Env, IngestEvent, DOStatsResponse, DOIngestMessage } from "../types";
import { percentile } from "../lib";
import { filterEvent, type PrivacyFilter } from "./agent_logic";

/**
 * AgentDO — one Durable Object per agent.
 *
 * Responsibilities:
 *  - Ring buffer of recent events for live dashboard tail (~1000)
 *  - Hibernating WebSocket fan-out to subscribed dashboards
 *  - Rolling stats (success rate, p50/p95 latency, avg cost, avg eval)
 *  - Latency histogram (last N task durations) for percentile calc
 *
 * Backing store: this.ctx.storage (DO SQLite). Cheap, durable, fast.
 *
 * Kenton's model: "DO is an actor, not a KV." This is the actor.
 */
export class AgentDO extends DurableObject<Env> {
  private ringSize: number;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ringSize = parseInt(env.EVENT_RING_SIZE, 10) || 1000;
    this.ctx.blockConcurrencyWhile(async () => {
      const sql = this.ctx.storage.sql;
      sql["exec"](`
        CREATE TABLE IF NOT EXISTS ring (
          seq INTEGER PRIMARY KEY,
          ts TEXT NOT NULL,
          kind TEXT NOT NULL,
          payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS latencies (
          seq INTEGER PRIMARY KEY,
          ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS stats (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        );
      `);
    });
  }

  // ── Ingest events from /ingest handler ─────────────────────────────
  async ingest(events: IngestEvent[]): Promise<void> {
    if (!events.length) return;

    const sql = this.ctx.storage.sql;
    const seqRow = sql["exec"]<{ max_seq: number | null }>(
      "SELECT MAX(seq) AS max_seq FROM ring",
    ).one();
    let seq = (seqRow.max_seq ?? 0) + 1;

    for (const e of events) {
      sql["exec"](
        "INSERT INTO ring (seq, ts, kind, payload) VALUES (?,?,?,?)",
        seq++, e.ts, e.kind, JSON.stringify(e),
      );
      if (e.kind === "task.end" && typeof e.duration_ms === "number") {
        sql["exec"](
          "INSERT INTO latencies (seq, ms) VALUES (?, ?)",
          seq++, e.duration_ms,
        );
      }
    }

    this.pruneRing();
    this.broadcast(events);
  }

  // ── Drop oldest rows past ringSize ─────────────────────────────────
  private pruneRing(): void {
    const sql = this.ctx.storage.sql;
    const countRow = sql["exec"]<{ c: number }>(
      "SELECT COUNT(*) AS c FROM ring",
    ).one();
    if (countRow.c <= this.ringSize) return;

    const excess = countRow.c - this.ringSize;
    sql["exec"](
      `DELETE FROM ring WHERE seq IN (SELECT seq FROM ring ORDER BY seq LIMIT ?)`,
      excess,
    );

    // Also cap latencies — only need last ~5000 for p95
    const latCount = sql["exec"]<{ c: number }>(
      "SELECT COUNT(*) AS c FROM latencies",
    ).one();
    if (latCount.c > 5000) {
      sql["exec"](
        `DELETE FROM latencies WHERE seq IN (SELECT seq FROM latencies ORDER BY seq LIMIT ?)`,
        latCount.c - 5000,
      );
    }
  }

  // ── Compute rolling stats from current ring + latencies ────────────
  async stats(filter?: PrivacyFilter): Promise<DOStatsResponse> {
    const sql = this.ctx.storage.sql;
    const rows = sql["exec"]<{ payload: string; kind: string }>(
      "SELECT kind, payload FROM ring ORDER BY seq DESC LIMIT 200",
    ).toArray();

    const recent_events: IngestEvent[] = rows.map((r) => JSON.parse(r.payload));

    const taskEnds = rows
      .filter((r) => r.kind === "task.end")
      .map((r) => JSON.parse(r.payload) as IngestEvent);

    const totalRuns = taskEnds.length;
    const successRuns = taskEnds.filter((t) => t.status === "success").length;
    const totalCost = taskEnds.reduce((a, t) => a + (t.cost_usd ?? 0), 0);
    const evalScores = taskEnds
      .map((t) =>
        typeof t.data === "object" && t.data !== null
          ? (t.data as { eval_score?: number }).eval_score
          : undefined,
      )
      .filter((s): s is number => typeof s === "number");
    const avgEval = evalScores.length
      ? evalScores.reduce((a, b) => a + b, 0) / evalScores.length
      : 0;

    const latencies = sql["exec"]<{ ms: number }>(
      "SELECT ms FROM latencies ORDER BY ms ASC",
    )
      .toArray()
      .map((l) => l.ms);

    return {
      total_runs: totalRuns,
      success_runs: successRuns,
      success_rate: totalRuns ? successRuns / totalRuns : 0,
      total_cost_usd: totalCost,
      p50_latency_ms: percentile(latencies, 50),
      p95_latency_ms: percentile(latencies, 95),
      avg_eval_score: avgEval,
      recent_events: recent_events.reverse().map((e) => filterEvent(e, filter)),
    };
  }

  // ── WebSocket subscribers (hibernating) ────────────────────────────
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      const filter: PrivacyFilter = {
        hideInputs: url.searchParams.get("hideInputs") === "1",
        hideOutputs: url.searchParams.get("hideOutputs") === "1",
        hideEventData: url.searchParams.get("hideEventData") === "1",
      };
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment(filter);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {
    // Currently no client→server messages; reserved.
  }

  async webSocketClose(_ws: WebSocket): Promise<void> {
    // Hibernating WS cleans itself up.
  }

  private broadcast(events: IngestEvent[]): void {
    // Each socket may belong to a different viewer (owner vs. anonymous
    // public visitor), so filtering happens per-socket, not once globally.
    for (const ws of this.ctx.getWebSockets()) {
      const filter = ws.deserializeAttachment() as PrivacyFilter | null;
      const payload = filter?.hideInputs || filter?.hideOutputs
        ? events.map((e) => filterEvent(e, filter))
        : events;
      try { ws.send(JSON.stringify({ type: "events", events: payload })); } catch { /* dead client, GC will reap */ }
    }
  }

  // ── RPC entry used by Hono routes ──────────────────────────────────
  async rpc(message: DOIngestMessage): Promise<void> {
    if (message.type === "ingest") {
      await this.ingest(message.events);
    }
  }
}
