/**
 * Read-only public benchmark registry.
 *
 * Controlled benchmark runs are deliberately independent from owner telemetry.
 * This module contains no submission/verification endpoint: only an internal,
 * trusted runner should write results and set verified_at.
 */

import type { Context } from "hono";
import type { Env } from "./types";

type Ctx = { Bindings: Env };

interface SuiteVersionRow {
  suite_id: string;
  title: string;
  description: string;
  task_type: string;
  license: string;
  suite_version_id: string;
  version: string;
  case_count: number;
  required_repetitions: number;
  grader_id: string;
  grader_version: string;
  grader_is_deterministic: number;
  contract_digest: string;
  cases_digest: string;
  grader_digest: string;
  contract_metadata: string;
  published_at: string;
}

interface MeasurementRow {
  submission_id: string;
  suite_version_id: string;
  verified_at: string;
  verification_method: string;
  runner_version: string;
  github_login: string;
  agent_slug: string;
  display_name: string;
  repetition_id: string | null;
  repetition_index: number | null;
  repetition_status: string | null;
  run_id: string | null;
  case_id: string | null;
  score: number | null;
  duration_ms: number | null;
  cost_usd: number | null;
  public_evidence_count: number;
}

interface SubmissionAccumulator {
  id: string;
  suite_version_id: string;
  verified_at: string;
  verification_method: string;
  runner_version: string;
  agent: { login: string; slug: string; display_name: string };
  repetition_ids: Set<string>;
  cases_by_repetition: Map<string, Set<string>>;
  case_ids: Set<string>;
  run_ids: Set<string>;
  scores: number[];
  latencies: number[];
  total_cost_usd: number;
  public_evidence_count: number;
}

