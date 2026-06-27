# Bench — Master Build Plan

> **Goal: 100k+ GitHub stars.**
>
> This is the canonical spec. Any future Claude/dev session should be able to execute this cold.

---

## 1. North Star

**Bench is the home for AI agents.** Like GitHub for code, but for the agents you ship.

One line of code (`observe(agent)`) → developer gets:
- A live dashboard of their agent working in real time
- A beautiful public profile page anyone can see
- An embeddable README badge with live stats
- LLM-judged quality scores per task
- AI-powered insights on why their agent fails
- Comparison URLs to benchmark against others' agents

Observability is the wedge. Social + identity layer is the moat.

---

## 2. Positioning

| Player | What they are | What they're missing |
|---|---|---|
| LangSmith | Enterprise trace logs | Public profiles, social, public-by-default, free tier |
| Helicone | LLM proxy + logs | Agent-specific (tasks not requests), embedded badges |
| Braintrust | Eval-first platform | Real-time, public profiles, free |
| Langfuse | OSS observability | Polish, social layer, distribution mechanic |
| Phoenix (Arize) | ML observability | Agent-first, consumer polish |

**Bench's wedge:** *public-by-default*. Like GitHub repos. You opt OUT, not IN.

**Tagline:** *"The home for your AI agents. Free. Beautiful. Built on Cloudflare."*

**Anti-tagline (avoid):** "Enterprise AI observability platform." Too corporate. Kill on sight.

---

## 3. Mind-Blowing Differentiators

These are the **7 features that turn Bench from useful into unavoidable**. Build these even if you cut everything else.

### D1. Live demo embedded on landing page
Visitor lands on `bench.dev`. The hero section is a **live, real-time dashboard** showing actual agents running right now (seeded by your own). Events stream in as visitors read. No video, no screenshot. Visceral.

### D2. Test-drive sandbox (no signup required)
Big button: *"Try without signup →"*. Click → sandbox with a fake demo agent. Hit "Run task" / "Make it fail" / "Cost something" → watch dashboard fill up. THEN ask for signup. Conversion 5-10x higher than auth-first products.

### D3. AI insights — *why* agents fail (not just *that* they fail)
Bench clusters failures using LLM-as-judge. Example output:
> *"73% of your 'search' failures share a pattern: query was too vague (avg 4 words). Successful searches average 12 words. Suggest prompting users to elaborate."*

Saves hours of debugging. Nobody else does this.

### D4. Agent vs Agent compare
URL: `bench.dev/vs/@viraj/wander-agent/@karpathy/nano-agent`

Side-by-side stats, verdict box. Comparison URLs are tweet-bait. Every comparison = a viral candidate.

### D5. Real-time global ticker
Always-on component on landing page:
```
Right now on Bench:
  847 agents online · 12,402 tasks today · $84.32 saved vs LangSmith · 99.97% uptime
```
Like Stripe's homepage. Numbers tick up live (via SSE from a global stats DO).

### D6. Embeddable widget (beyond GitHub)
```html
<iframe src="https://bench.dev/embed/@viraj/wander-agent" />
```
Drop into Substack, Notion, blog, personal site. Live mini-dashboard. This is how Bench escapes GitHub-only distribution.

### D7. Personality
Dashboard has a voice. Witty, not corporate.
- *"wander-agent is going through it today. 14 failures in the last hour."*
- *"wander-agent is cooking. 47 wins in a row. Don't touch anything."*
- First-time signup: *"You shipped an agent. Brave. Let's see how it does."*

Users screenshot copy and tweet it.

---

## 4. Feature Spec

### 4.1 — SDK: `@virajmishra1/bench-sdk`

**Goal:** Two-line integration. One import, one `observe()` call. Anything more = friction.

**Public API:**
```typescript
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY,
  agent: "my-agent-slug",
  displayName?: "My Agent",   // optional
  endpoint?: "https://bench.dev/ingest",  // optional, for self-hosted
  flushIntervalMs?: 2000,     // optional
  maxBatchSize?: 50,          // optional
});

// Wrap a task
await agent.task("name", input, async (task) => {
  task.log("any_label", value);
  task.cost(0.003);
  task.metadata({ user: "viraj", env: "prod" });
  return result;
});

// Manual event
agent.event("custom", { foo: "bar" });

// Nested sub-tasks
await agent.task("parent", input, async (parent) => {
  await parent.subtask("step1", {}, async (s) => { ... });
  await parent.subtask("step2", {}, async (s) => { ... });
});

// Manual flush before exit
await agent.flush();
```

**Internal behavior:**
- All events buffered in memory
- Auto-flush every `flushIntervalMs` (default 2s) OR when `maxBatchSize` hit
- Network errors swallowed silently — observability never crashes the app
- `keepalive: true` on fetch so unloads ship final batch
- Browser env support (works in Edge runtime too)

**Framework adapters (post-MVP):**
- `@virajmishra1/bench-anthropic` — auto-wraps Anthropic SDK calls
- `@virajmishra1/bench-openai` — auto-wraps OpenAI SDK
- `@virajmishra1/bench-vercel-ai` — wraps Vercel AI SDK
- `@virajmishra1/bench-mastra` — adapter for Mastra agents

