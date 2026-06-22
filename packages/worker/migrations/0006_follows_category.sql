-- ── following / social graph ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS follows (
  follower_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (follower_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id);
CREATE INDEX IF NOT EXISTS idx_follows_agent   ON follows(agent_id);

-- ── agent category (for category leaderboards) ───────────────────────
ALTER TABLE agents ADD COLUMN category TEXT;

-- ── agent follower count (denormalized for query perf) ───────────────
ALTER TABLE agents ADD COLUMN follower_count INTEGER NOT NULL DEFAULT 0;
