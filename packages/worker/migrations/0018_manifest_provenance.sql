-- Portable agent manifest: provenance and ownership verification.
--
-- Provenance extends the existing immutable capability manifest versions
-- instead of duplicating them — a manifest version's claimed source
-- repository/license/provider travels with the same row as its skills.
ALTER TABLE agent_capability_manifests ADD COLUMN provenance_json TEXT
  CHECK (provenance_json IS NULL OR (json_valid(provenance_json) AND json_type(provenance_json) = 'object'));
ALTER TABLE agent_capability_manifests ADD COLUMN r2_key TEXT;

-- Ownership verification challenges target a specific manifest version's
-- claimed repository/endpoint, so publishing a later, unverified edit can
-- never silently inherit an earlier version's verified status.
CREATE TABLE agent_manifest_verifications (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  manifest_version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('repository', 'endpoint')),
  method TEXT NOT NULL CHECK (method IN ('signed_file', 'http_challenge')),
  target TEXT NOT NULL,
  challenge_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
  verified_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, manifest_version, kind),
  FOREIGN KEY (agent_id, manifest_version)
    REFERENCES agent_capability_manifests(agent_id, version) ON DELETE CASCADE
);
