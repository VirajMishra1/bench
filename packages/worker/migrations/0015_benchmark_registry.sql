-- Controlled benchmark registry.
--
-- These tables are intentionally separate from tasks/events and the owner's
-- production telemetry. A benchmark result is meaningful only for one exact
-- suite version, grader version, case set, and repetition contract.
CREATE TABLE benchmark_suites (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  task_type TEXT NOT NULL,
  license TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE benchmark_suite_versions (
  id TEXT PRIMARY KEY,
  suite_id TEXT NOT NULL REFERENCES benchmark_suites(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  case_count INTEGER NOT NULL CHECK (case_count > 0),
  required_repetitions INTEGER NOT NULL CHECK (required_repetitions BETWEEN 1 AND 100),
  grader_id TEXT NOT NULL,
  grader_version TEXT NOT NULL,
  grader_is_deterministic INTEGER NOT NULL CHECK (grader_is_deterministic IN (0, 1)),
  contract_digest TEXT NOT NULL
    CHECK (length(contract_digest) = 64 AND contract_digest NOT GLOB '*[^0-9a-f]*'),
  cases_digest TEXT NOT NULL
    CHECK (length(cases_digest) = 64 AND cases_digest NOT GLOB '*[^0-9a-f]*'),
  grader_digest TEXT NOT NULL
    CHECK (length(grader_digest) = 64 AND grader_digest NOT GLOB '*[^0-9a-f]*'),
  contract_metadata TEXT NOT NULL
    CHECK (json_valid(contract_metadata) AND json_type(contract_metadata) = 'object'),
  published_at TEXT,
  UNIQUE (suite_id, version)
);

CREATE INDEX idx_benchmark_suite_versions_public
  ON benchmark_suite_versions(suite_id, published_at DESC);

CREATE TABLE benchmark_submissions (
  id TEXT PRIMARY KEY,
  suite_version_id TEXT NOT NULL REFERENCES benchmark_suite_versions(id) ON DELETE RESTRICT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  submitted_at TEXT NOT NULL,
  completed_at TEXT,
  verified_at TEXT,
  verification_method TEXT,
  runner_version TEXT,
  failure_reason TEXT CHECK (failure_reason IS NULL OR length(failure_reason) <= 500),
  CHECK (
    (verified_at IS NULL AND verification_method IS NULL)
    OR (
      status = 'completed'
      AND completed_at IS NOT NULL
      AND verified_at IS NOT NULL
      AND verification_method IS NOT NULL
      AND runner_version IS NOT NULL
    )
  )
);

CREATE INDEX idx_benchmark_submissions_public
  ON benchmark_submissions(suite_version_id, verified_at DESC);
CREATE INDEX idx_benchmark_submissions_agent
  ON benchmark_submissions(agent_id, submitted_at DESC);

CREATE TABLE benchmark_repetitions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES benchmark_submissions(id) ON DELETE CASCADE,
  repetition_index INTEGER NOT NULL CHECK (repetition_index >= 1),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  started_at TEXT,
  completed_at TEXT,
  UNIQUE (submission_id, repetition_index)
);

CREATE INDEX idx_benchmark_repetitions_submission
  ON benchmark_repetitions(submission_id, repetition_index);

CREATE TABLE benchmark_runs (
  id TEXT PRIMARY KEY,
  repetition_id TEXT NOT NULL REFERENCES benchmark_repetitions(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  score REAL NOT NULL CHECK (score BETWEEN 0 AND 1),
  grader_valid INTEGER NOT NULL CHECK (grader_valid IN (0, 1)),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  cost_usd REAL NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  output_digest TEXT
    CHECK (
      output_digest IS NULL
      OR (length(output_digest) = 64 AND output_digest NOT GLOB '*[^0-9a-f]*')
    ),
  grader_details TEXT
    CHECK (
      grader_details IS NULL
      OR (json_valid(grader_details) AND json_type(grader_details) = 'object')
    ),
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  UNIQUE (repetition_id, case_id)
);

CREATE INDEX idx_benchmark_runs_repetition
  ON benchmark_runs(repetition_id, case_id);

CREATE TABLE benchmark_evidence (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('grader_report', 'trace', 'artifact')),
  content_digest TEXT NOT NULL
    CHECK (length(content_digest) = 64 AND content_digest NOT GLOB '*[^0-9a-f]*'),
  media_type TEXT NOT NULL,
  storage_ref TEXT,
  visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'public')),
  created_at TEXT NOT NULL,
  UNIQUE (run_id, kind, content_digest)
);

CREATE INDEX idx_benchmark_evidence_run
  ON benchmark_evidence(run_id, visibility);

-- Seed contract metadata only. Cases and grader code remain version-controlled
-- artifacts; no synthetic submissions or owner telemetry are inserted here.
INSERT INTO benchmark_suites
  (id, title, description, task_type, license, is_public, created_at)
VALUES
  (
    'grounded-research',
    'Grounded Research Briefs',
    'Measures whether an agent can answer from supplied evidence and cite the correct source IDs without inventing sources.',
    'structured-research',
    'CC0-1.0',
    1,
    '2026-06-27T00:00:00.000Z'
  );

INSERT INTO benchmark_suite_versions
  (
    id, suite_id, version, case_count, required_repetitions,
    grader_id, grader_version, grader_is_deterministic,
    contract_digest, cases_digest, grader_digest, contract_metadata, published_at
  )
VALUES
  (
    'suitever_grounded_research_1_0_0',
    'grounded-research',
    '1.0.0',
    5,
    3,
    'grounded-research-deterministic',
    '1.0.0',
    1,
    '368a6f186efc4635ad0686e01c7a83bbe67abe2524fd49672bdee114753978ed',
    'eedb0855cb65a222a52a68d081078d213a1ead19a5d009041f72f8ea15b004a7',
    '9f7e7109cf4bb04e7e6ec0ca291cd0148d717614929cab249d62c78dbcad16e7',
    '{"source_ref":"benchmarks/grounded-research-v1/suite.json","case_count":5,"required_repetitions":3,"grader":{"id":"grounded-research-deterministic","version":"1.0.0","deterministic":true},"reporting":{"show_sample_size":true,"show_confidence_interval":true,"separate_from_owner_telemetry":true}}',
    '2026-06-27T00:00:00.000Z'
  );
