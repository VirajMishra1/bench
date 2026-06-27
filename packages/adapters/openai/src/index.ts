import type { Agent } from "@virajmishra1/bench-sdk";

/**
 * Per-model pricing in USD per 1M tokens.
 * Covers GPT-4o, GPT-4.1, o-series, GPT-3.5. Override via `priceTable` opt.
 */
const DEFAULT_PRICES: Record<string, { input: number; output: number; cachedInput?: number }> = {
  "gpt-4o":                  { input: 2.50,  output: 10.00, cachedInput: 1.25 },
  "gpt-4o-mini":             { input: 0.15,  output: 0.60,  cachedInput: 0.075 },
  "gpt-4.1":                 { input: 2.00,  output: 8.00,  cachedInput: 0.50 },
  "gpt-4.1-mini":            { input: 0.40,  output: 1.60,  cachedInput: 0.10 },
  "gpt-4.1-nano":            { input: 0.10,  output: 0.40,  cachedInput: 0.025 },
  "gpt-4-turbo":             { input: 10.00, output: 30.00 },
  "gpt-3.5-turbo":           { input: 0.50,  output: 1.50 },
  "o1":                      { input: 15.00, output: 60.00, cachedInput: 7.50 },
  "o1-mini":                 { input: 1.10,  output: 4.40,  cachedInput: 0.55 },
  "o3":                      { input: 10.00, output: 40.00, cachedInput: 2.50 },
  "o3-mini":                 { input: 1.10,  output: 4.40,  cachedInput: 0.55 },
  "o4-mini":                 { input: 1.10,  output: 4.40,  cachedInput: 0.275 },
};

export interface WrapOptions {
  /** Override the model→price map for new/custom SKUs. */
  priceTable?: Record<string, { input: number; output: number; cachedInput?: number }>;
  /** Task-name extractor. Default: "chat.completions ({model})". */
  taskName?: (method: string, params: any) => string;
  /** Whether to capture the full messages array as task input. Default: true. */
  captureInput?: boolean;
  /** Whether to capture the full response as task output. Default: true. */
  captureOutput?: boolean;
}

/**
 * Wrap an OpenAI SDK client so every call becomes a Bench task.
 *
 * @example
 *   import OpenAI from "openai";
 *   import { observe } from "@virajmishra1/bench-sdk";
 *   import { wrapOpenAI } from "@virajmishra1/bench-openai";
 *
 *   const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
 *   const client = wrapOpenAI(new OpenAI(), bench);
 *
 *   // Every call is now a traced Bench task
 *   await client.chat.completions.create({ model: "gpt-4o", messages: [...] });
 */
export function wrapOpenAI<T extends OpenAIShape>(client: T, bench: Agent, opts: WrapOptions = {}): T {
  const prices = { ...DEFAULT_PRICES, ...(opts.priceTable ?? {}) };
  const captureInput = opts.captureInput ?? true;
  const captureOutput = opts.captureOutput ?? true;
  const taskNameFn = opts.taskName ?? defaultTaskName;

  // Intercept chat.completions.create
  if (client.chat?.completions && typeof client.chat.completions.create === "function") {
    const original = client.chat.completions.create.bind(client.chat.completions);
    client.chat.completions.create = ((params: any, ...rest: any[]) => {
      const name = taskNameFn("chat.completions.create", params);
      return bench.task(name, captureInput ? scrubInput(params) : { model: params.model }, async (task) => {
        const result = await original(params, ...rest);
        const cost = computeCost(prices, params.model, result?.usage);
        if (cost) task.cost(cost);
        if (result?.usage) task.log("usage", result.usage);
        return captureOutput ? result : { id: result?.id, finish_reason: result?.choices?.[0]?.finish_reason };
      });
    }) as typeof client.chat.completions.create;
  }

  // Intercept responses.create (Responses API — gpt-4o+)
  if (client.responses && typeof client.responses.create === "function") {
    const original = client.responses.create.bind(client.responses);
    client.responses.create = ((params: any, ...rest: any[]) => {
      const name = taskNameFn("responses.create", params);
      return bench.task(name, captureInput ? { model: params.model, input: shortenText(params.input) } : { model: params.model }, async (task) => {
        const result = await original(params, ...rest);
        const cost = computeCost(prices, params.model, result?.usage);
        if (cost) task.cost(cost);
        if (result?.usage) task.log("usage", result.usage);
        return captureOutput ? result : { id: result?.id };
      });
    }) as typeof client.responses.create;
  }

  // Intercept embeddings.create
  if (client.embeddings && typeof client.embeddings.create === "function") {
    const original = client.embeddings.create.bind(client.embeddings);
    client.embeddings.create = ((params: any, ...rest: any[]) => {
      const name = taskNameFn("embeddings.create", params);
      return bench.task(name, { model: params.model }, async (task) => {
        const result = await original(params, ...rest);
        const cost = computeCost(prices, params.model, result?.usage);
        if (cost) task.cost(cost);
        if (result?.usage) task.log("usage", result.usage);
        return captureOutput ? result : { model: result?.model };
      });
    }) as typeof client.embeddings.create;
  }

  return client;
}

function defaultTaskName(method: string, params: any): string {
  return params?.model ? `${method} (${params.model})` : method;
}

interface UsageShape {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

function computeCost(
  prices: Record<string, { input: number; output: number; cachedInput?: number }>,
  model: string,
  usage: UsageShape | undefined,
): number {
  if (!usage || !model) return 0;
  // Match by prefix (e.g. "gpt-4o-2024-11-20" → "gpt-4o")
  const key = Object.keys(prices).find((k) => model === k || model.startsWith(k + "-")) ?? model;
  const p = prices[key];
  if (!p) return 0;

  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const nonCached = (usage.prompt_tokens ?? 0) - cached;
  const out = usage.completion_tokens ?? 0;

  return (
    (nonCached / 1_000_000) * p.input +
    (cached / 1_000_000) * (p.cachedInput ?? p.input * 0.5) +
    (out / 1_000_000) * p.output
  );
}

function scrubInput(params: any): any {
  if (!params || typeof params !== "object") return params;
  const out: any = { model: params.model };
  if (Array.isArray(params.messages)) {
    out.messages = params.messages.map((m: any) => ({
      role: m.role,
      content: typeof m.content === "string"
        ? shortenText(m.content)
        : Array.isArray(m.content)
          ? m.content.map((b: any) => b?.type === "text" ? { ...b, text: shortenText(b.text) } : b)
          : m.content,
    }));
  }
  if (typeof params.system === "string") out.system = shortenText(params.system);
  if (params.tools) out.tools = `[${params.tools.length} tools]`;
  if (params.response_format) out.response_format = params.response_format;
  return out;
}

function shortenText(s: string | undefined): string | undefined {
  if (!s) return s;
  return s.length > 400 ? s.slice(0, 400) + "…" : s;
}

// Minimal structural typing — no runtime dependency on the openai package
interface OpenAIShape {
  chat?: { completions?: { create: (...args: any[]) => any } };
  responses?: { create: (...args: any[]) => any };
  embeddings?: { create: (...args: any[]) => any };
}
