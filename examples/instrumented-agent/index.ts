/**
 * Bench SDK — complete usage example.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/instrumented-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "demo-agent",
  displayName: "Demo Agent",
  model: "gpt-4o",
  framework: "custom",
  architecture: "ReAct",
  tools: ["web-search", "calculator"],
});

// ── Minimal usage ─────────────────────────────────────────────────────
async function answerQuestion(q: string): Promise<string> {
  return agent.task("answer", { question: q }, async (task) => {
    task.log("classifying", q.length > 50 ? "long" : "short");

    const answer = await fakeModelCall(q);

    task.cost(0.0012);
    task.metadata({ user_id: "u_123", env: "prod" });

    return answer;
  });
}

// ── Nested sub-tasks ──────────────────────────────────────────────────
async function deepResearch(topic: string): Promise<string> {
  return agent.task("research", { topic }, async (parent) => {
    // Step 1: search
    const chunks = await parent.subtask("search", { topic }, async (s) => {
      s.log("query", topic);
      const results = await fakeSearch(topic);
      s.cost(0.0003);
      return results;
    });

    // Step 2: summarize
    const summary = await parent.subtask("summarize", { chunks }, async (s) => {
      const text = await fakeSummarize(chunks);
      s.cost(0.0045);
      return text;
    });

    parent.metadata({ chunks_found: chunks.length });
    return summary;
  });
}

// ── Intentional failure ───────────────────────────────────────────────
async function scrapeLockedPage(url: string): Promise<void> {
  await agent.task("scrape", { url }, async (_task) => {
    throw new Error("403 Forbidden — page is locked");
  });
}

// ── Manual events ─────────────────────────────────────────────────────
agent.event("custom", { event: "session_start", session_id: "s_abc123" });

// ── Run everything ────────────────────────────────────────────────────
async function main() {
  await answerQuestion("What is the capital of France?");
  await answerQuestion("Summarize the last 10 years of AI progress in one paragraph.");
  await deepResearch("Cloudflare Durable Objects");

  // Failures are recorded automatically — no need for try/catch
  try {
    await scrapeLockedPage("https://locked.example.com");
  } catch {
    // the task.end with status=failed is already recorded
  }

  // Flush remaining events before process exits
  await agent.flush();
  console.log("Done. Visit: https://bench.virajmishratakehome.workers.dev/u/you/demo-agent");
}

main().catch(console.error);

// ── Fake helpers ──────────────────────────────────────────────────────
async function fakeModelCall(q: string): Promise<string> {
  await sleep(200 + Math.random() * 400);
  return `Answer to: ${q}`;
}

async function fakeSearch(_q: string): Promise<string[]> {
  await sleep(100 + Math.random() * 200);
  return ["result_a", "result_b", "result_c"];
}

async function fakeSummarize(chunks: string[]): Promise<string> {
  await sleep(300 + Math.random() * 600);
  return `Summary of ${chunks.length} chunks.`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
