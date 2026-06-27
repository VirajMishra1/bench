import type { IngestEvent } from "./types";

// Keys whose value is always sensitive regardless of content — redact
// outright rather than relying on a value-shape match.
const SECRET_KEY_PATTERN =
  /^(api[-_]?key|secret|password|passwd|token|access[-_]?token|refresh[-_]?token|authorization|auth|private[-_]?key|client[-_]?secret|ssn|social[-_]?security|credit[-_]?card|card[-_]?number|cvv)$/i;

// Known secret/token shapes that can appear inside otherwise-ordinary text
// (a prompt, a tool result, a log line) and PII shapes worth scrubbing before
// anything is written to D1 or the DO ring buffer.
const VALUE_PATTERNS: RegExp[] = [
  /sk-(ant-)?[A-Za-z0-9_-]{20,}/g, // OpenAI / Anthropic-style API keys
  /AKIA[0-9A-Z]{16}/g, // AWS access key id
  /gh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub tokens
  /xox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /Bearer\s+[A-Za-z0-9._-]{10,}/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, // email
  /\b\d{3}-\d{2}-\d{4}\b/g, // SSN
  /\b(?:\d[ -]?){13,19}\b/g, // credit-card-like digit runs
];

function redactString(s: string): string {
  let out = s;
  for (const pattern of VALUE_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
}

export function redactValue(input: unknown): unknown {
  if (typeof input === "string") return redactString(input);
  if (Array.isArray(input)) return input.map(redactValue);
  if (input !== null && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = SECRET_KEY_PATTERN.test(k) ? "[REDACTED]" : redactValue(v);
    }
    return out;
  }
  return input;
}

// Applied once, before any storage write (D1 tasks/events or the DO ring
// buffer) — every downstream consumer (replay, profile, stats, WS) then
// reads already-scrubbed content, so there's no second place this can leak.
export function redactEvent(e: IngestEvent): IngestEvent {
  return {
    ...e,
    input: e.input !== undefined ? redactValue(e.input) : e.input,
    output: e.output !== undefined ? redactValue(e.output) : e.output,
    data: e.data !== undefined ? redactValue(e.data) : e.data,
  };
}
