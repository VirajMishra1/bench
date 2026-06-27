# @virajmishra1/bench-anthropic

> Auto-instrument the Anthropic SDK with Bench. One line.

```bash
npm install @virajmishra1/bench-anthropic @virajmishra1/bench-sdk @anthropic-ai/sdk
```

## Use it

```typescript
import Anthropic from "@anthropic-ai/sdk";
import { observe } from "@virajmishra1/bench-sdk";
import { wrapAnthropic } from "@virajmishra1/bench-anthropic";

const bench = observe({
  apiKey: process.env.BENCH_KEY,
  agent: "my-agent",
});

const client = wrapAnthropic(new Anthropic(), bench);

// Every call below is now a Bench task — with token-based cost auto-computed
const result = await client.messages.create({
  model: "claude-sonnet-4-6",
  max_tokens: 1024,
  messages: [{ role: "user", content: "what's 2+2?" }],
});
```

That's it. Open `bench.virajmishratakehome.workers.dev/dashboard` and watch your messages stream in with per-call cost, latency, and LLM-judge scores.

## What gets recorded

For each `messages.create` (and `completions.create`):

| Bench field | Source |
|---|---|
| `task.name` | `"messages.create (claude-sonnet-4-6)"` (configurable) |
| `task.input` | The messages + model + tool config (truncated if huge) |
| `task.output` | The full Anthropic response |
| `task.duration_ms` | Wall time end-to-end |
| `task.cost_usd` | Computed from `usage` × per-model pricing |
| `task.status` | `success` or `failed` (auto on throw) |

## Options

```typescript
wrapAnthropic(client, bench, {
  priceTable: { ... },        // override default Claude 4.x pricing
  taskName: (m, p) => "...",  // custom task names
  captureInput: false,         // skip recording inputs (PII / privacy)
  captureOutput: false,        // skip recording outputs
});
```

## License

MIT
