import type { ObserveOptions, BenchEvent } from "./types";

const DEFAULT_ENDPOINT = "https://bench.dev/ingest";
const DEFAULT_FLUSH_MS = 2000;
const DEFAULT_BATCH = 50;

/**
 * Bench SDK entry. One call wraps your agent.
 *
 * @example
 *   const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "mcpify" });
 *   await agent.task("search", { query }, async (t) => {
 *     t.log("started");
 *     return await doSearch(query);
 *   });
 */
export function observe(opts: ObserveOptions): Agent {
  return new Agent(opts);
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
   * Wrap an async function as a task. Auto-records start/end/duration/status.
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
      });
      throw err;
    }
  }

  /** Manually fire an event. Use for non-task signals. */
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
      await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bench-Key": this.opts.apiKey,
        },
        body: JSON.stringify({ agent_slug: this.opts.agent, events }),
        keepalive: true,
      });
    } catch {
      // Network errors swallowed — observability must never crash the app
    }
  }
}

export class Task {
  constructor(
    private agent: Agent,
    private id: string,
    private name: string,
  ) {}

  log(label: string, value?: unknown): void {
    this.agent.push({
      id: uid(),
      task_id: this.id,
      kind: "task.log",
      ts: new Date().toISOString(),
      name: this.name,
      data: { label, value },
    });
  }

  cost(usd: number): void {
    this.agent.push({
      id: uid(),
      task_id: this.id,
      kind: "task.log",
      ts: new Date().toISOString(),
      name: this.name,
      data: { cost_usd: usd },
    });
  }
}

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export type { ObserveOptions, BenchEvent, TaskStatus, EventKind } from "./types";