**Files:**
```
packages/sdk/
├── src/
│   ├── index.ts       # observe() entry, Agent class
│   ├── task.ts        # Task + Subtask classes
│   ├── batching.ts    # buffer + flush logic
│   ├── transport.ts   # HTTP POST with keepalive
│   ├── types.ts       # public types
│   └── uid.ts         # tiny UUID helper
```

### 4.2 — Ingest pipeline

**Endpoint:** `POST /ingest`
**Headers:** `X-Bench-Key: bk_xxx`
**Body:**
```json
{
  "agent_slug": "wander-agent",
  "events": [ ... ]
}
```

**Flow:**
1. Validate API key (KV lookup, hot cache 60s)
2. Resolve user + agent (create agent if first time)
3. Forward events to `AgentDO` (RPC)
4. AgentDO writes to its own SQLite storage (ring buffer + latency table)
5. AgentDO writes to D1 (durable record)
6. AgentDO writes oldest events to R2 (archive past 30 days)
7. AgentDO broadcasts to subscribed WebSocket clients
8. AgentDO triggers `EvalWorkflow` for each `task.end` event

**Response:** `204 No Content` (fire-and-forget for SDK)

**Rate limiting:** Per-API-key. 10k events/min default. Cached counter in KV.

### 4.3 — AgentDO (Durable Object)

**One per agent.** Identity: `userId:agentSlug`.

**Responsibilities:**
- Ring buffer of last 1000 events (SQLite in DO storage)
- Latency histogram (last 5000 task durations) for percentile calc
- Rolling stats: success rate, p50/p95 latency, total cost, avg eval score
- Hibernating WebSocket fan-out to live dashboards
- Triggers EvalWorkflow for new task.end events
- Periodic flush of stale events from ring → R2 archive

**Internal SQLite tables:**
```sql
ring (seq PK, ts, kind, payload)         -- last 1000 events
latencies (seq PK, ms)                    -- last 5000 task durations
stats (k PK, v)                           -- materialized rolling stats
ws_subs (conn_id PK, attachment)          -- hibernating WS state
```

**RPC methods:**
- `ingest(events)` — accept batched events
- `stats()` — return rolling stats snapshot
- `replay(taskId)` — return full event tree for a task

**WebSocket protocol (client → DO):**
```json
{ "type": "subscribe", "filter": "all" | "tasks" | "logs" }
{ "type": "ping" }
```

**WebSocket protocol (DO → client):**
```json
{ "type": "events", "events": [...] }
{ "type": "stats_update", "stats": {...} }
```

### 4.4 — EvalWorkflow (LLM-as-judge)

**Trigger:** every `task.end` event with `status: "success"` or `"failed"`.

**Steps (durable, retried):**
1. Load task input + output from D1
2. Construct prompt for judge model:
   ```
   You are an evaluator. The agent attempted: <name>
   Input: <input>
   Output: <output>
   Status: <success|failed>
   
   Score 0-1 how useful the agent's output is.
   Reasoning: 1 sentence.
   Format: { "score": 0.0-1.0, "reasoning": "..." }
   ```
3. Call Workers AI (`@cf/meta/llama-3-8b-instruct`)
4. Parse JSON response
5. Update `tasks.eval_score` and `tasks.eval_reasoning` in D1
6. Update agent rolling `avg_eval_score` in D1
7. Push update event to AgentDO

**Cost:** Llama 3 8B on Workers AI ≈ $0.0001/eval. Negligible.

**Eval prompt is open-source** (in repo) for trust + community contributions.

### 4.5 — Failure pattern clustering (the AI insights feature)

**Trigger:** When agent has >= 10 failures, run cluster analysis.

**Workflow:**
1. Fetch all failures in last 24h
2. Embed each failure's input via Workers AI (bge-base-en-v1.5)
3. K-means cluster (k=3) on embeddings
4. For each cluster, ask Llama 3 8B: *"What pattern do these failures share?"*
5. Store cluster centroids + descriptions in D1 `failure_clusters` table
6. Surface in dashboard as "AI Insights" panel

**Schedule:** Cron Workflow runs hourly for active agents.

### 4.6 — Live dashboard

**URL:** `/dashboard` (authed)

**Components:**
- **Sidebar:** list of user's agents with live "now active" pulse
- **Main:**
  - Agent header (name, slug, public toggle)
  - Live event stream (ticker that auto-scrolls, pauses on hover)
  - Task graph viz (D3 tree visualization, tasks → subtasks)
  - Stats cards (runs, success rate, cost, p50/p95, avg score)
  - Recent failures (with one-click "explain failure" → calls AI insights)
  - Cost forecast: *"At current rate, $47 this month"*
- **Connection:** opens WebSocket to AgentDO for live events

**Stack:**
- Server-rendered HTML shell from Worker
- Hydrated with vanilla JS (no React — keeps bundle tiny)
- D3 for task graph
- WebSocket from browser → `/api/agents/:id/ws` → Worker upgrades → AgentDO

### 4.7 — Public profile page

**URL:** `bench.dev/@:login/:slug`

**Public-by-default.** Owner can flip to private.

