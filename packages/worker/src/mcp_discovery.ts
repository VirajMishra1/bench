import { listPublicBenchmarks } from "./benchmarks";
import { serializeManifest, serializePublicPolicy } from "./capabilities";
import { baseUrl } from "./lib";
import type {
  AgentInvocationPolicyRow,
  CapabilityManifestRow,
  Env,
  InvocationPolicyMode,
} from "./types";

export type AgentSearchSort = "verified" | "recent" | "runs";

export interface AgentSearchInput {
  query?: string;
  category?: string;
  framework?: string;
  model?: string;
  reusable?: boolean;
  verified?: boolean;
  license?: string;
  liveCallable?: boolean;
  maxCostPerRunUsd?: number;
  maxP50LatencyMs?: number;
  sort?: AgentSearchSort;
  limit?: number;
}

interface DiscoveryRow {
  id: string;
  github_login: string;
  slug: string;
  display_name: string;
  description: string | null;
  category: string | null;
  model: string | null;
  framework: string | null;
  architecture: string | null;
  tools: string | null;
  repo_url: string | null;
  is_listed: number;
  total_runs: number;
  success_runs: number;
  total_cost_usd: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  avg_eval_score: number;
  created_at: string;
  last_event_at: string | null;
  manifest_id: string | null;
  manifest_version: number | null;
  manifest_schema_version: "1" | null;
  manifest_json: string | null;
  manifest_created_at: string | null;
  manifest_provenance_json: string | null;
  policy_mode: InvocationPolicyMode | null;
  public_daily_quota: number | null;
  policy_updated_at: string | null;
  verified_submissions: number;
  latest_verified_at: string | null;
  endpoint_verified: number;
}

const SEARCH_LIMIT = 20;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function cleanOptional(value: string | undefined, maxLength: number): string | undefined {
  const cleaned = value?.trim();
  return cleaned ? cleaned.slice(0, maxLength) : undefined;
}

function manifestFromRow(row: DiscoveryRow) {
  if (
    !row.manifest_id
    || !row.manifest_version
    || !row.manifest_schema_version
    || !row.manifest_json
    || !row.manifest_created_at
  ) return null;
  return serializeManifest({
    id: row.manifest_id,
    agent_id: row.id,
    version: row.manifest_version,
    schema_version: row.manifest_schema_version,
    manifest_json: row.manifest_json,
    provenance_json: row.manifest_provenance_json,
    r2_key: null,
    created_at: row.manifest_created_at,
  } satisfies CapabilityManifestRow);
}

function policyFromRow(row: DiscoveryRow): AgentInvocationPolicyRow {
  return {
    agent_id: row.id,
    mode: row.policy_mode ?? "disabled",
    allowed_caller_ids: "[]",
    public_daily_quota: row.public_daily_quota ?? 0,
    approval_message: null,
    updated_at: row.policy_updated_at ?? "",
  };
}

function invocationSummary(
  env: Env,
  hasManifest: boolean,
  policy: ReturnType<typeof serializePublicPolicy>,
) {
  const configured = hasManifest && policy.invocable;
  const available = configured
    && env.REMOTE_INVOCATION_ENABLED === "true"
    && !!env.EGRESS;
  return {
    ...policy,
    configured,
    available,
    status: available
      ? "available"
      : configured
        ? "configured_but_gateway_offline"
        : "not_configured",
  };
}

function telemetry(row: DiscoveryRow) {
  return {
    source: "owner_telemetry",
    caveat: "Observed owner-submitted workloads; not a controlled benchmark or ranking.",
    total_runs: row.total_runs,
    success_rate: row.total_runs ? row.success_runs / row.total_runs : null,
    avg_eval_score: row.total_runs ? row.avg_eval_score : null,
    latency_ms: {
      p50: row.total_runs ? row.p50_latency_ms : null,
      p95: row.total_runs ? row.p95_latency_ms : null,
    },
    total_cost_usd: row.total_cost_usd,
    last_event_at: row.last_event_at,
  };
}

function recipe(row: DiscoveryRow) {
  let tools: string[] = [];
  if (row.tools) {
    try {
      const parsed = JSON.parse(row.tools);
      if (Array.isArray(parsed)) {
        tools = parsed.filter((tool): tool is string => typeof tool === "string");
      }
    } catch {
      // Legacy comma-separated values remain readable without exposing raw JSON.
      tools = row.tools.split(",").map((tool) => tool.trim()).filter(Boolean);
    }
  }
  return {
    model: row.model,
    framework: row.framework,
    architecture: row.architecture,
    tools,
  };
}

