export type TaskStatus = "running" | "success" | "failed";

export type EventKind =
  | "task.start"
  | "task.end"
  | "task.log"
  | "llm.call"
  | "tool.use"
  | "custom";

export interface ObserveOptions {
  apiKey: string;
  agent: string;
  displayName?: string;
  model?: string;
  framework?: string;
  architecture?: string;
  tools?: string[];
  endpoint?: string;
  flushIntervalMs?: number;
  maxBatchSize?: number;
}

export interface BenchEvent {
  id: string;
  task_id?: string;
  parent_task_id?: string;
  kind: EventKind;
  ts: string;
  name?: string;
  input?: unknown;
  output?: unknown;
  status?: TaskStatus;
  duration_ms?: number;
  cost_usd?: number;
  data?: unknown;
}

export interface IngestBody {
  agent_slug: string;
  events: BenchEvent[];
}
