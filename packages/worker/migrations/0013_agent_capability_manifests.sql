-- Versioned, permissioned agent reuse metadata.
--
-- Capability manifests describe what an agent can do and where a compatible
-- client may eventually invoke it. They are immutable: publishing an update
-- inserts the next version instead of overwriting prior claims.
CREATE TABLE agent_capability_manifests (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  schema_version TEXT NOT NULL CHECK (schema_version = '1'),
  manifest_json TEXT NOT NULL
    CHECK (json_valid(manifest_json) AND json_type(manifest_json) = 'object'),
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, version)
);

CREATE INDEX idx_agent_capability_manifests_latest
  ON agent_capability_manifests(agent_id, version DESC);

-- Invocation remains opt-in and deny-by-default. The policy table contains
-- configuration only; it does not grant this Worker outbound execution.
CREATE TABLE agent_invocation_policies (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'disabled'
    CHECK (mode IN ('disabled', 'approval', 'allowlist', 'public_quota')),
  allowed_caller_ids TEXT NOT NULL DEFAULT '[]'
    CHECK (
      json_valid(allowed_caller_ids)
      AND json_type(allowed_caller_ids) = 'array'
      AND json_array_length(allowed_caller_ids) <= 100
    ),
  public_daily_quota INTEGER NOT NULL DEFAULT 0
    CHECK (public_daily_quota BETWEEN 0 AND 10000),
  approval_message TEXT
    CHECK (approval_message IS NULL OR length(approval_message) <= 500),
  updated_at TEXT NOT NULL,
  CHECK (
    (mode = 'allowlist' AND json_array_length(allowed_caller_ids) > 0)
    OR (mode != 'allowlist' AND json_array_length(allowed_caller_ids) = 0)
  ),
  CHECK (
    (mode = 'public_quota' AND public_daily_quota BETWEEN 1 AND 10000)
    OR (mode != 'public_quota' AND public_daily_quota = 0)
  ),
  CHECK (
    (mode = 'approval' AND approval_message IS NOT NULL)
    OR (mode != 'approval' AND approval_message IS NULL)
  )
);
