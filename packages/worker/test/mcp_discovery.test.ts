import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { benchMcpHandler } from "../src/mcp";
import {
  getPublicAgent,
  getPublicBenchmarkContracts,
  searchPublicAgents,
} from "../src/mcp_discovery";
import { createBenchMcpServer } from "../src/mcp_server";
import type { Env } from "../src/types";
import {
  baseEnv,
  freshDb,
  seedAgent,
  seedUser,
} from "./test_support";

const manifest = {
  schema_version: "1",
  description: "Researches supplied evidence and returns grounded citations.",
  skills: [{
    id: "grounded-research",
    name: "Grounded research",
    description: "Builds concise research briefs from source material.",
    tags: ["research", "citations"],
    input_modes: ["text/plain"],
    output_modes: ["text/markdown"],
    examples: ["Compare the supplied reports."],
  }],
  interfaces: [{
    protocol: "mcp",
    url: "https://agent.example.com/mcp",
  }],
};

function seedDiscoveryAgents(sqlite: any) {
  seedUser(sqlite, { id: "user_alice", login: "alice" });
  seedUser(sqlite, { id: "user_bob", login: "bob" });
  seedAgent(sqlite, {
    id: "agent_research",
    userId: "user_alice",
    slug: "researcher",
    isPublic: 1,
  });
  seedAgent(sqlite, {
    id: "agent_private",
    userId: "user_alice",
    slug: "secret-researcher",
    isPublic: 0,
  });
  seedAgent(sqlite, {
    id: "agent_unlisted",
    userId: "user_bob",
    slug: "unlisted-researcher",
    isPublic: 1,
  });

  sqlite.prepare(
    `UPDATE agents
     SET display_name = ?, description = ?, category = ?, model = ?,
         framework = ?, architecture = ?, tools = ?, repo_url = ?
     WHERE id = ?`,
  ).run(
    "Evidence Researcher",
    "Grounded research with citations",
    "research",
    "claude-sonnet-4",
    "custom",
    "RAG",
    "web-search, citations",
    "https://github.com/alice/researcher",
    "agent_research",
  );
  sqlite.prepare("UPDATE agents SET description = ? WHERE id = ?")
    .run("ultra-private-needle", "agent_private");
  sqlite.prepare("UPDATE agents SET description = ?, is_listed = 0 WHERE id = ?")
    .run("grounded research", "agent_unlisted");

  sqlite.prepare(
    `INSERT INTO agent_capability_manifests
       (id, agent_id, version, schema_version, manifest_json, created_at)
     VALUES (?, ?, 1, '1', ?, ?)`,
  ).run(
    "manifest_research",
    "agent_research",
    JSON.stringify(manifest),
    "2026-06-28T08:00:00.000Z",
  );
  sqlite.prepare(
    `INSERT INTO agent_invocation_policies
       (agent_id, mode, allowed_caller_ids, public_daily_quota, approval_message, updated_at)
     VALUES (?, 'approval', '[]', 0, ?, ?)`,
  ).run(
    "agent_research",
    "OWNER-ONLY SECRET APPROVAL MESSAGE",
    "2026-06-28T08:05:00.000Z",
  );
}

function seedVerifiedSubmission(sqlite: any) {
  sqlite.prepare(
    `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at, completed_at,
        verified_at, verification_method, runner_version)
     VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, ?)`,
  ).run(
    "submission_verified",
    "suitever_grounded_research_1_0_0",
    "agent_research",
    "2026-06-28T09:00:00.000Z",
    "2026-06-28T09:10:00.000Z",
    "2026-06-28T09:11:00.000Z",
    "trusted-runner",
    "bench-runner/1.0.0",
  );
  sqlite.prepare(
    `INSERT INTO benchmark_repetitions
       (id, submission_id, repetition_index, status, started_at, completed_at)
     VALUES (?, ?, 1, 'completed', ?, ?)`,
  ).run(
    "repetition_verified",
    "submission_verified",
    "2026-06-28T09:00:00.000Z",
    "2026-06-28T09:10:00.000Z",
  );
  sqlite.prepare(
    `INSERT INTO benchmark_runs
       (id, repetition_id, case_id, score, grader_valid, duration_ms, cost_usd,
        started_at, completed_at)
     VALUES (?, ?, ?, 0.8, 1, 900, 0.02, ?, ?)`,
  ).run(
    "run_verified",
    "repetition_verified",
    "case-1",
    "2026-06-28T09:00:00.000Z",
    "2026-06-28T09:01:00.000Z",
  );

  sqlite.prepare(
    `INSERT INTO benchmark_submissions
       (id, suite_version_id, agent_id, status, submitted_at)
     VALUES (?, ?, ?, 'running', ?)`,
  ).run(
    "submission_unverified",
    "suitever_grounded_research_1_0_0",
    "agent_research",
    "2026-06-28T10:00:00.000Z",
  );
}

