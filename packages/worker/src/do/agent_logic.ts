import type { IngestEvent } from "../types";

export type PrivacyFilter = {
  hideInputs?: boolean;
  hideOutputs?: boolean;
  hideEventData?: boolean;
};

// Scrub task input/output for a non-owner viewer. Mirrors the hide_inputs/
// hide_outputs filtering already applied to task rows in profile.ts — the DO
// has no notion of agent ownership itself, so callers (Worker routes, which
// do know the viewer and the agent's privacy flags) must pass the filter in.
export function filterEvent(e: IngestEvent, filter?: PrivacyFilter): IngestEvent {
  if (!filter?.hideInputs && !filter?.hideOutputs && !filter?.hideEventData) return e;
  return {
    ...e,
    input: filter.hideInputs ? undefined : e.input,
    output: filter.hideOutputs ? undefined : e.output,
    data: filter.hideEventData ? undefined : e.data,
  };
}
