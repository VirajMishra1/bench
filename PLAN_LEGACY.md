# Bench — Original Plan (Archived)

## What it is
Observability + public profiles for AI agents. One line: `observe(agent)`. Get a live dashboard, README badge, public scoreboard.

## Why it exists
Anyone shipping AI agents has no easy way to know:
- Is my agent useful?
- What's it costing me?
- What tasks are succeeding / failing?
- Can I show it off?

Enterprise tools (LangSmith, Braintrust, Helicone) solve some of this — but are private-by-default, expensive, and don't have a social / public layer.

Bench is the **public-by-default** version. Built on Cloudflare so it's cheap and fast.

## Who it's for
1. Indie devs shipping agents (Claude Code users, Agents SDK users, Cursor power users)
2. Open-source agent maintainers who want public proof of quality
3. Eventually: anyone wanting to discover + compare agents

## Core surfaces

### 1. SDK (`@bench/sdk`)
```typescript
import { observe } from "@bench/sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY,
  agent: "my-agent-slug",
});

await agent.task("search", { query }, async (t) => {
  const result = await search(query);
  t.log("found", result.length);
  return result;
});
```

Must be 2 lines max for the happy path.

### 2. Ingest API
`POST /ingest` — batched event stream from SDK. Stores in D1 + streams to AgentDO subscribers.

### 3. Live dashboard
Logged-in user sees their agents. Real-time SSE stream from AgentDO. Live task list, event timeline.

### 4. Public profile
`bench.dev/@user/agent-slug` — stats, last 10 tasks, eval scores, "view in dashboard" link.

### 5. README badge
`bench.dev/badge/@user/agent-slug.svg` — animated SVG. Cached 60s in KV. Drop into any README.

### 6. Leaderboard
Top agents by runs / success rate / latency / cost efficiency.

## Cloudflare stack

| Product | Role |
|---|---|
| Workers | API + landing + profiles |
| Durable Objects | One per agent — actor pattern. Ring buffer of recent events, hibernating WS for live subscribers, rolling stats |
| D1 | users, agents, tasks, events, evals |
| R2 | Long-tail event archive |
| KV | Badge cache, API token cache |
| Workers AI | Llama 3 8B = LLM-as-judge |
| Workflows | EvalWorkflow — durable retry of judge calls |
| Realtime / SSE | Live event stream |
| Browser Rendering | OG image per profile |

## Database schema
See `packages/worker/migrations/0001_init.sql`.

## Build sequence

| Day | Output |
|---|---|
| 1 | Repo + wrangler + D1 migration + Hono skeleton + AgentDO + types |
| 2 | SDK package + ingest endpoint + task write path |
| 3 | GitHub OAuth + dashboard + SSE live stream |
| 4 | Public profile pages + badges + KV caching + OG images |
| 5 | EvalWorkflow + landing page + deploy + README + demo video |

## Distribution
- Sunil Pai's two public asks (task tracker + event bus for AI agents) are satisfied here. Pitch directly.
- Tag chain: `@threepointone @CloudflareDev @ritakozlov_ @KentonVarda @dinasaur_404 @AnthropicAI`
- Cross-post to Cloudflare Discord `#show-and-tell`, r/CloudFlare, Show HN.
- Ship within 30 days of RealtimeKit + Agents SDK v0.14 launches for max amplification window.

## Non-goals (v1)
- Multi-org / team plans
- SAML / SSO
- Self-hosting
- Private cloud
- Custom eval models (Llama 3 8B only)
- LangChain / LangGraph adapters (after launch)
