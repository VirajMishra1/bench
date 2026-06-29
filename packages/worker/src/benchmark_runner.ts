/**
 * Trusted-runner ingestion: the only writer of benchmark_submissions/
 * repetitions/runs/evidence. A runner authenticates with a static bearer
 * secret (BENCHMARK_RUNNER_TOKEN) — distinct from owner session/CSRF and from
 * per-agent ingest keys, because this writes the canonical verified score,
 * not owner-submitted telemetry. Off by default: an unconfigured secret
 * fails closed (503), matching SESSION_SECRET/EGRESS elsewhere in this repo.
 */

import type { Context } from "hono";
import { sha256 } from "./auth";
import { nowIso, uid } from "./lib";
import { readBoundedJsonRequest } from "./remote_invocation";
import type { Env } from "./types";
import { recordActivationEvent } from "./activation_metrics";

type Ctx = { Bindings: Env };

// A full suite submission (multiple repetitions x cases, plus optional
// evidence text) is bigger than a single skill invocation, so this gets its
// own cap rather than reusing remote_invocation.ts's MAX_REQUEST_BYTES.
const MAX_SUBMISSION_BYTES = 2 * 1024 * 1024;
const MAX_EVIDENCE_CONTENT_BYTES = 64 * 1024;
const EVIDENCE_KINDS = new Set(["grader_report", "trace", "artifact"]);
const HEX_64 = /^[0-9a-f]{64}$/i;

interface SuiteVersionContract {
  id: string;
  case_count: number;
  required_repetitions: number;
}

interface RunInput {
  case_id: string;
  score: number;
  grader_valid: boolean;
  duration_ms: number;
  cost_usd?: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
  output_digest?: string | null;
  grader_details?: unknown;
  started_at: string;
  completed_at: string;
}

interface EvidenceInput {
  case_id: string;
  repetition_index: number;
  kind: "grader_report" | "trace" | "artifact";
  media_type: string;
  content: string;
  visibility?: "private" | "public";
}

interface SubmissionInput {
  suite_id: string;
  suite_version: string;
  agent_handle: string;
  runner_version: string;
  repetitions: Array<{ runs: RunInput[] }>;
  evidence?: EvidenceInput[];
}

function authorized(c: Context<Ctx>, expected: string): Promise<boolean> {
  const header = c.req.header("Authorization") || "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!presented) return Promise.resolve(false);
  return Promise.all([sha256(presented), sha256(expected)]).then(([a, b]) => a === b);
}

async function findSuiteVersion(
  env: Env,
  suiteId: string,
  version: string,
): Promise<SuiteVersionContract | null> {
  return env.DB
    .prepare(
      `SELECT v.id, v.case_count, v.required_repetitions
         FROM benchmark_suite_versions v
         JOIN benchmark_suites s ON s.id = v.suite_id
        WHERE s.id = ? AND v.version = ? AND v.published_at IS NOT NULL`,
    )
    .bind(suiteId, version)
    .first<SuiteVersionContract>();
}

async function findAgentId(env: Env, handle: string): Promise<{ id: string; user_id: string } | null> {
  const match = String(handle).trim().match(/^@?([A-Za-z0-9_-]{1,39})\/([a-z0-9][a-z0-9_-]{0,59})$/);
  if (!match) return null;
  const row = await env.DB
    .prepare(
      `SELECT a.id, a.user_id FROM agents a JOIN users u ON u.id = a.user_id
        WHERE lower(u.github_login) = lower(?) AND a.slug = ?`,
    )
    .bind(match[1], match[2])
    .first<{ id: string; user_id: string }>();
  return row ?? null;
}

function validRunNumber(value: unknown, max: number): boolean {
  return value === undefined || value === null || (typeof value === "number" && value >= 0 && value <= max);
}

