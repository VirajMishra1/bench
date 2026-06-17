# 🎯 Bench

> **Observability + public profiles for AI agents.**

One line of code → live dashboard, public profile page, embeddable README badge.

```typescript
import { observe } from "@bench/sdk";

const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "mcpify" });

await agent.task("search", { query }, async (t) => {
  const result = await doSearch(query);
  t.log("found_chunks", result.length);
  return result;
});
```

That's it. Now:

- 📊 **Live dashboard:** `bench.dev/dashboard` — watch your agent work in real time
- 🌍 **Public profile:** `bench.dev/@you/your-agent` — stats, eval scores, recent task graph
- 🏷️ **README badge:** `![](https://bench.dev/badge/@you/your-agent.svg)`

---

## The problem

You ship an AI agent. Now what?

- Is it actually useful?
- What's it costing per task?
- Which tasks succeed? Which fail silently?
- How do you prove to anyone that it works?

Enterprise tools (LangSmith, Braintrust, Helicone) solve parts of this but are private-by-default, expensive, and have no social layer.

Bench is **public-by-default observability** for the agent era. Like GitHub for code, but for the agents you ship.

---

## What you get

| Feature | What it does |
|---|---|
| **Task graph** | Tree of tasks your agent attempted, with status + cost + duration |
| **Live event stream** | Real-time view of what your agent is doing right now |
| **LLM-as-judge eval** | Every task auto-scored 0-1 for usefulness |
| **Public profile** | Shareable page anyone can see — stats, recent tasks, success rate |
| **README badge** | Embeddable SVG — your agent's stats live on your repo |
| **Leaderboard** | Discover other public agents, see who's shipping |

---

## Built on Cloudflare

| Product | Role |
|---|---|
| Workers | API + UI + public profile rendering |
| Durable Objects | One per agent — actor with ring buffer + hibernating WebSockets |
| D1 | Users, agents, tasks, events, eval scores |
| R2 | Long-tail event archive |
| KV | Badge cache + token lookup |
| Workers AI | `llama-3-8b` = LLM-as-judge |
| Workflows | Durable eval scoring pipeline |
| Realtime / SSE | Live event stream to dashboards |
| Browser Rendering | OG share images per profile |

Nine products. Every one earns its place. See [PLAN.md](./PLAN.md) for why.

---

## Status

🚧 v0.1 — under active development. See [PLAN.md](./PLAN.md).

---

## Local dev

```bash
git clone https://github.com/VirajMishra1/bench
cd bench
npm install

# scaffold Cloudflare resources
cd packages/worker
npx wrangler login
npx wrangler d1 create bench-db
npx wrangler kv namespace create CACHE
npx wrangler r2 bucket create bench-archive
# paste returned IDs into wrangler.jsonc

npm run db:remote  # apply migrations
npm run deploy
```

---

## License

MIT
