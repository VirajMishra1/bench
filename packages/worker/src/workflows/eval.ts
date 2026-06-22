import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env, TaskRow } from "../types";

export interface EvalParams {
  task_id: string;
  agent_id: string;
}

const JUDGE_SYSTEM = `You are an evaluator. Given a task an AI agent attempted, output a JSON object with two fields:
  "score" — a number 0.0 to 1.0 indicating how useful the agent's output was
  "reasoning" — one short sentence justifying the score

Score guidelines:
  1.0 — fully solved, accurate, no caveats
  0.7-0.9 — mostly correct, minor gaps
  0.4-0.6 — partial, useful but incomplete
  0.1-0.3 — attempted but wrong / unhelpful
  0.0 — wrong, harmful, or failed

Respond ONLY with the JSON object. No prose, no markdown fence.`;

export class EvalWorkflow extends WorkflowEntrypoint<Env, EvalParams> {
  async run(event: WorkflowEvent<EvalParams>, step: WorkflowStep) {
    const { task_id, agent_id } = event.payload;

    // ── 1. Load task ─────────────────────────────────────────────
    const task = await step.do(
      "load-task",
      { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" } },
      async () => {
        const row = await this.env.DB
          .prepare("SELECT * FROM tasks WHERE id = ?")
          .bind(task_id)
          .first<TaskRow>();
        if (!row) throw new Error(`task ${task_id} not found`);
        return row;
      },
    );

    // Skip eval if already scored (e.g. retried workflow)
    if (task.eval_score != null) return { skipped: true, task_id };

    // ── 2. Call LLM judge ────────────────────────────────────────
    const judged = await step.do(
      "judge",
      { retries: { limit: 3, delay: "3 seconds", backoff: "exponential" } },
      async () => {
        const userMsg = formatTaskForJudge(task);
        const result: any = await this.env.AI.run(
          this.env.JUDGE_MODEL as any,
          {
            messages: [
              { role: "system", content: JUDGE_SYSTEM },
              { role: "user", content: userMsg },
            ],
          },
        );

        const raw =
          typeof result === "string"
            ? result
            : typeof result?.response === "string"
              ? result.response
              : typeof result?.choices?.[0]?.message?.content === "string"
                ? result.choices[0].message.content
                : JSON.stringify(result);

        return parseJudgeOutput(raw);
      },
    );

    // ── 3. Write back ────────────────────────────────────────────
    await step.do("persist", async () => {
      await this.env.DB
        .prepare("UPDATE tasks SET eval_score = ?, eval_reasoning = ? WHERE id = ?")
        .bind(judged.score, judged.reasoning, task_id)
        .run();

      // Recompute agent avg_eval_score from last 200 scored tasks
      const avg = await this.env.DB
        .prepare(
          `SELECT AVG(eval_score) AS avg
             FROM (SELECT eval_score FROM tasks
                   WHERE agent_id = ? AND eval_score IS NOT NULL
                   ORDER BY started_at DESC LIMIT 200)`,
        )
        .bind(agent_id)
        .first<{ avg: number | null }>();

      if (avg?.avg != null) {
        await this.env.DB
          .prepare("UPDATE agents SET avg_eval_score = ? WHERE id = ?")
          .bind(avg.avg, agent_id)
          .run();
      }
    });

    return { task_id, score: judged.score };
  }
}

function formatTaskForJudge(t: TaskRow): string {
  const lines = [
    `Task name: ${t.name}`,
    `Status: ${t.status}`,
    `Duration: ${t.duration_ms ?? "?"}ms`,
  ];
  if (t.input) {
    lines.push("", "Input:", clip(t.input, 1500));
  }
  if (t.output) {
    lines.push("", "Output:", clip(t.output, 1500));
  }
  return lines.join("\n");
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "… [truncated]";
}

function parseJudgeOutput(raw: string): { score: number; reasoning: string } {
  // Strip optional markdown fence
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) s = fence[1];

  try {
    const parsed = JSON.parse(s);
    let score = Number(parsed.score);
    if (!Number.isFinite(score)) score = 0;
    score = Math.max(0, Math.min(1, score));
    const reasoning = String(parsed.reasoning ?? "").slice(0, 280);
    return { score, reasoning };
  } catch {
    // Fallback: extract first number 0-1 and use rest as reasoning
    const m = s.match(/(\d+(?:\.\d+)?)/);
    const score = m ? Math.max(0, Math.min(1, parseFloat(m[1]))) : 0;
    return { score, reasoning: s.slice(0, 280) || "judge returned unparseable output" };
  }
}
