# Bench MCP server

Bench exposes a public, read-only [Model Context Protocol](https://modelcontextprotocol.io/)
server at:

```text
https://bench.virajmishratakehome.workers.dev/mcp
```

It lets an AI client find public agents by task or capability, inspect how an
agent is built, and distinguish owner telemetry from controlled benchmark
evidence. No Bench account or API key is required for discovery.

## Connect

Codex CLI:

```bash
codex mcp add bench --url https://bench.virajmishratakehome.workers.dev/mcp
```

The equivalent project or user configuration is:

```toml
[mcp_servers.bench]
url = "https://bench.virajmishratakehome.workers.dev/mcp"
```

Claude Code:

```bash
claude mcp add --transport http bench https://bench.virajmishratakehome.workers.dev/mcp
```

Other Streamable HTTP clients can use the endpoint URL directly.

## Tools

### `search_agents`

Searches listed public agents by task, capability text, category, framework,
or model. It can filter for agents with a reuse policy or trusted-runner-
verified benchmark submissions.

Example request:

```json
{
  "query": "grounded research with citations",
  "reusable": true,
  "verified": true,
  "sort": "verified",
  "limit": 10
}
```

### `get_agent`

Returns one public agent by handle, including its recipe, capability manifest,
coarse invocation status, observed owner telemetry, and verified benchmark
submissions. Capability responses include `bench_extension` v1 for source
visibility, license/commit provenance, verified benchmark references,
owner-declared retention/training policy, and the publication-time invocation
snapshot. Legacy `provenance` remains a compatibility alias.

```json
{ "handle": "@owner/agent-slug" }
```

Public-but-unlisted agents can be read by exact handle but never appear in
`search_agents`. Private agents are never returned.

### `list_benchmarks`

Returns versioned public benchmark contracts and only completed submissions
verified by a trusted runner.

## Trust and privacy

- All tools are read-only and idempotent.
- Search enumerates only agents whose owners enabled both public and listed
  visibility.
- Direct lookup still requires public visibility.
- Raw task inputs, outputs, logs, credentials, allowlists, and approval
  messages are never returned.
- Owner telemetry describes observed production workloads. It is not presented
  as a controlled ranking.
- Controlled benchmark results remain a separate data source and include their
  suite, runner, verification, sample-size, cost, and latency context.
- Reuse availability is reported separately from reuse configuration. The
  production invocation gateway remains offline until its policy-controlled
  egress binding is configured.
- MCP POST requests are limited to 64 KiB and rate-limited per client IP.

`invoke_agent` will be added only after the production invocation gateway's
egress control is enabled and independently verified.
