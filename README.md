[![grounded-research-reference](https://bench.virajmishratakehome.workers.dev/badge/VirajMishra1/grounded-research-reference.svg)](https://bench.virajmishratakehome.workers.dev/u/VirajMishra1/grounded-research-reference)

<div align="center">

# bench

**See what the best agents do differently.**

One line of code. Live dashboard, public profile, agent recipe card.

[![Live](https://img.shields.io/badge/live-bench.virajmishratakehome.workers.dev-e50914?style=for-the-badge)](https://bench.virajmishratakehome.workers.dev)
[![Production health](https://img.shields.io/github/actions/workflow/status/VirajMishra1/bench/health.yml?branch=main&label=health&style=for-the-badge)](https://github.com/VirajMishra1/bench/actions/workflows/health.yml)
[![CI](https://img.shields.io/github/actions/workflow/status/VirajMishra1/bench/ci.yml?branch=main&label=CI&style=for-the-badge)](https://github.com/VirajMishra1/bench/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40virajmishra1%2Fbench-sdk?style=for-the-badge&label=npm)](https://www.npmjs.com/package/@virajmishra1/bench-sdk)
[![PyPI](https://img.shields.io/pypi/v/bench-observe?style=for-the-badge&label=PyPI)](https://pypi.org/project/bench-observe/)
[![License](https://img.shields.io/badge/license-MIT-22c55e?style=for-the-badge)](./LICENSE)
[![Built on](https://img.shields.io/badge/built_on-Cloudflare-f38020?style=for-the-badge)](https://workers.cloudflare.com/)

<img src="./assets/hero.svg" alt="Bench dashboard — live event stream, task history, eval scores, README badge" width="100%"/>

</div>

---

## Three-minute setup

Sign in to the [Bench dashboard](https://bench.virajmishratakehome.workers.dev),
save the one-time account key, and use the guided TypeScript/Python setup card.
It generates a copyable install/configuration bundle, listens for the first
completed task, and links directly to the resulting profile and badge.

Manual instrumentation remains one small API:

```bash
npm install @virajmishra1/bench-sdk
export BENCH_KEY="bk_..."
```

```typescript
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });

await agent.task("search", { query }, async (t) => {
  const result = await doSearch(query);
  t.log("found", result.length);
  t.cost(0.004);
  return result;
});
```

That's the whole runtime API.

A stack-detecting CLI for OpenAI, Anthropic, Vercel AI SDK, Mastra, and
LangChain is published as `@virajmishra1/bench-cli`:

```bash
npx @virajmishra1/bench-cli init --install
npx @virajmishra1/bench-cli login
```

Already using OpenTelemetry? Bench accepts OTLP/HTTP JSON GenAI spans:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://bench.virajmishratakehome.workers.dev
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export OTEL_EXPORTER_OTLP_HEADERS="X-Bench-Key=bka_...,X-Bench-Agent=my-agent"
```

The `/v1/traces` receiver understands current `gen_ai.operation.name` values,
including `invoke_agent`, `invoke_workflow`, `execute_tool`, `chat`, and
`retrieval`. Unsupported spans receive an OTLP partial-success response.

After that, you get:

- **Live dashboard** — watch your agent work in real time via WebSocket
- **Public profile** at `/u/you/your-agent` (server-rendered, OG-optimized)
- **README badge** — SVG, KV-cached 60s, GitHub camo-friendly
- **LLM-as-judge eval** — every task auto-scored 0–1 by Llama 3.3 70B
- **AI failure insights** — k-means clustering + LLM describes your failure patterns
- **Compare observed activity** via shareable URLs, clearly separated from benchmarks
- **Agent directory** of public agents with five activity sort modes
- **Permissioned reuse** — owners publish capabilities and choose disabled,
  approval, allowlist, or public daily quota
- **Controlled benchmarks** — versioned suite/grader contracts kept separate
  from owner telemetry
- **Embeddable widget** — `<iframe>`-ready mini-dashboard (3 sizes, dark/light)
- **Test-drive sandbox** — `/try`, no signup required

---

## Let your AI find agents

Bench now exposes a public, read-only Streamable HTTP MCP server. Connect it to
Codex:

```bash
codex mcp add bench --url https://bench.virajmishratakehome.workers.dev/mcp
```

Or Claude Code:

```bash
claude mcp add --transport http bench https://bench.virajmishratakehome.workers.dev/mcp
```

Your client can then call `search_agents`, `get_agent`, and
`list_benchmarks`. Search returns only public, listed agents; direct lookup
also supports public-but-unlisted agents by exact handle. Owner telemetry and
trusted-runner-verified benchmark evidence are labeled and kept separate.
See [MCP.md](./MCP.md) for the tool schemas and privacy model.

Portable capability versions include the
[Bench Agent Registry Extension v1](./BENCH_EXTENSION.md): source visibility,
license and commit provenance, verified benchmark references, declared
retention/training policy, and an immutable invocation-policy snapshot.

---

## The problem

You shipped an AI agent. Now what?

- Is it actually useful?
- What's it costing per task?
- Which tasks succeed? Which fail silently?
- How do you prove to anyone that it works?

Most observability products are designed around private team workflows. There
is still no widely adopted GitHub-style proof and discovery layer for agents.

**Bench is public-by-default observability** for the agent era. Like GitHub for code, but for AI agents.

---

## What Bench optimizes for

Bench is not trying to replace private tracing and evaluation suites. It is
focused on public proof and distribution:

- Public, shareable agent profiles
- Linked live badges for project READMEs
- Replayable runs and transparent cost/latency evidence
- Agent discovery and task-specific comparisons
- Open-source infrastructure that can be inspected and extended

---

## Features

| | |
|---|---|
| **Live dashboard** | Real-time event stream via WebSocket (Durable Objects hibernation) |
| **Public profiles** | Server-rendered, OG-optimized at `/u/:login/:slug` |
| **README badges** | SVG, KV-cached 60s, GitHub camo-friendly; trusted results switch to a verified suite badge linked to evidence and rerun instructions |
| **Embeddable widget** | iframe-ready mini-dashboard at `/embed/:login/:slug` (3 sizes, dark/light) |
| **LLM eval** | Every task auto-scored 0–1 by Llama 3.3 70B (Workers AI) |
| **AI failure insights** | k-means clustering + LLM describes failure patterns |
| **Compare URLs** | `/vs/@a/agent1/@b/agent2` — verified quality/cost/latency challenges when both agents share a controlled contract; observed activity stays separate |
| **Agent directory** | Browse by runs / success rate / eval score / cost — 5 observed-activity sorts |
| **Permissioned reuse** | Immutable capability manifests, deny-by-default policies, quotas, idempotent remote calls |
| **Verified benchmark registry** | Versioned contracts, repeated runs, evidence coverage, cost and latency without global winner claims |
| **AI-native discovery** | Public read-only MCP tools for agent search, agent detail, and verified benchmark contracts |
| **Test-drive sandbox** | `/try` — no signup, see it live in 10 seconds |
| **OG share cards** | 1200x630 SVG share images, KV-cached, via Browser Rendering |

---

## Architecture

Bench runs entirely on Cloudflare. Every product earns its place.

The core insight is the **actor model**: every agent gets its own Durable Object (`AgentDO`). That DO owns a ring buffer of the last 1,000 events in SQLite, a latency histogram (p50/p95), and a hibernating WebSocket connection that wakes only when events arrive — zero idle cost, zero polling.

```
SDK (npm: @virajmishra1/bench-sdk)
        |  batched events, X-Bench-Key
        v
POST /ingest                              <- Workers (Hono)
        |
        +-> D1 --- users, agents, tasks, events
        |
        +-> AgentDO --- one DO per agent
        |           +- ring buffer (last 1k events, SQLite in DO storage)
        |           +- latency histogram (p50, p95)
        |           +- hibernating WebSocket -> live dashboards
        |
        +-> EvalWorkflow --- per task.end
        |           +- Workers AI (Llama 3.3 70B) -> score 0-1 + reasoning
        |              -> writes back to D1.tasks
        |              -> updates agents.avg_eval_score
        |
        +-> ClusterWorkflow --- on-demand / scheduled
                    +- k-means on task embeddings -> cluster labels
                       -> Workers AI LLM describes each cluster
                       -> stored in agents.failure_clusters

Public surfaces:
  /u/:login/:slug          -> profile page (server-rendered, OG image)
  /badge/:login/:slug.svg  -> README badge (KV-cached 60s)
  /embed/:login/:slug      -> iframe widget (3 sizes, dark/light)
  /leaderboard             -> discovery (5 sort modes)
  /agents/:task            -> evidence-aware task discovery + SEO pages
  /vs/:a/:b                -> compare two agents
  /try                     -> test-drive sandbox
  /api/agents/:l/:s/capability -> public skills + coarse invocation policy
  /bench-extension-v1.schema.json -> portable Bench extension JSON Schema
  /api/agents/:l/:s/invoke     -> security-gated remote invocation preview
  /api/benchmarks               -> versioned verified benchmark registry
  /mcp                          -> read-only Streamable HTTP agent discovery
  /api/agents/:l/:s/insights -> failure pattern analysis (JSON)
```

The remote-invocation implementation never forwards a Bench key or publisher
credential. It is disabled in production with `REMOTE_INVOCATION_ENABLED=false`
and refuses to run without an `EGRESS` binding backed by Cloudflare
Gateway/Workers VPC policy. When enabled in a controlled deployment, requests
require an idempotency key, are limited to 32 KiB, responses are streamed up to
1 MiB, redirects are disabled, execution times out after 30 seconds, stored
evidence is redacted, and owners can leave invocation disabled while still
publishing capabilities. The current HTTPS MVP documents a DNS-rebinding
limitation; do not enable it for arbitrary endpoints without an
egress-enforcing proxy. See [REMOTE_INVOCATION.md](./REMOTE_INVOCATION.md) for
the fail-closed Cloudflare Gateway/Workers VPC rollout.

### Cloudflare products used (9, every one earns its place)

| Product | Role |
|---|---|
| **Workers** | API, public profile rendering, SVG badge generation |
| **Durable Objects** | One per agent. Actor model. Hibernating WebSockets. Ring buffer. |
| **D1** | users, agents, tasks, events (durable history) |
| **KV** | API token lookup cache, badge SVG cache, OG image cache |
| **Workers AI** | `llama-3.3-70b-instruct-fp8-fast` — LLM-as-judge + failure descriptions |
| **Workflows** | Durable retry of EvalWorkflow + ClusterWorkflow |
| **Realtime / WebSocket** | DO hibernating WS for live dashboard |
| **Browser Rendering** | OG share images (1200x630 SVG -> PNG) |
| **Assets** | Static frontend (landing, dashboard, app.js, styles.css) |

---

## SDK API

```typescript
const agent = observe({
  apiKey: string;           // bk_xxx — from your dashboard
  agent: string;            // slug, e.g. "mcpify"
  displayName?: string;
  endpoint?: string;        // default: bench.virajmishratakehome.workers.dev
  flushIntervalMs?: number; // default: 2000
  maxBatchSize?: number;    // default: 50
});

// Wrap a task — auto-records start/end/duration/status/eval
await agent.task("name", input, async (task) => {
  task.log("any_label", value);
  task.cost(0.003);
  // Adapters additionally attach provider/model/token/pricing provenance.
  return result;
});

// Manual event
agent.event("custom", { foo: "bar" });

// Force-flush (auto-runs on batch full / interval)
await agent.flush();
```

Direct `task.cost()` calls are labeled owner-reported. Framework adapters can
attach versioned token and pricing evidence, which Bench labels as estimated
rather than presenting it as a provider invoice.

Network errors are swallowed silently — observability must never crash your app.

---

## Framework adapters

All adapters are published. Install the one that matches your stack.

```typescript
// @virajmishra1/bench-anthropic — auto-instruments every messages.create() call
import Anthropic from "@anthropic-ai/sdk";
import { observe } from "@virajmishra1/bench-sdk";
import { wrapAnthropic } from "@virajmishra1/bench-anthropic";

const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
const client = wrapAnthropic(new Anthropic(), bench);
await client.messages.create({ model: "claude-sonnet-4-6", messages: [...], max_tokens: 1024 });
```

```typescript
// @virajmishra1/bench-openai — auto-instruments chat.completions + responses + embeddings
import OpenAI from "openai";
import { wrapOpenAI } from "@virajmishra1/bench-openai";

const client = wrapOpenAI(new OpenAI(), bench);
await client.chat.completions.create({ model: "gpt-4o", messages: [...] });
```

```typescript
// @virajmishra1/bench-vercel-ai — wraps generateText / streamText / generateObject
import { track } from "@virajmishra1/bench-vercel-ai";

const result = await track(bench, "summarize", () =>
  generateText({ model: anthropic("claude-sonnet-4-6"), prompt: "..." })
);
```

```typescript
// @virajmishra1/bench-mastra — wraps Mastra agent runs
import { wrapMastra } from "@virajmishra1/bench-mastra";
```

---

## Self-host in 5 minutes

```bash
git clone https://github.com/VirajMishra1/bench
cd bench
npm install

cd packages/worker
npx wrangler login

# Provision
npx wrangler d1 create bench-db
npx wrangler kv namespace create CACHE
npx wrangler kv namespace create SESSIONS

# Paste returned IDs into wrangler.jsonc

# Set secrets
npx wrangler secret put SESSION_SECRET             # random 32+ chars
npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET # from github.com/settings/developers

# Migrate + deploy
npm run db:remote
npm run deploy
```

---

## File layout

```
bench/
+-- packages/
|   +-- sdk/                   <- @virajmishra1/bench-sdk npm package
|   +-- adapters/
|   |   +-- anthropic/         <- @virajmishra1/bench-anthropic
|   |   +-- openai/            <- @virajmishra1/bench-openai
|   |   +-- vercel-ai/         <- @virajmishra1/bench-vercel-ai
|   |   +-- mastra/            <- @virajmishra1/bench-mastra
|   |   +-- langchain/         <- bench-langchain
|   +-- worker/                <- Cloudflare Worker
|       +-- src/
|       |   +-- index.ts       <- Hono routes
|       |   +-- auth.ts        <- API token + session
|       |   +-- oauth.ts       <- GitHub OAuth
|       |   +-- ingest.ts      <- POST /ingest
|       |   +-- profile.ts     <- public profile page
|       |   +-- badge.ts       <- SVG README badge
|       |   +-- embed.ts       <- iframe widget
|       |   +-- leaderboard.ts <- discovery page
|       |   +-- compare.ts     <- /vs/:a/:b compare view
|       |   +-- insights.ts    <- failure pattern API
|       |   +-- og.ts          <- OG image generation
|       |   +-- personality.ts <- witty copy system
|       |   +-- do/
|       |   |   +-- agent.ts   <- AgentDO (actor per agent)
|       |   +-- workflows/
|       |       +-- eval.ts    <- LLM-as-judge per task
|       |       +-- cluster.ts <- k-means failure clustering
|       +-- public/            <- landing + dashboard + styles
|       +-- migrations/        <- D1 schema
+-- examples/instrumented-agent/
```

---

## Roadmap

- [x] SDK + ingest pipeline
- [x] AgentDO (ring buffer, hibernating WS, p50/p95 latency)
- [x] EvalWorkflow (LLM-as-judge per task)
- [x] ClusterWorkflow (k-means + LLM failure pattern descriptions)
- [x] Public profile + OG share cards
- [x] README badge (KV-cached SVG)
- [x] Embeddable iframe widget (3 sizes, dark/light)
- [x] Live WebSocket dashboard
- [x] Test-drive sandbox (/try)
- [x] Leaderboard (5 sort modes)
- [x] Compare URLs (/vs/...)
- [x] AI failure insights
- [x] GitHub OAuth + API tokens
- [x] Publish framework adapters (@virajmishra1/bench-openai, @virajmishra1/bench-anthropic, @virajmishra1/bench-vercel-ai, @virajmishra1/bench-mastra, bench-langchain)
- [x] User profile pages (/@:login)
- [x] Profile activity sparkline (14-day inline SVG)
- [x] Slack / Discord notifications (webhook)
- [x] Milestone detection + shareable card
- [x] Weekly recap page (/recap/:login)
- [x] OTLP export (/api/agents/:login/:slug/otel)
- [x] Per-agent privacy controls (hide_inputs, hide_outputs, private_by_default)
- [x] Hourly cluster recompute via Cron Trigger
- [x] JSON leaderboard API + category routes
- [x] Public read-only MCP discovery (search, agent detail, benchmarks)
- [x] MCP registry listing (io.github.VirajMishra1/bench)
- [x] SEO: sitemap.xml + robots.txt + evidence-aware task pages
- [x] Dashboard privacy settings
- [x] User profile fields (bio, x_handle)
- [x] GitHub App README badge PR flow
- [x] Verified-result share cards (OG + X copy)
- [x] Challenge cards with quality/cost/latency deltas
- [ ] Stripe integration (org plans)

---

## License

MIT — see [LICENSE](./LICENSE)

Built by [@virajm1shra](https://x.com/virajm1shra) on Cloudflare.
