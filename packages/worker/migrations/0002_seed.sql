-- Seed demo data for landing page realism.
-- Adds 4 fake users + 6 agents with realistic stats.
-- Safe to re-run — uses INSERT OR IGNORE.

-- ── Users ────────────────────────────────────────────────────────
INSERT OR IGNORE INTO users (id, github_id, github_login, avatar_url, api_token, created_at) VALUES
  ('user_seed_demo1', 'seed_1', 'lemonade-labs', 'https://avatars.githubusercontent.com/u/9919', 'seed_token_1_hash', '2026-06-15 10:00:00'),
  ('user_seed_demo2', 'seed_2', 'fjord-ai',      'https://avatars.githubusercontent.com/u/1342', 'seed_token_2_hash', '2026-06-16 11:30:00'),
  ('user_seed_demo3', 'seed_3', 'maple-systems', 'https://avatars.githubusercontent.com/u/5012', 'seed_token_3_hash', '2026-06-18 14:15:00'),
  ('user_seed_demo4', 'seed_4', 'amber-deck',    'https://avatars.githubusercontent.com/u/8800', 'seed_token_4_hash', '2026-06-20 08:00:00');

-- ── Agents ───────────────────────────────────────────────────────
INSERT OR IGNORE INTO agents
  (id, user_id, slug, display_name, description, is_public,
   total_runs, success_runs, total_cost_usd, p50_latency_ms, p95_latency_ms, avg_eval_score,
   created_at, last_event_at) VALUES
  ('agent_seed_1', 'user_seed_demo1', 'claude-code-helper',
   'Claude Code Helper', 'Autonomous coding assistant that fixes bugs from issue tracker. Runs on Claude Sonnet 4.6.',
   1, 1247, 1083, 4.12, 820, 2400, 0.83,
   '2026-06-15 10:30:00', datetime('now', '-3 minutes')),

  ('agent_seed_2', 'user_seed_demo2', 'doc-summarizer',
   'Doc Summarizer', 'Hourly summarization of incoming PDFs into the team digest.',
   1, 4310, 4118, 1.87, 340, 980, 0.91,
   '2026-06-16 12:00:00', datetime('now', '-12 minutes')),

  ('agent_seed_3', 'user_seed_demo3', 'research-bot',
   'Research Bot', 'Deep research agent — multi-source web crawl + report writeup.',
   1, 287, 209, 12.40, 4200, 11500, 0.74,
   '2026-06-18 14:30:00', datetime('now', '-26 minutes')),

  ('agent_seed_4', 'user_seed_demo4', 'pr-reviewer',
   'PR Reviewer', 'Reviews incoming PRs for style + correctness. Posts inline GitHub comments.',
   1, 612, 587, 0.89, 1100, 3200, 0.88,
   '2026-06-20 09:00:00', datetime('now', '-1 hour')),

  ('agent_seed_5', 'user_seed_demo1', 'pricing-changelog',
   'Pricing Changelog', 'Watches 30+ competitor sites and ships a daily digest of pricing changes.',
   1, 92, 88, 0.34, 1800, 4600, 0.86,
   '2026-06-19 18:00:00', datetime('now', '-4 hours')),

  ('agent_seed_6', 'user_seed_demo3', 'meeting-notes',
   'Meeting Notes', 'Whisper transcribes the meeting then drafts the summary + action items.',
   1, 158, 142, 1.21, 950, 2800, 0.79,
   '2026-06-21 09:00:00', datetime('now', '-2 hours'));

