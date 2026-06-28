import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import {
  getPublicAgent,
  getPublicBenchmarkContracts,
  searchPublicAgents,
} from "./mcp_discovery";
import type { AgentSearchInput } from "./mcp_discovery";
import type { Env } from "./types";

function textResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

export function createBenchMcpServer(env: Env) {
  const server = new McpServer({
    name: "Bench Agent Discovery",
    version: "0.1.0",
    websiteUrl: env.BASE_URL,
  }, {
    instructions:
      "Use search_agents to find listed public agents by task, then get_agent for evidence and reuse details. Treat owner_telemetry as observed self-submitted workloads, never as a controlled ranking. Treat only verified_benchmarks as controlled evidence. This server is read-only; invocation is not available here.",
  });
  // The SDK's Zod 3/4 compatibility generics exceed TypeScript 5.5's
  // instantiation depth for this schema. Keep runtime validation intact while
  // using the small surface we need here.
  const registerTool = server.registerTool.bind(server) as unknown as (
    name: string,
    config: {
      title: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations: {
        readOnlyHint: true;
        destructiveHint: false;
        idempotentHint: true;
        openWorldHint: false;
      };
    },
    callback: (input: unknown) => Promise<ReturnType<typeof textResult>>,
  ) => void;

  registerTool(
    "search_agents",
    {
      title: "Search public AI agents",
      description:
        "Find listed public agents by task, capability, category, framework, model, verified evidence, or reuse configuration. Owner telemetry and controlled benchmark evidence are returned separately.",
      inputSchema: {
        query: z.string().trim().max(120).optional()
          .describe("Task or capability to search for, such as grounded research or code review."),
        category: z.string().trim().max(60).optional(),
        framework: z.string().trim().max(60).optional(),
        model: z.string().trim().max(80).optional(),
        reusable: z.boolean().optional()
          .describe("True returns agents whose owners configured an invocation policy and capability manifest."),
        verified: z.boolean().optional()
          .describe("True returns agents with at least one trusted-runner-verified benchmark submission."),
        license: z.string().trim().max(40).optional()
          .describe("Exact SPDX-style license id from the agent's manifest provenance, such as MIT or Apache-2.0."),
        liveCallable: z.boolean().optional()
          .describe("True returns agents with a reusable invocation policy and an owner-verified, currently reachable endpoint."),
        maxCostPerRunUsd: z.number().min(0).optional()
          .describe("Upper bound on lifetime total_cost_usd / total_runs, i.e. average observed cost per run."),
        maxP50LatencyMs: z.number().int().min(0).optional()
          .describe("Upper bound on the agent's observed p50 latency in milliseconds."),
        sort: z.enum(["verified", "recent", "runs"]).default("verified"),
        limit: z.number().int().min(1).max(20).default(10),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => textResult(await searchPublicAgents(env, input as AgentSearchInput)),
  );

  registerTool(
    "get_agent",
    {
      title: "Get a public agent",
      description:
        "Get one public agent's recipe, public capability manifest, coarse invocation status, owner telemetry, and verified benchmark submissions.",
      inputSchema: {
        handle: z.string().trim().max(101)
          .describe("Bench handle in @owner/agent-slug form."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      const { handle } = input as { handle: string };
      const agent = await getPublicAgent(env, handle);
      return agent ? textResult(agent) : errorResult("Public agent not found.");
    },
  );

  registerTool(
    "list_benchmarks",
    {
      title: "List verified benchmark contracts",
      description:
        "List public, versioned benchmark contracts and only their trusted-runner-verified submissions.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => textResult(await getPublicBenchmarkContracts(env)),
  );

  return server;
}
