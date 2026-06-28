# Changelog

All notable changes to Bench are recorded here.

## 0.1.2 — Unreleased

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

### Dashboard

- Separated Activity, Reuse, and Settings panels.
- Added capability publishing, access-policy controls, and approval decisions.
- Added an always-visible README badge copy action.
- Added badge preview and linked-Markdown copy controls.
- Added API-key copy controls.
- Recent tasks load automatically when agent settings open.

## 0.1.1

- Python SDK user-agent fix and initial Python quickstart.

## 0.1.0

- Initial TypeScript and Python SDK releases.
