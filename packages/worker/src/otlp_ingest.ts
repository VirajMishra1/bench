import type { Context } from "hono";
import type { Env, IngestBody, IngestEvent } from "./types";
import { ingestHandler } from "./ingest";
import { readBoundedJsonRequest } from "./remote_invocation";

const MAX_OTLP_BYTES = 1024 * 1024;
const OPERATIONS = new Set([
  "chat",
  "create_agent",
  "embeddings",
  "execute_tool",
  "generate_content",
  "invoke_agent",
  "invoke_workflow",
  "retrieval",
  "text_completion",
]);

type OtlpAttribute = { key?: string; value?: Record<string, unknown> };

function anyValue(value: unknown): unknown {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, any>;
  if ("stringValue" in record) return String(record.stringValue);
  if ("intValue" in record) return Number(record.intValue);
  if ("doubleValue" in record) return Number(record.doubleValue);
  if ("boolValue" in record) return Boolean(record.boolValue);
  if (record.arrayValue?.values && Array.isArray(record.arrayValue.values)) {
    return record.arrayValue.values.map(anyValue);
  }
  if (record.kvlistValue?.values && Array.isArray(record.kvlistValue.values)) {
    return Object.fromEntries(
      record.kvlistValue.values
        .filter((entry: OtlpAttribute) => typeof entry?.key === "string")
        .map((entry: OtlpAttribute) => [entry.key, anyValue(entry.value)]),
    );
  }
  if ("bytesValue" in record) return String(record.bytesValue);
  return null;
}

function attributes(values: unknown): Record<string, unknown> {
  if (!Array.isArray(values)) return {};
  return Object.fromEntries(
    values
      .filter((entry: OtlpAttribute) => typeof entry?.key === "string")
      .map((entry: OtlpAttribute) => [entry.key, anyValue(entry.value)]),
  );
}

function slugify(value: unknown): string {
  const slug = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "otel-agent";
}

