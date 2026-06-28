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

export type CostSource = "manual" | "estimated" | "provider_reported";

export interface CostDetails {
  source: CostSource;
  provider?: string;
  model?: string;
  pricing_version?: string;
  pricing_url?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_write_5m_input_tokens?: number;
  cache_write_1h_input_tokens?: number;
}

export interface CostLineItem extends CostDetails {
  amount_usd: number;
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
  cost_breakdown?: CostLineItem[];
  data?: unknown;
}

export interface IngestBody {
  agent_slug: string;
  events: BenchEvent[];
}