**Sections:**
- Hero: agent name, description, owner avatar+@handle
- Status indicator: "Active now" (last event in last 60s) | "Online" (24h) | "Idle"
- Top stats row: runs, success%, avg cost, avg eval, p50 latency
- Last 50 tasks visualized as colored dots (green/red/yellow) — hover for details
- Live event ticker (read-only)
- Compare button → opens compare URL builder
- Embed button → modal with `<iframe>` snippet
- Badge → modal with markdown snippet
- "Powered by Bench" footer

**Server-rendered for SEO.** Hydrate live events client-side.

**OG image:** generated via Browser Rendering, cached in KV 5min.

### 4.8 — README badge

**URL:** `bench.dev/badge/@:login/:slug.svg`
**Optional query params:** `?style=flat|for-the-badge|live`, `?metric=runs|success|cost|latency`

**Default:**
```
🎯 wander-agent · 1,247 runs · 89% success · 0.81 score
```

**Live mode** (`?live=true`):
- Renders animated SVG with a pulsing dot
- Embeds a tiny iframe-style updater (re-fetches every 30s)

**Cache:** KV 60s. Cache-Control headers tuned for GitHub's image proxy.

### 4.9 — Embed widget

**URL:** `bench.dev/embed/@:login/:slug`

**Renders:** mini-dashboard suitable for `<iframe>`.

**Sizes:**
- Small (300×120): single stat card
- Medium (500×300): stats + recent ticker
- Large (700×500): full mini-dashboard

**Params:**
- `?size=sm|md|lg`
- `?theme=dark|light|auto`
- `?focus=stats|events|insights`

**Tech:** Same data layer as profile page, no auth needed (public only).

### 4.10 — Agent vs Agent compare

**URL:** `bench.dev/vs/@a/agent1/@b/agent2`

**Page sections:**
- Header: two agents side by side
- Stats matrix: each metric, both columns, delta+verdict
- Task overlap heatmap (if both have similar task names)
- Eval score comparison
- Latency distribution overlay chart
- Cost comparison
- "Verdict" box auto-generated by LLM
- Share button (copies URL)

**No login required.** Both agents must be public.

### 4.11 — Test-drive sandbox

**URL:** `bench.dev/try`

**Flow:**
- Loads a sandbox dashboard
- Pre-populates with a fake agent ("demo-agent")
- Three big buttons:
  - "Run a task" → spawns synthetic task with random duration + outcome
  - "Make it fail" → spawns a failure with a real-looking error
  - "Cost something" → spawns event with $0.01 cost
- Watch stats fill in real time
- Sandbox lives in a single ephemeral DO (per-IP), expires after 30min
- Bottom CTA: *"Want this for your real agent? →"* leads to signup

**Implementation:**
- Special `SandboxDO` (separate class from AgentDO)
- Same event format, written to ephemeral storage
- Same dashboard UI as authed dashboard

### 4.12 — Live ticker on landing

**Component:** Sticky banner at top of landing page.

**Data source:** Global `MetricsDO` aggregating from all AgentDOs every 5s.

**Display:**
```
Live: 847 agents · 12,402 tasks today · $84.32 saved vs LangSmith
```

**Implementation:**
- All AgentDOs report stats every 60s to MetricsDO via RPC
- MetricsDO maintains rolling totals
- Landing page subscribes via SSE for ticker updates
- Numbers animated with CSS counter-style transitions

### 4.13 — Personality system

**Concept:** Bench dashboard has voice and reacts to state.

**Personality phrases stored in:**
```typescript
// packages/worker/src/personality.ts
const PHRASES = {
  empty_state: [
    "You shipped an agent. Brave. Let's see how it does.",
    "Empty. For now.",
    "No events yet. Try one — we'll watch.",
  ],
  hot_streak: [
    "wander-agent is cooking. {n} wins in a row. Don't touch anything.",
    "{n} wins in a row. Whatever you're doing — keep doing it.",
  ],
  cold_streak: [
    "{name} is going through it. {n} failures in the last hour.",
    "Rough morning for {name}. Want to talk about it?",
  ],
  first_run: [
    "First event in. We see you.",
  ],
  high_cost_warning: [
    "{name} is burning $0.{cost} per task. Worth a look.",
  ],
};
```

**Selection:** randomized within state, seeded by agent_id for consistency.

### 4.14 — Replay player

**URL:** `bench.dev/replay/:taskId`

**Visualization:**
- Timeline scrubber (left to right)
- For each event in task tree, dot on timeline
- Hover shows event detail
- Play button advances through events chronologically
- Sub-tasks shown as nested rows below parent
- LLM calls shown with input/output toggle
- Tool uses shown with name + args

**Implementation:**
- Load full event tree from D1 + R2 archive
- Server-render initial HTML
- Vanilla JS for scrubber + animation

**Shareable.** Public if agent is public.

### 4.15 — Following / social graph

**Feature:** Users can follow public agents. Get feed of "your followed agents' best wins."

**Schema additions:**
```sql
CREATE TABLE follows (
  follower_id TEXT REFERENCES users(id),
  agent_id TEXT REFERENCES agents(id),
  created_at TEXT,
  PRIMARY KEY (follower_id, agent_id)
);
```

