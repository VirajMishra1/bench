import type { Context } from "hono";
import type { Env, MetricsStubShape } from "./types";

/**
 * GET /api/stats — returns global aggregate stats as plain JSON.
 *
 * Acts as a REST fallback when the client can't use SSE.
 * Delegates to MetricsDO global singleton.
 */
export async function statsHandler(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  const metricsId = c.env.METRICS.idFromName("global");
  const stub = c.env.METRICS.get(metricsId) as unknown as MetricsStubShape;
  const stats = await stub.stats();
  return c.json(stats);
}
