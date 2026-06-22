/**
 * Personality copy — Bench has voice, not corporate tone.
 * Selects phrase based on agent state, seeded by name for consistency.
 */

const EMPTY = [
  "Empty. For now.",
  "No events yet. Try one — we'll watch.",
  "Quiet here. Send something through.",
];

const HOT_STREAK = [
  "{name} is cooking. Don't touch anything.",
  "{name} is on a roll. Whatever you're doing — keep doing it.",
  "Big hour for {name}. Receipts attached.",
];

const COLD_STREAK = [
  "{name} is going through it today.",
  "Rough morning for {name}. Want to talk about it?",
  "{name} is taking some L's. Worth a look.",
];

const FIRST_RUN = [
  "First event in. We see you.",
  "{name} just shipped its first task.",
  "First task in the books for {name}.",
];

const HIGH_COST = [
  "{name} is burning $ per task. Worth a look.",
  "{name} is the expensive one this hour.",
];

const STEADY = [
  "{name} is steady. Doing its job.",
  "{name} is quietly working.",
  "Nothing to report. {name} is fine.",
];

interface StatsInput {
  total_runs?: number;
  success_runs?: number;
  success_rate?: number;
  total_cost_usd?: number;
  recent_events?: Array<{ kind: string; status?: string }>;
}

export function pickPersonality(stats: StatsInput, agentName: string): string {
  const runs = stats.total_runs ?? 0;
  const rate = stats.success_rate ?? 0;
  const cost = stats.total_cost_usd ?? 0;
  const recent = stats.recent_events ?? [];

  let pool = STEADY;

  if (runs === 0) pool = EMPTY;
  else if (runs === 1) pool = FIRST_RUN;
  else if (rate < 0.5 && runs >= 5) pool = COLD_STREAK;
  else if (rate > 0.9 && runs >= 5) pool = HOT_STREAK;
  else if (cost / Math.max(runs, 1) > 0.1) pool = HIGH_COST;

  const idx = hashString(agentName) % pool.length;
  return pool[idx].replace(/\{name\}/g, agentName);
}

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
