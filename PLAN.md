# Bench — Execution Plan

Last updated: 2026-06-28

This is the canonical handoff document for humans and AI coding agents. Read it
before changing the product. Update its checkboxes and progress log whenever a
task is completed.

## Mission

Bench is the public trust and routing layer for AI agents:

> Find, verify, try, and reuse the best agent for a task.

Bench must not become another generic private observability dashboard. Its
defensible loop is:

`instrument -> verify -> publish proof -> discover -> try/use/remix -> compare -> share`

## Initial users

1. Open-source agent authors who want monitoring, credible proof, distribution,
   and attribution.
2. Developers looking for a proven agent for a specific task.
3. Later: teams privately comparing internal agent versions.

The first launch category should be narrow enough for honest comparisons.
Prefer coding/repository agents or research agents. Do not launch a global
"best agent" score across unrelated tasks.

## Non-negotiable product rules

- Production telemetry and controlled benchmark results are different products.
- Never rank unrelated workloads as if their scores are comparable.
- Public listing, public telemetry, public source, and callable access must be
  separate permissions.
- Raw inputs, outputs, logs, and tool arguments are private unless explicitly
  published.
- A reusable agent must have a versioned manifest, provenance, license,
  schemas, and explicit owner permissions.
- Bench-verified results must bind to an immutable agent version, benchmark
  suite version, grader version, and evidence.
- Do not invent a new agent protocol. Import and extend official A2A Agent
  Cards; use MCP for discovery/invocation from coding assistants.
- Do not execute arbitrary third-party repositories in the main Worker.
- Do not add vanity social features until the prove -> use loop works.

## Instructions for the next AI

1. Read `PLAN.md`, `README.md`, and the files relevant to the first unchecked
   P0 item.
2. Run `git status --short --branch`. Preserve unrelated user work.
3. Implement one coherent slice at a time.
4. Add or update tests for trust, auth, privacy, migrations, and accounting.
5. Run:

   ```bash
   npm run typecheck
   npm run sdk:build
   npm test
   git diff --check
   ```

6. Do not deploy or publish packages unless the user has authorized that
   external action in the active request.
7. Update the checkbox, the "Current facts" section if needed, and append a
   dated progress-log entry with tests and remaining risks.
8. Commit cohesive changes. Avoid mixing dependency upgrades with product work.

## Definition of launch-ready

- A new user reaches a verified first event in under three minutes.
- The dashboard immediately shows what to do next.
- Every public agent has a visible linked badge and clear privacy preview.
- Duplicate ingest cannot inflate public metrics.
- Hidden data stays hidden in profiles, replays, APIs, and live streams.
- At least one benchmark suite compares identical cases and publishes evidence.
- A visitor can try, fork, or remotely invoke an agent when its owner allows it.
- SDKs and every advertised adapter are actually installable.
- CI covers migrations, auth, privacy, ingest idempotency, and public routes.

---

## P0 — Trust, correctness, and release integrity

These tasks block inviting external users.

### P0.1 Deterministic database migrations

- [x] Add the missing migration for `agents.repo_url`.
- [x] Reconcile production's manually applied recipe columns with Wrangler's
      migration ledger without replaying destructive `ALTER TABLE` statements.
      Completed and verified on 2026-06-27; production now reports no pending
      migrations.
- [x] Replace the `db:local` and `db:remote` scripts that execute only
      `0001_init.sql` with proper migration commands.
- [x] Add a fresh-database migration test that applies every migration in order.
- [x] Document production migration recovery and rollback.

Acceptance criteria:

- A blank database reaches the current schema with one command.
- Production reports no pending migration that would fail due to an existing
  column.
- `repo_url`, recipe, privacy, profile, follower, and notification columns are
  present in both environments.

### P0.2 Idempotent ingestion and honest accounting

- [x] Count a task completion only once, even if a batch is retried.
- [x] Make task completion updates owner/agent scoped.
- [x] Prevent duplicate completion events from adding cost repeatedly.
- [x] Ensure webhooks, milestones, global metrics, and evaluations are triggered
      only for newly accepted completions.
- [x] Replace the non-atomic KV request counter with an appropriate abuse
      control before relying on it for enforcement.
- [x] Add tests covering duplicate batches, duplicate task IDs, and cross-agent
      task-ID collisions.

Acceptance criteria:

- Replaying an identical ingest batch does not change total runs, successes, or
  cost.
- One user's task ID cannot update another user's task.

### P0.3 Privacy boundaries

- [x] New agents hide raw inputs and outputs by default.
- [x] Hide raw logs, tool arguments, and generic event data by default with an
      independent owner-controlled publication setting.
- [x] Apply privacy rules to public profiles, stats APIs, replays, event payloads,
      and WebSocket streams.
- [x] Add secret/PII redaction before storage or publication.
- [x] Add an explicit "preview public profile" step before publication.
- [x] Separate listing visibility from telemetry visibility.
- [x] Complete owner-versus-anonymous handler tests at every output boundary.
      Profile, stats, replay, badge, and WebSocket boundaries are covered.

Acceptance criteria:

- A hidden field cannot be recovered through a secondary endpoint or live
  stream.
- Public stats remain useful without exposing private content.

### P0.4 Credentials and authorization

- [x] Add per-agent ingest keys with scopes and revocation.
- [x] Qualify public/API lookups by owner and slug; remove ambiguous slug-only
      routes.
- [x] Fix the GitHub Action to authenticate against a supported owner API.
- [x] Add CSRF protection to authenticated state-changing browser requests.
- [x] Validate webhook URLs against SSRF and private-network targets.
- [x] Complete tests for ownership, private agents, revoked keys, CSRF, and
      SSRF, including literal-address and URL-parser bypass cases.

### P0.5 Release and claims integrity

- [x] Bump and publish the TypeScript SDK containing recipe metadata.
      `@virajmishra1/bench-sdk@0.1.2` published to npm via tag push on 2026-07-01.
- [x] Bump and publish the Python SDK containing recipe metadata.
      `bench-observe@0.1.2` published to PyPI via trusted publishing on 2026-07-01.
      `bench-langchain@0.1.0` also published in the same workflow run.
- [x] Publish `@virajmishra1/bench-cli`. `0.1.0` published to npm on 2026-07-01.
      All 4 adapters (`bench-anthropic`, `bench-openai`, `bench-vercel-ai`,
      `bench-mastra`) also published at `0.1.0` in the same workflow run.
- [x] Publish advertised adapters or remove them from public marketing until
      available.