function round(value: number, places = 4): number {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function percentile(sorted: number[], percentileValue: number): number | null {
  if (!sorted.length) return null;
  const index = Math.max(0, Math.ceil((percentileValue / 100) * sorted.length) - 1);
  return sorted[Math.min(index, sorted.length - 1)];
}

function median(sorted: number[]): number | null {
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : round((sorted[middle - 1] + sorted[middle]) / 2, 2);
}

function safeContractMetadata(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function serializeSuite(row: SuiteVersionRow) {
  return {
    id: row.suite_id,
    title: row.title,
    description: row.description,
    task_type: row.task_type,
    license: row.license,
    version: {
      id: row.suite_version_id,
      version: row.version,
      case_count: row.case_count,
      required_repetitions: row.required_repetitions,
      expected_sample_size: row.case_count * row.required_repetitions,
      grader: {
        id: row.grader_id,
        version: row.grader_version,
        deterministic: !!row.grader_is_deterministic,
      },
      digests: {
        contract: row.contract_digest,
        cases: row.cases_digest,
        grader: row.grader_digest,
      },
      metadata: safeContractMetadata(row.contract_metadata),
      published_at: row.published_at,
    },
  };
}

function aggregateSubmissions(
  rows: MeasurementRow[],
  suitesByVersion: Map<string, SuiteVersionRow>,
) {
  const submissions = new Map<string, SubmissionAccumulator>();

  for (const row of rows) {
    let aggregate = submissions.get(row.submission_id);
    if (!aggregate) {
      aggregate = {
        id: row.submission_id,
        suite_version_id: row.suite_version_id,
        verified_at: row.verified_at,
        verification_method: row.verification_method,
        runner_version: row.runner_version,
        agent: {
          login: row.github_login,
          slug: row.agent_slug,
          display_name: row.display_name,
        },
        repetition_ids: new Set(),
        cases_by_repetition: new Map(),
        case_ids: new Set(),
        run_ids: new Set(),
        scores: [],
        latencies: [],
        total_cost_usd: 0,
        public_evidence_count: 0,
      };
      submissions.set(row.submission_id, aggregate);
    }

    if (row.repetition_id && row.repetition_status === "completed") {
      aggregate.repetition_ids.add(row.repetition_id);
      if (!aggregate.cases_by_repetition.has(row.repetition_id)) {
        aggregate.cases_by_repetition.set(row.repetition_id, new Set());
      }
    }
    if (row.run_id && !aggregate.run_ids.has(row.run_id)) {
      aggregate.run_ids.add(row.run_id);
      if (row.case_id) {
        aggregate.case_ids.add(row.case_id);
        if (row.repetition_id && row.repetition_status === "completed") {
          aggregate.cases_by_repetition.get(row.repetition_id)?.add(row.case_id);
        }
      }
      if (typeof row.score === "number") aggregate.scores.push(row.score);
      if (typeof row.duration_ms === "number") aggregate.latencies.push(row.duration_ms);
      if (typeof row.cost_usd === "number") aggregate.total_cost_usd += row.cost_usd;
      aggregate.public_evidence_count += Number(row.public_evidence_count) || 0;
    }
  }

  return [...submissions.values()]
    .sort((a, b) => b.verified_at.localeCompare(a.verified_at) || a.id.localeCompare(b.id))
    .map((submission) => {
      const suite = suitesByVersion.get(submission.suite_version_id);
      if (!suite) return null;
      const latencies = [...submission.latencies].sort((a, b) => a - b);
      const expectedSampleSize = suite.case_count * suite.required_repetitions;
      const sampleSize = submission.run_ids.size;
      const eachRepetitionComplete =
        submission.cases_by_repetition.size === suite.required_repetitions
        && [...submission.cases_by_repetition.values()]
          .every((caseIds) => caseIds.size === suite.case_count);
      return {
        id: submission.id,
        agent: submission.agent,
        suite: { id: suite.suite_id, version: suite.version },
        measurement: {
          score: submission.scores.length
            ? round(submission.scores.reduce((sum, score) => sum + score, 0) / submission.scores.length)
            : null,
          sample_size: sampleSize,
          distinct_cases: submission.case_ids.size,
          completed_repetitions: submission.repetition_ids.size,
          expected_sample_size: expectedSampleSize,
          required_repetitions: suite.required_repetitions,
          coverage_complete:
            sampleSize === expectedSampleSize
            && submission.case_ids.size === suite.case_count
            && submission.repetition_ids.size === suite.required_repetitions
            && eachRepetitionComplete,
          cost_usd: round(submission.total_cost_usd, 6),
          latency_ms: {
            median: median(latencies),
            p95: percentile(latencies, 95),
          },
        },
        verification: {
          verified_at: submission.verified_at,
          method: submission.verification_method,
          runner_version: submission.runner_version,
        },
        evidence: {
          public_items: submission.public_evidence_count,
        },
      };
    })
    .filter((submission): submission is NonNullable<typeof submission> => submission !== null);
}

async function publishedSuiteVersions(
  env: Env,
  filter?: { suiteId?: string; version?: string },
): Promise<SuiteVersionRow[]> {
  const conditions = ["s.is_public = 1", "v.published_at IS NOT NULL"];
  const bindings: string[] = [];
  if (filter?.suiteId) {
    conditions.push("s.id = ?");
    bindings.push(filter.suiteId);
  }
  if (filter?.version) {
    conditions.push("v.version = ?");
    bindings.push(filter.version);
  }

  const rows = await env.DB
    .prepare(
      `SELECT
         s.id AS suite_id, s.title, s.description, s.task_type, s.license,
         v.id AS suite_version_id, v.version, v.case_count, v.required_repetitions,
         v.grader_id, v.grader_version, v.grader_is_deterministic,
         v.contract_digest, v.cases_digest, v.grader_digest,
         v.contract_metadata, v.published_at
       FROM benchmark_suites s
       JOIN benchmark_suite_versions v ON v.suite_id = s.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY s.id ASC, v.published_at DESC, v.version DESC`,
    )
    .bind(...bindings)
    .all<SuiteVersionRow>();
  return rows.results;
}

async function verifiedMeasurements(
  env: Env,
  filter?: { suiteId?: string; version?: string; agentId?: string },
): Promise<MeasurementRow[]> {
  const conditions = [
    "bs.is_public = 1",
    "bv.published_at IS NOT NULL",
    "s.status = 'completed'",
    "s.verified_at IS NOT NULL",
    "a.is_public = 1",
  ];
  const bindings: string[] = [];
  if (filter?.suiteId) {
    conditions.push("bs.id = ?");
    bindings.push(filter.suiteId);
  }
  if (filter?.version) {
    conditions.push("bv.version = ?");
    bindings.push(filter.version);
  }
  if (filter?.agentId) {
    conditions.push("a.id = ?");
    bindings.push(filter.agentId);
  }

  const rows = await env.DB
    .prepare(
      `SELECT
         s.id AS submission_id, s.suite_version_id, s.verified_at,
         s.verification_method, s.runner_version,
         u.github_login, a.slug AS agent_slug, a.display_name,
         r.id AS repetition_id, r.repetition_index, r.status AS repetition_status,
         br.id AS run_id, br.case_id, br.score, br.duration_ms, br.cost_usd,
         (
           SELECT COUNT(*) FROM benchmark_evidence e
           WHERE e.run_id = br.id AND e.visibility = 'public'
         ) AS public_evidence_count
       FROM benchmark_submissions s
       JOIN benchmark_suite_versions bv ON bv.id = s.suite_version_id
       JOIN benchmark_suites bs ON bs.id = bv.suite_id
       JOIN agents a ON a.id = s.agent_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN benchmark_repetitions r ON r.submission_id = s.id
       LEFT JOIN benchmark_runs br ON br.repetition_id = r.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY s.verified_at DESC, s.id ASC, r.repetition_index ASC, br.case_id ASC`,
    )
    .bind(...bindings)
    .all<MeasurementRow>();
  return rows.results;
}

export async function listPublicBenchmarks(
  env: Env,
  filter?: { suiteId?: string; version?: string; agentId?: string },
) {
  const suites = await publishedSuiteVersions(env, filter);
  const measurements = await verifiedMeasurements(env, filter);
  const suitesByVersion = new Map(suites.map((suite) => [suite.suite_version_id, suite]));
  const submissions = aggregateSubmissions(measurements, suitesByVersion);
  const submissionsByVersion = new Map<string, typeof submissions>();
  for (const submission of submissions) {
    const versionId = suites.find(
      (suite) => suite.suite_id === submission.suite.id && suite.version === submission.suite.version,
    )?.suite_version_id;
    if (!versionId) continue;
    const bucket = submissionsByVersion.get(versionId) ?? [];
    bucket.push(submission);
    submissionsByVersion.set(versionId, bucket);
  }

  return suites.map((suite) => ({
    ...serializeSuite(suite),
    submissions: submissionsByVersion.get(suite.suite_version_id) ?? [],
  }));
}

/** GET /api/benchmarks — all published contracts and their measured submissions. */
export async function listBenchmarksHandler(c: Context<Ctx>) {
  return c.json({ benchmarks: await listPublicBenchmarks(c.env) });
}

/**
 * GET /api/benchmarks/:suiteId/:version?
 * Without a version, returns the most recently published contract version.
 */
export async function getBenchmarkHandler(c: Context<Ctx>) {
  const suiteId = c.req.param("suiteId") ?? "";
  const requestedVersion = c.req.param("version") || undefined;
  const benchmarks = await listPublicBenchmarks(c.env, {
    suiteId,
    version: requestedVersion,
  });
  const benchmark = benchmarks[0];
  if (!benchmark) return c.json({ error: "benchmark not found" }, 404);
  return c.json({ benchmark });
}
