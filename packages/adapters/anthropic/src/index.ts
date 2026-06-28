import type { Agent, CostDetails } from "@virajmishra1/bench-sdk";

/**
 * Per-model pricing in USD per 1M tokens.
 * Anthropic API standard/global list prices checked 2026-06-28.
 * Override via `priceTable` when a provider contract or new SKU differs.
 */
const PRICING_VERSION = "anthropic-api-standard-global-2026-06-28";
const PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

type ModelPrice = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
};

const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "claude-fable-5":     { input: 10, output: 50, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-mythos-5":    { input: 10, output: 50, cacheRead: 1, cacheWrite5m: 12.5, cacheWrite1h: 20 },
  "claude-opus-4-8":    { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-7":    { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-6":    { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-5":    { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  "claude-sonnet-4-6":  { input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, cacheWrite1h: 6 },
  "claude-sonnet-4-5":  { input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, cacheWrite1h: 6 },
  "claude-haiku-4-5":   { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
};

export interface WrapOptions {
  /** Override the model→price map. Useful when Anthropic ships a new SKU before this adapter updates. */
  priceTable?: Record<string, ModelPrice>;
  /** Task-name extractor. Default: "{method}" e.g. "messages.create". */
  taskName?: (method: string, params: any) => string;
  /** Whether to include the full messages array in the task input. Default: true. */
  captureInput?: boolean;
  /** Whether to include the full response in the task output. Default: true. */
  captureOutput?: boolean;
}

/**
 * Wrap an Anthropic SDK client so every call becomes a Bench task.
 *
 * @example
 *   import Anthropic from "@anthropic-ai/sdk";
 *   import { observe } from "@virajmishra1/bench-sdk";
 *   import { wrapAnthropic } from "@virajmishra1/bench-anthropic";
 *
 *   const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
 *   const client = wrapAnthropic(new Anthropic(), bench);
 *
 *   // Now every call is auto-instrumented
 *   await client.messages.create({ model: "claude-sonnet-4-6", messages: [...], max_tokens: 1024 });
 */
export function wrapAnthropic<T extends AnthropicShape>(client: T, bench: Agent, opts: WrapOptions = {}): T {
  const prices = { ...DEFAULT_PRICES, ...(opts.priceTable ?? {}) };
  const captureInput = opts.captureInput ?? true;
  const captureOutput = opts.captureOutput ?? true;
  const taskNameFn = opts.taskName ?? defaultTaskName;

  // Intercept messages.create
  if (client.messages && typeof client.messages.create === "function") {
    const original = client.messages.create.bind(client.messages);
    client.messages.create = ((params: any, ...rest: any[]) => {
      const name = taskNameFn("messages.create", params);
      return bench.task(name, captureInput ? scrubInput(params) : { model: params.model }, async (task) => {
        const result = await original(params, ...rest);
        const estimate = estimateAnthropicCost(params.model, result?.usage, prices);
        if (estimate) task.cost(estimate.amountUsd, estimate.details);
        if (result?.usage) {
          task.log("usage", result.usage);
        }
        return captureOutput ? result : { id: result?.id, stop_reason: result?.stop_reason };
      });
    }) as typeof client.messages.create;
  }

  // Intercept completions.create (legacy)
  if (client.completions && typeof client.completions.create === "function") {
    const original = client.completions.create.bind(client.completions);
    client.completions.create = ((params: any, ...rest: any[]) => {
      const name = taskNameFn("completions.create", params);
      return bench.task(name, captureInput ? scrubInput(params) : { model: params.model }, async (task) => {
        const result = await original(params, ...rest);
        if (result?.usage) task.log("usage", result.usage);
        return captureOutput ? result : { id: result?.id, stop_reason: result?.stop_reason };
      });
    }) as typeof client.completions.create;
  }

  return client;
}

function defaultTaskName(method: string, params: any): string {
  return params?.model ? `${method} (${params.model})` : method;
}

interface UsageShape {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: {
    ephemeral_5m_input_tokens?: number;
    ephemeral_1h_input_tokens?: number;
  };
}

export function estimateAnthropicCost(
  model: string,
  usage: UsageShape | undefined,
  prices: Record<string, ModelPrice> = DEFAULT_PRICES,
): { amountUsd: number; details: CostDetails } | null {
  if (!usage || !model) return null;
  const key = Object.keys(prices).find(
    (candidate) => model === candidate || model.startsWith(`${candidate}-`),
  ) ?? model;
  const p = prices[key];
  if (!p) return null;

  const inputTokens = usage.input_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  const detailed5m = usage.cache_creation?.ephemeral_5m_input_tokens;
  const detailed1h = usage.cache_creation?.ephemeral_1h_input_tokens;
  const cacheWrite5mTokens = detailed5m
    ?? (detailed1h == null ? usage.cache_creation_input_tokens ?? 0 : 0);
  const cacheWrite1hTokens = detailed1h ?? 0;

  const amountUsd = (
    (inputTokens / 1_000_000) * p.input
    + (outputTokens / 1_000_000) * p.output
    + (cacheReadTokens / 1_000_000) * (p.cacheRead ?? p.input * 0.1)
    + (cacheWrite5mTokens / 1_000_000) * (p.cacheWrite5m ?? p.input * 1.25)
    + (cacheWrite1hTokens / 1_000_000) * (p.cacheWrite1h ?? p.input * 2)
  );
  return {
    amountUsd,
    details: {
      source: "estimated",
      provider: "anthropic",
      model,
      pricing_version: PRICING_VERSION,
      pricing_url: PRICING_URL,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cache_read_input_tokens: cacheReadTokens,
      cache_write_5m_input_tokens: cacheWrite5mTokens,
      cache_write_1h_input_tokens: cacheWrite1hTokens,
    },
  };
}

/**
 * Trim the largest fields (large message contents) from the captured input.
 * Keeps shape recognizable without blowing the event payload size.
 */
function scrubInput(params: any): any {
  if (!params || typeof params !== "object") return params;
  const out: any = { ...params };

  if (Array.isArray(params.messages)) {
    out.messages = params.messages.map((m: any) => ({
      role: m.role,
      content: shortenContent(m.content),
    }));
  }
  if (typeof params.system === "string" && params.system.length > 400) {
    out.system = params.system.slice(0, 400) + "…";
  }
  return out;
}

function shortenContent(c: any): any {
  if (typeof c === "string") return c.length > 400 ? c.slice(0, 400) + "…" : c;
  if (Array.isArray(c)) {
    return c.map((block: any) => {
      if (block?.type === "text" && typeof block.text === "string" && block.text.length > 400) {
        return { ...block, text: block.text.slice(0, 400) + "…" };
      }
      return block;
    });
  }
  return c;
}

// Minimal structural typing — we don't depend on @anthropic-ai/sdk at runtime
interface AnthropicShape {
  messages?: { create: (...args: any[]) => any };
  completions?: { create: (...args: any[]) => any };
}