- [x] Standardize package names, repository metadata, homepage, and deployed
      domain. Renamed all 4 adapters from the unowned `@bench/*` npm scope to
      `@virajmishra1/bench-*` (matching the SDK's existing scope) across
      every `package.json`, `peerDependencies`, source imports, READMEs,
      `MASTER_PLAN.md`, `CONTRIBUTING.md`, and both `.github/workflows/*.yml`
      — `@bench/*` was never an owned/publishable scope. Added
      `repository`/`homepage`/`bugs` metadata to all 4 adapter `package.json`
      files (previously only the SDK had it). Fixed docs/recap-footer
      referencing the aspirational `bench.dev` domain (not purchased — see
      `MASTER_PLAN.md` line ~1212) to the actual deployed
      `bench.virajmishratakehome.workers.dev`; the SDK's own
      `DEFAULT_ENDPOINT` constant was already correct, only docs lagged.
      Added the missing `packages/adapters/mastra` build+publish step to
      `publish.yml` (it built/type-checked in `ci.yml` but was never
      actually published). Also found and fixed a real broken-install bug
      while auditing this: `packages/adapters/langchain/pyproject.toml`
      declared a dependency on a PyPI package named `bench-sdk`, which has
      never existed — the actual published Python package is `bench-observe`
      (see `packages/python-sdk/pyproject.toml`). Fixed the dependency
      string; everything else in that package (imports, `Homepage`/
      `Repository` URLs) was already correct.
- [x] Correct inaccurate competitor pricing/open-source claims.
- [x] Make task cost provenance auditable. Owner-entered values, versioned
      token-based estimates, provider-reported values, and mixed totals are
      stored and labeled separately; public surfaces no longer imply every
      number is a provider invoice.
- [x] Add CI, npm, PyPI, a static live-site link, and license badges to the
      repository. Added CI (GitHub Actions status), npm version
      (`@virajmishra1/bench-sdk`), and PyPI version (`bench-observe`) badges
      to `README.md` alongside the existing Live/License/Built-on badges.
      The "Live" badge remains a static link; the separate Production health
      badge below is backed by the scheduled smoke-test workflow.
- [x] Add a real deployment-health/status badge. The scheduled
      `health.yml` workflow checks the health API, benchmark registry, public
      pages, and exact deployed `app.js` source every 15 minutes.
- [x] Add a changelog and repeatable release checklist.

Current release gap (external credentials/configuration, not missing package
code):

- Repository TypeScript SDK: `0.1.2` prepared, builds clean, NOT published —
  npm latest is still `0.1.0`. Publish via `git tag vX.Y.Z && git push --tags`
  once `NPM_TOKEN` is set as a repo secret (triggers `publish.yml`).
- Repository Python SDK: `0.1.2` prepared, NOT published — the published
  `0.1.1` wheel on PyPI does not contain recipe fields. Same `v*.*.*` tag
  trigger as `publish.yml`, but uses PyPI trusted publishing (OIDC, no
  `PYPI_TOKEN` secret) — confirm the trusted-publisher link is configured on
  the PyPI project side before assuming a tag push alone is sufficient.
  `publish-python.yml` also builds+publishes `packages/adapters/langchain`
  (`bench-langchain`, fixed above) — that one has never been published
  either, first publish not a republish.
- `@virajmishra1/bench-anthropic`, `@virajmishra1/bench-openai`,
  `@virajmishra1/bench-vercel-ai`, and `@virajmishra1/bench-mastra` are
  renamed and ready (correct metadata, build clean) but have never been
  published under any name — first publish, not a republish.
- Do not run any of the above publish steps without fresh, explicit user
  authorization — publishing to a public registry is irreversible.

---

## P1 — Three-minute activation and visible distribution

### P1.1 Guided onboarding

- [x] Replace the post-OAuth dashboard with a stack-aware onboarding checklist
      (`renderActivationSetup` in `packages/worker/public/app.js`: 3-step
      checklist with TS/Python tabs, shown before aggregate charts when an
      owner has no completed runs).
- [x] Add copy buttons for the API key, install command, environment variable,
      and tailored code snippet (granular per-field copy buttons added
      alongside the existing "Copy all setup" bundle button).
- [x] Add a live "waiting for first event" connection check.
- [x] Celebrate the first accepted run and show the generated profile.
- [x] Put the install flow before aggregate charts for users with no agents.
- [x] Add a safe synthetic test-event command.

Target flow:

`sign in -> choose stack -> copy command -> run -> connection confirmed -> profile -> badge`

### P1.2 Badge and sharing in the owner dashboard

- [x] Show a live badge preview on every agent card/detail page.
- [x] Generate linked Markdown:

      `[![agent](badge.svg)](profile-url)`

- [x] Add copy buttons for badge, profile, embed, and comparison links.
      Owner dashboard already had badge copy; added "Copy profile URL",
      "Copy embed", and "Copy comparison link" to `buildDistributionPanel`
      in `packages/worker/public/app.js`, reusing the public
      `/api/leaderboard` and `/embed/:login/:slug` endpoints instead of new
      backend code. Comparison link auto-picks a rival from the top-5
      public leaderboard, excluding self; falls back to "No rival yet"
      when none exists. Verified in a real browser (clipboard captured
      for all 3 buttons, both success and no-rival fallback paths).
- [x] Add "Open public profile" and "Preview as visitor".
- [x] Add a GitHub App flow that opens a README badge PR. Owner dashboard
      Distribution tab now opens a GitHub App install flow when needed, then
      creates or reuses a README badge PR against the agent's configured
      `repo_url` using a deterministic branch. The worker fails honestly when
      the GitHub App is unconfigured, uninstalled on that repository, the agent
      is private, or the repository lacks a patchable README.
- [x] Generate share cards from verified results, not only lifetime totals.
      Public profiles with a trusted benchmark now select a dedicated,
      KV-cached verified-result OG card and verified result copy for X;
      profiles without one retain the clearly observational lifetime card.
      The verified card reports score, CI, sample size, per-run cost,
      latency, coverage, runner verification date, and exposes a copyable URL.

### P1.3 Agent detail experience

- [x] Separate overview, runs, failures, benchmarks, distribution, and settings.
      `buildAgentDetailPanel` in `packages/worker/public/app.js` now renders
      5 sub-tabs (Overview/Runs/Failures/Benchmarks/Distribution) instead of
      one combined "Activity & distribution" block. Settings remains its
      own separate toggle/panel, as before.
- [x] Auto-load recent tasks; remove the manual "Load tasks" step.
- [x] Keep delete, privacy, and destructive controls under Settings.
- [x] Label model/framework/tools as "synced from SDK" when auto-detected.
- [x] Surface failure insights and explain how to act on them.
      New Failures tab filters tasks to `status === "failed"`, shows a
      "X of Y recent runs failed" summary, and for each failure surfaces
      `eval_reasoning` when a grader recorded one, else the task's raw
      `output` (owner-only data, already exposed via the existing
      `/api/agents/:slug/tasks` ownership boundary), else a generic hint to
      check error handling.

### P1.4 Automated instrumentation

- [x] Add `npx bench init` and a Python equivalent
      (`packages/cli` for TS, `bench.cli` / `pip install bench-observe` +
      `bench init` for Python — same `bench.agent.json` manifest shape,
      same init/doctor/test command surface).
- [x] Detect framework/provider and install the correct integration
      (`detectProject`/`installSpec` in `packages/cli/src/core.mjs`,
      `detect_project`/`install_command` in `packages/python-sdk/src/bench/cli.py`;
      both `bench init --install` flags actually run the install command).
- [x] Generate the agent manifest and a scoped key. Manifest generation is
      done by `init`. Key minting is done by a new `bench login` command
      (TypeScript CLI): a browser-mediated device-link flow modeled on
      `gh auth login -w` / `vercel login` — the CLI starts a loopback-only
      HTTP server, opens `/cli-auth` in the user's browser, the user approves
      while signed in, and the worker mints a `bka_` key and 302-redirects
      the browser straight back to the CLI's local callback. The callback
      host is a hardcoded `127.0.0.1` literal (never taken from input), so
      there is no open-redirect path for the key to leave the user's machine.
      Python CLI parity is not yet done — fast-follow.
- [x] Add JSON OTLP ingestion using current GenAI semantic conventions.
- [x] Auto-detect model, framework, tools, version, and repository where safe.
      Framework, version, and repository are detected by both CLIs. Model and
      tools are not statically detectable (runtime LLM choice and dynamic
      tool list, not inferable from package.json/pyproject.toml) and remain
      manual SDK options — "where safe" already excludes them by design,
      not by omission.

---

## P2 — Versioned registry and one real benchmark

### P2.1 Portable agent manifest

- [x] Import official A2A Agent Cards from a repository or endpoint.
- [x] Define a versioned Bench extension for provenance, license, source
      visibility, benchmark claims, retention policy, and invocation policy.
      `bench_extension` v1 now travels with each immutable capability version
      and has a public JSON Schema. Benchmark references are accepted only
      when they resolve to a trusted, completed submission for that same
      agent/suite/version. Legacy flat `provenance` input/output remains as a
      compatibility alias. TypeScript and Python init generate the extension,
      and TypeScript publish sends it with a live invocation-policy snapshot.
- [x] Verify repository ownership with a GitHub App or a signed file.
- [x] Verify remote endpoint ownership with a challenge.
- [x] Store immutable manifest/evidence artifacts in R2 and relational indexes
      in D1.

Minimum manifest information:

- identity, owner, version, commit/digest
- skills and examples
- JSON input/output schemas
- endpoint/interface and authentication scheme
- license and source visibility
- required secrets and data-use policy
- invocation permission and quota
- model/framework/tools as descriptive metadata, not executable secrets

### P2.2 Benchmark contracts

- [x] Select one launch category and publish a transparent suite.
- [x] Version datasets, rubrics, graders, and environment policy. Suite/case/
      grader/contract digests and `grader_version` were already in migration
      0015; this only confirms it and checks the box. **Hidden cases are
      explicitly not done** — `benchmarks/grounded-research-v1/cases.json` is
      100% public, so an agent could memorize answers rather than reason from
      evidence. Deferred: needs a product decision on what "hidden" means
      here (held-out cases never published vs. periodic case rotation)
      before building it, not a quick patch.
- [x] Prefer deterministic graders; Grounded Research v1 uses no LLM judge.
- [x] Run multiple repetitions for non-deterministic agents.
- [x] Record cost, tokens, latency, final answer, trajectory evidence, and
      failures.
- [x] Show sample size, confidence interval, verification date, and grader
      version.
- [x] Keep production-health statistics separate from verified scores.

Suggested tables:

- `agent_versions`
- `skills`
- `benchmark_suites`
- `benchmark_suite_versions`
- `benchmark_cases`
- `benchmark_submissions`
- `benchmark_runs`
- `benchmark_scores`
- `provenance_checks`

### P2.3 Honest discovery

- [x] Search by task/skill rather than only agent name. The public MCP
      `search_agents` tool and server-backed web directory search profile,
      recipe, and latest capability metadata rather than filtering only the
      first rendered page.
- [x] Filter by verified status, reusable configuration, framework, and model;
      sort by verified evidence, runs, or recency.
- [x] Add license, cost, latency, and live-callable filters once those fields
      have comparable contracts rather than ambiguous lifetime values. License
      filters the agent's latest manifest provenance; cost and latency filter
      on normalized per-run metrics (`total_cost_usd / total_runs`,
      `p50_latency_ms`), not raw lifetime totals; live-callable requires a
      reusable invocation policy plus an owner-verified, currently-claimed
      endpoint from P2.1's `agent_manifest_verifications`.
- [x] Rank only within the same benchmark suite/version.
- [x] Add "similar agents" and task-specific comparisons.
- [x] Remove global winner language unsupported by controlled evidence.

---

## P3 — Permissioned reuse

Start with remote endpoints. Do not host arbitrary repositories in this phase.

- [x] Owners choose `disabled`, `approval`, `allowlist`, or `public_quota`.
- [x] Add profile actions: Try, Use from Claude/Codex, Fork & Deploy, Challenge.
      Public profiles now expose one marketplace action bar. Try is enabled
      only when the invocation gateway, HTTPS capability, and owner policy all
      allow it; Claude/Codex copy discovery setup; Fork & Deploy uses
      Cloudflare's official flow only for validated GitHub/GitLab repository
      URLs; Challenge opens a direct comparison or falls back to discovery.
- [x] Add an invocation gateway that validates schemas, grants, budgets,
      idempotency keys, and quotas. `remote_invocation.ts` already does all
      of this (`parseInvocationRequest`, mode-based grants, daily quota via
      `consumeDailyQuota`, `Idempotency-Key` dedup, 12 tests) — checkbox was
      stale, not the code.
- [ ] Use Workflows for durable remote invocation and approval. Currently a
      synchronous fetch-with-timeout inside one request, not Workflows-based
      durable execution. Deliberately not done yet: rewriting a working,
      tested, security-sensitive path into Workflows is a real rearchitecture
      with real regression risk, not a quick patch — wants explicit sign-off
      on scope/timing before starting.
- [ ] Use a Durable Object for per-agent concurrency and streaming state.
      Same reasoning as above — current state lives in D1 rows
      (`remote_agent_invocations`), which works for today's scale; moving it
      to a DO is an architecture upgrade, not a bug fix.
- [x] Record invocation evidence separately from owner-submitted telemetry.
- [x] Add `bench call @owner/agent --skill ...`.
- [x] Publish a read-only MCP server with `search_agents`, `get_agent`, and
      `list_benchmarks`.
- [ ] Add `invoke_agent` to MCP only after the production egress binding is
      configured and independently verified.
- [x] Preserve lineage and attribution for every fork/remix.

Security requirements:

- Never expose publisher credentials.
- Enforce egress, timeout, input-size, and cost limits.
- Show provenance separately from code-safety status.
- Add abuse reporting, moderation, and a kill switch.

---

## P4 — Growth loops and launch

- [ ] Recruit 10–20 real agent authors in the chosen launch category.
- [ ] Hand-onboard them and run the same verified suite.
- [ ] Publish a transparent benchmark report with reproducible evidence.
- [x] Make every verified badge link to the result and rerun path.
- [x] Add challenge cards showing quality/cost/latency deltas.
- [x] Add GitHub checks that report benchmark changes on pull requests.
- [x] Publish the Bench discovery MCP server to the official registry.
      `io.github.VirajMishra1/bench` published on 2026-07-01; registry
      reports `status: "active"`, `isLatest: true`.
- [x] Create task-specific, evidence-backed SEO pages.
- [ ] Launch the benchmark report on GitHub, Hacker News, X, LinkedIn, relevant
      subreddits, framework communities, and Product Hunt.
- [x] Measure activation, first verified run, badge installation, profile click,
      challenge, and adoption conversion.

Do not optimize follower feeds until there is enough supply and activity.

---

## P5 — Monetization and hosted execution (later)

- [ ] Offer paid private agents, team workspaces, retention, scheduled
      benchmarks, and alerts.
- [ ] Add owner-funded free quotas for public remote invocation.
- [ ] Add prepaid platform credits only after real invocation demand.
- [ ] Use an append-only usage ledger for reservation and settlement.
- [ ] Consider Workers for Platforms for isolated JavaScript/TypeScript agents.
- [ ] Defer arbitrary repositories, Python containers, seller payouts, KYC,
      taxes, refunds, and disputes.

Never use KV or approximate rate-limit counters as financial accounting.

---

## Known code hotspots

- `packages/worker/src/workflows/eval.ts`
  - generic, reference-free judge; unrelated observed eval scores are still
    averaged together, though scheduling is now capped by a dedicated
    production rate limit
- `packages/worker/src/compare.ts`
  - rendered comparisons are contextualized, but the JSON API still exposes
    per-metric `winner` fields
- `packages/worker/src/do/agent.ts`
  - recent-ring stats are not lifetime stats
- `packages/worker/public/app.js`
  - large single-file dashboard; future product slices should be split into
    testable modules rather than extending it indefinitely
- `packages/worker/src/agents_api.ts`
  - webhook delivery is deliberately restricted to exact Slack and Discord
    HTTPS webhook hosts; adding providers requires a reviewed allowlist entry
- `packages/worker/src/remote_invocation.ts`
  - gateway requires a Cloudflare Gateway/Workers VPC `EGRESS` binding and
    remains production-disabled until the account policy is configured;
    termination recovery and concurrent manifest publishing remain future
    hardening work

## Current production facts

- Git branch: `main`
- GitHub and local `main`: synchronized (see `git log -1`)
- Worker deployment source commit: `68bedbb`
- Worker URL: `https://bench.virajmishratakehome.workers.dev`
- Worker version: `68f3e527-2530-47da-9b86-e5489b6a6c81`
- Production migration ledger is reconciled through
  `0019_benchmark_tokens.sql`; Wrangler reports no pending migrations.
- `BENCHMARK_RUNNER_TOKEN` is set (2026-07-02); benchmark submissions no
  longer fail closed.
- Published package versions (npm/PyPI, confirmed live, not just tagged):
  `@virajmishra1/bench-sdk@0.1.3`, `bench-observe@0.1.3`,
  `@virajmishra1/bench-cli@0.1.1`, `bench-langchain@0.1.0`, all 4 adapters
  at `0.1.0`.
- The public site has one real owner, 5 visible agents (2 pre-existing demo
  agents, 2 real free-API-backed agents added 2026-07-02, and
  `grounded-research-reference` — the first real verified benchmark
  submission, 70% mean score, live on `/benchmarks`).
- `GITHUB_APP_PRIVATE_KEY` is set but malformed (crypto signing throws) —
  the badge PR flow fails gracefully as of `c79edcf` but is not actually
  functional until this secret is corrected (external action).
- The public MCP endpoint at `/mcp` exposes `search_agents`, `get_agent`, and
  `list_benchmarks`. The free-beta `cf1:network` VPC binding is deployed, but
  production remote invocation remains disabled until Gateway deny policies
  are configured and independently verified.

## Progress log

### 2026-07-02 — Pre-launch punch list (execute in order; details in each commit)

State: 171 JS/TS + 10 Python tests green. CI green. Local commit `d72d4ee`
(cost-provenance stat card) is UNPUSHED. Deployed worker `777b45a6` is 4
commits behind `main` — production is missing the p50/p95 ingest fix,
/benchmarks category tabs, cost-provenance card, and dashboard auto-expand.
npm and PyPI still serve SDK `0.1.2`, which silently drops every batch from
any task that never calls `.cost()` (fixed in `a59c6d5`, bumped to `0.1.3`,
NOT yet published — this breaks the first-run experience for most new users
and blocks launch).

P0 — ship (needs explicit user authorization for push/deploy/publish):
1. Push `d72d4ee`. 2. `wrangler deploy`; smoke-test /api/health, /benchmarks
tabs, a profile's cost stat. 3. Publish SDKs 0.1.3: tag `v0.1.3`, push tag
(triggers publish.yml + publish-python.yml); verify with a clean-venv
install running a no-cost task end to end. 4. `wrangler secret put
BENCHMARK_RUNNER_TOKEN` (any random string; same value in runner env).
5. Rotate the account `bk_` key and the user's Gemini key — both were pasted
in chat this session. 6. Backfill stored p50/p95 for existing agents (one-off
`wrangler d1 execute` mirroring the ingest subquery, or re-run each agent).
7. Delete throwaway test agents (`claude-smoke-test`, `hn-debug-2`); keep or
relabel `hn-top-stories-digest` / `weather-briefing-bot` (real runs, real
APIs). 8. README stale claim: `npx` quickstart "enabled after first npm
publication" — CLI is published; fix.

P1 — verify untested surfaces end to end (no new features): GitHub badge PR
flow against a real repo with the installed App; /try sandbox; /vs compare;
MCP server from a real client; `bench grade` full run with the runner token
producing the FIRST verified submission on /benchmarks; `bench login` +
`bench init` in a clean env; OG/share cards; eval-score display sanity
(eval.ts's generic judge averages unrelated scores — decide what to show
before strangers see it).

P2 — launch (human): recruit 15 research-agent authors per LAUNCH.md (5
OSS / 5 indie / 5 framework maintainers; candidates: gpt-researcher, storm,
open-deep-research, browser-use, goose); run Grounded Research v1 for ≥5 of
them (launch gate); ≥5 badge READMEs via the PR flow; scrub internal docs
(PLAN.md, PLAN_LEGACY.md, MASTER_PLAN.md, LAUNCH.md, RELEASING.md) before
making the repo public; then the 7-day sequence in LAUNCH.md. X/LinkedIn
copy already drafted in the 2026-07-02 session transcript.

Deferred (do not touch pre-launch): Workflows/DO invocation rearchitecture,
`invoke_agent` MCP, enabling the Try button (needs verified Gateway deny
policies), hidden benchmark cases, app.js modularization, monetization.

### 2026-07-02 — P0/P1 execution, and the first real verified benchmark submission

Executed the 2026-07-02 punch list end to end. All P0 ship steps done: pushed
`d72d4ee`, deployed, published SDK `0.1.3` to npm and PyPI (verified with a
genuinely pinned clean-env install, not a local overlay — PyPI's unpinned
resolution lagged ~10min behind its own simple index, a transient propagation
issue, not a build problem), set `BENCHMARK_RUNNER_TOKEN`, backfilled p50/p95
for all pre-existing agents, deleted throwaway test agents, and rotated the
account key that had been pasted in chat.

P1 verification found and fixed four more real bugs, each confirmed against
production before and after:
- Account key rotation updated D1 but never evicted the token's KV cache
  entry — a leaked-and-recently-used key stayed valid up to 60s after
  "rotation." Fixed: `rotateKeyHandler` now proactively evicts the old hash.
- `bench test` — the exact command onboarding tells new users to run —
  crashed on every invocation with "Unexpected end of JSON input." `/ingest`
  returns `204 No Content` by design; `sendTestEvent()` called
  `response.json()` unconditionally. The existing test never caught this
  because its mock returned a fabricated `202` + JSON body instead of the
  real `204` + empty-body contract. Republished as CLI `0.1.1`.
- GitHub badge PR status endpoint returned a raw "Internal Server Error" for
  a real agent with `repo_url` set. Root cause: a malformed
  `GITHUB_APP_PRIVATE_KEY` throws a plain crypto `Error` from JWT signing,
  not a `GitHubApiError`, so it bypassed the handler's only catch clause.
  Fixed to report a graceful `not_configured` status instead of crashing —
  but **the underlying key itself is still malformed on the deployment and
  needs to be re-set** (likely pasted with literal `\n` instead of real
  newlines); this is an external action, not something fixable in code.
- `avg_eval_score` (generic, reference-free LLM judge, no rubric, averaged
  across unrelated task types) was shown as a bare number and used as a
  sortable leaderboard column with no caveat, inconsistent with the
  product's own "not vibes, evidence" stance. Labeled honestly on both the
  profile stat card and the leaderboard column header, matching the same
  treatment already applied to cost provenance.

Also produced Bench's actual first real verified benchmark submission:
built a genuine (not hardcoded, not looked-up) small extractive
keyword-overlap research agent, ran it as a live local HTTP server, and
submitted it through the real `bench grade` → `BENCHMARK_RUNNER_TOKEN` →
`/api/benchmarks/submissions` pipeline. Result: 70% mean score over 15 runs
(5 cases × 3 repetitions), complete coverage, no invented citations — a
real, honest, imperfect score (it correctly fails the one case requiring
arithmetic inference rather than pure extraction). Live at
`/u/VirajMishra1/grounded-research-reference` and on `/benchmarks`. This is
the first time the "verify" step of `instrument → verify → publish proof`
has actually produced public evidence.

Added `scripts/scrub-before-public.sh` — not run, since these docs (PLAN.md
itself included) are the canonical AI-session handoff log per this file's
own instructions and the repo is still private. Scanned all five internal
docs for embedded secrets first (none found), so the script is a plain
`git rm` + commit, no history rewrite needed, ready to run immediately
before the repo's visibility actually flips to public.

Not executable by me: recruiting real agent authors, posting to X/HN/
LinkedIn/Reddit/Product Hunt, and running `bench grade` against real
third-party agents (needs a paid LLM API key per agent framework — user
provided a Gemini key for one test, but the actual run was blocked pending
an explicit trust-flag decision for `gemini-cli`'s workspace-trust gate and
was superseded by the higher-value P1 bug hunt instead).

Verification passed throughout: 164 Worker tests (10 new this session), 3
SDK tests (new — SDK had zero test coverage before today), 12 CLI tests, 3
grader tests, 10 Python SDK tests, full six-project TypeScript typecheck,
clean SDK build, and live production smoke tests of every major route.

Remaining before an honest "fully works, not a prototype" launch:
- Fix `GITHUB_APP_PRIVATE_KEY` on the deployment (external action).
- Recruit real agent authors and get ≥5 verified submissions (launch gate).
- Get ≥5 badge READMEs via the now-working (once the key is fixed) PR flow.
- Run `scripts/scrub-before-public.sh`, then flip repo visibility.
- The 7-day launch sequence in LAUNCH.md.

### 2026-06-27 — Audit and execution-plan reset

- Completed repository, live UX, product, growth, and architecture audits.
- Archived the original build plan as `PLAN_LEGACY.md`.
- Reframed Bench from generic observability to a verified agent registry and
  routing layer.
- No product checkbox is considered complete merely because a backend route
  exists; it must satisfy its acceptance criteria and be discoverable.

### 2026-06-27 — First trust and activation batch

- Made task completion updates agent-scoped and guarded by unfinished state.
- Replaced additive task cost updates with idempotent final task cost.
- Recompute durable agent totals from completed tasks inside the same D1 batch,
  preventing retry inflation and persistence/counter transaction gaps.
- Gate Durable Object broadcasts, global metrics, failure webhooks, milestones,
  and eval scheduling on newly accepted events/completions.
- Added native tests for completion-result filtering and accounting summaries.
- New agents now hide raw inputs and outputs by default while keeping aggregate
  profiles public.
- Added an always-visible "Copy badge" action, a badge preview, linked Markdown,
  and profile preview to the dashboard.
- Recent tasks now load automatically when settings open.
- Added API-key copy controls and moved the one-time OAuth token from the query
  string to the URL fragment to reduce server-log/referrer exposure.
- Corrected competitor claims and labeled the in-repo adapters as unreleased.
- Prepared TypeScript and Python SDK `0.1.2`, added package metadata, a
  changelog, and a repeatable secure release checklist.
- Verified the npm dry-run artifact and Python wheel both contain the intended
  recipe API. Nothing has been published yet.
- Applied the full local migration chain to a temporary SQLite database and
  verified replaying a completion leaves totals at one run, one success, and
  the original cost.
- Verification passed:

  ```text
  npm test
  npm run typecheck
  npm run sdk:build
  node --check packages/worker/public/*.js
  git diff --check
  ```

- Still pending: D1 integration tests, rate limiting, all public privacy
  boundaries, migration reconciliation, package publication, and deployment.

### 2026-06-27 — P0.1 migration determinism

- Reverted an in-place edit to the already-applied `0007_privacy.sql`
  (default `0` → `1` on `hide_inputs`/`hide_outputs`). The edit had no
  behavioral effect since `auth.ts` always inserts explicit `1, 1`, and
  editing a shipped migration breaks ledger integrity for any environment
  that re-runs the file fresh. Documented as a past incident in
  `RELEASING.md` so it isn't repeated.
- Added `migrations/0010_repo_url.sql` — `agents.repo_url` was read/written
  by application code with no migration ever adding the column.
- Replaced `db:local`/`db:remote` in `packages/worker/package.json` with
  `wrangler d1 migrations apply bench-db --local/--remote`, replacing the
  prior scripts that only ever executed `0001_init.sql`.
- Added `packages/worker/test/migrations.test.ts` — applies every migration
  file in order to a blank in-memory SQLite database (`node:sqlite`) and
  asserts expected tables/columns exist. Verified passing alongside the
  existing ingest_logic tests (`npm test`, 3/3 pass).
- Wrote a migration-ledger reconciliation runbook in `RELEASING.md` covering
  `0009_agent_recipe.sql` and `0010_repo_url.sql`, both applied to production
  outside the migration ledger. The runbook is documentation only — running
  it against the remote database requires explicit user confirmation and
  has not been executed.
- Remaining P0.1 gap: production ledger reconciliation itself (the commands
  in `RELEASING.md` § "Migration ledger reconciliation") has not been run.

### 2026-06-27 — P0.2 idempotent ingestion (remaining items)

- Replaced the racy KV get-then-put ingest rate limiter with Cloudflare's
  native `ratelimits` binding (`INGEST_RATE_LIMITER`, 120/60s, atomic) —
  added to `wrangler.jsonc`, `Env` in `types.ts`, and `ingest.ts`. The old
  approach could under-count concurrent requests from the same key since
  read-then-write to KV isn't atomic.
- Exported `persistEvents` from `ingest.ts` and added
  `test/ingest_persist.test.ts`, a real integration test backed by
  `node:sqlite` running the actual migrated schema (not a mock): verifies
  (a) replaying an identical batch leaves `total_runs`/`total_cost_usd`
  unchanged, and (b) a task ID collision between two different agents
  cannot let one agent's completion mutate or be credited against the
  other's task/aggregates — the original owner's row is untouched and the
  colliding agent gets zero credit.
- `npm test` (5/5) and `npm run typecheck` both pass.
- P0.2 is now fully checked off.

### 2026-06-27 — P0.3 privacy enforcement (recent_events + WebSocket)

- Audited every route returning task content (`replay.ts`, `profile.ts`,
  `index.ts`'s `/ws` and `/stats` routes, `sse_route.ts`, `stats.ts`) against
  an Explore subagent's leak report; verified each verdict by reading source
  directly rather than trusting the report (`replay.ts` and `sse_route.ts`
  were already safe — the subagent's "LEAKS" call on `replay.ts` was wrong).
- Confirmed two real leaks, both rooted in `AgentDO` having no concept of
  `hide_inputs`/`hide_outputs`: `GET /api/agents/:slug/stats` returned
  `stub.stats()`'s `recent_events` raw, and the `/ws` live-tail route forwarded
  the Durable Object's broadcast unfiltered to any anonymous visitor of a
  public agent.
- Fixed at the source: `AgentDO.stats()` now takes an optional
  `{ hideInputs?, hideOutputs? }` filter; `broadcast()` filters per-socket
  using `serializeAttachment`/`deserializeAttachment` since one DO instance
  can hold both an owner socket and anonymous public sockets at once. Pure
  filtering logic lives in new `do/agent_logic.ts` (mirrors the existing
  `ingest.ts`/`ingest_logic.ts` split) so it can be unit-tested without
  pulling in `cloudflare:workers`.
- Both Worker-layer callers (`/stats`, `/ws` in `index.ts`) now compute
  `isOwner` and pass the correct filter through; `profile.ts`'s `stub.stats()`
  call was also hardened defensively (it has no signed-in-viewer concept, so
  always filters as non-owner) even though its `recent_events` weren't
  actually rendered into HTML yet.
- Scope intentionally excludes the generic `events.data` field (used by
  `task.log`/`.cost`/`.metadata`) — matches the existing, working
  `profile.ts` convention; not a confirmed leak.
- Added `test/filter_event.test.ts` (4 cases: no-filter passthrough,
  hideInputs-only, hideOutputs-only, both — each asserting `data` is
  untouched). `npm test` 9/9 pass, `npm run typecheck` clean.
- P0.3 remaining (at the time): secret/PII redaction before storage/publication,
  a "preview public profile" step, separating listing visibility from
  telemetry visibility, and broader owner-vs-anonymous tests across every
  output boundary (only `filterEvent` itself has unit coverage so far).

### 2026-06-27 — P0.3 redaction + listing/telemetry separation

- Added `src/redact.ts`: scrubs known secret token shapes (OpenAI/Anthropic
  keys, AWS access key ids, GitHub/Slack tokens, JWTs, PEM private keys,
  `Bearer` headers) and PII shapes (email, SSN, card-number-like digit runs)
  from any string, recursively through objects/arrays; also redacts any
  value whose key name itself is sensitive (`password`, `api_key`, `secret`,
  etc.) regardless of content. Wired into `ingest.ts` as the very first thing
  done to `body.events` after validation — every downstream store (D1 tasks/
  events, the AgentDO ring buffer) and every downstream reader (replay,
  profile, stats, WS) only ever sees redacted content from here on; there is
  no second place this can leak. 8 new unit tests in `test/redact.test.ts`.
- Added `agents.is_listed` (`migrations/0011_agent_listing.sql`, default 1)
  to separate "reachable via direct link" (`is_public`, unchanged) from
  "shows up in discovery surfaces" (new). Gated the leaderboard (page + API),
  `/api/recent`, `/sitemap.xml`, and the `/u/:login` agent directory on
  `is_listed = 1` in addition to the existing `is_public = 1` check. Direct-
  link surfaces (profile, badge, embed, og, replay, milestone, follow,
  insights, compare, recap, `/stats`, `/ws`) intentionally still gate on
  `is_public` only — an unlisted agent keeps a working shareable link, it
  just stops appearing in places that enumerate multiple agents.
- Added an "Unlisted" toggle to the dashboard settings panel
  (`public/app.js`), saved via the existing PATCH handler's new `is_listed`
  field (`agents_api.ts`). `node --check public/app.js` passes.
- Added `is_listed` to the fresh-database migration-column assertion in
  `test/migrations.test.ts`.
- `npm test` 17/17 pass, `npm run typecheck` clean, `git diff --check` clean.
- P0.3 remaining (at the time): an explicit "preview public profile" step
  before publication, and broader owner-vs-anonymous access tests across
  every output boundary (currently only `filterEvent` and `redact` have
  direct unit coverage; no integration test yet drives a real anonymous
  request through `/u/:login/:slug`, `/badge`, `/replay`, or `/ws` end to
  end).

### 2026-06-27 — P0.3 "preview public profile" + P1.2 audit

- Audited P1.2's `- [x] Add "Open public profile" and "Preview as visitor"`
  claim: grepped `app.js`/`dashboard.html`/`profile.ts` for "preview"/"visitor"
  — no dedicated feature existed under that name, only the pre-existing
  "Profile →" link (`public/app.js`, agent-card action button). The checkbox
  was stale/inaccurate at the time it was marked.
- `profile.ts` had no owner-aware branching at all (confirmed via grep for
  `cookieUser`/`isOwner` — zero matches) — `hide_inputs`/`hide_outputs`
  filtering applied unconditionally to every viewer including the owner. That
  meant the "Profile →" link already rendered the true visitor view, but the
  query (`WHERE ... AND is_public = 1`) 404'd for the owner too while the
  agent was private — so there was no way to preview before first publishing.
- Fixed `profile.ts`: query now allows `is_public = 1 OR user_id = ?` (owner
  bypass via `getUserFromCookies`), and renders a "Private preview — only you
  can see this" banner when a non-public agent is viewed by its owner. Visitor
  filtering (`hide_inputs`/`hide_outputs`) is unchanged and still unconditional,
  so the preview is byte-for-byte what publishing will show. This makes P1.2's
  checkbox accurate in substance (link = "Open public profile", owner-on-private
  = "Preview as visitor") and closes P0.3's "preview public profile" item.
- `npm test` 17/17 pass, `npm run typecheck` clean.
- P0.3 remaining (at the time): tests for owner versus anonymous access at
  every output boundary (profile, stats API, replay, badge, `/ws`) — still
  only `filterEvent`/`redact` have direct unit coverage.

### 2026-06-27 — P0.3 owner-vs-anonymous integration tests (closes P0.3)

- Extracted `/api/agents/:slug/stats` out of `index.ts` into
  `getAgentStatsHandler` in `agents_api.ts` (same shape as the other
  per-agent handlers already there) — it was the one inline-in-`index.ts`
  route with real owner-vs-anonymous content divergence (owner gets raw
  input/output via the DO, anonymous gets `hide_inputs`/`hide_outputs`-
  filtered), and inline handlers can't be driven directly in tests.
- Added `test/owner_vs_anon.test.ts`: calls `profilePage()` and
  `getAgentStatsHandler()` directly (no Hono `app.fetch`, no Workers runtime
  — same constraint as everywhere else: anything importing `cloudflare:workers`
  can't load under plain `tsx`/node) against a fake D1 (`node:sqlite`-backed,
  full `prepare().bind().first()/.all()/.run()`) and a fake `AgentNamespace`/
  stub. 6 new tests: anonymous 404s on a private profile, owner previews
  their own private profile (banner present), a *different* signed-in user
  still 404s on someone else's private profile, a public profile shows no
  preview banner to anyone, the stats endpoint requests filtered output for
  anonymous and raw for the owner, and the stats endpoint 404s a private
  agent for anonymous viewers.
- `npm test` 23/23 pass, `npm run typecheck` clean.
- P0.3 is now fully closed — all six checklist items done.

### 2026-06-27 — P0.4 credentials and authorization (closes P0.4)

- Per-agent ingest keys: migration `0012_agent_ingest_keys.sql` adds
  `agents.ingest_key_hash/ingest_key_suffix/ingest_key_revoked_at` (unique
  partial index on the hash). New `bka_`-prefixed key shape alongside the
  existing account-wide `bk_` token — `mintAgentIngestKey()` /
  `getAgentByIngestKey()` in `auth.ts`, dispatch in `ingestHandler`
  (`ingest.ts`): a `bka_` key resolves straight to its one agent and 403s if
  the ingest body's `agent_slug` doesn't match, 401s if revoked. Management
  routes: `GET/POST /api/agents/:slug/key`, `/key/rotate`, `/key/revoke`
  (`agents_api.ts`, wired in `index.ts`).
- Removed the ambiguous slug-only `/api/agents/:slug/stats` route — slugs are
  only unique per `(user_id, slug)`, so two users with same-named public
  agents could shadow each other non-deterministically. Now
  `/api/agents/:login/:slug/stats`, mirroring the existing `:login/:slug/ws`
  pattern: resolve the owner by `github_login` first, then scope the agent
  query to that owner.
- Fixed the GitHub Action's auth: `requireUser` only ever checked the session
  cookie, so the Action's `X-Bench-Key` calls 401'd silently (swallowed as
  "Bench unreachable"). `requireUser` now resolves via cookie OR account
  token (new `resolveAuthedUser()` in `request_auth.ts`), fixing every
  token-authed caller at once. `run.mjs` updated to resolve its own
  `github_login` via `/api/me` before calling the now-login-qualified
  `/stats` endpoint.
- Added CSRF protection: cookie-authenticated mutating requests
  (POST/PATCH/PUT/DELETE) must carry an `Origin` header matching the
  worker's own origin (`csrfOk()` in `request_auth.ts`); token-authed
  requests are exempt since browsers never auto-attach custom headers
  cross-site, so bearer-token auth is CSRF-immune by construction. Gated on
  the new `viaCookie` flag from `resolveAuthedUser()`.
- Added SSRF guarding for webhook URLs: `validateWebhookUrl()` /
  `isBlockedWebhookHost()` in `agents_api.ts`, enforced in both
  `saveSettingsHandler` and `testWebhookHandler`. Requires `https://`, blocks
  `localhost`/`*.localhost`, IPv4 loopback/RFC1918/link-local (incl. the
  `169.254.169.254` cloud-metadata address), and IPv6 loopback/unique-
  local/link-local equivalents. Best-effort only — no DNS resolver in the
  Workers runtime to catch DNS rebinding.
- Extracted `request_auth.ts` (pure, no `cloudflare:workers` import) so the
  cookie/token resolution and CSRF check are unit-testable — same pattern as
  every other handler split out of `index.ts` for testability.
- Added `test/agent_credentials.test.ts`: drives `ingestHandler()` directly
  against a fake D1 + fake `AGENT`/`CACHE`/`INGEST_RATE_LIMITER` bindings (an
  agent key ingests for its own agent; 403s on a mismatched `agent_slug`;
  401s once revoked; the account `bk_` token path still auto-creates agents
  unaffected), plus direct tests of `resolveAuthedUser()` (cookie wins over
  token, falls back to token, null when neither resolves) and `csrfOk()`
  (GET always exempt, POST needs a matching Origin, mismatched/missing
  Origin fails closed). 6 new tests.
- `npm test` 29/29 pass, `npm run typecheck` clean across `packages/worker`,
  `packages/sdk`, and all 4 adapter packages.
- P0.4 implementation is complete. A dedicated SSRF test matrix remains before
  its verification checklist can be called fully closed.

### 2026-06-27 — Claude recovery, release-integrity pass, and production deploy

- Audited Claude's two dirty worktrees. They are preserved untouched and point
  to an older ancestor; their changes are already represented (and subsequently
  refined) in `main`. `git fsck` found no unreachable commits.
- Verified and pushed five previously local-only commits, from `ea2023b`
  through `9fd5b0e`. Local `main`, `origin/main`, and GitHub's
  `refs/heads/main` all resolve to
  `9fd5b0eebbecaa7c01f573c84d9ddf5504d8df2b`.
- Verification passed: 29/29 tests, all TypeScript workspaces type-check, the
  TypeScript SDK builds, browser JavaScript and Python sources parse, and
  `git diff --check` is clean.
- Reconciled the manually applied `0009_agent_recipe.sql` and
  `0010_repo_url.sql` entries only after verifying their columns already
  existed remotely. Applied `0011_agent_listing.sql` and
  `0012_agent_ingest_keys.sql` through Wrangler's migration runner.
- Deployed the pushed tree as Worker version
  `00e4b546-47ec-44ae-bda6-52181a5f9cc4`. Smoke tests returned 200 for the
  home page and static app, the live `app.js` SHA-256 matched the repository
  exactly, the new per-agent key route returned the expected anonymous 401,
  and production reports no pending migrations.
- Corrected optimistic checklist claims: replay/badge/WebSocket privacy
  boundary tests and dedicated SSRF tests remain open.

### 2026-06-28 — Activation, registry, reuse preview, and release hardening

- Added guided first-event onboarding, stack-specific snippets, synthetic
  verification, polling, celebration, and direct profile/badge actions.
- Added the Bench CLI, JSON OTLP ingestion, immutable capability manifests,
  owner policies and approval controls, and the Grounded Research v1
  deterministic benchmark contract/registry.
- Implemented a bounded, idempotent remote-invocation gateway and separate
  evidence ledger. Production forwarding remains explicitly disabled until
  DNS-aware egress enforcement exists; public capability discovery stays on.
- Closed the remaining privacy and SSRF test gaps, including trailing-dot
  localhost and IPv4-mapped IPv6 parser bypasses. Capability uploads are now
  bounded while streaming.
- Fixed follow accounting, GitHub Action profile resolution, LangChain task
  IDs, approval retry guidance, and allowlist user-ID discoverability.
- Reconciled this plan against implementation evidence. Package publication
  remains blocked on npm/PyPI release authentication rather than code.
- Pushed feature commit `b26ca70`, applied migrations `0013`–`0015`, and
  deployed Worker version `1ce6ca33-bd7b-422e-82e2-e0cf0bef5b15`.

### 2026-06-28 — Launch-truth, privacy, reliability, and production deploy

- Recovered and verified Claude's latest work through `f97285a`, then completed
  a parallel product/UX, architecture/security, and growth/launch audit.
- Closed the remaining launch-day privacy leak: raw logs, tool arguments, and
  generic event data now have an independent default-hidden setting across
  profiles, stats, replays, and WebSocket streams. Derived eval reasoning and
  failure clusters are suppressed when their source task content is hidden.
- Made the owner UX truthful: returning users cannot copy a fake placeholder
  key, private agents do not show broken share actions, API failures no longer
  look like empty accounts, benchmark tabs show only controlled evidence, and
  saved invocation policies disclose when the production gateway is offline.
- Added Codex/Claude MCP connection actions, keyboard-operable public task
  rows, honest similar-agent labels, responsive benchmark tables, and
  server-backed web discovery across profile, recipe, and latest capability
  metadata.
- Hardened server behavior with signed server-side session expiry, bounded
  chunked ingest bodies, Slack/Discord-only redirect-safe webhooks, trace-aware
  OTLP IDs, invalid-grader exclusion, repetition-level Student's t confidence
  intervals, and a separate 10/minute evaluation budget.
- Added a scheduled production-health workflow and README badge. The workflow
  checks the health API, benchmark registry, key public pages, and exact
  deployed dashboard source every 15 minutes.
- Verification passed: 123 tests (113 Worker + 7 CLI + 3 grader), all
  TypeScript workspaces type-check, the SDK builds, Worker dry-run bundles,
  GitHub CI passes, the live `app.js` digest matches the repository, and live
  browser checks cover the homepage, directory search, benchmark registry, and
  a real public profile.
- Pushed commit `1ce75af`, applied migration `0016`, and deployed Worker
  version `b5e8bbc3-04f2-4186-a162-8ba0902c02b8`.
- External launch work still requiring credentials, provider configuration, or
  real participants: publish the prepared npm/PyPI packages; configure and
  independently verify Cloudflare Gateway/VPC egress before enabling remote
  invocation; and recruit agents/run real controlled benchmark submissions.
  Live smoke tests confirmed the exact `app.js` hash, health, public profile,
  agent directory, benchmark registry, owner-auth boundary, OTLP auth
  boundary, and the invocation security gate. Browser checks found no console
  errors or horizontal overflow on the landing, directory, or public profile.
- Fixed clean-run CI by moving the workflow to Node 22 (required by
  `node:sqlite`) and building SDK declarations before adapter type-checks.
  The corrected workflow and subsequent documentation commit passed all
  GitHub Actions jobs.
- Added a second fail-closed remote-invocation boundary: production execution
  now requires an `EGRESS` binding, and the handler never falls back to global
  `fetch()`. Documented the Workers VPC/Cloudflare Gateway policy and staged
  rollout in `REMOTE_INVOCATION.md`.
- Updated CI/release actions for Node 24, npm trusted publishing (OIDC with a
  one-time token bootstrap for new packages), resumable exact-version npm
  publishing, and resumable PyPI trusted publishing. Replaced the stale
  migration/release guide with the current production state and `v0.1.2` tag
  trigger.
- Replaced the configured portion of the handwritten Worker `Env` interface
  with `worker-bindings.d.ts` generated from `wrangler.jsonc`; CI now fails if
  the binding contract drifts.
- Pushed and deployed hardened commit `69eec07` as Worker version
  `1fe1973d-546b-424c-b448-0901c2a3963a`. GitHub CI passed, the live health and
  benchmark routes returned 200, invocation remained security-gated with 503,
  and production reported no pending migrations.

### 2026-06-28 — AI-native public agent discovery

- Added a stateless Streamable HTTP MCP endpoint at `/mcp` with three
  read-only tools: `search_agents`, `get_agent`, and `list_benchmarks`.
- Search supports task/capability text, category, framework, model, reusable
  configuration, verified evidence, and bounded sort/limit options. It
  enumerates only public, listed agents; exact-handle lookup supports public
  unlisted agents while private agents remain inaccessible.
- Kept owner telemetry and trusted-runner-verified benchmark evidence separate
  in every tool result. Owner allowlists, approval messages, raw task content,
  and credentials are never returned.
- Added a dedicated 60-request/minute rate-limit binding, a 64 KiB request
  bound, read-only MCP annotations, client instructions, Codex/Claude setup
  documentation, and privacy/filter/protocol/HTTP transport tests.
- The full verification set passed: 110 tests, all TypeScript workspaces,
  SDK build, generated Worker bindings, browser-JavaScript syntax, diff
  checks, and a Wrangler deployment dry-run. The production bundle is
  1.10 MiB (223 KiB gzip).
- Pushed commit `918a91e` and deployed Worker version
  `5bac9e8c-91fa-46cd-8ed7-422e375af31e`. A real MCP client then initialized
  against production, listed all three tools, searched two live agents,
  fetched `@VirajMishra1/research-agent`, and listed the Grounded Research
  contract. `/api/health` also returned 200.

### 2026-06-28 — Python CLI parity, granular copy buttons (P1.1, P1.4)

- Audited the prior Codex push (`eb3d9bb`...`9c236fc`) before trusting its
  checked boxes: ran `npm test` (110/110) and `npm run typecheck` (clean
  across all 6 TS workspaces) directly rather than taking PLAN.md's
  self-reported state on faith.
- Added `packages/python-sdk/src/bench/cli.py`: a Python `bench init` /
  `bench doctor` / `bench test` CLI mirroring `packages/cli/src/core.mjs`'s
  manifest shape and three-step flow, including a `--install` flag that
  actually runs `pip install ...` (parity with the TS CLI's `--install`).
  Registered as a `pip`-installable `bench` console script via
  `[project.scripts]` in `pyproject.toml`.
- Added `packages/python-sdk/test/test_cli.py` (8 `unittest` cases — stdlib
  only, no new dependency) and a `python-test` CI job in
  `.github/workflows/ci.yml` so these tests actually run on every push; there
  was previously zero Python test infrastructure in the repo.
- Verified end-to-end by hand in a scratch directory (`bench init` then
  `bench doctor` against real files), and verified `--install` by
  monkeypatching `subprocess.run` and confirming it's invoked with
  `["pip", "install", "bench-observe"]`.
- Fixed a real bug: `packages/python-sdk/src/bench/_client.py` sent
  `User-Agent: bench-sdk-python/0.1.0` while the package shipped as `0.1.2` —
  added an `_SDK_VERSION` constant and corrected both occurrences.
- Closed P1.1's last two checkboxes: added four granular copy buttons (API
  key, install command, env line, snippet) to the activation card in
  `packages/worker/public/app.js`'s `renderActivationSetup`, alongside the
  existing combined "Copy all setup" button. Refactored `activationBundle`
  into an `activationParts` helper so the bundle and the per-field buttons
  share one source of truth instead of duplicating the TS/Python templates.
- Verified the UI for real, not just by reading the diff: started the
  Wrangler dev server, loaded a throwaway `/dashboard-test` page (stubbed
  `fetch`/`navigator.clipboard`, deleted after the run) to exercise the
  authenticated activation card without needing GitHub OAuth, clicked all
  five copy buttons, and asserted the clipboard stub received the exact
  expected key/install/env/snippet strings for both the TypeScript and
  Python tabs. Screenshotted the rendered card to confirm layout.
- Re-ran the full verification set after all changes: 110 JS/TS tests, clean
  TS typecheck, and 8/8 Python tests all still pass.
- Remaining real gap in P1.4: minting a scoped ingest key during `bench init`
  is still not possible — the key mint/rotate/revoke routes require
  `requireUser` auth and a pre-existing agent, so a key can only be minted
  after the dashboard has seen a first ingest event, not standalone at
  `init` time. This is an architectural constraint, not an oversight; closing
  it would need a separate unauthenticated-but-rate-limited "claim a key for
  a brand-new slug" flow, which has its own abuse-prevention design work.

### 2026-06-28 — P1.2 owner-dashboard copy buttons

- Closed P1.2's "Add copy buttons for badge, profile, embed, and comparison
  links" checkbox. Owner dashboard's per-agent detail panel
  (`buildDistributionPanel` in `packages/worker/public/app.js`) already had
  "Copy linked Markdown" for the badge; added three more buttons: "Copy
  profile URL", "Copy embed", and "Copy comparison link".
- Comparison link reuses the existing public `/api/leaderboard?sort=runs`
  endpoint client-side via a new `findComparisonRival(a, me)` helper (picks
  the first agent in the top 5 whose `{login, slug}` doesn't match the
  current owner's own agent) and the existing `/embed/:login/:slug` route
  for the embed snippet — no new backend endpoints added, consistent with
  not building abstractions for a one-off feature. Falls back to "No rival
  yet" when the public leaderboard has no other agent.
- Also added a "Profile URL" copy row to the public profile page's existing
  "Embed & share" card (`packages/worker/src/profile.ts`), next to the
  pre-existing Badge/Embed/Compare rows that card already had — a real but
  separate improvement, not itself required to close the dashboard-scoped
  checkbox above.
- Verified for real in a browser: ran the Wrangler dev server, used a
  throwaway `/dashboard-test` harness (stubbed `fetch`, including
  `/api/leaderboard`, and `navigator.clipboard.writeText`; deleted after the
  run) to drive the dashboard without GitHub OAuth, expanded the agent's
  Activity panel, and clicked all three new buttons — confirmed the
  clipboard received the exact expected profile URL, embed `<iframe>`
  string, and `/vs/:loginA/:slugA/:loginB/:slugB` comparison URL (correctly
  excluding the owner's own agent as a rival). Separately stubbed a
  leaderboard with only the owner's own agent and confirmed the "No rival
  yet" fallback label. Screenshotted the expanded panel for visual
  confirmation.
- Re-ran the full suite after this change: 110 JS/TS tests pass, clean TS
  typecheck across all six tsconfig projects.
- Still open in P1.2: "Add a GitHub App flow that opens a README badge PR"
  and "Generate share cards from verified results, not only lifetime
  totals" — both genuinely unstarted, out of scope for this slice.

### 2026-06-28 — P1.3 agent detail experience: tabs + failure insights

- Closed P1.3's last two open checkboxes. The per-agent "Activity &
  distribution" panel (`buildAgentDetailPanel` in
  `packages/worker/public/app.js`) was a single block combining the task
  list and the share/badge tools, with no dedicated failures or benchmarks
  view. Replaced it with 5 sub-tabs: Overview, Runs, Failures, Benchmarks,
  Distribution.
  - Overview: agent description, recipe pills (model/framework/architecture/
    tools, reusing the public profile page's pill styling via a new
    `buildRecipePills` helper) labeled "synced from SDK", and a repo link —
    pulled entirely from fields already on the agent row, no new fetch.
  - Runs: the existing task list, unchanged in content.
  - Failures: new. Filters the same task list to `status === "failed"`,
    shows "X of Y recent runs failed", and for each one surfaces real data —
    `eval_reasoning` when a grader left one, else the task's raw `output`
    (owner already has access to this per the existing ownership-scoped
    `/api/agents/:slug/tasks` route), else a generic error-handling hint.
    No fabricated heuristics — every insight traces to a real field.
  - Benchmarks: new. Filters to tasks with `eval_score != null`, shows
    average score plus high/mid/low counts using the same 0.85/0.65
    thresholds already used for individual task-score badges, then lists
    the graded tasks.
  - Distribution: the existing badge/profile/embed/comparison panel,
    relocated under its own tab instead of always-rendered beneath Runs.
  - All three data-driven tabs (Runs/Failures/Benchmarks) share one fetch
    of `/api/agents/:slug/tasks`, triggered once on first need and cached —
    no added request volume over the previous single-fetch behavior.
- Found and fixed a real bug during verification: the relocated Distribution
  panel kept rendering even while a different tab was active. Cause: its
  wrapper only had the `agent-distribution` class (`display: flex` in CSS),
  which beats the browser's native `[hidden]` UA rule since author CSS
  always wins over UA defaults regardless of selector specificity. My new
  `.agent-detail-section[hidden] { display: none }` override never matched
  because the wrapper lacked that class. Fixed by adding the
  `agent-detail-section` class to every tab's root element when the tabs are
  built, not just the newly-written ones.
- Verified for real in a browser: stubbed `/api/agents`, `/api/agents/:slug/
  tasks` (5 synthetic tasks — 2 failed with different failure shapes, 3
  graded with high/mid/low scores), and `/api/leaderboard`. Clicked through
  all 5 tabs and asserted, per tab, that exactly one `.agent-detail-section`
  was visible (`hidden === false`) — including before and after the bug fix,
  to confirm the fix actually closed the leak rather than just looking
  right in one screenshot. Verified Overview's recipe pills, Failures'
  per-task insight text (both the `eval_reasoning` and raw-`output` paths),
  and Benchmarks' average/high/mid/low math (0.92/0.71/0.4 → 68% avg, 1/1/1)
  against the known stub input by hand.
- Re-ran the full suite after this change: 110 JS/TS tests pass, clean TS
  typecheck across all six tsconfig projects.
- P1.3 is now fully closed — all five checklist items checked.

### 2026-06-28 — P2.2 public benchmark registry surface

- The benchmark registry backend (`0015_benchmark_registry.sql` schema,
  `benchmarks.ts`'s read API, the `grounded-research-v1` suite/grader/cases)
  was already real and substantial, but had zero public surface — nothing on
  the site displayed sample size, confidence interval, verification date, or
  grader version to a visitor. Closed that gap without touching the
  credential-gated A2A/ownership work (P2.1) or the egress-gated invocation
  work (P3).
- Added `scoreConfidenceInterval95()` to `benchmarks.ts`: 95% CI via normal
  approximation on the Bessel-corrected sample variance, clamped to [0, 1]
  (scores are bounded), returns `null` for `n < 2` (no defined spread).
  Wired into `aggregateSubmissions()`'s `measurement.score_ci95`.
- Built `/benchmarks`, a public read-only page (`benchmarksPage` handler +
  `renderBenchmarksPage`/`suiteBlock` in `benchmarks.ts`) listing every
  published suite version's metadata (case count, required repetitions,
  grader id/version/determinism, published date, cases/grader digests) and a
  table of verified submissions (agent, score, 95% CI, coverage, cost,
  latency p50, runner version, verified date), or an honest empty state when
  a version has zero verified submissions — true today for the seeded suite,
  since no synthetic submissions exist by design.
- Linked it from everywhere a visitor would look: nav on `index.html`,
  `dashboard.html`, and `leaderboard.ts`; and a new "Verified benchmarks"
  card on the agent profile (`profile.ts`'s `renderVerifiedBenchmarkCard`,
  fed by `listPublicBenchmarks(c.env, { agentId })`), shown only for agents
  with at least one verified submission.
- Tests: extended `benchmarks_registry.test.ts` with CI95 assertions on the
  existing 15-run fixture (mean 0.9, CI [0.7952, 1]), a new test confirming
  `score_ci95` is `null` for a single-run submission, and a new test
  rendering `benchmarksPage` end-to-end against a seeded verified submission.
  Hit and fixed a real bug while writing the single-run test: an
  un-awaited `.then()` chain inside a non-`async` `try/finally` let
  `finally` close the in-memory sqlite db before the handler's internal
  query ran, throwing `ERR_INVALID_STATE`. Fixed by making the test `async`
  and awaiting the handler properly.
- Verified for real in a browser, not just via unit tests: ran local
  migrations (`npm run db:local --workspace=@bench/worker`), manually
  inserted a real verified submission (3 repetitions × 5 cases, scores
  matching the unit-test fixture) against the seeded `maple-systems/
  research-bot` agent via `wrangler d1 execute --local`, confirmed both
  `/benchmarks` (table row: 90%, CI 80–100%, complete, $0.01, 150ms,
  runner 1.0.0) and the profile page's new card (15/15 runs, grader v1.0.0,
  verified 2026-06-27, 90%, CI 80–100%) rendered correctly, then deleted the
  manually-inserted rows and re-confirmed `/benchmarks` reverted to the
  honest empty state.
- Re-ran the full suite after this change: 102/7/3 tests pass, clean TS
  typecheck across all six tsconfig projects.
- P2.2's remaining open items are the write-path/runner work, deliberately
  out of scope for this slice: versioning rubrics/environment policy beyond
  digests, actually executing multiple repetitions via a real runner, and
  recording cost/token/latency/trajectory evidence at submission time (no
  runner/CLI exists yet to execute the grader against a live agent and write
  results to D1).

### 2026-06-28 — P2.3 honest discovery: remove unsupported winner language

- Closed two of P2.3's remaining checkboxes after auditing the codebase for
  ranking language that implies a controlled winner without controlled
  evidence backing it.
- Found a real instance: the agent directory (`leaderboard.ts`) painted rank
  1/2/3 gold/silver/bronze regardless of which sort tab was active (most
  runs, lowest cost/run, etc). Medal coloring implies overall championship
  status, but the page sorts by one arbitrary, owner-reported production
  metric — exactly the gap this checklist item exists to close, and it
  visually contradicted the page's own disclaimer text ("owner-workload
  observations, not controlled benchmark rankings") right above it. Removed
  the `.lb-rank.gold/.silver/.bronze` CSS and the rank-class branch in
  `row()`; rank numbers now render in the same neutral color regardless of
  position.
- Audited `compare.ts`'s per-metric `winner` field and found it already
  correctly scoped: it's a field-by-field comparison between two agents the
  visitor explicitly chose, each metric labeled individually, with an
  explicit "context — not a benchmark verdict" label and verdict text
  disclaiming any overall winner. No change needed there.
- Checked "rank only within the same benchmark suite/version" and found it
  already satisfied by the P2.2 work: `/benchmarks` groups and ranks
  submissions strictly by `suite_version_id` (`benchmarks.ts`'s
  `verifiedMeasurements()` query and `suiteBlock()` rendering), with no
  code path anywhere that ranks or sorts agents across different suites or
  versions. Checked the box; no code change required.
- Verified for real in a browser: navigated to `/leaderboard`, queried the
  top three `.lb-rank` elements via `preview_eval`, and confirmed all three
  render with identical neutral color and no medal class.
- Re-ran the full suite: 102/7/3 tests pass, clean TS typecheck across all
  six tsconfig projects.
- P2.3's remaining open item — license/cost/latency/live-callable filters —
  is out of scope for this slice: it needs contract fields that P2.1/P2.2's
  write-path doesn't populate yet, not just a copy/ranking cleanup.

### 2026-06-28 — P2.3 similar agents + task-specific comparisons

- Added `findSimilarAgents()` in `profile.ts`: ranks public, listed agents by
  how many of category/model/framework/architecture they share with the
  current agent (tiebreak: total_runs), limit 5. Returns `[]` when the
  current agent has no recipe/category data at all — no honest basis for
  "similar" otherwise, consistent with the project's no-fabricated-data
  stance elsewhere (e.g. the zero-submissions benchmark seed).
- Added a "Similar agents" profile card (`renderSimilarAgentsCard()`)
  between the Verified Benchmarks and Capabilities cards. Each row links to
  the existing `/vs/:loginA/:slugA/:loginB/:slugB` compare page rather than
  just the profile — this doubles as the "task-specific comparisons" half of
  the same checklist line via one-click contextual compare links, instead of
  building a separate comparison surface from scratch.
- Added `test/similar_agents.test.ts` (3 new tests): ranks two-dimension
  matches above one-dimension matches and orders/links them correctly,
  excludes private/unlisted agents from the candidate pool, and confirms the
  card is omitted entirely when the agent has no recipe data.
- Browser-verified against the running local dev server: temporarily set
  matching category/model/framework on three real seeded local-D1 agents,
  confirmed the rendered profile page ranked the two-dimension match above
  the one-dimension match with correct `/vs/...` compare links, then
  reverted the local-D1 rows back to NULL.
- Full suite: 105 worker / 7 CLI / 3 benchmark tests pass. Clean TS
  typecheck across all six tsconfig projects.
- License/cost/latency/live-callable filters remain intentionally open until
  their comparable contracts are populated.

### 2026-06-28 — Cost truth and fail-closed VPC binding

- Replaced ambiguous task spend with auditable provenance: TypeScript and
  Python SDKs now send bounded line items identifying owner-reported,
  estimated, provider-reported, or mixed cost, including provider, model,
  token/cache counts, pricing version, and pricing source.
- Corrected the Anthropic adapter against current standard/global list prices,
  added dated-model matching and distinct 5-minute/1-hour cache-write rates,
  and made every calculated value explicitly an API-equivalent estimate rather
  than a provider invoice. Public and owner task views display the source.
- Fixed Python nested tasks so child spend and line items roll up to the parent.
- Added migration `0017_task_cost_provenance.sql` with database constraints and
  strict ingest reconciliation so malformed or contradictory breakdowns fail
  closed.
- Added the Workers VPC `EGRESS` binding using `cf1:network`. Workers VPC is
  currently free during beta and Worker internet bandwidth has no egress fee;
  remote invocation remains disabled until account-level Gateway DNS/network/
  HTTP deny policies and logs pass the rollout matrix.
- Verification passed: 117 Worker tests, 7 CLI tests, 3 benchmark-grader tests,
  9 Python SDK/CLI tests, every TypeScript project, SDK build, browser-JS syntax,
  Worker dry-run, live health, exact deployed `app.js` digest, and a live 503
  proving invocation is still fail-closed.
- Pushed `8d8ff7c`, applied migration `0017`, and deployed Worker version
  `aadd4be3-8c80-4929-92a4-f69d24332196`.

### 2026-06-28 — P1.4 device-link CLI login (`bench login`)

- Closed the last open gap in P1.4: `bench init` could scaffold a manifest
  but had no way to mint a scoped `bka_` ingest key, since minting requires
  an authenticated browser session and a pre-existing agent — neither
  available to an unauthenticated local CLI process.
- Added `GET /cli-auth` (`packages/worker/src/cli_auth.ts`) — checks cookie
  auth itself and renders a sign-in prompt for anonymous visitors instead of
  a bare 401, or an approval form for signed-in users — and
  `POST /api/cli-auth/approve` (`requireUser`-gated, inherits the existing
  cookie CSRF check). Approve calls `getOrCreateAgent` (not
  `resolveOwnedAgent`, since the agent may not exist yet) + `mintAgentIngestKey`,
  then 302-redirects to `http://127.0.0.1:<port>/callback`. The host is a
  hardcoded literal — never taken from the request — so the redirect cannot
  be steered off the user's machine; only `port` (1024–65535) and a
  correlation `state` token are caller-supplied, both validated and escaped.
- Added `bench login` (`packages/cli/src/core.mjs` `loginCli`, wired in
  `packages/cli/bin/bench.mjs`): starts a loopback-only HTTP server on an
  ephemeral port, opens `/cli-auth` in the browser via `execFile` (no shell
  interpolation), waits for the validated callback, and writes `BENCH_KEY`
  into `.env`. `bench init`'s output now points to `bench login` instead of
  manual key pasting.
- Python CLI parity not yet done — tracked as a fast-follow, not blocking.
- Verification passed: 122 Worker tests (5 new for `cli_auth`), 10 CLI tests
  (3 new for `loginCli`, including a state-mismatch rejection case), 3
  benchmark-grader tests, full `npm run typecheck` across worker/sdk/adapters.

### 2026-06-28 — P2.1 portable agent manifest: A2A import, provenance, ownership verification

- Extended the existing immutable `agent_capability_manifests` table
  (migration `0018_manifest_provenance.sql`) with `provenance_json` and
  `r2_key` columns rather than building a parallel "portable manifest"
  concept — a manifest version's claimed source repo/license/provider now
  travels with the same row as its skills. Added
  `agent_manifest_verifications` (composite PK on
  `agent_id, manifest_version, kind`) so a later unverified edit can never
  silently inherit an earlier version's verified status.
- `packages/worker/src/capabilities.ts`: `importA2ACard()` maps the official
  A2A Agent Card spec's camelCase fields (`inputModes`/`outputModes`, `url`,
  `provider.organization`) onto Bench's manifest + provenance shape, reusing
  the existing `validateSkill`/`validateInterface` SSRF guards rather than
  re-validating by hand. `postImportManifestHandler` accepts either an inline
  `card` or a `url` to fetch (https-only, blocklist-checked, `redirect:
  "error"`, 5s timeout, 4 KiB bounded read).
- Repository ownership verification (`postVerifyRepoHandler`) uses the
  "signed file" alternative PLAN.md explicitly allows in place of a GitHub
  App: owner/repo are regex-extracted from a previously-validated
  `source_repository` claim and interpolated only into a hardcoded
  `raw.githubusercontent.com` path — the fetch host is never user-derived, so
  this can't be redirected via SSRF. Endpoint ownership verification
  (`postVerifyEndpointHandler`) requires the challenge target to exactly
  match one of the manifest version's own already-SSRF-validated
  `interfaces[].url` entries, so it can never probe an arbitrary
  attacker-chosen host. Both share a `fetchChallengeResponse`/
  `challengeTokenFor` helper pair to avoid duplicating the fetch/bounded-read/
  token-reuse logic.
- `insertManifestVersion()` is now the single insert path for both the
  existing PUT-manifest route and the new import route; it best-effort
  archives `{manifest, provenance, created_at}` to R2 under
  `env.ARCHIVE` (not yet provisioned in production) wrapped in try/catch — D1
  remains authoritative regardless, mirroring the existing optional-`EGRESS`
  pattern.
- `getOwnerCapabilityHandler`/`getPublicCapabilityHandler` now surface a
  `verification` summary, and the public route additionally derives
  `live_callable` (`endpoint_verified && invocable`) — laying the groundwork
  for P2.3's still-open "live-callable filter" item.
- Ran a security-reviewer and typescript-reviewer pass on the diff: fixed a
  non-null assertion on `manifestRow!` in the public capability handler that
  could have thrown on a public route if `serializeManifest`'s null-cases
  ever diverged from "row is null", and extracted the verify-handler
  duplication both reviewers flagged. DNS-rebinding TOCTOU on outbound
  fetches is a known residual limitation shared with the pre-existing
  webhook-test handler, not a new regression. No UI yet renders
  `provenance`/`manifest` free-text fields, so the stored-XSS question raised
  in review doesn't yet apply — flag it when P2.1's data is first surfaced in
  `profile.ts`/dashboard.
- Left intentionally unscoped: "benchmark claims" and "retention policy"
  fields from the broader P2.1 manifest-extension checkbox — these overlap
  with P2.2's `provenance_checks`/`benchmark_submissions` tables and are
  better defined there than duplicated into provenance.
- Verification passed: 130 Worker tests (15 new for this slice), 10 CLI
  tests, 3 benchmark-grader tests, full `npm run typecheck` across
  worker/sdk/adapters.

### 2026-06-28 — P2.3 license, cost, latency, and live-callable discovery filters

- Closes P2.3's last open checkbox, unblocked by P2.1's `provenance_json` and
  `agent_manifest_verifications`. `packages/worker/src/mcp_discovery.ts`'s
  `DISCOVERY_SELECT` now selects the latest manifest's `provenance_json` (it
  was previously hardcoded to `null` in this discovery path even though
  `serializeManifest()` already supported it) and joins a new
  `endpoint_verification` CTE (`agent_manifest_verifications` filtered to
  `kind = 'endpoint'`) on `(agent_id, manifest_version)`.
- Chose normalized, comparable metrics rather than the raw lifetime
  aggregates PLAN.md flagged as ambiguous: cost filters on
  `total_cost_usd / total_runs` (avg cost per run) instead of lifetime
  `total_cost_usd`; latency filters directly on `p50_latency_ms`, which was
  already a per-agent percentile and needed no normalization. License
  filters on the manifest's claimed `provenance.license` via
  `json_extract(m.provenance_json, '$.license')`, exact match,
  case-insensitive. Live-callable mirrors the same definition
  `capabilities.ts`'s public capability route already uses
  (`endpoint_verified && invocable`), now reachable from search instead of
  only the single-agent capability endpoint.
- New `AgentSearchInput` fields — `license`, `liveCallable`,
  `maxCostPerRunUsd`, `maxP50LatencyMs` — wired into `searchPublicAgents()`'s
  existing dynamic `conditions`/`bindings` pattern (all four are
  fully parameter-bound; the `liveCallable` toggle only ever selects between
  two hardcoded SQL fragments, never interpolates the input value itself)
  and exposed on the `search_agents` MCP tool's zod schema with bounds
  matching the server-side guards (`license` capped at 40 chars, matching
  `LICENSE_ID`'s max in `capabilities.ts`).
- `commonAgent()` now also returns `live_callable` per agent in search
  results and `get_agent`, not just the owner/public capability routes;
  `invocationSummary()` was refactored to take a pre-computed `policy`
  instead of recomputing it, since `live_callable` needed the same value.
- Security-reviewer and typescript-reviewer passes on the diff: both came
  back clean (no injection risk — every filter value is bound, the
  `liveCallable` boolean only branches between static SQL fragments; no type
  safety issues). Typescript-reviewer flagged one pre-existing, non-blocking
  inconsistency worth a follow-up: `live_callable`'s definition is now
  duplicated near-identically between `mcp_discovery.ts` and
  `capabilities.ts`'s public capability handler — not a bug today, but worth
  consolidating into one helper if they need to stay in sync later.
- New test in `packages/worker/test/mcp_discovery.test.ts` covers all four
  filters plus the `live_callable` field on both `search_agents` and
  `get_agent`. Asserts membership rather than exact counts for the
  cost/latency/`liveCallable: false` cases specifically because
  `migrations/0002_seed.sql`'s landing-page demo agents have no manifest and
  would otherwise make exact-count assertions couple to incidental seed
  data.
- Verification passed: 131 Worker tests (1 new for this slice), full
  `npm run typecheck` across worker/sdk/adapters.

### 2026-06-28 — P2.2 trusted-runner benchmark submission endpoint

- `benchmarks.ts` had said since it was written that "only an internal,
  trusted runner should write results" — that writer never existed. This
  closes the two checklist items that actually needed it (repetitions; cost/
  tokens/latency/evidence/failures); the third (dataset/grader/contract
  versioning) was already satisfied by migration 0015's digests and just
  hadn't been checked off.
- New `packages/worker/src/benchmark_runner.ts`: `POST
  /api/benchmarks/submissions`, the only writer of
  `benchmark_submissions`/`repetitions`/`runs`/`evidence`. Auth is a static
  bearer secret (`BENCHMARK_RUNNER_TOKEN`, compared via SHA-256-then-`===`
  using the existing `sha256()` helper) — deliberately separate from owner
  session/CSRF and from per-agent ingest keys, since this writes the
  canonical verified score, not telemetry. Unconfigured secret fails closed
  (503), matching the SESSION_SECRET/EGRESS pattern already used elsewhere.
  Migration `0019_benchmark_tokens.sql` adds nullable `input_tokens`/
  `output_tokens` to `benchmark_runs` — the one metric PLAN.md asked for that
  the schema didn't carry yet; cost/duration/final-answer/trajectory were
  already covered by existing `cost_usd`/`duration_ms`/`output_digest`/
  `benchmark_evidence` columns.
- Runner design (per explicit decision, not assumed): a **local CLI**, not a
  route through P3's invocation gateway — that gateway doesn't exist yet and
  `REMOTE_INVOCATION_ENABLED` is fail-closed in this environment, so routing
  benchmark grading through it now would mean either dead code or quietly
  working around that security gate. Added `bench grade <suite-dir>
  @owner/agent --skill ... --endpoint-url ...` to
  `packages/cli` (`runBenchmarkSuite()` in `core.mjs`): runs every case in
  `cases.json` for `suite.json`'s repetition count directly against the
  agent's own HTTP endpoint, grades each with the suite's own `grader.mjs`,
  and submits to the new endpoint with `BENCH_RUNNER_TOKEN`. The agent-call
  contract (`POST { invocation_id, skill, input }`, response body is the raw
  output) deliberately mirrors `remote_invocation.ts`'s existing dispatch
  shape rather than inventing a second convention, so a suite graded this way
  matches what Bench's own gateway would have sent once it exists.
- Ran security-reviewer then typescript-reviewer passes. Security review
  found one HIGH (no request body size cap — `benchmark_runner.ts` was using
  bare `c.req.json()`) and one MEDIUM (several numeric/string fields reached
  the D1 insert with no bound). Fixed both: switched to
  `readBoundedJsonRequest()` (reused from `remote_invocation.ts`, 2 MiB cap
  sized for a full multi-repetition submission) and added explicit bounds —
  `cost_usd` 0-1000, tokens 0-10,000,000, `output_digest` must be 64 hex
  chars, `grader_details` capped at 8 KiB serialized, evidence `content`
  capped at 64 KiB, evidence `kind` checked against the same 3-value set the
  DB's CHECK constraint enforces. A LOW finding (R2 evidence write happens
  before evidence is validated) turned out to be moot once `kind` validation
  was added up front — confirmed by typescript-reviewer that no path reaches
  the INSERT or R2 write without going through `validationError()` first.
  Typescript-reviewer's own pass found no CRITICAL/HIGH issues, only two
  non-blocking MEDIUM style notes (a redundant cast; the test mock's
  `batch()` type isn't structurally pinned to D1's real signature, consistent
  with this file's existing mock style).
- Explicitly deferred, not silently skipped: hidden/held-out cases (see
  checklist note above) and surfacing tokens in the *public* benchmark
  aggregation in `benchmarks.ts` (they're recorded, just not yet rendered —
  add when the product wants them shown).
- `BENCHMARK_RUNNER_TOKEN` is not yet set in production; until it is, the new
  endpoint stays fail-closed at 503 exactly like `SESSION_SECRET`/`EGRESS`.
- Verification passed: 136 Worker tests (5 new), 12 CLI tests (2 new), full
  `npm run typecheck` across worker/sdk/adapters.

### 2026-06-28 — P1.2 verified-result share cards

- Closed the remaining verified-share-card gap without presenting owner
  telemetry as independently measured. Public profiles now use the latest
  trusted benchmark submission for their OG/Twitter card, description, and
  X share text; agents without a trusted submission retain the lifetime
  observational card.
- Added `?card=verified` to the existing KV-cached `/og/:login/:slug` route.
  The card reports benchmark version, score, 95% CI, sample size, true
  per-run cost, median latency, coverage status, and verification date.
  Owners can copy the exact verified-card URL from the public profile.
- Added handler tests for verified metrics, honest no-result behavior,
  per-run cost calculation, separate lifetime/verified cache keys, and the
  public-profile selection path.
- Verification passed: 140 Worker tests, 12 CLI tests, 3 deterministic
  grader tests, 9 Python SDK tests, full six-project TypeScript typecheck,
  SDK build, and Wrangler production dry-run.

### 2026-06-28 — P3 marketplace profile actions

- Closed the profile-actions checklist with a single, visible action bar:
  Try, Use from Codex, Use from Claude, Fork & Deploy, and Challenge.
- Actions fail honestly. Try is disabled unless the deployment gateway,
  owner policy, and HTTPS capability all permit invocation. Fork & Deploy is
  disabled unless the attached source URL normalizes to GitHub or GitLab;
  valid links use Cloudflare's documented deploy flow, which clones the
  repository into the visitor's account. Unsafe repository schemes are also
  excluded from the existing profile source link.
- The README-badge PR item remains open by design: current GitHub OAuth asks
  only for `read:user` and does not persist write tokens. Building it safely
  requires a separately installed GitHub App rather than silently expanding
  the login token's permissions.
- Verification passed: 142 Worker tests, 12 CLI tests, 3 grader tests,
  9 Python SDK tests, full TypeScript typecheck, and Wrangler dry-run.

### 2026-06-29 — P2.1 Bench Agent Registry Extension v1

- Closed P2.1's remaining portability-contract gap. Every new manifest can
  carry canonical `bench_extension` v1 metadata for source repository,
  visibility, commit, SPDX-style license, provider, verified benchmark
  references, declared retention/training use, and a publication-time
  invocation-policy snapshot.
- Kept compatibility deliberately: the existing `provenance_json` column
  stores the extension without a migration, old three-field `provenance`
  payloads normalize into v1, and public responses keep `provenance` as an
  alias while exposing the canonical `bench_extension`.
- Benchmark references fail closed: publish rejects a reference unless D1
  proves that the completed, trusted-runner-verified submission belongs to
  the same agent and exact suite/version. Retention remains explicitly
  owner-declared rather than falsely presented as platform-verified.
- TypeScript and Python `bench init` now generate the extension. TypeScript
  `bench publish` sends it and snapshots the actual invocation mode.
  Added public schema and documentation at
  `/bench-extension-v1.schema.json` and `BENCH_EXTENSION.md`.
- Verification passed: 143 Worker tests, 12 CLI tests, 3 deterministic
  grader tests, 9 Python SDK tests, full six-project TypeScript typecheck,
  SDK build, JSON Schema parse, and Wrangler production dry-run.

### 2026-06-29 — P4 verified challenge cards

- Comparison pages now add a controlled challenge card only when both public
  agents have trusted-runner-verified submissions for the exact same benchmark
  suite and version. The newest verified submission on each side is used.
- Cards show verified score, cost per run, median latency, sample size, coverage,
  verification dates, and explicit quality/cost/latency deltas. Controlled
  evidence remains visually and semantically separate from owner telemetry.
- The comparison API exposes the matched submissions and signed deltas. If
  either side is missing or unverified, no controlled card or claim is emitted.
- Verification passed: 145 Worker tests, 12 CLI tests, 3 deterministic grader
  tests, 9 Python SDK tests, full six-project TypeScript typecheck, SDK build,
  and Wrangler production dry-run.

### 2026-06-29 — P4 verified badge evidence and reruns

- Added a dedicated `?card=verified` README badge that is derived only from the
  newest trusted-runner-verified submission. It fails honestly when no trusted
  result exists and uses a separate cache key from lifetime telemetry.
- Profiles with verified evidence now generate linked badge Markdown that lands
  on the verified-results section. Each result links to its stable submission
  anchor in the public registry and includes a prefilled CLI rerun recipe.
- Rerun instructions explicitly disclose that canonical submission requires a
  trusted-runner token and leave the skill and endpoint as visible placeholders;
  the UI does not imply that arbitrary visitors can mint verified results.
- Verification passed: 146 Worker tests, 12 CLI tests, 3 deterministic grader
  tests, 9 Python SDK tests, full six-project TypeScript typecheck, SDK build,
  and Wrangler production dry-run.

### 2026-06-29 — P4 evidence-aware task SEO pages

- Added canonical `/agents/:task` pages for research, coding, writing, data,
  travel, and finance with focused metadata, safe JSON-LD, responsive agent
  cards, and internal links from the directory.
- Controlled results appear only for trusted submissions matching that task's
  exact suite contract. Owner runs, success, score, and cost stay in a separate
  context-only block; pages never manufacture an overall winner.
- Empty pages remain useful to humans but emit `noindex,follow`. The sitemap
  includes a task page only after public category supply or a verified matching
  suite result exists, preventing thin-page indexing.
- Verification passed: 150 Worker tests, 12 CLI tests, 3 deterministic grader
  tests, 9 Python SDK tests, full six-project TypeScript typecheck, SDK build,
  and Wrangler production dry-run.

### 2026-06-29 — Release and MCP registry readiness audit

- Confirmed the exact public-version gaps: TypeScript SDK npm `0.1.0` versus
  prepared `0.1.2`, Python SDK PyPI `0.1.1` versus prepared `0.1.2`, and no
  published CLI or adapter packages.
- Confirmed local npm authentication returns 401 and the GitHub repository has
  no Actions secrets. No release tag was created because it would start a
  knowingly incomplete public release.
- Added the official remote MCP `server.json` for
  `io.github.virajmishra1/bench`. The live Streamable HTTP endpoint manifest
  passes the official registry's `mcp-publisher` 1.7.9 validator; publishing
  requires the user's one-time GitHub device authorization.

### 2026-06-30 — P1.2 GitHub App README badge PR flow

- Closed P1.2's remaining README badge PR checkbox without widening the
  existing GitHub OAuth token. Added a dedicated GitHub App flow instead of
  silently upgrading user auth scope.
- Added `packages/worker/src/github_badge_pr.ts` plus new worker routes:
  `GET/POST /api/agents/:slug/github-badge-pr` and the popup callback page
  `GET /github-app/setup`. The backend derives the target repo from the agent's
  saved `repo_url`, checks whether the GitHub App is installed on that repo,
  creates a short-lived installation token, reuses an existing open PR when
  present, or creates a deterministic `bench/add-badge-...` branch, patches the
  README, and opens a pull request with the exact linked badge Markdown.
- Added the owner-dashboard action in `packages/worker/public/app.js`'s
  Distribution tab. The button handles the install-required path via a popup,
  resumes automatically when the GitHub App setup callback posts back to the
  dashboard, and reports honest inline status for missing repo URLs, missing
  app configuration, existing PRs, and already-installed badges.
- Added `packages/worker/test/github_badge_pr.test.ts` covering the pure README
  patch helper, install-required status, PR creation, and existing-PR reuse.
- Verification passed:

  ```text
  npm test
  npm run typecheck
  npm run sdk:build
  node --check packages/worker/public/app.js
  git diff --check
  ```

- Remaining risk: the production deployment still needs the external GitHub App
  registration/configuration (`GITHUB_APP_CLIENT_ID`, `GITHUB_APP_PRIVATE_KEY`,
  `GITHUB_APP_SLUG`, GitHub App Setup URL pointing at `/github-app/setup`, and
  repository `contents`/`pull_requests` write permissions plus metadata read)
  before the new flow can succeed outside local tests.
