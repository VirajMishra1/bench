-- Remote invocation gateway state. This is intentionally separate from
-- observed agent tasks/events: gateway calls are permissioned executions, not
-- owner-reported telemetry.
CREATE TABLE remote_agent_invocations (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  manifest_id TEXT NOT NULL
    REFERENCES agent_capability_manifests(id) ON DELETE RESTRICT,
  manifest_version INTEGER NOT NULL CHECK (manifest_version >= 1),
  caller_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  caller_key TEXT NOT NULL,
  idempotency_hash TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  status TEXT NOT NULL CHECK (
    status IN (
      'pending_approval',
      'approved',
      'rejected',
      'reserved',
      'dispatching',
      'succeeded',
      'failed',
      'timed_out',
      'response_too_large',
      'rejected_quota'
    )
  ),
  error_code TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  decided_at TEXT,
  decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (agent_id, caller_key, idempotency_hash)
);

CREATE INDEX idx_remote_agent_invocations_agent_created
  ON remote_agent_invocations(agent_id, created_at DESC);
CREATE INDEX idx_remote_agent_invocations_caller_created
  ON remote_agent_invocations(caller_user_id, created_at DESC);

-- Response evidence is stored separately so lifecycle state can be queried
-- without reading potentially large output JSON.
CREATE TABLE remote_invocation_evidence (
  invocation_id TEXT PRIMARY KEY
    REFERENCES remote_agent_invocations(id) ON DELETE CASCADE,
  upstream_http_status INTEGER,
  content_type TEXT,
  response_bytes INTEGER NOT NULL DEFAULT 0 CHECK (response_bytes >= 0),
  output_json TEXT CHECK (output_json IS NULL OR json_valid(output_json)),
  recorded_at TEXT NOT NULL
);

-- A single conditional UPSERT ... RETURNING consumes quota atomically for one
-- agent/day. KV and edge rate-limit counters are deliberately not used here.
CREATE TABLE remote_invocation_daily_quota (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  quota_day TEXT NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, quota_day)
);
