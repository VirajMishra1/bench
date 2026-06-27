import type { Agent } from "@virajmishra1/bench-sdk";

/**
 * Per-model pricing in USD per 1M tokens.
 * Updated for Claude 4.x family (2026). Override via `priceTable` opt.
 */
const DEFAULT_PRICES: Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }> = {
  "claude-opus-4-8":    { input: 15,    output: 75, cacheRead: 1.50, cacheWrite: 18.75 },
  "claude-opus-4-7":    { input: 15,    output: 75, cacheRead: 1.50, cacheWrite: 18.75 },
  "claude-sonnet-4-6":  { input: 3,     output: 15, cacheRead: 0.30, cacheWrite: 3.75 },
  "claude-haiku-4-5":   { input: 0.80,  output: 4,  cacheRead: 0.08, cacheWrite: 1.00 },
  "claude-fable-5":     { input: 0.25,  output: 1.25, cacheRead: 0.03, cacheWrite: 0.30 },
};

export interface WrapOptions {
  /** Override the model→price map. Useful when Anthropic ships a new SKU before this adapter updates. */
  priceTable?: Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }>;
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
        const cost = computeCost(prices, params.model, result?.usage);
        if (cost) task.cost(cost);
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
}

function computeCost(
  prices: Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }>,
  model: string,
  usage: UsageShape | undefined,
): number {
  if (!usage || !model) return 0;
  const p = prices[model];
  if (!p) return 0;

  const inp = (usage.input_tokens ?? 0) / 1_000_000;
  const out = (usage.output_tokens ?? 0) / 1_000_000;
  const cr = (usage.cache_read_input_tokens ?? 0) / 1_000_000;
  const cw = (usage.cache_creation_input_tokens ?? 0) / 1_000_000;

  return (
    inp * p.input +
    out * p.output +
    cr * (p.cacheRead ?? p.input * 0.1) +
    cw * (p.cacheWrite ?? p.input * 1.25)
  );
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
