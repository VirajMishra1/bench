-- Fork lineage and attribution.
--
-- When a visitor uses "Fork & Deploy" on a public agent profile, the UI calls
-- POST /api/forks/:login/:slug to record attribution before opening the
-- Cloudflare deploy URL. This table is the canonical lineage record; it does
-- NOT depend on OAuth — the forker's account does not exist in Bench yet at
-- fork time (they haven't signed in).
--
-- Design choices:
--   • forked_from_agent_id references agents.id, so lineage survives slug renames.
--   • forker_github_login is nullable — recorded only if the forker is signed in.
--   • source_repo_url is the safe, validated GitHub/GitLab URL passed to the
--     Cloudflare deploy flow (already validated in profile.ts's deployableRepositoryUrl).
--   • created_at is an immutable attribution timestamp.
--   • An agent can record at most one fork origin: a second ALTER TABLE below
--     adds forked_from_agent_id to agents for reverse-lookup rendering.

CREATE TABLE agent_forks (
  id TEXT PRIMARY KEY,
  -- Agent that was forked (the origin/upstream).
  source_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  -- GitHub/GitLab URL that was opened in the Cloudflare deploy flow.
  source_repo_url TEXT NOT NULL,
  -- Forker's GitHub login if they were signed into Bench at fork time, else NULL.
  forker_github_login TEXT,
  -- Cloudflare-deploy-link click timestamp on the server side.
  created_at TEXT NOT NULL
);

CREATE INDEX idx_agent_forks_source_agent
  ON agent_forks(source_agent_id, created_at DESC);

CREATE INDEX idx_agent_forks_forker
  ON agent_forks(forker_github_login, created_at DESC);

-- Reverse reference: lets the source agent's profile display "N forks".
-- Nullable because most existing agents were not forked from anything.
ALTER TABLE agents ADD COLUMN forked_from_agent_id TEXT
  REFERENCES agents(id) ON DELETE SET NULL;

CREATE INDEX idx_agents_forked_from
  ON agents(forked_from_agent_id)
  WHERE forked_from_agent_id IS NOT NULL;
