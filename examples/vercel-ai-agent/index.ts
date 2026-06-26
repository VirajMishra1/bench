/**
 * Vercel AI SDK agent — instrumented with Bench.
 *
 * Shows how to wrap a Vercel AI SDK streamText / generateText
 * flow with Bench observability. Tracks each generation as a
 * task with token cost.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/vercel-ai-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "vercel-ai-agent",
  displayName: "Vercel AI SDK Agent",
});

async function generateWithTools(prompt: string) {
  return agent.task("generate", { prompt }, async (t) => {
    // Simulate generateText with tool calls
    const generation = await t.subtask("llm-generate", { prompt }, async (s) => {
      await sleep(600 + Math.random() * 800);
      s.cost(0.005);
      s.log("model", "claude-sonnet-4-20250514");
      s.log("tokens_in", 450);
      s.log("tokens_out", 320);
      return {
        text: `Response to: ${prompt}`,
        toolCalls: [{ name: "web_search", args: { query: prompt } }],
      };
    });

    // Execute tool calls
    for (const tc of generation.toolCalls) {
      await t.subtask("tool-exec", tc, async (s) => {
        await sleep(200 + Math.random() * 400);
        s.log("tool", tc.name);
        s.cost(0.001);
        return { result: `Tool result for ${tc.name}` };
      });
    }

    // Final generation with tool results
    const final = await t.subtask("llm-final", { context: generation.text }, async (s) => {
      await sleep(400 + Math.random() * 500);
      s.cost(0.003);
      s.log("tokens_out", 180);
      return `Final answer: ${generation.text}`;
    });

    t.metadata({ model: "claude-sonnet-4-20250514", tool_calls: generation.toolCalls.length });
    return final;
  });
}

async function streamChat(messages: string[]) {
  return agent.task("stream-chat", { messages }, async (t) => {
    await sleep(800 + Math.random() * 1000);
    t.cost(0.006);
    t.log("model", "claude-sonnet-4-20250514");
    t.log("chunks_streamed", 24);
    t.metadata({ turns: messages.length });
    return "Streamed response complete";
  });
}

async function main() {
  console.log("Vercel AI SDK Agent — sending telemetry to Bench...\n");

  await generateWithTools("What is the current state of AI regulation in the EU?");
  console.log("  generate 1 done");

  await generateWithTools("Summarize the key points of the AI Act");
  console.log("  generate 2 done");

  await streamChat(["Hello", "Tell me about AI safety", "What are the main risks?"]);
  console.log("  stream-chat done");

  await agent.flush();
  console.log("\nDone. Check dashboard for vercel-ai-agent.");
}

main().catch(console.error);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
