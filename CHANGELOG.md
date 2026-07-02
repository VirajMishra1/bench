# Changelog

All notable changes to Bench are recorded here.

## 0.1.3 — Unreleased

### Fixed

- **Critical**: the TypeScript and Python SDKs always sent `cost_breakdown`
  as an array, even `[]` when `.cost()` was never called. The server rejects
  a present-but-empty breakdown as invalid, so any task that didn't track
  cost had its entire batch silently dropped — this affected every agent
  published under 0.1.2 that doesn't do cost accounting. Both SDKs now omit
  the field entirely when empty.
- Both SDKs silently swallowed all delivery failures with an empty
  `except`/`catch` block, including this exact rejection, with zero
  visibility to the caller. Both now log a warning (stderr in Python,
  `console.error` in TypeScript) on a failed or rejected send.
- `agents.p50_latency_ms`/`p95_latency_ms` were never recomputed on ingest
  (only `total_runs`/`success_runs`/`total_cost_usd` were), so every agent
  showed 0ms latency on the leaderboard and the MCP `maxP50LatencyMs` filter
  was a no-op. Now recomputed via a nearest-rank percentile in the same
  atomic aggregate update.

### Added

- Category tabs on `/benchmarks` matching the leaderboard's task taxonomy.
- The dashboard's Activity panel now auto-expands by default for owners with
  1-2 agents instead of requiring a click to see anything.

## 0.1.2

### Added

- A guided first-event onboarding flow with TypeScript/Python setup,
  synthetic verification, connection polling, and profile/badge actions.
- `@virajmishra1/bench-cli` with `init`, `doctor`, `test`, `publish`, and
  replay-safe `call` commands.
- Versioned capability manifests and owner-controlled invocation policies.
- A security-gated remote invocation gateway with approval, allowlist, quota,
  idempotency, redacted evidence, bounded I/O, and timeout enforcement.
- A mandatory Cloudflare Gateway/Workers VPC egress-binding boundary and
  operator rollout checklist for remote invocation.
- JSON OTLP trace ingestion for current GenAI operation names.
- Grounded Research v1: a checked-in deterministic benchmark contract,
  five cases, a versioned grader, registry schema, and read-only public APIs.
- A public, read-only Streamable HTTP MCP server with task/capability search,
  public agent details, and verified benchmark contracts.
- TypeScript and Python SDK recipe metadata:
  - `model`
  - `framework`
  - `architecture`
  - `tools`
- Recipe metadata synchronization for new and existing agents.
- A real research-agent example using public APIs.
- Scheduled production health checks with source/deployment drift detection.
- Independent privacy controls for logs, tool arguments, and generic event
  data, defaulting to hidden.
- Dashboard and public-profile copy actions for connecting the read-only Bench
  MCP server to Codex and Claude Code.
- Auditable cost provenance across TypeScript and Python tasks: owner-reported,
  estimated, provider-reported, or mixed, with bounded token/pricing line items.

### Fixed

- Closed privacy-boundary coverage for profiles, stats, replays, badges, and
  WebSockets.
- Added a dedicated SSRF matrix and blocked trailing-dot localhost and
  IPv4-mapped IPv6 bypasses.
- Bounded capability-manifest uploads while streaming instead of after
  buffering the full request.
- Modernized GitHub Actions to Node 24-compatible actions and made npm/PyPI
  multi-package publication OIDC-ready and safe to resume after partial runs.
- Replaced hand-maintained configured Worker bindings with a compact
  Wrangler-generated binding contract checked by CI.
- Fixed owner self-follow and idempotent follower counts.
- Fixed approval-mode retry guidance and made Bench allowlist user IDs
  discoverable in the dashboard.
- Fixed the GitHub Action profile URL and LangChain adapter task-ID creation.
- Task completion accounting is idempotent across retried ingest batches.
- Task completion updates are scoped to the owning agent.
- Durable aggregate counters are recomputed transactionally from completed
  tasks.
- README badges now link to the public agent profile.
- New agents hide raw inputs and outputs by default.
- Session expiry is now validated server-side as part of the signed cookie.
- Streamed ingest bodies are bounded even when `Content-Length` is absent.
- Webhooks are restricted to exact Slack/Discord endpoints, reject redirects,
  time out, and do not buffer upstream response bodies.
- OTLP task/event IDs include both trace and span IDs and malformed trace IDs
  are rejected.
- Benchmark measurements exclude invalid grader runs and calculate confidence
  intervals from complete repetition means using Student's t distribution.
- LLM evaluation scheduling has a separate production rate-limit budget.
- Corrected stale Anthropic model prices, added 5-minute/1-hour cache accounting,
  and labeled API-equivalent estimates separately from provider billing.
- Nested Python task costs now roll up to their parent task.

### Dashboard

- Separated Activity, Reuse, and Settings panels.
- Added capability publishing, access-policy controls, and approval decisions.
- Added an always-visible README badge copy action.
- Added badge preview and linked-Markdown copy controls.
- Added API-key copy controls.
- Recent tasks load automatically when agent settings open.
- Dashboard load failures now show a retry state instead of looking like an
  empty account.
- Private agents no longer expose broken share controls.
- The Benchmarks tab now shows only trusted-runner-verified submissions,
  explicitly separated from owner telemetry.
- Saved reuse policies now say when the production execution gateway is
  offline instead of implying that invocation is active.

## 0.1.1

- Python SDK user-agent fix and initial Python quickstart.

## 0.1.0

- Initial TypeScript and Python SDK releases.