function nanoIso(value: unknown): string {
  try {
    const millis = BigInt(String(value)) / 1_000_000n;
    return new Date(Number(millis)).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function durationMs(start: unknown, end: unknown): number | undefined {
  try {
    const nanos = BigInt(String(end)) - BigInt(String(start));
    if (nanos < 0n) return undefined;
    return Number(nanos / 1_000_000n);
  } catch {
    return undefined;
  }
}

export function mapOtlpTraces(
  payload: unknown,
  fallbackAgent?: string,
): { body: IngestBody | null; rejectedSpans: number } {
  const root = payload && typeof payload === "object"
    ? payload as Record<string, any>
    : {};
  const resourceSpans = Array.isArray(root.resourceSpans) ? root.resourceSpans : [];
  const events: IngestEvent[] = [];
  const models = new Set<string>();
  const tools = new Set<string>();
  let framework: string | undefined;
  let displayName: string | undefined;
  let agentSlug = fallbackAgent ? slugify(fallbackAgent) : "";
  let rejectedSpans = 0;

  for (const resourceEntry of resourceSpans) {
    const resource = attributes(resourceEntry?.resource?.attributes);
    const resourceAgent = resource["gen_ai.agent.name"] ?? resource["service.name"];
    if (!agentSlug && resourceAgent) agentSlug = slugify(resourceAgent);
    if (!displayName && resourceAgent) displayName = String(resourceAgent).slice(0, 100);
    if (!framework && resource["service.name"]) framework = String(resource["service.name"]).slice(0, 60);

    const scopeSpans = Array.isArray(resourceEntry?.scopeSpans) ? resourceEntry.scopeSpans : [];
    for (const scopeEntry of scopeSpans) {
      if (!framework && scopeEntry?.scope?.name) {
        framework = String(scopeEntry.scope.name).slice(0, 60);
      }
      const spans = Array.isArray(scopeEntry?.spans) ? scopeEntry.spans : [];
      for (const span of spans) {
        const attrs = attributes(span?.attributes);
        const operation = String(attrs["gen_ai.operation.name"] ?? "");
        const spanId = typeof span?.spanId === "string" ? span.spanId : "";
        const traceId = typeof span?.traceId === "string" ? span.traceId : "";
        if (
          !OPERATIONS.has(operation)
          || !/^[a-fA-F0-9]{16}$/.test(spanId)
          || !/^[a-fA-F0-9]{32}$/.test(traceId)
        ) {
          rejectedSpans += 1;
          continue;
        }
        const model = attrs["gen_ai.request.model"] ?? attrs["gen_ai.response.model"];
        if (model) models.add(String(model).slice(0, 60));
        if (operation === "execute_tool" && attrs["gen_ai.tool.name"]) {
          tools.add(String(attrs["gen_ai.tool.name"]).slice(0, 60));
        }

        const taskId = `${traceId}:${spanId}`;
        const eventPrefix = `otlp:${traceId}:${spanId}`;
        const name = String(
          attrs["gen_ai.agent.name"]
          ?? attrs["gen_ai.tool.name"]
          ?? span?.name
          ?? operation,
        ).slice(0, 200);
        const startedAt = nanoIso(span?.startTimeUnixNano);
        const endedAt = nanoIso(span?.endTimeUnixNano);
        const status = Number(span?.status?.code) === 2 ? "failed" : "success";
        const input = attrs["gen_ai.input.messages"]
          ?? attrs["gen_ai.tool.call.arguments"]
          ?? undefined;
        const output = attrs["gen_ai.output.messages"]
          ?? attrs["gen_ai.tool.call.result"]
          ?? (span?.status?.message ? { message: span.status.message } : undefined);

        events.push({
          id: `${eventPrefix}:start`,
          task_id: taskId,
          kind: "task.start",
          ts: startedAt,
          name,
          input,
          data: {
            trace_id: traceId,
            span_id: spanId,
            gen_ai_operation: operation,
          },
        });
        events.push({
          id: `${eventPrefix}:end`,
          task_id: taskId,
          kind: "task.end",
          ts: endedAt,
          name,
          output,
          status,
          duration_ms: durationMs(span?.startTimeUnixNano, span?.endTimeUnixNano),
          data: {
            trace_id: traceId,
            span_id: spanId,
            gen_ai_operation: operation,
          },
        });
      }
    }
  }

  if (!events.length) return { body: null, rejectedSpans };
  return {
    body: {
      agent_slug: agentSlug || "otel-agent",
      display_name: displayName,
      model: models.size === 1 ? [...models][0] : undefined,
      framework,
      architecture: "OpenTelemetry GenAI",
      tools: [...tools],
      events,
    },
    rejectedSpans,
  };
}

export async function otlpTraceIngestHandler(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  if (c.req.header("content-encoding")) {
    return c.json({ message: "compressed OTLP payloads are not supported yet" }, 415);
  }
  const parsed = await readBoundedJsonRequest(c.req.raw, MAX_OTLP_BYTES);
  if (!parsed.ok) return c.json({ message: parsed.error }, parsed.status);

  const mapped = mapOtlpTraces(parsed.value, c.req.header("X-Bench-Agent"));
  if (!mapped.body) {
    return c.json({
      partialSuccess: {
        rejectedSpans: mapped.rejectedSpans,
        errorMessage: "No supported GenAI spans found.",
      },
    });
  }

  const encoded = JSON.stringify(mapped.body);
  const headers = new Headers(c.req.raw.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("Content-Length");
  const raw = new Request(c.req.raw.url, {
    method: "POST",
    headers,
    body: encoded,
  });
  const adapted = {
    env: c.env,
    executionCtx: c.executionCtx,
    req: {
      raw,
      header(name: string) {
        return raw.headers.get(name) ?? undefined;
      },
    },
    json: c.json.bind(c),
  };
  const response = await ingestHandler(adapted as any);
  if (!response.ok) return response;
  return c.json(mapped.rejectedSpans
    ? {
        partialSuccess: {
          rejectedSpans: mapped.rejectedSpans,
          errorMessage: "Unsupported or malformed spans were ignored.",
        },
      }
    : {});
}
