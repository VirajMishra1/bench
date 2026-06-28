import type {
  D1Database,
  KVNamespace,
  R2Bucket,
  Ai,
  Fetcher,
  DurableObjectNamespace,
  RateLimit,
} from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  SESSIONS: KVNamespace;
  ARCHIVE?: R2Bucket;
  AI: Ai;
  BROWSER: Fetcher;
  ASSETS: Fetcher;
  AGENT: DurableObjectNamespace;
  METRICS: DurableObjectNamespace;
  EVAL: Workflow;
  CLUSTER: Workflow;
  INGEST_RATE_LIMITER: RateLimit;

  JUDGE_MODEL: string;
  EVENT_RING_SIZE: string;
  BADGE_CACHE_TTL: string;
  BASE_URL: string;
  REMOTE_INVOCATION_ENABLED?: string;
  GITHUB_OAUTH_CLIENT_ID: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  SESSION_SECRET: string;
}

export interface Workflow {
  create(opts: { id?: string; params?: unknown }): Promise<WorkflowInstance>;
  get(id: string): Promise<WorkflowInstance>;
}
export interface WorkflowInstance {
  id: string;
  status(): Promise<{ status: string; output?: unknown; error?: unknown }>;
}

// ── DB row types ────────────────────────────────────────────────────
export interface UserRow {
  id: string;
  github_id: string;
  github_login: string;
  avatar_url: string | null;
  api_token: string;
  created_at: string;
  private_by_default?: number;
  notify_webhook_url?: string | null;
  bio?: string | null;
  x_handle?: string | null;
}

export interface AgentRow {
  id: string;
  user_id: string;
  slug: string;
  display_name: string;
  description: string | null;
  is_public: number;
  is_listed?: number;
  total_runs: number;
  success_runs: number;
  total_cost_usd: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  avg_eval_score: number;
  created_at: string;
  last_event_at: string | null;
  hide_inputs?: number;
  hide_outputs?: number;
  category?: string | null;
  follower_count?: number;
  repo_url?: string | null;
  model?: string | null;
  framework?: string | null;
  architecture?: string | null;
  tools?: string | null;
  ingest_key_hash?: string | null;
  ingest_key_suffix?: string | null;
  ingest_key_revoked_at?: string | null;
}

// ── Permissioned agent reuse ───────────────────────────────────────
export type CapabilityInterfaceProtocol = "a2a" | "mcp" | "https";

export interface CapabilitySkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  input_modes: string[];
  output_modes: string[];
  examples: string[];
}

export interface CapabilityInterface {
  protocol: CapabilityInterfaceProtocol;
  url: string;
}

export interface CapabilityManifestV1 {
  schema_version: "1";
  description: string;
  skills: CapabilitySkill[];
  interfaces: CapabilityInterface[];
}

export interface CapabilityManifestRow {
  id: string;
  agent_id: string;
  version: number;
  schema_version: "1";
  manifest_json: string;
  created_at: string;
}

export type InvocationPolicyMode =
  | "disabled"
  | "approval"
  | "allowlist"
  | "public_quota";

export interface AgentInvocationPolicyRow {
  agent_id: string;
  mode: InvocationPolicyMode;
  allowed_caller_ids: string;
  public_daily_quota: number;
  approval_message: string | null;
  updated_at: string;
}

export interface InvocationPolicyInput {
  mode: InvocationPolicyMode;
  allowed_caller_ids: string[];
  public_daily_quota: number;
  approval_message: string | null;
}

export type TaskStatus = "running" | "success" | "failed";

export interface TaskRow {
  id: string;
  agent_id: string;
  parent_task_id: string | null;
  name: string;
  input: string | null;
  output: string | null;
  status: TaskStatus;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  cost_usd: number;
  eval_score: number | null;
  eval_reasoning: string | null;
  metadata: string | null;
}

export type EventKind =
  | "task.start"
  | "task.end"
  | "task.log"
  | "llm.call"
  | "tool.use"
  | "custom";

export interface EventRow {
  id: string;
  agent_id: string;
  task_id: string | null;
  kind: EventKind;
  ts: string;
  data: string | null;
}

// ── Wire DTOs (what the SDK sends) ──────────────────────────────────
export interface IngestEvent {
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
  display_name?: string;
  model?: string;
  framework?: string;
  architecture?: string;
  tools?: string[];
  events: IngestEvent[];
}

// ── DO message shapes ───────────────────────────────────────────────
export interface DOIngestMessage {
  type: "ingest";
  events: IngestEvent[];
}

export interface DOStatsResponse {
  total_runs: number;
  success_runs: number;
  success_rate: number;
  total_cost_usd: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  avg_eval_score: number;
  recent_events: IngestEvent[];
}

// ── Typed DO stub interfaces (Cloudflare types don't surface RPC methods) ─
export interface AgentStub {
  ingest(events: IngestEvent[]): Promise<void>;
  stats(filter?: { hideInputs?: boolean; hideOutputs?: boolean }): Promise<DOStatsResponse>;
  rpc(msg: DOIngestMessage): Promise<void>;
  fetch(req: Request): Promise<Response>;
}

export interface MetricsStubShape {
  stats(): Promise<{ tasks_today: number; tasks_total: number; agents_live: number; agents_total: number }>;
  record(delta: { tasks: number; agentId: string }): Promise<void>;
  fetch(req: Request): Promise<Response>;
}
