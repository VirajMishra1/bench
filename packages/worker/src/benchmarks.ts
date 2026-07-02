/**
 * Read-only public benchmark registry.
 *
 * Controlled benchmark runs are deliberately independent from owner telemetry.
 * This module contains no submission/verification endpoint: only an internal,
 * trusted runner should write results and set verified_at.
 */

import type { Context } from "hono";
import type { Env } from "./types";
import { CATEGORIES } from "./leaderboard";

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
  scores_by_repetition: Map<string, number[]>;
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

/** 95% CI on the mean score using Student's t for small repetition counts. */
function scoreConfidenceInterval95(scores: number[]): { mean: number; lower: number; upper: number } | null {
  if (scores.length < 2) return null;
  const mean = scores.reduce((sum, s) => sum + s, 0) / scores.length;
  const variance = scores.reduce((sum, s) => sum + (s - mean) ** 2, 0) / (scores.length - 1);
  const standardError = Math.sqrt(variance / scores.length);
  const t95 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
    2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
  ];
  const critical = t95[scores.length - 2] ?? 1.96;
  const margin = critical * standardError;
  return {
    mean: round(mean),
    lower: round(Math.max(0, mean - margin)),
    upper: round(Math.min(1, mean + margin)),
  };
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
        scores_by_repetition: new Map(),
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
      if (typeof row.score === "number" && row.repetition_id) {
        const repetitionScores = aggregate.scores_by_repetition.get(row.repetition_id) ?? [];
        repetitionScores.push(row.score);
        aggregate.scores_by_repetition.set(row.repetition_id, repetitionScores);
      }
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
      const repetitionScores = [...submission.scores_by_repetition.values()]
        .filter((scores) => scores.length === suite.case_count)
        .map((scores) => scores.reduce((sum, score) => sum + score, 0) / scores.length);
      const ci95 = scoreConfidenceInterval95(repetitionScores);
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
          score_ci95: ci95 ? { lower: ci95.lower, upper: ci95.upper } : null,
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
       LEFT JOIN benchmark_runs br ON br.repetition_id = r.id AND br.grader_valid = 1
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

