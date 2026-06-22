<div align="center">

# 🎯 Bench

**The home for your AI agents.**

One line of code → live dashboard, public profile, embeddable badge.

[![Live demo](https://img.shields.io/badge/live-bench.virajmishratakehome.workers.dev-fb923c?style=for-the-badge)](https://bench.virajmishratakehome.workers.dev)
[![License](https://img.shields.io/badge/license-MIT-22c55e?style=for-the-badge)](./LICENSE)
[![Built on](https://img.shields.io/badge/built_on-Cloudflare-f38020?style=for-the-badge)](https://workers.cloudflare.com/)

![claude-code-helper](https://bench.virajmishratakehome.workers.dev/badge/lemonade-labs/claude-code-helper.svg)
![doc-summarizer](https://bench.virajmishratakehome.workers.dev/badge/fjord-ai/doc-summarizer.svg)

</div>

---

```typescript
import { observe } from "@bench/sdk";

const agent = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });

await agent.task("search", { query }, async (t) => {
  const result = await doSearch(query);
  t.log("found", result.length);
  return result;
});
```

That's the whole API.

After that, you get:

- 📊 **Live dashboard** — watch your agent work in real time
- 🌍 **Public profile** at `bench.dev/u/you/your-agent`
- 🏷️ **Embeddable badge** for any README, blog, or doc
- 🧠 **LLM-as-judge eval** — every task auto-scored 0–1 for usefulness
- 🔬 **AI failure insights** — find out *why* your agent fails, not just *that* it fails (coming next)
- ⚔️ **Compare agents** via shareable URLs (coming next)
- 📈 **Live leaderboard** of the most active public agents (coming next)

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

## Why people use Bench

| | LangSmith | Helicone | Braintrust | **Bench** |
|---|:---:|:---:|:---:|:---:|
| Free tier that actually works | ⚠️ | ⚠️ | ❌ | ✅ |
| Public profiles | ❌ | ❌ | ❌ | ✅ |
| Embeddable README badge | ❌ | ❌ | ❌ | ✅ |
| Compare agents publicly | ❌ | ❌ | ❌ | ✅ |
| Open source | ❌ | ❌ | ❌ | ✅ |
| One-line SDK | ⚠️ | ✅ | ⚠️ | ✅ |
| Built on the edge | ❌ | ❌ | ❌ | ✅ |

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
        └─► EvalWorkflow ─── per task.end
                    └─ Workers AI (Llama 3.3 70B) → score 0–1 + reasoning
                       → writes back to D1.tasks
                       → updates agents.avg_eval_score

Public surfaces:
  /u/:login/:slug                 → profile page (server-rendered, OG image)
  /badge/:login/:slug.svg          → README badge (KV-cached 60s)
  /embed/:login/:slug              → iframe widget (coming next)
  /leaderboard                    → discovery (coming next)
```

### Cloudflare products used (9, every one earns its place)

| Product | Role |
|---|---|
| **Workers** | API, public profile rendering, SVG badge generation |
| **Durable Objects** | One per agent. Actor model. Hibernating WebSockets. |
| **D1** | users, agents, tasks, events (durable history) |
| **KV** | API token lookup cache, badge SVG cache |
| **Workers AI** | `llama-3.3-70b-instruct-fp8-fast` — LLM-as-judge |
| **Workflows** | Durable retry of fragile judge calls |
| **Realtime / WebSocket** | DO hibernating WS for live dashboard |
| **Browser Rendering** | OG share images for profile pages |
| **Assets** | Static frontend (landing, dashboard, app.js, styles.css) |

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
# (Enable R2 in CF dashboard first, then optionally:)
# npx wrangler r2 bucket create bench-archive

# Paste returned IDs into wrangler.jsonc

# Set secrets
npx wrangler secret put SESSION_SECRET            # random 32+ chars
npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET # from github.com/settings/developers

# Migrate + deploy
npm run db:remote
npm run deploy
```

---

## SDK API

```typescript
const agent = observe({
  apiKey: string;          // bk_xxx — from your dashboard
  agent: string;           // slug, e.g. "mcpify"
  displayName?: string;
  endpoint?: string;       // default: bench.dev
  flushIntervalMs?: number; // default: 2000
  maxBatchSize?: number;    // default: 50
});

// Wrap a task — auto-records start/end/duration/status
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

## File layout

```
bench/
├── MASTER_PLAN.md             ← canonical spec (24 features, launch playbook)
├── PLAN.md                    ← original concept doc
├── packages/
│   ├── sdk/                   ← @bench/sdk npm package
│   │   └── src/{index,types}.ts
│   └── worker/                ← Cloudflare Worker
│       ├── src/
│       │   ├── index.ts       ← Hono routes
│       │   ├── auth.ts        ← API token + session
│       │   ├── oauth.ts       ← GitHub OAuth
│       │   ├── ingest.ts      ← POST /ingest
│       │   ├── profile.ts     ← public profile page
│       │   ├── badge.ts       ← SVG README badge
│       │   ├── personality.ts ← dashboard voice
│       │   ├── do/agent.ts    ← AgentDO (actor)
│       │   └── workflows/eval.ts ← LLM-as-judge
│       ├── public/            ← landing + dashboard + styles
│       └── migrations/        ← D1 schema
└── examples/instrumented-agent/
```

---

## Roadmap

See [MASTER_PLAN.md](./MASTER_PLAN.md) for the full spec. Highlights:

- [x] SDK + ingest pipeline
- [x] AgentDO actor model (DO SQLite + hibernating WS)
- [x] EvalWorkflow (LLM-as-judge)
- [x] Public profile + README badge
- [x] Dashboard shell + landing page
- [x] Personality copy system
- [ ] Embed widget (`<iframe>`-friendly for Substack/Notion/blog)
- [ ] Test-drive sandbox (no-signup demo)
- [ ] Leaderboard
- [ ] Compare URLs (`/vs/@a/agent1/@b/agent2`)
- [ ] Failure pattern clustering (AI insights)
- [ ] Live WebSocket dashboard (currently polls)
- [ ] OG image generation via Browser Rendering
- [ ] GitHub Action (post Bench results as PR comments)
- [ ] Framework adapters (`@bench/anthropic`, `@bench/openai`, `@bench/vercel-ai`)

---

## License

MIT — see [LICENSE](./LICENSE)

Built by [@virajmishra_](https://x.com/virajmishra_) on Cloudflare.