function commonAgent(env: Env, row: DiscoveryRow) {
  const base = baseUrl(env);
  const handle = `@${row.github_login}/${row.slug}`;
  const manifest = manifestFromRow(row);
  const hasManifest = !!manifest;
  const policy = serializePublicPolicy(policyFromRow(row));
  return {
    handle,
    display_name: row.display_name,
    description: row.description,
    category: row.category,
    listed: !!row.is_listed,
    recipe: recipe(row),
    skills: manifest?.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
    })) ?? [],
    protocols: manifest
      ? [...new Set(manifest.interfaces.map((entry) => entry.protocol))]
      : [],
    invocation: invocationSummary(env, hasManifest, policy),
    live_callable: hasManifest && !!row.endpoint_verified && policy.invocable,
    owner_telemetry: telemetry(row),
    verified_benchmark_summary: {
      source: "controlled_benchmarks",
      verified_submissions: row.verified_submissions,
      latest_verified_at: row.latest_verified_at,
    },
    links: {
      profile: `${base}/u/${encodeURIComponent(row.github_login)}/${encodeURIComponent(row.slug)}`,
      capability: `${base}/api/agents/${encodeURIComponent(row.github_login)}/${encodeURIComponent(row.slug)}/capability`,
      repository: row.repo_url,
    },
  };
}

const DISCOVERY_SELECT = `
  WITH latest_manifest AS (
    SELECT m.*
    FROM agent_capability_manifests m
    WHERE m.version = (
      SELECT MAX(newer.version)
      FROM agent_capability_manifests newer
      WHERE newer.agent_id = m.agent_id
    )
  ),
  verified AS (
    SELECT s.agent_id, COUNT(*) AS verified_submissions, MAX(s.verified_at) AS latest_verified_at
    FROM benchmark_submissions s
    JOIN benchmark_suite_versions v ON v.id = s.suite_version_id
    JOIN benchmark_suites b ON b.id = v.suite_id
    WHERE s.status = 'completed'
      AND s.verified_at IS NOT NULL
      AND v.published_at IS NOT NULL
      AND b.is_public = 1
    GROUP BY s.agent_id
  ),
  endpoint_verification AS (
    SELECT agent_id, manifest_version, status
    FROM agent_manifest_verifications
    WHERE kind = 'endpoint'
  )
  SELECT
    a.id, u.github_login, a.slug, a.display_name, a.description, a.category,
    a.model, a.framework, a.architecture, a.tools, a.repo_url, a.is_listed,
    a.total_runs, a.success_runs, a.total_cost_usd, a.p50_latency_ms,
    a.p95_latency_ms, a.avg_eval_score, a.created_at, a.last_event_at,
    m.id AS manifest_id, m.version AS manifest_version,
    m.schema_version AS manifest_schema_version, m.manifest_json,
    m.created_at AS manifest_created_at, m.provenance_json AS manifest_provenance_json,
    p.mode AS policy_mode, p.public_daily_quota, p.updated_at AS policy_updated_at,
    COALESCE(v.verified_submissions, 0) AS verified_submissions,
    v.latest_verified_at,
    CASE WHEN ev.status = 'verified' THEN 1 ELSE 0 END AS endpoint_verified
  FROM agents a
  JOIN users u ON u.id = a.user_id
  LEFT JOIN latest_manifest m ON m.agent_id = a.id
  LEFT JOIN agent_invocation_policies p ON p.agent_id = a.id
  LEFT JOIN verified v ON v.agent_id = a.id
  LEFT JOIN endpoint_verification ev ON ev.agent_id = m.agent_id AND ev.manifest_version = m.version`;

