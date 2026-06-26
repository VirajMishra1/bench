/**
 * CrewAI-style multi-agent crew — instrumented with Bench.
 *
 * Shows how to instrument a crew of specialized agents where
 * each agent's work is a subtask of the overall crew mission.
 *
 * Run: BENCH_KEY=bk_xxx npx tsx examples/crewai-agent/index.ts
 */
import { observe } from "@virajmishra1/bench-sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "crewai-research-crew",
  displayName: "CrewAI Research Crew",
});

async function runCrew(topic: string) {
  return agent.task("crew-mission", { topic }, async (t) => {
    // Agent 1: Researcher
    const research = await t.subtask("researcher", { role: "researcher", topic }, async (s) => {
      await sleep(800 + Math.random() * 1000);
      s.log("sources_found", 7);
      s.cost(0.006);
      s.metadata({ role: "Senior Research Analyst" });
      return {
        findings: [`Key finding about ${topic}`, "Supporting data point", "Trend analysis"],
        sources: 7,
      };
    });

    // Agent 2: Writer
    const draft = await t.subtask("writer", { role: "writer", findings: research.findings }, async (s) => {
      await sleep(600 + Math.random() * 800);
      s.log("word_count", 850);
      s.cost(0.008);
      s.metadata({ role: "Content Strategist" });
      return {
        title: `Analysis: ${topic}`,
        body: `Comprehensive analysis of ${topic} based on ${research.sources} sources.`,
        word_count: 850,
      };
    });

    // Agent 3: Editor
    const final = await t.subtask("editor", { role: "editor", draft }, async (s) => {
      await sleep(400 + Math.random() * 500);
      s.log("revisions", 3);
      s.cost(0.004);
      s.metadata({ role: "Quality Editor" });
      return {
        title: draft.title,
        body: draft.body + " [edited]",
        quality_score: 0.92,
      };
    });

    t.metadata({ agents_used: 3, total_sources: research.sources, quality: final.quality_score });
    return final;
  });
}

async function main() {
  console.log("CrewAI Research Crew — sending telemetry to Bench...\n");

  await runCrew("The future of autonomous AI agents");
  console.log("  crew mission 1 done");

  await runCrew("Edge computing vs cloud for LLM inference");
  console.log("  crew mission 2 done");

  await agent.flush();
  console.log("\nDone. Check dashboard for crewai-research-crew agent.");
}

main().catch(console.error);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
