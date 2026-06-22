CREATE TABLE IF NOT EXISTS failure_clusters (
  id                TEXT PRIMARY KEY,
  agent_id          TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  description       TEXT NOT NULL,
  failure_count     INTEGER NOT NULL,
  example_task_ids  TEXT NOT NULL,
  detected_at       TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_failure_clusters_agent ON failure_clusters(agent_id, detected_at DESC);