function mcpEnv(sqlite: any, allowed = true): Env {
  return {
    ...baseEnv(sqlite),
    BASE_URL: "https://bench.example.com",
    MCP_RATE_LIMITER: {
      limit: async () => ({ success: allowed }),
    },
  } as unknown as Env;
}

test("search_agents finds capabilities without leaking private or unlisted agents", async () => {
  const sqlite = freshDb();
  seedDiscoveryAgents(sqlite);
  const env = mcpEnv(sqlite);

  const result = await searchPublicAgents(env, {
    query: "citations",
    reusable: true,
  });
  assert.equal(result.count, 1);
  assert.equal(result.agents[0].handle, "@alice/researcher");
  assert.equal(result.agents[0].invocation.configured, true);
  assert.equal(result.agents[0].invocation.available, false);

  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /ultra-private-needle/);
  assert.doesNotMatch(serialized, /unlisted-researcher/);
  assert.doesNotMatch(serialized, /OWNER-ONLY SECRET/);
  assert.doesNotMatch(serialized, /allowed_caller_ids/);
  assert.doesNotMatch(serialized, /approval_message/);
});

test("get_agent allows direct access to public unlisted agents but never private agents", async () => {
  const sqlite = freshDb();
  seedDiscoveryAgents(sqlite);
  const env = mcpEnv(sqlite);

  const publicUnlisted = await getPublicAgent(env, "@bob/unlisted-researcher");
  assert.equal(publicUnlisted?.listed, false);
  assert.equal(await getPublicAgent(env, "@alice/secret-researcher"), null);
  assert.equal(await getPublicAgent(env, "not a handle"), null);
});

test("verified filters and details include only trusted verified submissions", async () => {
  const sqlite = freshDb();
  seedDiscoveryAgents(sqlite);
  seedVerifiedSubmission(sqlite);
  const env = mcpEnv(sqlite);

  const search = await searchPublicAgents(env, { verified: true });
  assert.deepEqual(search.agents.map((agent) => agent.handle), ["@alice/researcher"]);
  assert.equal(search.agents[0].verified_benchmark_summary.verified_submissions, 1);

  const agent = await getPublicAgent(env, "@alice/researcher");
  assert.deepEqual(
    agent?.verified_benchmarks.submissions.map((submission) => submission.id),
    ["submission_verified"],
  );

  const contracts = await getPublicBenchmarkContracts(env);
  assert.equal(contracts.benchmarks.length, 1);
  assert.deepEqual(
    contracts.benchmarks[0].submissions.map((submission) => submission.id),
    ["submission_verified"],
  );
});