**Endpoints:**
- `POST /api/agents/:id/follow`
- `DELETE /api/agents/:id/follow`
- `GET /api/feed` — feed of follows' top tasks last 24h

**Optional v2** but very high social-graph value.

### 4.16 — Leaderboards

**URLs:**
- `bench.dev/leaderboard` — overall
- `bench.dev/leaderboard/coding` — category
- `bench.dev/leaderboard/research`
- `bench.dev/leaderboard/travel`

**Metrics rankable:**
- Most runs (24h, 7d, all-time)
- Highest success rate (min 100 runs)
- Lowest cost per task
- Fastest p50 latency
- Highest avg eval score

**Categories:** detected by tagging or self-declared.

**SEO play:** each leaderboard URL ranks for "best AI agent for X."

### 4.17 — Weekly recap email

**Sent every Monday morning:**
- Subject: *"Your agents had a [strong/quiet/wild] week"*
- Body:
  - Per agent: runs delta, success rate delta, cost
  - Top moment (best-scored task with link to replay)
  - Worst failure (with AI insight explanation)
  - Rank change in leaderboards
  - One-button "share recap card" to X

**Implementation:** Cron Workflow + Resend or AWS SES (since CF doesn't have outbound email yet).

**Or:** ship a recap *page* (`bench.dev/recap/:user`) and prompt users to share it — no email infra needed.

### 4.18 — GitHub Action

**Repo:** `bench-dev/observe-action`

**Usage:**
```yaml
- uses: bench-dev/observe-action@v1
  with:
    bench-key: ${{ secrets.BENCH_KEY }}
    agent: my-agent
    eval-prompt: "did this PR's tests cover the changes?"
```

**Action:**
- Runs your tests / agent
- Posts results as PR comment with Bench profile link + badge
- Comment includes inline eval scores

**Distribution:** every PR with this action = visible Bench link to repo visitors.

### 4.19 — Slack notifications

**Setup:** Slack app, OAuth, install to workspace.

**Triggers:**
- Agent goes from "active" → "silent for 1h"
- Failure spike (>3× baseline)
- New milestone (1k runs, 10k runs, etc.)
- Weekly recap card

**Format:** Slack Block Kit with embedded mini-stats.

### 4.20 — OpenTelemetry export

**Endpoint:** `bench.dev/api/agents/:id/otel`
**Auth:** User's API key

**Exports as OTLP traces.** Drop into Datadog, Honeycomb, Grafana.

**Implementation:** Tiny transformer Worker that converts Bench events → OTLP spans.

**Why:** enterprises won't fully replace existing observability stack. Lets Bench be additive, not all-or-nothing.

### 4.21 — Auth (GitHub OAuth)

**Flow:**
1. User clicks "Sign in with GitHub" on landing
2. Redirect to `github.com/login/oauth/authorize?...`
3. Callback to `/auth/github/callback?code=...`
4. Exchange code for token
5. Fetch user profile
6. Upsert into `users` table
7. Issue session cookie (HMAC-signed, 30d)
8. Redirect to `/dashboard`

**Files:**
- `packages/worker/src/auth.ts` — handlers + session helpers
- `packages/worker/src/middleware.ts` — `requireAuth` middleware

### 4.22 — API key management

**Dashboard page:** `/dashboard/keys`
- List existing keys (last used time, scopes)
- Create new key (one-time-show token)
- Revoke key

**Schema:**
```sql
api_keys (
  id PK,
  user_id FK,
  token_hash,           -- never store plaintext
  prefix TEXT,          -- "bk_abc" for display
  name TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT
);
```

**Auth on `/ingest`:** Hash token, lookup, validate not revoked, update `last_used_at` (rate-limited).

### 4.23 — Privacy controls

**Per-agent toggles:**
- `is_public` — show on bench.dev or owner-only
- `hide_inputs` — public profile shows task names but not inputs
- `hide_outputs` — public profile shows status but not outputs

**Per-user toggle:**
- `private_by_default` — new agents auto-private

### 4.24 — Webhooks

**Dashboard page:** `/dashboard/webhooks`
- Add URL
- Choose events: task.failed, milestone.hit, daily.recap
- Test webhook button

**Sent via Cloudflare Queues for retry.**

---

## 5. Information Architecture (URL Structure)

```
PUBLIC
  /                            landing (live demo embedded)
  /try                         test-drive sandbox
  /leaderboard                 global leaderboard
  /leaderboard/:category       category leaderboard
  /@:login                     user profile (list of public agents)
  /@:login/:slug               agent public profile
  /badge/@:login/:slug.svg     SVG badge
  /embed/@:login/:slug         embed widget
  /vs/@a/:slugA/@b/:slugB      agent vs agent
  /replay/:taskId              shareable replay

AUTHED
  /dashboard                   user dashboard home
  /dashboard/agents            list of own agents
  /dashboard/agents/:slug      manage agent
  /dashboard/keys              API key management
  /dashboard/webhooks          webhook config
  /dashboard/settings          profile settings

AUTH
  /auth/github                 OAuth start
  /auth/github/callback        OAuth callback
  /auth/signout                signout

API
  /api/health
  /api/me                      authed user
  /api/agents                  list / create
  /api/agents/:id              get / update / delete
  /api/agents/:id/stats        rolling stats
  /api/agents/:id/tasks        recent tasks
  /api/agents/:id/insights     failure cluster insights
  /api/agents/:id/ws           WebSocket upgrade
  /api/agents/:id/follow       follow / unfollow
  /api/agents/:id/otel         OTLP export
  /api/feed                    feed of followed agents
  /api/leaderboard             top agents
  /api/compare/:idA/:idB       compare data
  /api/metrics/global          global ticker data (SSE)

SDK ENDPOINT
  POST /ingest                 batched event ingest from SDK
```

---

## 6. Data Model

### 6.1 — D1 Tables (canonical SQL in `packages/worker/migrations/`)

```sql
-- users (already exists, extend)
ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE users ADD COLUMN x_handle TEXT;
ALTER TABLE users ADD COLUMN private_by_default INTEGER NOT NULL DEFAULT 0;

-- agents (already exists, extend)
ALTER TABLE agents ADD COLUMN hide_inputs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN hide_outputs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN category TEXT;  -- "coding" | "research" | "travel" | etc
ALTER TABLE agents ADD COLUMN total_followers INTEGER NOT NULL DEFAULT 0;

-- tasks (already exists, sufficient)

-- events (already exists, sufficient — archive past 30d to R2)

-- api_keys
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- follows
CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (follower_id, agent_id)
);

-- failure_clusters
CREATE TABLE failure_clusters (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  centroid TEXT,                    -- JSON: embedding centroid
  description TEXT,                  -- AI-generated summary
  example_task_ids TEXT,             -- JSON array
  failure_count INTEGER NOT NULL,
  detected_at TEXT NOT NULL,
  resolved_at TEXT
);

-- webhooks
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events TEXT NOT NULL,              -- comma-separated
  secret TEXT NOT NULL,              -- HMAC signing
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- milestones (for "1k runs", "10k runs", etc)
CREATE TABLE milestones (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- "runs_1k" | "runs_10k" | "success_streak_50"
  value INTEGER,
  hit_at TEXT NOT NULL,
  shared_at TEXT
);
```

### 6.2 — AgentDO SQLite

```sql
-- inside each AgentDO storage
ring (seq PK, ts, kind, payload)         -- last 1000 events
latencies (seq PK, ms)                   -- last 5000 task durations
stats (k PK, v)                          -- materialized stats
```

### 6.3 — MetricsDO SQLite

```sql
-- singleton DO aggregating global ticker
global_stats (k PK, v)
recent_activity (seq PK, ts, kind, payload)  -- last 100 events globally
```

### 6.4 — R2 Layout

```
bench-archive/
  agents/
    {agent_id}/
      events/
        {YYYY-MM-DD}/
          {task_id}.json    -- full event tree, gzip
  og-images/
    {agent_id}.png          -- cached OG share image
```

---

## 7. SDK Full API (one canonical reference)

```typescript
// Entry
function observe(opts: ObserveOptions): Agent;

interface ObserveOptions {
  apiKey: string;
  agent: string;
  displayName?: string;
  endpoint?: string;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  onError?: (err: Error) => void;  // optional, for users who want network errors
}

class Agent {
  task<T>(
    name: string,
    input: unknown,
    fn: (task: Task) => Promise<T>,
  ): Promise<T>;
  
  event(kind: EventKind, data: unknown): void;
  
  flush(): Promise<void>;
}

class Task {
  log(label: string, value?: unknown): void;
  cost(usd: number): void;
  metadata(obj: Record<string, unknown>): void;
  
  subtask<T>(
    name: string,
    input: unknown,
    fn: (sub: Task) => Promise<T>,
  ): Promise<T>;
}

type EventKind =
  | "task.start"
  | "task.end"
  | "task.log"
  | "llm.call"
  | "tool.use"
  | "custom";
```

---

## 8. Endpoint Catalog (every route the Worker must handle)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | / | none | landing (HTML) |
| GET | /try | none | test-drive sandbox |
| GET | /leaderboard | none | global leaderboard |
| GET | /leaderboard/:category | none | category leaderboard |
| GET | /@:login | none | user profile |
| GET | /@:login/:slug | none | agent profile (HTML) |
| GET | /badge/@:login/:slug.svg | none | SVG badge |
| GET | /embed/@:login/:slug | none | iframe widget |
| GET | /vs/@:a/:agentA/@:b/:agentB | none | compare page |
| GET | /replay/:taskId | none | replay player |
| GET | /dashboard | session | dashboard HTML shell |
| GET | /dashboard/agents | session | agents list page |
| GET | /dashboard/agents/:slug | session | manage agent page |
| GET | /dashboard/keys | session | API key page |
| GET | /dashboard/webhooks | session | webhooks page |
| GET | /auth/github | none | OAuth start |
| GET | /auth/github/callback | none | OAuth callback |
| POST | /auth/signout | session | sign out |
| GET | /api/health | none | health check |
| GET | /api/me | session | current user |
| GET | /api/agents | session | list user's agents |
| POST | /api/agents | session | create agent |
| GET | /api/agents/:id | mixed | agent detail (public if public) |
| PATCH | /api/agents/:id | session | update agent |
| DELETE | /api/agents/:id | session | delete agent |
| GET | /api/agents/:id/stats | mixed | rolling stats |
| GET | /api/agents/:id/tasks | mixed | recent tasks |
| GET | /api/agents/:id/insights | mixed | failure clusters |
| GET | /api/agents/:id/ws | mixed | WebSocket upgrade |
| POST | /api/agents/:id/follow | session | follow |
| DELETE | /api/agents/:id/follow | session | unfollow |
| GET | /api/agents/:id/otel | api-key | OTLP export |
| GET | /api/feed | session | followed feed |
| GET | /api/leaderboard | none | top agents |
| GET | /api/compare/:idA/:idB | none | comparison data |
| GET | /api/metrics/global | none | global ticker (SSE) |
| POST | /api/keys | session | create API key |
| DELETE | /api/keys/:id | session | revoke key |
| POST | /api/webhooks | session | create webhook |
| POST | /ingest | api-key | event ingest |

---

## 9. Cloudflare Bindings Required

Update `wrangler.jsonc` to include all of these:

```jsonc
{
  "d1_databases": [
    { "binding": "DB", "database_name": "bench-db", "database_id": "...", "migrations_dir": "migrations" }
  ],
  "kv_namespaces": [
    { "binding": "CACHE", "id": "..." },           // badge SVG cache, API key cache, rate limit
    { "binding": "SESSIONS", "id": "..." }         // session lookup cache
  ],
  "r2_buckets": [
    { "binding": "ARCHIVE", "bucket_name": "bench-archive" }
  ],
  "ai": { "binding": "AI" },
  "browser": { "binding": "BROWSER" },
  "durable_objects": {
    "bindings": [
      { "name": "AGENT", "class_name": "AgentDO" },
      { "name": "SANDBOX", "class_name": "SandboxDO" },
      { "name": "METRICS", "class_name": "MetricsDO" }
    ]
  },
  "queues": {
    "producers": [
      { "binding": "WEBHOOK_QUEUE", "queue": "bench-webhooks" }
    ],
    "consumers": [
      { "queue": "bench-webhooks", "max_batch_size": 10 }
    ]
  },
  "workflows": [
    { "name": "bench-eval", "binding": "EVAL", "class_name": "EvalWorkflow" },
    { "name": "bench-cluster", "binding": "CLUSTER", "class_name": "ClusterWorkflow" },
    { "name": "bench-recap", "binding": "RECAP", "class_name": "RecapWorkflow" }
  ],
  "vars": {
    "JUDGE_MODEL": "@cf/meta/llama-3-8b-instruct",
    "EMBED_MODEL": "@cf/baai/bge-base-en-v1.5",
    "EVENT_RING_SIZE": "1000",
    "BADGE_CACHE_TTL": "60",
    "GITHUB_OAUTH_CLIENT_ID": "..."
  }
}
```

Secrets via `wrangler secret put`:
- `GITHUB_OAUTH_CLIENT_SECRET`
- `SESSION_SECRET` (HMAC for cookie signing)
- `WEBHOOK_SECRET` (HMAC for webhook signing)
- `RESEND_API_KEY` (if doing email)

---

## 10. Build Phases (sequence, not time)

### Phase A — Foundations (already done)
- ✅ Repo scaffold, monorepo, types, lib, AgentDO skeleton, D1 schema, landing page stub

### Phase B — Ingest Path
1. Implement `/ingest` endpoint with API key validation
2. Write `auth.ts` helpers — token hash + lookup + KV cache
3. Wire AgentDO RPC for ingest
4. Write events to D1
5. Write WebSocket upgrade handler
6. End-to-end test: SDK → /ingest → DO → D1

### Phase C — SDK
1. Finalize SDK API (already drafted)
2. Implement Task + Subtask with parent tracking
3. Batching + transport
4. Publish to npm as `@viraj/bench-sdk` (or buy `@virajmishra1/bench-sdk` if available)
5. Write integration test against deployed Worker

### Phase D — GitHub OAuth + Dashboard Shell
1. OAuth flow + session cookies
2. `/dashboard` HTML shell
3. Agent list page
4. Sidebar nav
5. Auth middleware

### Phase E — Live Dashboard
1. WebSocket client in dashboard JS
2. Live event ticker
3. Task graph D3 viz
4. Stats cards
5. AgentDO → dashboard message broadcasting

### Phase F — Public Profile + Badge
1. Server-rendered profile page
2. SVG badge renderer (KV cached)
3. OG image via Browser Rendering
4. Public-by-default logic

### Phase G — Eval Workflow
1. EvalWorkflow class
2. Triggered on task.end
3. LLM judge call → score → D1 update
4. Display scores in dashboard

### Phase H — AI Insights (failure clustering)
1. ClusterWorkflow (hourly cron)
2. Embed failures → k-means → describe
3. Surface in dashboard "Insights" panel

### Phase I — Test-Drive Sandbox
1. SandboxDO (ephemeral)
2. `/try` page
3. Synthetic event generation buttons
4. Conversion CTA

### Phase J — Global Ticker
1. MetricsDO (singleton)
2. AgentDOs report stats every 60s
3. SSE endpoint for ticker
4. Landing page subscriber

### Phase K — Compare + Replay
1. `/vs/...` route + UI
2. Replay player + scrubber
3. Share URLs

### Phase L — Embed Widget
1. `/embed/...` route
2. Three sizes
3. Embed snippet generator on profile page

### Phase M — Personality + Polish
1. Personality copy system
2. Animated number transitions
3. Empty states
4. Loading states
5. Error states with character

### Phase N — Distribution Extras
1. README badge generator on profile page (markdown copy)
2. Share-on-X buttons everywhere
3. Auto-tweet milestones (one-click)
4. Open Graph metadata everywhere

### Phase O — Integrations (post-launch)
1. GitHub Action
2. Slack notifications
3. OTLP export
4. Framework adapters (@virajmishra1/bench-anthropic, etc.)

---

## 11. Pre-Launch Checklist

- [ ] All 7 mind-blowing differentiators shipped
- [ ] Landing page loads in <500ms (Lighthouse 95+)
- [ ] SDK works on Node, Bun, Workers, Browser
- [ ] SDK has full TypeScript types + JSDoc
- [ ] SDK README has 30-second quickstart at the top
- [ ] Repo README has hero image / animated SVG showing dashboard
- [ ] At least 5 seed agents have realistic data (your own + simulated)
- [ ] Test-drive sandbox works without bugs
- [ ] Public profile loads in <1s, server-rendered
- [ ] OG images generated and cached for all seed agents
- [ ] Badge SVG validates as proper SVG
- [ ] Compare URL works for any two public agents
- [ ] WebSocket reconnects on disconnect
- [ ] Personality copy tested across states
- [ ] Cost forecasting accurate
- [ ] LLM eval prompts open-sourced in repo
- [ ] LICENSE: MIT
- [ ] CONTRIBUTING.md exists
- [ ] Issues templates configured
- [ ] Repo description + topics set on GitHub
- [ ] Custom social card on repo (Open Graph)
- [ ] At least one demo video (60s, screen-recorded, no narration)

---

## 12. Launch Playbook (the actual posting strategy)

### T-7 days
- Soft launch to 5-10 friends with hand-onboarded agents
- They put badges on their READMEs
- Collect testimonials/screenshots

### T-2 days
- Email Sunil Pai, Rita Kozlov, Dina Kozlov personally with custom links to their hypothetical Bench profiles
- Email Anthropic DevRel (Alex Albert) with the Claude Managed Agents angle
- Pre-warm by tweeting "shipping something this week" with no details

### T-0: Launch day (Tuesday or Wednesday morning, 9-11am PT)

**Main launch tweet:**
> *"Built **bench.dev** — the home for AI agents.*
> *Wrap your agent with one line. Get a live dashboard, a public profile, and a README badge.*
> *Try the live demo — no signup. Don't blink — events stream in real time.*
> *Built on @CloudflareDev. Open source."*

Attach 60-sec screen recording.

**Thread continuation:**
- Tweet 2: SDK code snippet + GitHub repo link
- Tweet 3: How LLM-as-judge scoring works (technical depth)
- Tweet 4: AI insights — show real failure cluster output
- Tweet 5: Compare URLs are tweetable (show one)
- Tweet 6: Stack — 9 CF products, list them
- Tweet 7: Inspired by Sunil's "I wish someone built a task tracker for AI agents" — tag him

**Cross-post to:**
- Hacker News: title *"Show HN: Bench – Observability + public profiles for AI agents (free, OSS, Cloudflare)"*
- r/CloudFlare, r/programming, r/learnprogramming
- Cloudflare Discord `#show-and-tell`
- Vercel community
- Bun discord
- Indie Hackers

**Submit:**
- Product Hunt for next morning
- Hacker News (separately, after tweet has traction)

**Personal DMs:**
- Sunil Pai with personalized message: *"You tweeted in Jan 2025 you wanted a task tracker for AI agents. Built it. Here's the link → "*
- Theo (t3.gg), Lee Robinson, Guillermo Rauch (Vercel founders may RT for CF interop angle)
- Pieter Levels (loves indie tools, may share)
- Karpathy (long shot, but if he sees the Compare feature with his name in URL → meta-joke fuel)

### T+1 to T+7

- Respond to every reply, every comment
- Ship 2-3 polish PRs visibly (signal active development)
- Compile early users' agents → feature on landing
- Tweet at least one new feature/improvement per day
- Aggregate stars hourly, screenshot growth curve, share at 1k, 5k, 10k milestones

### T+30
- Ship one big feature (likely framework adapters or Slack integration)
- Submit talk to Cloudflare Developer Week
- Write Cloudflare blog post case study (they often pick these up)

---

## 13. Post-Launch Growth Mechanics

### Embed snowball
Every public profile has a prominent "Embed" button. Devs embed on their personal sites, Substack, Notion. Each embed = an ad seen by their readers.

### Comparison URLs as content
Encourage / make easy: *"You built an agent? Compare it to top public ones."* Each compare URL = potential tweet.

### Weekly Top 10 newsletter
Every Sunday: top 10 newest public agents, top 10 most-improved this week. Newsletter signup on landing.

### Streak / achievement system
Auto-generated milestone cards: "wander-agent hit 10k runs!" / "best week ever." One-click share to X.

### Public eval prompts repo
LLM-as-judge prompt is open-source. Community PRs different judge prompts for different domains. Community contribution surface = stars.

### Agent of the day / week
Featured on landing. Owners get email asking permission. Free exposure → loyalty.

### "Powered by Bench" link on every public profile
Each public profile + every embed has a tiny link back to bench.dev. Each user becomes a distribution node.

### Self-hosting docs
Anti-lock-in: ship `docker-compose.yml` for self-hosted. Counterintuitively, drives stars — people star to "support open source" even if they'd never self-host.

### Framework adapters as separate trending packages
`@virajmishra1/bench-anthropic` as its own repo (could trend separately on Anthropic-centric Twitter).

---

## 14. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| LangSmith / Helicone clones the public-profile angle | Move fast, ship within 30 days. First-mover wins category naming. |
| Empty leaderboard on launch | Seed with 5-10 of your own + friend agents with realistic data. |
| Test-drive sandbox abused | Per-IP rate limit (10 spawns/day), 30min lifetime, no real data persisted. |
| Cost runaway if viral | Cap eval workflow calls per agent per day (max 1000 evals). User can opt out. |
| Public data privacy concerns | Per-task `hide_inputs` + `hide_outputs` toggle. Default safe ("hide" is default for input/output, "show" for stats). |
| API key leakage | Rotation flow, last-used tracking, anomaly alerts. |
| GitHub Action gets misused for spam profiles | Soft cap: max 10 agents per user without verification. |
| Sunil doesn't retweet | Have 5 backup retweeters lined up: Theo, Lee Robinson, Karpathy, Anthropic DevRel, Vercel team. |

---

## 15. Reference Patterns (code)

### 15.1 — AgentDO RPC pattern

```typescript
// In Worker route:
const id = env.AGENT.idFromName(`${userId}:${agentSlug}`);
const stub = env.AGENT.get(id);
await stub.ingest(events);  // calls method directly via RPC
```

### 15.2 — KV-cached badge

```typescript
// /badge/@viraj/wander.svg
const cacheKey = `badge:${userId}:${agentId}:${style}`;
const cached = await env.CACHE.get(cacheKey);
if (cached) return svgResponse(cached);

const stats = await stub.stats();
const svg = renderBadge(stats, style);
await env.CACHE.put(cacheKey, svg, { expirationTtl: 60 });
return svgResponse(svg);
```

### 15.3 — Server-rendered profile

```typescript
app.get("/@:login/:slug", async (c) => {
  const user = await getUserByLogin(c.env.DB, c.req.param("login"));
  const agent = await getAgentBySlug(c.env.DB, user.id, c.req.param("slug"));
  if (!agent || !agent.is_public) return c.notFound();
  
  const stub = c.env.AGENT.get(c.env.AGENT.idFromName(`${user.id}:${agent.slug}`));
  const stats = await stub.stats();
  const recent = await getRecentTasks(c.env.DB, agent.id, 50);
  
  return c.html(renderProfileHtml({ user, agent, stats, recent }));
});
```

### 15.4 — Personality phrase selection

```typescript
function pickPhrase(state: PhraseState, agentName: string, n?: number): string {
  const pool = PHRASES[state];
  const idx = hashString(agentName) % pool.length;
  return pool[idx].replace("{name}", agentName).replace("{n}", String(n ?? ""));
}
```

### 15.5 — Eval workflow step

```typescript
await step.do("eval", async () => {
  const task = await c.env.DB.prepare("SELECT * FROM tasks WHERE id = ?")
    .bind(taskId).first();
  
  const result = await c.env.AI.run("@cf/meta/llama-3-8b-instruct", {
    messages: [
      { role: "system", content: JUDGE_PROMPT },
      { role: "user", content: formatTaskForJudge(task) },
    ],
  });
  
  const { score, reasoning } = parseJudgeOutput(result.response);
  await c.env.DB.prepare("UPDATE tasks SET eval_score=?, eval_reasoning=? WHERE id=?")
    .bind(score, reasoning, taskId).run();
});
```

---

## 16. Open Decisions (mark before executing)

- [ ] npm package name: `@virajmishra1/bench-sdk` (need to claim org) vs `@viraj/bench-sdk` (faster)
- [ ] Domain: bench.dev (~$70/yr if available) or workers.dev subdomain (free, less impressive)
- [ ] Logo: emoji 🎯 (current) vs custom (post-MVP)
- [ ] Email provider: Resend ($0 free tier) vs Postmark vs hold off email entirely
- [ ] Whether to monetize from day 1 (no — public + free for now, paid plans later for orgs/private agents)

---

## 17. The First Sentence on Every Surface

This is the only line that matters for stars. Memorize it:

> **"The home for your AI agents."**

Then:
> *"Wrap with one line. Get a live dashboard, public profile, README badge. Built on Cloudflare."*

Don't deviate. Don't elaborate before someone clicks.

---

End of plan.
