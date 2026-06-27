# Changelog

All notable changes to Bench are recorded here.

## 0.1.2 — Unreleased

### Added

- TypeScript and Python SDK recipe metadata:
  - `model`
  - `framework`
  - `architecture`
  - `tools`
- Recipe metadata synchronization for new and existing agents.
- A real research-agent example using public APIs.

### Fixed

- Task completion accounting is idempotent across retried ingest batches.
- Task completion updates are scoped to the owning agent.
- Durable aggregate counters are recomputed transactionally from completed
  tasks.
- README badges now link to the public agent profile.
- New agents hide raw inputs and outputs by default.

### Dashboard

- Added an always-visible README badge copy action.
- Added badge preview and linked-Markdown copy controls.
- Added API-key copy controls.
- Recent tasks load automatically when agent settings open.

## 0.1.1

- Python SDK user-agent fix and initial Python quickstart.

## 0.1.0

- Initial TypeScript and Python SDK releases.
