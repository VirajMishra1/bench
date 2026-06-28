import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createBenchMcpServer } from "./mcp_server";
import { readBoundedJsonRequest } from "./remote_invocation";
import type { Env } from "./types";

const MAX_MCP_BODY_BYTES = 65_536;

export async function benchMcpHandler(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!["GET", "POST", "DELETE"].includes(request.method)) {
    return Response.json({ error: "method not allowed" }, {
      status: 405,
      headers: { Allow: "GET, POST, DELETE, OPTIONS" },
    });
  }

  let parsedBody: unknown;
  if (request.method === "POST") {
    const clientKey = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const rate = await env.MCP_RATE_LIMITER.limit({ key: clientKey });
    if (!rate.success) {
      return Response.json({ error: "MCP rate limit exceeded" }, {
        status: 429,
        headers: { "Retry-After": "60" },
      });
    }

    const parsed = await readBoundedJsonRequest(request, MAX_MCP_BODY_BYTES);
    if (!parsed.ok) {
      return Response.json({ error: parsed.error }, { status: parsed.status });
    }
    parsedBody = parsed.value;
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  const server = createBenchMcpServer(env);
  await server.connect(transport);
  return transport.handleRequest(request, { parsedBody });
}
