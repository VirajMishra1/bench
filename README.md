# bench

Instrument your AI agents. One line of code.

Live dashboard, public profile, README badge. Free, open source, built on Cloudflare.

[![Live](https://img.shields.io/badge/live-bench.virajmishratakehome.workers.dev-e50914?style=flat-square)](https://bench.virajmishratakehome.workers.dev)
[![License](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](./LICENSE)

---

## Quickstart

```bash
npm install @bench/sdk
```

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

That's the whole API. Sign in at [bench.virajmishratakehome.workers.dev](https://bench.virajmishratakehome.workers.dev) to get your API key.

---

## What you get

- **Live dashboard** — real-time event stream via WebSocket
- **Public profile** at `/u/you/your-agent` (server-rendered, OG-optimized)
- **README badge** — SVG, KV-cached, GitHub camo-friendly
- **LLM-as-judge eval** — every task auto-scored 0-1 by Llama 3.3 70B
- **Failure clustering** — k-means + LLM describes your failure patterns
- **Compare agents** — shareable URLs at `/vs/@a/agent1/@b/agent2`
- **Leaderboard** — top public agents by runs, success rate, eval score, cost
- **Embeddable widget** — iframe-ready mini-dashboard
- **Test-drive sandbox** — `/try`, no signup required

---

## SDK API

```typescript
const agent = observe({
  apiKey: string;           // bk_xxx from your dashboard
  agent: string;            // slug, e.g. "my-agent"
  displayName?: string;
  endpoint?: string;        // default: bench.virajmishratakehome.workers.dev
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

Network errors are swallowed silently — observability never crashes your app.

---

## Framework adapters

```typescript
// @bench/anthropic — auto-instruments every messages.create() call
import { wrapAnthropic } from "@bench/anthropic";
const client = wrapAnthropic(new Anthropic(), bench);

// @bench/openai — auto-instruments chat.completions + responses
import { wrapOpenAI } from "@bench/openai";
const client = wrapOpenAI(new OpenAI(), bench);

// @bench/vercel-ai — wraps generateText / streamText / generateObject
import { track } from "@bench/vercel-ai";
const result = await track(bench, "summarize", () => generateText({ ... }));

// @bench/mastra — wraps Mastra agent runs
import { wrapMastra } from "@bench/mastra";
```

---

## Architecture

Bench runs entirely on Cloudflare. 9 products, every one earns its place.

```
SDK (@bench/sdk)
        |  batched events, X-Bench-Key
        v
POST /ingest                              <- Workers (Hono)
        |
        +-> D1 --- users, agents, tasks, events
        |
        +-> AgentDO --- one Durable Object per agent
        |           +- ring buffer (last 1k events, SQLite)
        |           +- latency histogram (p50, p95)
        |           +- hibernating WebSocket -> live dashboard
        |
        +-> EvalWorkflow --- per task.end
        |           +- Workers AI (Llama 3.3 70B) -> score 0-1
        |
        +-> ClusterWorkflow --- hourly cron
                    +- k-means on task embeddings -> failure labels
```

| Product | Role |
|---|---|
| Workers | API, server-rendered pages, SVG badges |
| Durable Objects | Actor per agent. Hibernating WebSockets. Ring buffer. |
| D1 | users, agents, tasks, events |
| KV | Token lookup cache, badge cache, OG image cache |
| Workers AI | Llama 3.3 70B — eval scoring + failure descriptions |
| Workflows | Durable retry for eval + cluster workflows |
| WebSocket | DO hibernating WS for live dashboard |
| Browser Rendering | OG share images (SVG -> PNG) |
| Assets | Static frontend |

---

## Self-host

```bash
git clone https://github.com/VirajMishra1/bench
cd bench && npm install
cd packages/worker

npx wrangler login
npx wrangler d1 create bench-db
npx wrangler kv namespace create CACHE
npx wrangler kv namespace create SESSIONS
# paste returned IDs into wrangler.jsonc

npx wrangler secret put SESSION_SECRET
npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET

npm run db:remote
npm run deploy
```

---

## File layout

```
bench/
+-- packages/
|   +-- sdk/                   <- @bench/sdk
|   +-- adapters/
|   |   +-- anthropic/         <- @bench/anthropic
|   |   +-- openai/            <- @bench/openai
|   |   +-- vercel-ai/         <- @bench/vercel-ai
|   |   +-- mastra/            <- @bench/mastra
|   |   +-- langchain/         <- bench-langchain
|   +-- worker/                <- Cloudflare Worker
|       +-- src/
|       |   +-- index.ts       <- Hono routes
|       |   +-- ingest.ts      <- POST /ingest
|       |   +-- profile.ts     <- public profile page
|       |   +-- badge.ts       <- SVG README badge
|       |   +-- leaderboard.ts <- discovery page
|       |   +-- compare.ts     <- /vs/ compare view
|       |   +-- og.ts          <- OG image generation
|       |   +-- do/agent.ts    <- AgentDO (actor per agent)
|       |   +-- workflows/     <- eval + cluster workflows
|       +-- public/            <- landing, dashboard, styles
|       +-- migrations/        <- D1 schema
+-- examples/
```

---

MIT — [LICENSE](./LICENSE)

Built by [@virajm1shra](https://x.com/virajm1shra) on Cloudflare.
