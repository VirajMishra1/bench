import type { Context } from "hono";
import type { Env, MetricsStubShape } from "./types";

/**
 * GET /api/sse — forwards to MetricsDO's SSE endpoint.
 *
 * The DO holds the connection and pushes stats every 5s.
 * Standard SSE reconnect (retry) handles the ~250s cycle limit.
 */
export async function sseHandler(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  const metricsId = c.env.METRICS.idFromName("global");
  const stub = c.env.METRICS.get(metricsId) as unknown as MetricsStubShape;

  const upstream = new URL(c.req.raw.url);
  upstream.pathname = "/sse";

  return stub.fetch(
    new Request(upstream.toString(), {
      headers: { Accept: "text/event-stream" },
    }),
  );
}

/**
 * recordMetrics — fire-and-forget call to MetricsDO from the ingest path.
 *
 * Never throws: a metrics failure must never fail the ingest response.
 *
 * @param env      Worker Env (needs METRICS binding)
 * @param delta    tasks: number of task.end events in the batch
 *                 agentId: the resolved agent UUID (for live-agent tracking)
 */
export async function recordMetrics(
  env: Env,
  delta: { tasks: number; agentId: string },
): Promise<void> {
  try {
    const metricsId = env.METRICS.idFromName("global");
    const stub = env.METRICS.get(metricsId) as unknown as MetricsStubShape;
    await stub.record(delta);
  } catch {
    // Intentionally swallowed — metrics are best-effort
  }
}
