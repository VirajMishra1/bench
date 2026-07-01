import type { R2Bucket } from "@cloudflare/workers-types";

/** Configured bindings come from Wrangler-generated `worker-bindings.d.ts`. */
export interface Env extends WorkerBindings {
  ARCHIVE?: R2Bucket;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_SLUG?: string;
  SESSION_SECRET: string;
  BENCHMARK_RUNNER_TOKEN?: string;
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
  hide_event_data?: number;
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
  forked_from_agent_id?: string | null;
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

export type CapabilitySourceVisibility =
  | "not_declared"
  | "open_source"
  | "source_available"
  | "closed_source";

export interface CapabilityBenchmarkClaim {
  suite_id: string;
  suite_version: string;
  submission_id: string;
}

export interface CapabilityRetentionPolicy {
  input_days: number | null;
  output_days: number | null;
  event_days: number | null;
  training_use: "not_declared" | "none" | "owner_only" | "provider_allowed";
}

/**
 * Versioned Bench extension attached to an immutable capability manifest.
 * The legacy `CapabilityProvenance` name remains for source compatibility.
 */
export interface CapabilityProvenance {
  schema_version: "1";
  source_repository: string | null;
  source_visibility: CapabilitySourceVisibility;
  source_commit: string | null;
  license: string | null;
  provider_name: string | null;
  benchmark_claims: CapabilityBenchmarkClaim[];
  retention_policy: CapabilityRetentionPolicy;
  invocation_policy: {
    mode: InvocationPolicyMode | "not_declared";
  };
}

export interface CapabilityManifestRow {
  id: string;
  agent_id: string;
  version: number;
  schema_version: "1";
  manifest_json: string;
  provenance_json: string | null;
  r2_key: string | null;
  created_at: string;
}

export type ManifestVerificationKind = "repository" | "endpoint";
export type ManifestVerificationMethod = "signed_file" | "http_challenge";
export type ManifestVerificationStatus = "pending" | "verified" | "failed";

export interface AgentManifestVerificationRow {
  agent_id: string;
  manifest_version: number;
  kind: ManifestVerificationKind;
  method: ManifestVerificationMethod;
  target: string;
  challenge_token: string;
  status: ManifestVerificationStatus;
  verified_at: string | null;
  updated_at: string;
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
  cost_source: CostSource | "mixed" | null;
  cost_breakdown: string | null;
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

export type CostSource = "manual" | "estimated" | "provider_reported";

export interface CostLineItem {
  source: CostSource;
  amount_usd: number;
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
  cost_breakdown?: CostLineItem[];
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
  stats(filter?: {
    hideInputs?: boolean;
    hideOutputs?: boolean;
    hideEventData?: boolean;
  }): Promise<DOStatsResponse>;
  rpc(msg: DOIngestMessage): Promise<void>;
  fetch(req: Request): Promise<Response>;
}

export interface MetricsStubShape {
  stats(): Promise<{ tasks_today: number; tasks_total: number; agents_live: number; agents_total: number }>;
  record(delta: { tasks: number; agentId: string }): Promise<void>;
  fetch(req: Request): Promise<Response>;
}
