import type { IngestEvent } from "./types";

export interface CompletionSummary {
  total: number;
  successes: number;
  costUsd: number;
  failures: IngestEvent[];
  taskIds: string[];
}

/**
 * D1 returns one change count per task-end UPDATE. Keep only completions whose
 * guarded UPDATE changed a row; retries and already-finished tasks report zero.
 */
export function selectAppliedTaskEnds(
  taskEnds: IngestEvent[],
  changeCounts: number[],
): IngestEvent[] {
  return taskEnds.filter((_, index) => (changeCounts[index] ?? 0) > 0);
}

export function summarizeCompletions(events: IngestEvent[]): CompletionSummary {
  const failures = events.filter((event) => event.status === "failed");
  return {
    total: events.length,
    successes: events.filter((event) => event.status === "success").length,
    costUsd: events.reduce((total, event) => total + (event.cost_usd ?? 0), 0),
    failures,
    taskIds: events.flatMap((event) => event.task_id ? [event.task_id] : []),
  };
}