export async function searchPublicAgents(env: Env, input: AgentSearchInput = {}) {
  const query = cleanOptional(input.query, 120);
  const category = cleanOptional(input.category, 60);
  const framework = cleanOptional(input.framework, 60);
  const model = cleanOptional(input.model, 80);
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 10), 1), SEARCH_LIMIT);
  const conditions = [
    "a.is_public = 1",
    "a.is_listed = 1",
    "(a.total_runs > 0 OR m.id IS NOT NULL)",
  ];
  const bindings: Array<string | number> = [];

  if (query) {
    const match = `%${escapeLike(query.toLowerCase())}%`;
    conditions.push(`(
      lower(a.display_name) LIKE ? ESCAPE '\\'
      OR lower(a.description) LIKE ? ESCAPE '\\'
      OR lower(a.category) LIKE ? ESCAPE '\\'
      OR lower(a.model) LIKE ? ESCAPE '\\'
      OR lower(a.framework) LIKE ? ESCAPE '\\'
      OR lower(a.architecture) LIKE ? ESCAPE '\\'
      OR lower(a.tools) LIKE ? ESCAPE '\\'
      OR lower(m.manifest_json) LIKE ? ESCAPE '\\'
    )`);
    bindings.push(match, match, match, match, match, match, match, match);
  }
  if (category) {
    conditions.push("lower(a.category) = ?");
    bindings.push(category.toLowerCase());
  }
  if (framework) {
    conditions.push("lower(a.framework) LIKE ? ESCAPE '\\'");
    bindings.push(`%${escapeLike(framework.toLowerCase())}%`);
  }
  if (model) {
    conditions.push("lower(a.model) LIKE ? ESCAPE '\\'");
    bindings.push(`%${escapeLike(model.toLowerCase())}%`);
  }
  if (input.reusable === true) {
    conditions.push("m.id IS NOT NULL AND COALESCE(p.mode, 'disabled') != 'disabled'");
  } else if (input.reusable === false) {
    conditions.push("(m.id IS NULL OR COALESCE(p.mode, 'disabled') = 'disabled')");
  }
  if (input.verified === true) {
    conditions.push("COALESCE(v.verified_submissions, 0) > 0");
  } else if (input.verified === false) {
    conditions.push("COALESCE(v.verified_submissions, 0) = 0");
  }
  const license = cleanOptional(input.license, 40);
  if (license) {
    conditions.push("lower(json_extract(m.provenance_json, '$.license')) = ?");
    bindings.push(license.toLowerCase());
  }
  const liveCallableCondition =
    "m.id IS NOT NULL AND COALESCE(p.mode, 'disabled') != 'disabled' AND ev.status = 'verified'";
  if (input.liveCallable === true) {
    conditions.push(liveCallableCondition);
  } else if (input.liveCallable === false) {
    conditions.push(`NOT (${liveCallableCondition})`);
  }
  if (typeof input.maxCostPerRunUsd === "number" && Number.isFinite(input.maxCostPerRunUsd)) {
    conditions.push("a.total_runs > 0 AND (a.total_cost_usd / a.total_runs) <= ?");
    bindings.push(Math.max(input.maxCostPerRunUsd, 0));
  }
  if (typeof input.maxP50LatencyMs === "number" && Number.isFinite(input.maxP50LatencyMs)) {
    conditions.push("a.total_runs > 0 AND a.p50_latency_ms <= ?");
    bindings.push(Math.max(Math.trunc(input.maxP50LatencyMs), 0));
  }

  const orderBy = input.sort === "recent"
    ? "a.last_event_at DESC, a.total_runs DESC, a.id ASC"
    : input.sort === "runs"
      ? "a.total_runs DESC, COALESCE(v.verified_submissions, 0) DESC, a.id ASC"
      : "COALESCE(v.verified_submissions, 0) DESC, a.total_runs DESC, a.last_event_at DESC, a.id ASC";

  const rows = await env.DB
    .prepare(`${DISCOVERY_SELECT}
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${orderBy}
      LIMIT ?`)
    .bind(...bindings, limit)
    .all<DiscoveryRow>();

  return {
    agents: rows.results.map((row) => commonAgent(env, row)),
    count: rows.results.length,
    limit,
    interpretation: {
      verified_first: input.sort !== "recent" && input.sort !== "runs",
      note: "Verified benchmark evidence and owner telemetry are intentionally reported separately.",
    },
  };
}

export async function getPublicAgent(env: Env, handle: string) {
  const match = handle.trim().match(/^@?([A-Za-z0-9_-]{1,39})\/([a-z0-9][a-z0-9_-]{0,59})$/);
  if (!match) return null;

  const row = await env.DB
    .prepare(`${DISCOVERY_SELECT}
      WHERE lower(u.github_login) = lower(?) AND a.slug = ? AND a.is_public = 1
      LIMIT 1`)
    .bind(match[1], match[2])
    .first<DiscoveryRow>();
  if (!row) return null;

  const manifest = manifestFromRow(row);
  const benchmarkContracts = await listPublicBenchmarks(env, { agentId: row.id });
  const verifiedSubmissions = benchmarkContracts.flatMap((benchmark) => benchmark.submissions);
  const base = baseUrl(env);
  const agent = commonAgent(env, row);

  return {
    ...agent,
    capability_manifest: manifest,
    verified_benchmarks: {
      source: "controlled_benchmarks",
      caveat: "Only completed submissions verified by a trusted runner are included.",
      submissions: verifiedSubmissions,
    },
    links: {
      ...agent.links,
      invoke: `${base}/api/agents/${encodeURIComponent(row.github_login)}/${encodeURIComponent(row.slug)}/invoke`,
    },
  };
}

export async function getPublicBenchmarkContracts(env: Env) {
  return {
    benchmarks: await listPublicBenchmarks(env),
    note: "Contracts are versioned. Results include only completed, trusted-runner-verified submissions.",
    telemetry_separation: "Benchmark measurements are never inferred from owner telemetry.",
    links: {
      registry: `${baseUrl(env)}/api/benchmarks`,
    },
  };
}
