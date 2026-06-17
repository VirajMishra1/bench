# Example: Instrumented Agent

Minimal example showing how to instrument an agent with `@bench/sdk`.

```typescript
import { observe } from "@bench/sdk";

const agent = observe({
  apiKey: process.env.BENCH_KEY!,
  agent: "demo-agent",
});

async function answerQuestion(q: string) {
  return agent.task("answer", { question: q }, async (task) => {
    task.log("classifying", q);
    const kind = classify(q);

    task.log("classified", { kind });
    const answer = await respond(kind, q);

    task.cost(0.0012);
    return answer;
  });
}

await answerQuestion("what's the weather?");
await agent.flush();
```

Visit `https://bench.dev/@you/demo-agent` to see it live.
