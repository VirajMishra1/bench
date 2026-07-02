import type {
  ObserveOptions,
  BenchEvent,
  CostDetails,
  CostLineItem,
} from "./types";

const DEFAULT_ENDPOINT = "https://bench.virajmishratakehome.workers.dev/ingest";
const DEFAULT_FLUSH_MS = 2000;
const DEFAULT_BATCH = 50;

/**
 * Bench SDK entry. One call wraps your agent.
 *
 * @example
 *   const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "mcpify" });
 *   await agent.task("search", { query }, async (t) => {
 *     t.log("found", result.length);
 *     t.cost(0.003);
 *     return result;
 *   });
 */
export function observe(opts: ObserveOptions): Agent {
  const agent = new Agent(opts);

  // Node.js: flush before the process exits.
  // beforeExit fires when the event loop drains — allows async flush.
  // SIGTERM/SIGINT: flush then re-raise so the process exits cleanly.
  // Uses duck-typed globalThis.process so @types/node is not required.
  const proc = typeof globalThis !== "undefined" ? (globalThis as Record<string, any>)["process"] : undefined;
  if (proc && typeof proc.on === "function") {
    proc.on("beforeExit", () => { void agent.flush(); });

    const graceful = (sig: string) => {
      agent.flush().finally(() => {
        proc.off(sig, graceful);
        proc.kill(proc.pid, sig);
      });
    };
    proc.on("SIGTERM", graceful);
    proc.on("SIGINT", graceful);
  }

  // Browser: keepalive fetch in flush() already handles tab-close.

  return agent;
}

export class Agent {
  private buf: BenchEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private endpoint: string;
  private flushIntervalMs: number;
  private maxBatch: number;

  constructor(private opts: ObserveOptions) {
    this.endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
    this.flushIntervalMs = opts.flushIntervalMs ?? DEFAULT_FLUSH_MS;
    this.maxBatch = opts.maxBatchSize ?? DEFAULT_BATCH;
  }

  /**
   * Wrap an async function as a task. Auto-records start/end/duration/status/cost.
   */
  async task<T>(
    name: string,
    input: unknown,
    fn: (task: Task) => Promise<T>,
  ): Promise<T> {
    const taskId = uid();
    const task = new Task(this, taskId, name);
    const startedAt = Date.now();

    this.push({
      id: uid(),
      task_id: taskId,
      kind: "task.start",
      ts: new Date(startedAt).toISOString(),
      name,
      input,
    });

    try {
      const output = await fn(task);
      const duration = Date.now() - startedAt;
      this.push({
        id: uid(),
        task_id: taskId,
        kind: "task.end",
        ts: new Date().toISOString(),
        name,
        output,
        status: "success",
        duration_ms: duration,
        cost_usd: task._totalCost,
        cost_breakdown: task._costBreakdown.length ? task._costBreakdown : undefined,
        data: task._metadata ?? undefined,
      });
      return output;
    } catch (err) {
      const duration = Date.now() - startedAt;
      this.push({
        id: uid(),
        task_id: taskId,
        kind: "task.end",
        ts: new Date().toISOString(),
        name,
        output: String(err),
        status: "failed",
        duration_ms: duration,
        cost_usd: task._totalCost,
        cost_breakdown: task._costBreakdown.length ? task._costBreakdown : undefined,
        data: task._metadata ?? undefined,
      });
      throw err;
    }
  }

  /** Manually fire an event. */
  event(kind: BenchEvent["kind"], data: unknown): void {
    this.push({
      id: uid(),
      kind,
      ts: new Date().toISOString(),
      data,
    });
  }

  /** @internal */
  push(e: BenchEvent): void {
    this.buf.push(e);
    if (this.buf.length >= this.maxBatch) {
      void this.flush();
      return;
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => void this.flush(), this.flushIntervalMs);
    }
  }

  /** Force-flush the buffer. Auto-called on batch full or interval. */
  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.buf.length) return;
    const events = this.buf;
    this.buf = [];
    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bench-Key": this.opts.apiKey,
        },
        body: JSON.stringify({
          agent_slug: this.opts.agent,
          display_name: this.opts.displayName,
          model: this.opts.model,
          framework: this.opts.framework,
          architecture: this.opts.architecture,
          tools: this.opts.tools,
          events,
        }),
        keepalive: true,
      });
      // fetch() only rejects on network failure, never on 4xx/5xx — check
      // status explicitly so a rejected batch isn't silently dropped.
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        console.error(`[bench] ingest rejected (${res.status}): ${body.slice(0, 500)}`);
      }
    } catch (err) {
      // Network errors are still swallowed — observability must never crash
      // the app — but at least surface them instead of dead silence.
      console.error("[bench] failed to send events:", err instanceof Error ? err.message : err);
    }
  }
}

