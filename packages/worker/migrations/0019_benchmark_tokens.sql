-- Per-case token usage, recorded best-effort by the trusted runner since not
-- every agent reports tokens. cost_usd/duration_ms already covered this need
-- for money/time; tokens were the only metric PLAN.md asked for that the
-- schema didn't carry yet.
ALTER TABLE benchmark_runs ADD COLUMN input_tokens INTEGER
  CHECK (input_tokens IS NULL OR input_tokens >= 0);
ALTER TABLE benchmark_runs ADD COLUMN output_tokens INTEGER
  CHECK (output_tokens IS NULL OR output_tokens >= 0);
