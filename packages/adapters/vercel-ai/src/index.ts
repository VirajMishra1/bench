import type { Agent } from "@virajmishra1/bench-sdk";

/**
 * Wrap a single Vercel AI SDK call (generateText / streamText / generateObject)
 * with Bench instrumentation.
 *
 * Vercel's AI SDK doesn't expose a single client object — every helper is a
 * standalone function. So instead of `wrapClient(c)`, we expose `track(bench, fn)`
 * that wraps the call site.
 *
 * @example
 *   import { generateText } from "ai";
 *   import { observe } from "@virajmishra1/bench-sdk";
 *   import { track } from "@virajmishra1/bench-vercel-ai";
 *
 *   const bench = observe({ apiKey: process.env.BENCH_KEY, agent: "my-agent" });
 *
 *   const result = await track(bench, "summarize", () =>
 *     generateText({
 *       model: anthropic("claude-sonnet-4-6"),
 *       prompt: "summarize: ...",
 *     })
 *   );
 */
export async function track<T extends VercelAIResult>(
  bench: Agent,
  taskName: string,
  call: () => Promise<T>,
  opts: { input?: unknown; pricePerMTok?: { input: number; output: number } } = {},
): Promise<T> {
  return bench.task(taskName, opts.input ?? null, async (task) => {
    const result = await call();
    const usage = result?.usage;
    if (usage) {
      task.log("usage", usage);
      if (opts.pricePerMTok) {
        const inTok = usage.promptTokens ?? 0;
        const outTok = usage.completionTokens ?? 0;
        const cost =
          (inTok / 1_000_000) * opts.pricePerMTok.input +
          (outTok / 1_000_000) * opts.pricePerMTok.output;
        if (cost > 0) task.cost(cost);
      }
    }
    if (result?.finishReason) {
      task.log("finish_reason", result.finishReason);
    }
    return result;
  });
}

/**
 * Drop-in helpers that wrap the canonical Vercel AI SDK calls.
 *
 * Pass `bench` as the first arg, then the same args you would have passed.
 *
 * @example
 *   await wrappedGenerateText(bench, "answer", {
 *     model: anthropic("claude-sonnet-4-6"),
 *     prompt: "what's 2+2?",
 *   });
 */
export async function wrappedGenerateText(bench: Agent, taskName: string, args: any): Promise<any> {
  const { generateText } = await dynImport("ai");
  return track(bench, taskName, () => generateText(args), { input: shortInput(args) });
}

export async function wrappedStreamText(bench: Agent, taskName: string, args: any): Promise<any> {
  const { streamText } = await dynImport("ai");
  return bench.task(taskName, shortInput(args), async (task) => {
    const stream = streamText(args);
    // Surface finish info when consumer awaits the stream
    stream.finishReason?.then?.((r: string) => task.log("finish_reason", r));
    stream.usage?.then?.((u: any) => {
      if (u) task.log("usage", u);
    });
    return stream;
  });
}

export async function wrappedGenerateObject(bench: Agent, taskName: string, args: any): Promise<any> {
  const { generateObject } = await dynImport("ai");
  return track(bench, taskName, () => generateObject(args), { input: shortInput(args) });
}

// ── helpers ────────────────────────────────────────────────────────

interface VercelAIResult {
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  finishReason?: string;
}

async function dynImport(spec: string): Promise<any> {
  return (await Function(`return import("${spec}")`)()) as any;
}

function shortInput(args: any): any {
  if (!args) return null;
  const out: any = {};
  if (args.model) out.model = String(args.model).slice(0, 80);
  if (typeof args.prompt === "string") {
    out.prompt = args.prompt.length > 400 ? args.prompt.slice(0, 400) + "…" : args.prompt;
  }
  if (Array.isArray(args.messages)) {
    out.messages = args.messages.map((m: any) => ({
      role: m.role,
      content: typeof m.content === "string"
        ? (m.content.length > 400 ? m.content.slice(0, 400) + "…" : m.content)
        : "[non-text content]",
    }));
  }
  if (args.schema) out.schema = "[schema]";
  return out;
}