export class Task {
  /** @internal — accumulated cost from .cost() calls, included in task.end */
  _totalCost = 0;
  /** @internal — auditable line items explaining how the total was derived. */
  _costBreakdown: CostLineItem[] = [];
  /** @internal — metadata from .metadata() calls, included in task.end */
  _metadata: Record<string, unknown> | null = null;

  constructor(
    private agent: Agent,
    private id: string,
    private name: string,
    private parentId?: string,
  ) {}

  /** Log any key-value pair mid-task. */
  log(label: string, value?: unknown): void {
    this.agent.push({
      id: uid(),
      task_id: this.id,
      parent_task_id: this.parentId,
      kind: "task.log",
      ts: new Date().toISOString(),
      name: this.name,
      data: { label, value },
    });
  }

  /**
   * Accumulate LLM spend for this task. Call multiple times — values are
   * summed. Adapters should include token/pricing provenance; direct calls
   * default to owner-reported manual cost.
   */
  cost(usd: number, details: CostDetails = { source: "manual" }): void {
    if (!Number.isFinite(usd) || usd < 0) {
      throw new RangeError("cost must be a finite non-negative USD amount");
    }
    this._totalCost += usd;
    const lineItem: CostLineItem = { ...details, amount_usd: usd };
    this._costBreakdown.push(lineItem);
    this.agent.push({
      id: uid(),
      task_id: this.id,
      parent_task_id: this.parentId,
      kind: "task.log",
      ts: new Date().toISOString(),
      name: this.name,
      data: { label: "cost", cost_usd: usd, cost_details: details },
    });
  }

  /** Attach arbitrary key-value metadata to the task (merged into data on task.end). */
  metadata(obj: Record<string, unknown>): void {
    this._metadata = { ...(this._metadata ?? {}), ...obj };
  }

  /**
   * Run a nested sub-task. Appears as a child in the trace.
   *
   * @example
   *   await parent.subtask("embed", { text }, async (s) => {
   *     s.cost(0.0001);
   *     return embeddings;
   *   });
   */
  async subtask<T>(
    name: string,
    input: unknown,
    fn: (task: Task) => Promise<T>,
  ): Promise<T> {
    const subId = uid();
    const sub = new Task(this.agent, subId, name, this.id);
    const startedAt = Date.now();

    this.agent.push({
      id: uid(),
      task_id: subId,
      parent_task_id: this.id,
      kind: "task.start",
      ts: new Date(startedAt).toISOString(),
      name,
      input,
    });

    try {
      const output = await fn(sub);
      const duration = Date.now() - startedAt;
      this._totalCost += sub._totalCost;
      this._costBreakdown.push(...sub._costBreakdown);
      this.agent.push({
        id: uid(),
        task_id: subId,
        parent_task_id: this.id,
        kind: "task.end",
        ts: new Date().toISOString(),
        name,
        output,
        status: "success",
        duration_ms: duration,
        cost_usd: sub._totalCost,
        cost_breakdown: sub._costBreakdown.length ? sub._costBreakdown : undefined,
        data: sub._metadata ?? undefined,
      });
      return output;
    } catch (err) {
      const duration = Date.now() - startedAt;
      this._totalCost += sub._totalCost;
      this._costBreakdown.push(...sub._costBreakdown);
      this.agent.push({
        id: uid(),
        task_id: subId,
        parent_task_id: this.id,
        kind: "task.end",
        ts: new Date().toISOString(),
        name,
        output: String(err),
        status: "failed",
        duration_ms: duration,
        cost_usd: sub._totalCost,
        cost_breakdown: sub._costBreakdown.length ? sub._costBreakdown : undefined,
        data: sub._metadata ?? undefined,
      });
      throw err;
    }
  }
}

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export type {
  ObserveOptions,
  BenchEvent,
  TaskStatus,
  EventKind,
  CostSource,
  CostDetails,
  CostLineItem,
} from "./types";
