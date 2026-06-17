-- ── users ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  github_id     TEXT UNIQUE NOT NULL,
  github_login  TEXT NOT NULL,
  avatar_url    TEXT,
  api_token     TEXT UNIQUE NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_token ON users(api_token);

-- ── agents ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agents (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug            TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  description     TEXT,
  is_public       INTEGER NOT NULL DEFAULT 1,
  total_runs      INTEGER NOT NULL DEFAULT 0,
  success_runs    INTEGER NOT NULL DEFAULT 0,
  total_cost_usd  REAL NOT NULL DEFAULT 0,
  p50_latency_ms  INTEGER NOT NULL DEFAULT 0,
  p95_latency_ms  INTEGER NOT NULL DEFAULT 0,
  avg_eval_score  REAL NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_event_at   TEXT,
  UNIQUE(user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
CREATE INDEX IF NOT EXISTS idx_agents_public ON agents(is_public, last_event_at DESC);

-- ── tasks ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tasks (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  parent_task_id  TEXT REFERENCES tasks(id),
  name            TEXT NOT NULL,
  input           TEXT,
  output          TEXT,
  status          TEXT NOT NULL,
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  duration_ms     INTEGER,
  cost_usd        REAL NOT NULL DEFAULT 0,
  eval_score      REAL,
  eval_reasoning  TEXT,
  metadata        TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_agent ON tasks(agent_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);

-- ── events ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id        TEXT PRIMARY KEY,
  agent_id  TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id   TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL,
  ts        TEXT NOT NULL,
  data      TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_agent ON events(agent_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id);

-- ── sessions (for GitHub OAuth) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
