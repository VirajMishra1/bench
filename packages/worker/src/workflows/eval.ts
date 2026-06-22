import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../types";

export interface EvalParams {
  task_id: string;
}

/**
 * EvalWorkflow — LLM-as-judge scoring for a finished task.
 *
 * Phase G fills this in:
 *   1. Load task input/output from D1
 *   2. Call Workers AI Llama 3 8B with judge prompt
 *   3. Parse {score, reasoning}, write back to tasks.eval_score
 *   4. Bump agents.avg_eval_score
 *   5. Push update event to AgentDO
 *
 * For now: skeleton so wrangler.jsonc binding resolves.
 */
export class EvalWorkflow extends WorkflowEntrypoint<Env, EvalParams> {
  async run(_event: WorkflowEvent<EvalParams>, step: WorkflowStep) {
    await step.do("noop", async () => ({ pending: true }));
    return { ok: true };
  }
}
