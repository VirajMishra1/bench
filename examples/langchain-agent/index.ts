/**
 * LangChain agent — instrumented with Bench.
 *
 * Shows how to wrap a LangChain ReAct agent's tool calls
 * with Bench observability. Each tool invocation becomes
 * a subtask with cost tracking.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/langchain-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "langchain-react",
  displayName: "LangChain ReAct Agent",
});

async function runReActAgent(query: string) {
  return agent.task("react-loop", { query }, async (t) => {
    // Step 1: LLM decides which tool to call
    const plan = await t.subtask("llm-plan", { query }, async (s) => {
      await sleep(400 + Math.random() * 600);
      s.cost(0.003);
      s.log("model", "gpt-4o");
      return { tool: "search", args: { q: query } };
    });

    // Step 2: Execute the tool
    const toolResult = await t.subtask("tool-call", plan, async (s) => {
      await sleep(300 + Math.random() * 500);
      s.log("tool", plan.tool);
      s.cost(0.001);
      return { results: [`Result for: ${query}`], sources: 3 };
    });

    // Step 3: LLM synthesizes final answer
    const answer = await t.subtask("llm-synthesize", { toolResult }, async (s) => {
      await sleep(500 + Math.random() * 700);
      s.cost(0.004);
      s.log("tokens_out", 280);
      return `Synthesized answer for: ${query}`;
    });

    t.metadata({ tools_used: 1, model: "gpt-4o", total_sources: toolResult.sources });
    return answer;
  });
}

async function main() {
  console.log("LangChain ReAct Agent — sending telemetry to Bench...\n");

  await runReActAgent("What are the latest advances in quantum computing?");
  console.log("  query 1 done");

  await runReActAgent("Compare transformer and mamba architectures");
  console.log("  query 2 done");

  await runReActAgent("Explain RLHF in simple terms");
  console.log("  query 3 done");

  await agent.flush();
  console.log("\nDone. Check dashboard for langchain-react agent.");
}

main().catch(console.error);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