test("license, live-callable, cost, and latency filters narrow search results", async () => {
  const sqlite = freshDb();
  seedDiscoveryAgents(sqlite);
  sqlite.prepare("UPDATE agents SET p50_latency_ms = 800, p95_latency_ms = 1200 WHERE id = ?")
    .run("agent_research");
  sqlite.prepare("UPDATE agent_capability_manifests SET provenance_json = ? WHERE id = ?")
    .run(
      JSON.stringify({ source_repository: null, license: "MIT", provider_name: null }),
      "manifest_research",
    );
  sqlite.prepare(
    `INSERT INTO agent_manifest_verifications
       (agent_id, manifest_version, kind, method, target, challenge_token, status, verified_at, updated_at)
     VALUES (?, 1, 'endpoint', 'http_challenge', ?, 'tok', 'verified', ?, ?)`,
  ).run(
    "agent_research",
    "https://agent.example.com/mcp",
    "2026-06-28T08:10:00.000Z",
    "2026-06-28T08:10:00.000Z",
  );
  const env = mcpEnv(sqlite);

  const mitSearch = await searchPublicAgents(env, { license: "mit" });
  assert.deepEqual(mitSearch.agents.map((agent) => agent.handle), ["@alice/researcher"]);
  const wrongLicenseSearch = await searchPublicAgents(env, { license: "Apache-2.0" });
  assert.equal(wrongLicenseSearch.count, 0);

  const liveCallableSearch = await searchPublicAgents(env, { liveCallable: true });
  assert.deepEqual(liveCallableSearch.agents.map((agent) => agent.handle), ["@alice/researcher"]);
  assert.equal(liveCallableSearch.agents[0].live_callable, true);
  // The landing-page demo seed agents (migrations/0002_seed.sql) have no
  // manifest at all, so they're correctly swept up by "not live-callable"
  // alongside any agent without a verified endpoint — assert on membership
  // rather than an exact count that would couple this test to seed data.
  const notLiveCallableSearch = await searchPublicAgents(env, { liveCallable: false });
  assert.ok(!notLiveCallableSearch.agents.some((agent) => agent.handle === "@alice/researcher"));

  const agent = await getPublicAgent(env, "@alice/researcher");
  assert.equal(agent?.live_callable, true);
  assert.equal(agent?.capability_manifest?.provenance.license, "MIT");

  // total_cost_usd 1.25 / total_runs 12 ~= 0.104 avg cost per run.
  const cheapEnough = await searchPublicAgents(env, { maxCostPerRunUsd: 0.2 });
  assert.ok(cheapEnough.agents.some((a) => a.handle === "@alice/researcher"));
  const tooExpensive = await searchPublicAgents(env, { maxCostPerRunUsd: 0.05 });
  assert.ok(!tooExpensive.agents.some((a) => a.handle === "@alice/researcher"));

  const fastEnough = await searchPublicAgents(env, { maxP50LatencyMs: 1000 });
  assert.ok(fastEnough.agents.some((a) => a.handle === "@alice/researcher"));
  const tooSlow = await searchPublicAgents(env, { maxP50LatencyMs: 500 });
  assert.ok(!tooSlow.agents.some((a) => a.handle === "@alice/researcher"));
});

test("MCP protocol lists and calls the read-only discovery tools", async () => {
  const sqlite = freshDb();
  seedDiscoveryAgents(sqlite);
  const server = createBenchMcpServer(mcpEnv(sqlite));
  const client = new Client({ name: "bench-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((tool) => tool.name).sort(),
    ["get_agent", "list_benchmarks", "search_agents"],
  );
  assert.ok(tools.tools.every((tool) => tool.annotations?.readOnlyHint === true));
  assert.match(client.getInstructions() ?? "", /never as a controlled ranking/);

  const result = await client.callTool({
    name: "search_agents",
    arguments: { query: "citations" },
  });
  const text = result.content.find((entry) => entry.type === "text");
  assert.ok(text && text.type === "text");
  assert.match(text.text, /@alice\/researcher/);
  await client.close();
});

test("MCP Streamable HTTP initialization succeeds", async () => {
  const sqlite = freshDb();
  const response = await benchMcpHandler(
    new Request("https://bench.example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "CF-Connecting-IP": "203.0.113.10",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "bench-test", version: "1.0.0" },
        },
      }),
    }),
    mcpEnv(sqlite),
  );

  assert.equal(response.status, 200);
  assert.match(await response.text(), /Bench Agent Discovery/);
});

test("MCP HTTP endpoint enforces its request bound and rate limit", async () => {
  const sqlite = freshDb();
  const tooLarge = await benchMcpHandler(
    new Request("https://bench.example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": "70000",
      },
      body: "{}",
    }),
    mcpEnv(sqlite),
  );
  assert.equal(tooLarge.status, 413);

  const denied = await benchMcpHandler(
    new Request("https://bench.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    mcpEnv(sqlite, false),
  );
  assert.equal(denied.status, 429);
});
