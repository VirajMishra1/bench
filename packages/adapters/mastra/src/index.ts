import type { Agent as BenchAgent } from "@virajmishra1/bench-sdk";

/**
 * Minimal structural type for a Mastra Agent. We don't import @mastra/core
 * directly so consumers can pin whatever version they want — and so this
 * package keeps a zero-runtime-dep footprint.
 */
export interface MastraAgentLike {
  name?: string;
  generate(input: unknown, opts?: unknown): Promise<MastraGenerateResult>;
  stream?(input: unknown, opts?: unknown): Promise<MastraStreamResult>;
  tools?: Record<string, MastraToolLike>;
}

export interface MastraGenerateResult {
  text?: string;
  toolCalls?: Array<{ toolName: string; args?: unknown; result?: unknown }>;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  finishReason?: string;
}

export interface MastraStreamResult {
  textStream?: AsyncIterable<string>;
  usage?: Promise<MastraGenerateResult["usage"]>;
}

export interface MastraToolLike {
  id?: string;
  execute(args: unknown, ctx?: unknown): Promise<unknown>;
}

export interface WrapOptions {
  /** Override the auto-detected task name. Default: `agent.<name>.generate`. */
  taskName?: string;
  /** Capture the full input payload as Bench task input. Default: true. */
  captureInput?: boolean;
  /** Capture the full output payload as Bench task output. Default: true. */
  captureOutput?: boolean;
  /** Per-1M-token pricing override for cost tracking. */
  pricePerMTok?: { input: number; output: number };
}

/**
 * Wrap a Mastra Agent so every `.generate()` / `.stream()` call becomes a
 * Bench task, and every tool execution becomes a Bench subtask.
 *
 * @example
 *   import { Agent } from "@mastra/core";
 *   import { observe } from "@virajmishra1/bench-sdk";
 *   import { wrapAgent } from "@virajmishra1/bench-mastra";
 *
 *   const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
 *   const agent = wrapAgent(new Agent({ name: "researcher", ... }), bench);
 *
 *   await agent.generate("research the OTLP spec"); // → Bench task
 */
export function wrapAgent<T extends MastraAgentLike>(
  agent: T,
  bench: BenchAgent,
  opts: WrapOptions = {},
): T {
  const captureInput = opts.captureInput ?? true;
  const captureOutput = opts.captureOutput ?? true;
  const name = opts.taskName ?? `agent.${agent.name ?? "mastra"}.generate`;

  // Wrap every tool so tool calls show up as subtasks of the parent generate()
  if (agent.tools) {
    for (const key of Object.keys(agent.tools)) {
      agent.tools[key] = wrapTool(agent.tools[key], bench, key);
    }
  }

  const originalGenerate = agent.generate.bind(agent);
  agent.generate = (async (input: unknown, callOpts?: unknown) => {
    return bench.task(
      name,
      captureInput ? scrub(input) : null,
      async (task) => {
        const result = await originalGenerate(input, callOpts);
        recordUsage(task, result, opts.pricePerMTok);
        return captureOutput ? result : { finishReason: result?.finishReason };
      },
    );
  }) as T["generate"];

  if (typeof agent.stream === "function") {
    const originalStream = agent.stream.bind(agent);
    agent.stream = (async (input: unknown, callOpts?: unknown) => {
      return bench.task(
        `${name}.stream`,
        captureInput ? scrub(input) : null,
        async (task) => {
          const result = await originalStream(input, callOpts);
          if (result.usage) {
            try {
              const usage = await result.usage;
              if (usage) {
                task.log("usage", usage);
                applyCost(task, usage, opts.pricePerMTok);
              }
            } catch {
              // Streaming may finish before usage resolves — non-fatal.
            }
          }
          return result;
        },
      );
    }) as T["stream"];
  }

  return agent;
}

/**
 * Wrap a single Mastra tool so each `.execute()` call becomes a Bench task.
 * If a parent Bench task is active (i.e. called inside an agent.generate),
 * it nests as a subtask automatically because `bench.task` honors the
 * AsyncLocalStorage parent context.
 */
export function wrapTool<T extends MastraToolLike>(
  tool: T,
  bench: BenchAgent,
  toolName?: string,
): T {
  const label = `tool.${toolName ?? tool.id ?? "anonymous"}`;
  const original = tool.execute.bind(tool);
  tool.execute = (async (args: unknown, ctx?: unknown) => {
    return bench.task(label, scrub(args), async () => original(args, ctx));
  }) as T["execute"];
  return tool;
}

function recordUsage(
  task: { log: (k: string, v: unknown) => void; cost: (n: number) => void },
  result: MastraGenerateResult,
  pricing: WrapOptions["pricePerMTok"],
): void {
  if (result?.usage) {
    task.log("usage", result.usage);
    applyCost(task, result.usage, pricing);
  }
  if (result?.finishReason) task.log("finish_reason", result.finishReason);
  if (result?.toolCalls?.length) task.log("tool_calls", result.toolCalls.length);
}

function applyCost(
  task: { cost: (n: number) => void },
  usage: NonNullable<MastraGenerateResult["usage"]>,
  pricing: WrapOptions["pricePerMTok"],
): void {
  if (!pricing) return;
  const inTok = usage.promptTokens ?? 0;
  const outTok = usage.completionTokens ?? 0;
  const cost = (inTok / 1_000_000) * pricing.input + (outTok / 1_000_000) * pricing.output;
  if (cost > 0) task.cost(cost);
}

/**
 * Trim large fields from inputs so we don't ship huge prompts on every task.
 * Strings >1KB are truncated. Objects pass through.
 */
function scrub(input: unknown): unknown {
  if (typeof input === "string") {
    return input.length > 1024 ? input.slice(0, 1024) + "…" : input;
  }
  return input;
}
