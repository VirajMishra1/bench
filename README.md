<div align="center">

# 🎯 Bench

**The home for your AI agents.**

One line of code → live dashboard, public profile, README badge.

[![CI](https://github.com/VirajMishra1/bench/actions/workflows/ci.yml/badge.svg)](https://github.com/VirajMishra1/bench/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live-bench.virajmishratakehome.workers.dev-e50914?style=for-the-badge)](https://bench.virajmishratakehome.workers.dev)
[![License](https://img.shields.io/badge/license-MIT-22c55e?style=for-the-badge)](./LICENSE)
[![Built on](https://img.shields.io/badge/built_on-Cloudflare-f38020?style=for-the-badge)](https://workers.cloudflare.com/)

![claude-code-helper](https://bench.virajmishratakehome.workers.dev/badge/lemonade-labs/claude-code-helper.svg)
![doc-summarizer](https://bench.virajmishratakehome.workers.dev/badge/fjord-ai/doc-summarizer.svg)

<img src="./assets/hero.svg" alt="Bench dashboard — live event stream, task history, eval scores, README badge" width="100%"/>

</div>

---

```typescript
import { observe } from "@bench/sdk";

const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });

await agent.task("search", { query }, async (t) => {
  const result = await doSearch(query);
  t.log("found", result.length);
  t.cost(0.004);
  return result;
});
```

That's the whole API.

After that, you get:

- 📊 **Live dashboard** — watch your agent work in real time via WebSocket
- 🌍 **Public profile** at `bench.dev/u/you/your-agent` (server-rendered, OG-optimized)
- 🏷️ **README badge** — SVG, KV-cached 60s, GitHub camo-friendly
- 🧠 **LLM-as-judge eval** — every task auto-scored 0–1 by Llama 3.3 70B
- 🔬 **AI failure insights** — k-means clustering + LLM describes your failure patterns
- ⚔️ **Compare agents** via shareable URLs (`/vs/@a/agent1/@b/agent2`)
- 📈 **Leaderboard** of the most active public agents (5 sort modes)
- 📦 **Embeddable widget** — `<iframe>`-ready mini-dashboard (3 sizes, dark/light)
- 🎮 **Test-drive sandbox** — `/try`, no signup required

---

## The problem

You shipped an AI agent. Now what?

- Is it actually useful?
- What's it costing per task?
- Which tasks succeed? Which fail silently?
- How do you prove to anyone that it works?

Enterprise tools (LangSmith, Braintrust, Helicone) cost $200/mo and are private by default. There's no GitHub-style social/proof layer for agents.

**Bench is public-by-default observability** for the agent era. Like GitHub for code, but for AI agents.

---

## Why not LangSmith, Helicone, Braintrust?

| | LangSmith | Helicone | Braintrust | **Bench** |
|---|:---:|:---:|:---:|:---:|
| Free tier that actually works | ⚠️ | ⚠️ | ❌ | ✅ |
| Public profiles | ❌ | ❌ | ❌ | ✅ |
| Embeddable README badge | ❌ | ❌ | ❌ | ✅ |
| Realtime streaming | ⚠️ | ❌ | ❌ | ✅ |
| Compare agents publicly | ❌ | ❌ | ❌ | ✅ |
| AI failure clustering | ⚠️ | ❌ | ❌ | ✅ |
| Open source | ❌ | ❌ | ❌ | ✅ |
| One-line SDK | ⚠️ | ✅ | ⚠️ | ✅ |
| Built on the edge | ❌ | ❌ | ❌ | ✅ |

---

## Features

| | |
|---|---|
| **Live dashboard** | Real-time event stream via WebSocket (Durable Objects hibernation) |
| **Public profiles** | Server-rendered, OG-optimized at `/u/:login/:slug` |
| **README badges** | SVG, KV-cached 60s, GitHub camo-friendly |
| **Embeddable widget** | iframe-ready mini-dashboard at `/embed/:login/:slug` (3 sizes, dark/light) |
| **LLM eval** | Every task auto-scored 0–1 by Llama 3.3 70B (Workers AI) |
| **AI failure insights** | k-means clustering + LLM describes failure patterns at `/api/agents/:login/:slug/insights` |
| **Compare URLs** | `/vs/@a/agent1/@b/agent2` — tweet-bait shareable benchmarks |
| **Leaderboard** | Top agents by runs / success rate / eval score / cost — 5 sort modes |
| **Test-drive sandbox** | `/try` — no signup, see it live in 10 seconds |
| **OG share cards** | 1200×630 SVG share images, KV-cached, via Browser Rendering |

---

## Live examples

Real public agents already running on Bench:

- [`@lemonade-labs/claude-code-helper`](https://bench.virajmishratakehome.workers.dev/u/lemonade-labs/claude-code-helper) — autonomous coding agent · 1,247 runs · 87% success
- [`@fjord-ai/doc-summarizer`](https://bench.virajmishratakehome.workers.dev/u/fjord-ai/doc-summarizer) — PDF summarizer · 4,310 runs · 96% success
- [`@maple-systems/research-bot`](https://bench.virajmishratakehome.workers.dev/u/maple-systems/research-bot) — multi-source deep research
- [`@amber-deck/pr-reviewer`](https://bench.virajmishratakehome.workers.dev/u/amber-deck/pr-reviewer) — automated PR review

---

## Architecture

Bench runs entirely on Cloudflare. Every product earns its place.

The core insight is the **actor model**: every agent gets its own Durable Object (`AgentDO`). That DO owns a ring buffer of the last 1,000 events in SQLite, a latency histogram (p50/p95), and a hibernating WebSocket connection that wakes only when events arrive — zero idle cost, zero polling.

```
SDK (npm: @bench/sdk)
        │  batched events, X-Bench-Key
        ▼
POST /ingest                              ← Workers (Hono)
        │
        ├─► D1 ─── users, agents, tasks, events
        │
        ├─► AgentDO ─── one DO per agent
        │           ├─ ring buffer (last 1k events, SQLite in DO storage)
        │           ├─ latency histogram (p50, p95)
        │           └─ hibernating WebSocket → live dashboards
        │
        ├─► EvalWorkflow ─── per task.end
        │           └─ Workers AI (Llama 3.3 70B) → score 0–1 + reasoning
        │              → writes back to D1.tasks
        │              → updates agents.avg_eval_score
        │
        └─► ClusterWorkflow ─── on-demand / scheduled
                    └─ k-means on task embeddings → cluster labels
                       → Workers AI LLM describes each cluster
                       → stored in agents.failure_clusters

Public surfaces:
  /u/:login/:slug          → profile page (server-rendered, OG image)
  /badge/:login/:slug.svg  → README badge (KV-cached 60s)
  /embed/:login/:slug      → iframe widget (3 sizes, dark/light)
  /leaderboard             → discovery (5 sort modes)
  /vs/:a/:b                → compare two agents
  /try                     → test-drive sandbox
  /api/agents/:l/:s/insights → failure pattern analysis (JSON)
```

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
| **Browser Rendering** | OG share images (1200×630 SVG → PNG) |
| **Assets** | Static frontend (landing, dashboard, app.js, styles.css) |

---

## SDK API

```typescript
const agent = observe({
  apiKey: string;           // bk_xxx — from your dashboard
  agent: string;            // slug, e.g. "mcpify"
  displayName?: string;
  endpoint?: string;        // default: bench.dev
  flushIntervalMs?: number; // default: 2000
  maxBatchSize?: number;    // default: 50
});

// Wrap a task — auto-records start/end/duration/status/eval
await agent.task("name", input, async (task) => {
  task.log("any_label", value);
  task.cost(0.003);
  return result;
});

// Manual event
agent.event("custom", { foo: "bar" });

// Force-flush (auto-runs on batch full / interval)
await agent.flush();
```

Network errors are swallowed silently — observability must never crash your app.

---

## Python SDK

```bash
pip install bench-sdk
```

```python
from bench import observe

agent = observe(api_key="bk_xxx", agent="my-agent")

async def run(t):
    result = await do_search()
    t.log("found", len(result))
    t.cost(0.004)
    return result

await agent.task("search", {"query": q}, run)
```

### LangChain adapter

```bash
pip install bench-langchain
```

```python
from bench import observe
from bench_langchain import BenchCallbackHandler

agent = observe(api_key="bk_xxx", agent="my-langchain-agent")
handler = BenchCallbackHandler(agent)

# Every chain/LLM/tool call → traced Bench task automatically
chain.invoke({"input": "..."}, config={"callbacks": [handler]})
```

---

## TypeScript / Framework adapters

```typescript
// @bench/anthropic — auto-instruments every messages.create() call
import Anthropic from "@anthropic-ai/sdk";
import { observe } from "@bench/sdk";
import { wrapAnthropic } from "@bench/anthropic";

const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
const client = wrapAnthropic(new Anthropic(), bench);

// Every call is now a traced Bench task — cost auto-calculated from usage tokens
await client.messages.create({ model: "claude-sonnet-4-6", messages: [...], max_tokens: 1024 });
```

```typescript
// @bench/openai — auto-instruments chat.completions + responses + embeddings
import OpenAI from "openai";
import { observe } from "@bench/sdk";
import { wrapOpenAI } from "@bench/openai";

const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
const client = wrapOpenAI(new OpenAI(), bench);

await client.chat.completions.create({ model: "gpt-4o", messages: [...] });
```

```typescript
// @bench/vercel-ai — wraps generateText / streamText / generateObject
import { observe } from "@bench/sdk";
import { track } from "@bench/vercel-ai";

const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });

const result = await track(bench, "summarize", () =>
  generateText({ model: anthropic("claude-sonnet-4-6"), prompt: "..." })
);
```

## GitHub Action

Post Bench results as a PR comment after every CI run:

```yaml
- uses: VirajMishra1/bench/packages/github-action@main
  with:
    bench-key: ${{ secrets.BENCH_KEY }}
    agent: my-agent
```

Supports `fail-below-score` to gate deploys on eval quality. See [`packages/github-action/README.md`](./packages/github-action/README.md).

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
├── packages/
│   ├── sdk/                   ← @bench/sdk npm package
│   ├── adapters/
│   │   ├── anthropic/         ← @bench/anthropic (auto-wraps AI SDK calls)
│   │   └── vercel-ai/         ← @bench/vercel-ai
│   └── worker/                ← Cloudflare Worker
│       ├── src/
│       │   ├── index.ts       ← Hono routes
│       │   ├── auth.ts        ← API token + session
│       │   ├── oauth.ts       ← GitHub OAuth
│       │   ├── ingest.ts      ← POST /ingest
│       │   ├── profile.ts     ← public profile page
│       │   ├── badge.ts       ← SVG README badge
│       │   ├── embed.ts       ← iframe widget
│       │   ├── leaderboard.ts ← discovery page
│       │   ├── compare.ts     ← /vs/:a/:b compare view
│       │   ├── insights.ts    ← failure pattern API
│       │   ├── og.ts          ← OG image generation
│       │   ├── personality.ts ← witty copy system
│       │   ├── do/
│       │   │   └── agent.ts   ← AgentDO (actor per agent)
│       │   └── workflows/
│       │       ├── eval.ts    ← LLM-as-judge per task
│       │       └── cluster.ts ← k-means failure clustering
│       ├── public/            ← landing + dashboard + styles
│       └── migrations/        ← D1 schema
└── examples/instrumented-agent/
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
- [x] AI failure insights (/api/agents/:login/:slug/insights)
- [x] GitHub OAuth + API tokens
- [x] GitHub Action (post Bench results as PR comments)
- [x] Framework adapters (@bench/openai, @bench/anthropic, @bench/vercel-ai, @bench/mastra)
- [x] Python SDK (bench-sdk on PyPI)
- [x] LangChain adapter (bench-langchain, auto-instruments chains/agents/tools)
- [x] User profile pages (/@:login — all public agents for a user)
- [x] Leaderboard agent search/filter
- [x] Profile activity sparkline (14-day inline SVG)
- [x] Slack / Discord notifications (webhook — `PATCH /api/me/settings`)
- [x] Milestone detection + shareable share card (`/milestone/:login/:slug/:n`)
- [x] Weekly recap page (`/recap/:login`) — no email infra required
- [x] OTLP export (`/api/agents/:login/:slug/otel`) — drop into Datadog / Honeycomb
- [x] Per-agent privacy controls (`hide_inputs`, `hide_outputs`, `private_by_default`)
- [x] Hourly cluster recompute via Cron Trigger
- [x] JSON leaderboard API + category routes (`/leaderboard/coding`, etc.)
- [x] Compare JSON API (`/api/compare/:loginA/:slugA/:loginB/:slugB`)
- [x] Test webhook button (dashboard sends sample payload)
- [x] SEO: `sitemap.xml` + `robots.txt` (dynamic, auto-includes public agents)
- [x] Dashboard privacy settings (`private_by_default` toggle)
- [x] User profile fields (`bio`, `x_handle`) on `/@login` page
- [x] Agent privacy controls in dashboard (hide inputs/outputs toggles, category selector)
- [x] Cost forecast card in dashboard (monthly projection)
- [ ] Stripe integration (org plans)

---

## License

MIT — see [LICENSE](./LICENSE)

Built by [@virajmishra_](https://x.com/virajmishra_) on Cloudflare.