function validationError(body: unknown, suite: SuiteVersionContract): string | null {
  const input = body as Partial<SubmissionInput>;
  if (typeof input.runner_version !== "string" || !input.runner_version.trim() || input.runner_version.length > 100) {
    return "runner_version is required and must be at most 100 characters.";
  }
  if (!Array.isArray(input.repetitions) || input.repetitions.length !== suite.required_repetitions) {
    return `repetitions must contain exactly ${suite.required_repetitions} entries.`;
  }
  for (const repetition of input.repetitions) {
    if (!Array.isArray(repetition.runs) || repetition.runs.length !== suite.case_count) {
      return `each repetition must contain exactly ${suite.case_count} runs.`;
    }
    const caseIds = new Set<string>();
    for (const run of repetition.runs) {
      if (typeof run.case_id !== "string" || !run.case_id.trim() || run.case_id.length > 100) {
        return "every run needs a case_id of at most 100 characters.";
      }
      if (caseIds.has(run.case_id)) return `duplicate case_id within a repetition: ${run.case_id}`;
      caseIds.add(run.case_id);
      if (typeof run.score !== "number" || run.score < 0 || run.score > 1) {
        return `run ${run.case_id}: score must be between 0 and 1.`;
      }
      if (typeof run.grader_valid !== "boolean") return `run ${run.case_id}: grader_valid must be a boolean.`;
      if (typeof run.duration_ms !== "number" || run.duration_ms < 0 || run.duration_ms > 24 * 60 * 60 * 1000) {
        return `run ${run.case_id}: duration_ms must be between 0 and 24h.`;
      }
      if (typeof run.started_at !== "string" || typeof run.completed_at !== "string") {
        return `run ${run.case_id}: started_at/completed_at are required.`;
      }
      if (!validRunNumber(run.cost_usd, 1000)) return `run ${run.case_id}: cost_usd must be between 0 and 1000.`;
      if (!validRunNumber(run.input_tokens, 10_000_000) || !validRunNumber(run.output_tokens, 10_000_000)) {
        return `run ${run.case_id}: token counts must be between 0 and 10,000,000.`;
      }
      if (run.output_digest != null && !HEX_64.test(run.output_digest)) {
        return `run ${run.case_id}: output_digest must be a 64-character hex sha256.`;
      }
      if (run.grader_details !== undefined && JSON.stringify(run.grader_details).length > 8192) {
        return `run ${run.case_id}: grader_details must serialize to at most 8 KiB.`;
      }
    }
  }
  for (const item of input.evidence ?? []) {
    if (!EVIDENCE_KINDS.has(item.kind)) return "evidence.kind must be grader_report, trace, or artifact.";
    if (typeof item.media_type !== "string" || !item.media_type.trim() || item.media_type.length > 100) {
      return "evidence.media_type is required and must be at most 100 characters.";
    }
    if (typeof item.content !== "string" || item.content.length > MAX_EVIDENCE_CONTENT_BYTES) {
      return `evidence.content must be a string of at most ${MAX_EVIDENCE_CONTENT_BYTES} bytes.`;
    }
    if (item.visibility !== undefined && item.visibility !== "private" && item.visibility !== "public") {
      return "evidence.visibility must be private or public.";
    }
    if (
      typeof item.repetition_index !== "number"
      || item.repetition_index < 1
      || item.repetition_index > suite.required_repetitions
    ) {
      return "evidence.repetition_index is out of range.";
    }
  }
  return null;
}

/** Best-effort evidence archival, mirroring capabilities.ts's R2 pattern: D1 stays authoritative. */
async function archiveEvidence(env: Env, runId: string, item: EvidenceInput): Promise<string | null> {
  if (!env.ARCHIVE) return null;
  const r2Key = `benchmark-evidence/${runId}/${item.kind}.txt`;
  try {
    await env.ARCHIVE.put(r2Key, item.content, { httpMetadata: { contentType: item.media_type } });
    return r2Key;
  } catch {
    return null;
  }
}