-- ── Tasks (a handful per seed agent so profile pages have data) ──
INSERT OR IGNORE INTO tasks
  (id, agent_id, parent_task_id, name, input, output, status, started_at, ended_at, duration_ms, cost_usd, eval_score, eval_reasoning) VALUES
  ('seed_task_1', 'agent_seed_1', NULL, 'fix_bug',
   '{"issue":"npm install fails on Node 20","repo":"my-org/cli"}',
   '{"pr":"#142","summary":"Updated peer deps + lockfile"}',
   'success', datetime('now', '-3 minutes'), datetime('now', '-1 minute'), 47000, 0.0040, 0.92, 'Correctly identified peer-dep mismatch and shipped a tested PR.'),
  ('seed_task_2', 'agent_seed_1', NULL, 'fix_bug',
   '{"issue":"flaky test in CI"}', '{"pr":"#141","summary":"Added retry on network mock"}',
   'success', datetime('now', '-1 hour'), datetime('now', '-58 minutes'), 32000, 0.0028, 0.85, 'Found the race condition and shipped a fix.'),
  ('seed_task_3', 'agent_seed_1', NULL, 'fix_bug',
   '{"issue":"obscure crash on Windows"}', '{"error":"reproduction failed"}',
   'failed',  datetime('now', '-2 hours'), datetime('now', '-1 hour 50 minutes'), 600000, 0.0150, 0.18, 'Was unable to reproduce locally and never confirmed the patch.'),

  ('seed_task_4', 'agent_seed_2', NULL, 'summarize',
   '{"doc":"q3_strategy.pdf","pages":42}',
   '{"summary":"Q3 strategy emphasizes margin expansion in EU + new SKU in Asia. Top risk: supply chain."}',
   'success', datetime('now', '-12 minutes'), datetime('now', '-11 minutes'), 28000, 0.0012, 0.94, 'Accurate, concise summary preserving the major themes.'),
  ('seed_task_5', 'agent_seed_2', NULL, 'summarize',
   '{"doc":"earnings_call_transcript.pdf"}',
   '{"summary":"Beat consensus by 4%. Guidance maintained. CFO transition announced."}',
   'success', datetime('now', '-30 minutes'), datetime('now', '-29 minutes'), 21000, 0.0009, 0.96, 'Captures the three things any analyst would highlight.'),

  ('seed_task_6', 'agent_seed_3', NULL, 'research',
   '{"topic":"competitive landscape for Anthropic API margin 2026"}',
   '{"report":"38 sources, 4200 words. Conclusion: OpenAI loss-leader pricing, Anthropic premium positioning."}',
   'success', datetime('now', '-26 minutes'), datetime('now', '-18 minutes'), 480000, 0.0820, 0.79, 'Solid synthesis though missed two recent OpenAI announcements.'),

  ('seed_task_7', 'agent_seed_4', NULL, 'review_pr',
   '{"pr":"#892","files":7,"loc":420}',
   '{"comments":12,"verdict":"approve_with_minor"}',
   'success', datetime('now', '-1 hour'), datetime('now', '-59 minutes'), 38000, 0.0014, 0.88, 'Spotted the auth-cookie race and the off-by-one in the pagination.'),
  ('seed_task_8', 'agent_seed_4', NULL, 'review_pr',
   '{"pr":"#891","files":2,"loc":110}',
   '{"comments":3,"verdict":"approve"}',
   'success', datetime('now', '-2 hours'), datetime('now', '-2 hours'), 12000, 0.0007, 0.91, 'Clean review, nothing major to flag.'),

  ('seed_task_9', 'agent_seed_5', NULL, 'check_competitor_pricing',
   '{"competitor":"vercel","page":"pricing"}',
   '{"changes":[{"plan":"Pro","change":"$20 → $25/mo"}]}',
   'success', datetime('now', '-4 hours'), datetime('now', '-4 hours'), 9800, 0.0033, 0.84, 'Correctly identified the change and the date.'),

  ('seed_task_10', 'agent_seed_6', NULL, 'process_meeting',
   '{"meeting":"weekly_eng_sync","duration_min":45}',
   '{"summary":"4 topics. 6 action items. 2 decisions.","action_items":6}',
   'success', datetime('now', '-2 hours'), datetime('now', '-2 hours'), 71000, 0.0048, 0.83, 'Action items are clearly attributed and dated.');