/** GET /benchmarks — public, server-rendered registry page. */
export async function benchmarksPage(c: Context<Ctx>) {
  const benchmarks = await listPublicBenchmarks(c.env);
  const rawType = c.req.query("type") ?? "";
  const activeType = (CATEGORIES as readonly string[]).includes(rawType) ? rawType : "";
  return c.html(renderBenchmarksPage(benchmarks, activeType));
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtPct(score: number | null): string {
  return score == null ? "—" : `${Math.round(score * 100)}%`;
}

function fmtCost(usd: number): string {
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

function renderBenchmarksPage(benchmarks: Awaited<ReturnType<typeof listPublicBenchmarks>>, activeType: string): string {
  // task_type is a free-text methodology label chosen by the suite author
  // (e.g. "structured-research"), not itself one of the agent-level
  // CATEGORIES values — match by substring so "research" matches
  // "structured-research" instead of requiring an exact, brittle string.
  const matchesCategory = (taskType: string, cat: string) => taskType.toLowerCase().includes(cat);
  const filtered = activeType ? benchmarks.filter((b) => matchesCategory(b.task_type, activeType)) : benchmarks;
  const typeTabs = [
    `<a class="lb-tab ${!activeType ? "active" : ""}" href="/benchmarks">all</a>`,
    ...CATEGORIES.filter((cat) => cat !== "other").map((cat) => {
      const present = benchmarks.some((b) => matchesCategory(b.task_type, cat));
      return `<a class="lb-tab ${activeType === cat ? "active" : ""} ${present ? "" : "dim"}" href="/benchmarks?type=${encodeURIComponent(cat)}">${cat}</a>`;
    }),
  ].join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Verified benchmarks — Bench</title>
<meta name="description" content="Controlled, versioned benchmark suites with reproducible grading, repetition counts, confidence intervals, and verification dates — kept separate from owner production telemetry." />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='4' fill='%23e50914'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='central' text-anchor='middle' fill='white' font-family='monospace' font-weight='bold' font-size='20'%3Eb%3C/text%3E%3C/svg%3E" />
<link rel="stylesheet" href="/styles.css" />
<style>
  .bm-shell { max-width: 920px; margin: 0 auto; padding: 50px 24px 80px; }
  .bm-suite { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 20px 22px; margin-bottom: 22px; }
  .bm-suite-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
  .bm-suite-title { font-size: 18px; margin: 0 0 4px; }
  .bm-suite-desc { color: var(--text-muted); font-size: 13px; margin: 0; max-width: 560px; line-height: 1.5; }
  .bm-meta { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 14px; padding: 12px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
  .bm-meta-item { display: flex; flex-direction: column; gap: 2px; }
  .bm-meta-label { font-family: var(--mono); font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--text-dim); }
  .bm-meta-value { font-family: var(--mono); font-size: 12.5px; color: var(--text); }
  .bm-digest { font-family: var(--mono); font-size: 10.5px; color: var(--text-faint); }
  .bm-table { margin-top: 14px; width: 100%; border-collapse: collapse; }
  .bm-table-wrap { margin-top: 14px; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .bm-table th { text-align: left; font-family: var(--mono); font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--text-dim); padding: 6px 10px; border-bottom: 1px solid var(--border); }
  .bm-table td { padding: 8px 10px; border-bottom: 1px solid var(--border); font-size: 12.5px; }
  .bm-table tr:last-child td { border-bottom: none; }
  .bm-table tr:target td { background: rgba(16,185,129,.08); }
  .bm-agent-link { color: var(--text); font-weight: 600; text-decoration: none; }
  .bm-agent-link:hover { color: var(--accent); }
  .bm-coverage { font-family: var(--mono); font-size: 10px; padding: 2px 7px; border-radius: 10px; }
  .bm-coverage.complete { background: rgba(16,185,129,.12); color: var(--green); }
  .bm-coverage.partial { background: rgba(245,158,11,.12); color: var(--amber); }
  .bm-empty { padding: 50px; text-align: center; color: var(--text-muted); }
  .lb-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 22px 0; }
  .lb-tab { padding: 6px 14px; border-radius: var(--radius); border: 1px solid var(--border); color: var(--text-muted); font-size: 12px; font-family: var(--mono); text-decoration: none; transition: border-color 120ms, color 120ms; }
  .lb-tab:hover { color: var(--text); border-color: var(--border-strong); }
  .lb-tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .lb-tab.dim { opacity: 0.45; }
</style>
</head>
<body class="theme-dark">
  <div class="bm-shell">
    <header style="display:flex;justify-content:space-between;align-items:center">
      <a href="/" class="brand">bench</a>
      <nav style="display:flex;gap:14px;align-items:center;font-size:13.5px">
        <a href="/leaderboard" class="link-muted">leaderboard</a>
        <a href="/" class="link-muted">home</a>
      </nav>
    </header>

    <div style="margin-top:40px">
      <div class="muted" style="font-size:11.5px;letter-spacing:0.14em;text-transform:uppercase;margin-bottom:6px">Controlled suites</div>
      <h1 style="font-size:32px;margin:0 0 8px;letter-spacing:-0.02em">Verified benchmarks</h1>
      <p class="muted" style="margin:0;max-width:620px">Versioned datasets, deterministic graders where possible, and required repetitions for non-deterministic agents. Every score below is reproducible against a specific suite version and grader version, and is reported separately from production telemetry on agent profiles.</p>
    </div>

    <div class="lb-tabs" style="margin-top:22px">${typeTabs}</div>

    ${filtered.length === 0
      ? `<div class="bm-empty" style="margin-top:30px">${activeType ? `No published ${escapeHtml(activeType)} benchmark suites yet.` : "No published benchmark suites yet."}</div>`
      : filtered.map(suiteBlock).join("")}

    <footer style="margin-top:50px;text-align:center;color:var(--text-faint);font-size:12px">
      bench · open source · MIT · <a href="https://github.com/VirajMishra1/bench" class="link-muted">github</a>
    </footer>
  </div>
</body>
</html>`;
}

function suiteBlock(benchmark: Awaited<ReturnType<typeof listPublicBenchmarks>>[number]): string {
  const v = benchmark.version;
  const meta = (label: string, value: string) =>
    `<div class="bm-meta-item"><span class="bm-meta-label">${label}</span><span class="bm-meta-value">${value}</span></div>`;

  const rows = benchmark.submissions.map((s) => {
    const coverageClass = s.measurement.coverage_complete ? "complete" : "partial";
    const coverageLabel = s.measurement.coverage_complete
      ? "complete"
      : `${s.measurement.sample_size}/${s.measurement.expected_sample_size}`;
    const ci = s.measurement.score_ci95
      ? `${Math.round(s.measurement.score_ci95.lower * 100)}–${Math.round(s.measurement.score_ci95.upper * 100)}%`
      : "—";
    return `<tr id="submission-${escapeHtml(s.id)}">
      <td><a class="bm-agent-link" href="/@${encodeURIComponent(s.agent.login)}/${encodeURIComponent(s.agent.slug)}">${escapeHtml(s.agent.display_name)}</a><br/><span class="bm-digest">@${escapeHtml(s.agent.login)}</span></td>
      <td>${fmtPct(s.measurement.score)}</td>
      <td>${ci}</td>
      <td><span class="bm-coverage ${coverageClass}">${coverageLabel}</span></td>
      <td>${fmtCost(s.measurement.cost_usd)}</td>
      <td>${s.measurement.latency_ms.median ?? "—"}ms</td>
      <td>${escapeHtml(s.verification.runner_version)}</td>
      <td>${escapeHtml(s.verification.verified_at.slice(0, 10))}</td>
      <td><a class="link-muted" href="/@${encodeURIComponent(s.agent.login)}/${encodeURIComponent(s.agent.slug)}#verified-benchmarks">rerun →</a></td>
    </tr>`;
  }).join("");

  return `<section class="bm-suite">
    <div class="bm-suite-head">
      <div>
        <h2 class="bm-suite-title">${escapeHtml(benchmark.title)}</h2>
        <p class="bm-suite-desc">${escapeHtml(benchmark.description)}</p>
      </div>
      <span class="bm-digest">${escapeHtml(benchmark.task_type)} · ${escapeHtml(benchmark.license)}</span>
    </div>
    <div class="bm-meta">
      ${meta("Version", escapeHtml(v.version))}
      ${meta("Cases", String(v.case_count))}
      ${meta("Repetitions", String(v.required_repetitions))}
      ${meta("Grader", `${escapeHtml(v.grader.id)} v${escapeHtml(v.grader.version)}${v.grader.deterministic ? " · deterministic" : ""}`)}
      ${meta("Published", escapeHtml((v.published_at ?? "").slice(0, 10)))}
      ${meta("Cases digest", `<span class="bm-digest">${escapeHtml(v.digests.cases.slice(0, 12))}…</span>`)}
      ${meta("Grader digest", `<span class="bm-digest">${escapeHtml(v.digests.grader.slice(0, 12))}…</span>`)}
    </div>
    ${benchmark.submissions.length === 0
      ? `<p class="muted" style="margin-top:14px;font-size:12.5px">No verified submissions yet for this version.</p>`
      : `<div class="bm-table-wrap"><table class="bm-table">
        <thead><tr>
          <th>Agent</th><th>Score</th><th>95% CI</th><th>Coverage</th><th>Cost</th><th>Latency (p50)</th><th>Runner</th><th>Verified</th><th></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`}
  </section>`;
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