export async function postBenchmarkSubmissionHandler(c: Context<Ctx>) {
  const expectedToken = c.env.BENCHMARK_RUNNER_TOKEN;
  if (!expectedToken) return c.json({ error: "benchmark runner is not configured" }, 503);
  if (!(await authorized(c, expectedToken))) return c.json({ error: "unauthorized" }, 401);

  const parsed = await readBoundedJsonRequest(c.req.raw, MAX_SUBMISSION_BYTES);
  if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
  const body = parsed.value as Partial<SubmissionInput>;
  if (!body || typeof body.suite_id !== "string" || typeof body.suite_version !== "string") {
    return c.json({ error: "suite_id and suite_version are required." }, 400);
  }
  if (typeof body.agent_handle !== "string") {
    return c.json({ error: "agent_handle is required." }, 400);
  }

  const suiteVersion = await findSuiteVersion(c.env, body.suite_id, body.suite_version);
  if (!suiteVersion) return c.json({ error: "unknown or unpublished suite version" }, 404);

  const error = validationError(body, suiteVersion);
  if (error) return c.json({ error }, 400);

  const agentRow = await findAgentId(c.env, body.agent_handle);
  if (!agentRow) return c.json({ error: "unknown agent_handle" }, 404);
  const agentId = agentRow.id;
  const agentUserId = agentRow.user_id;

  const submission = body as SubmissionInput;
  const now = nowIso();
  const submissionId = uid("submission");
  const statements = [
    c.env.DB.prepare(
      `INSERT INTO benchmark_submissions
         (id, suite_version_id, agent_id, status, submitted_at, completed_at,
          verified_at, verification_method, runner_version)
       VALUES (?, ?, ?, 'completed', ?, ?, ?, 'trusted-runner', ?)`,
    ).bind(submissionId, suiteVersion.id, agentId, now, now, now, submission.runner_version),
  ];

  const runIdsByCaseAndRepetition = new Map<string, string>();
  submission.repetitions.forEach((repetition, repetitionIndex) => {
    const repetitionId = uid("repetition");
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO benchmark_repetitions
           (id, submission_id, repetition_index, status, started_at, completed_at)
         VALUES (?, ?, ?, 'completed', ?, ?)`,
      ).bind(repetitionId, submissionId, repetitionIndex + 1, now, now),
    );
    for (const run of repetition.runs) {
      const runId = uid("run");
      runIdsByCaseAndRepetition.set(`${repetitionIndex + 1}:${run.case_id}`, runId);
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO benchmark_runs
             (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd,
              input_tokens, output_tokens, output_digest, grader_details, started_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          runId,
          repetitionId,
          run.case_id,
          run.score,
          run.grader_valid ? 1 : 0,
          run.duration_ms,
          run.cost_usd ?? 0,
          run.input_tokens ?? null,
          run.output_tokens ?? null,
          run.output_digest ?? null,
          run.grader_details ? JSON.stringify(run.grader_details) : null,
          run.started_at,
          run.completed_at,
        ),
      );
    }
  });

  await c.env.DB.batch(statements);

  // Evidence references run rows that only exist after the batch above commits,
  // so it's inserted in a second pass; archival failures are non-fatal per item.
  for (const item of submission.evidence ?? []) {
    const runId = runIdsByCaseAndRepetition.get(`${item.repetition_index}:${item.case_id}`);
    if (!runId) continue;
    const contentDigest = await sha256(item.content);
    const storageRef = await archiveEvidence(c.env, runId, item);
    await c.env.DB
      .prepare(
        `INSERT OR IGNORE INTO benchmark_evidence
           (id, run_id, kind, content_digest, media_type, storage_ref, visibility, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(uid("evidence"), runId, item.kind, contentDigest, item.media_type, storageRef, item.visibility ?? "private", now)
      .run();
  }

  // Fire-and-forget: record first verified run for activation funnel.
  // Must be before return so it executes; uses void to avoid blocking the 201.
  void recordActivationEvent(c.env, "first_verified_run", agentUserId).catch(() => {});

  return c.json({ submission_id: submissionId, verified_at: now }, 201);
}
