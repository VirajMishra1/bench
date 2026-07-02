import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  detectProject,
  diagnose,
  initProject,
  installCommand,
  installSpec,
  invokeRemoteAgent,
  loginCli,
  publishManifest,
  runBenchmarkSuite,
  sendTestEvent,
  slugify,
} from "../src/core.mjs";

function tempProject() {
  return mkdtempSync(join(tmpdir(), "bench-cli-"));
}

test("slugify produces a stable agent slug", () => {
  assert.equal(slugify(" My Research Agent! "), "my-research-agent");
});

test("detects OpenAI TypeScript and package manager", () => {
  const dir = tempProject();
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "research-agent",
    license: "MIT",
    dependencies: { openai: "^5.0.0" },
  }));
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  const project = detectProject(dir);
  assert.equal(project.language, "typescript");
  assert.equal(project.framework, "openai");
  assert.equal(project.adapter, "@virajmishra1/bench-openai");
  assert.equal(project.license, "MIT");
  assert.equal(
    installCommand(project),
    "pnpm add @virajmishra1/bench-sdk @virajmishra1/bench-openai",
  );
  assert.deepEqual(installSpec(project), {
    command: "pnpm",
    args: ["add", "@virajmishra1/bench-sdk", "@virajmishra1/bench-openai"],
  });
});

test("init writes a private-safe manifest and idempotent env example", () => {
  const dir = tempProject();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@demo/My Agent" }));
  const first = initProject(dir);
  const second = initProject(dir);
  const manifest = JSON.parse(readFileSync(join(dir, "bench.agent.json"), "utf8"));
  const env = readFileSync(join(dir, ".env.example"), "utf8");
  assert.equal(first.agent, "demo-my-agent");
  assert.equal(first.manifestCreated, true);
  assert.equal(second.manifestCreated, false);
  assert.equal(manifest.invocation.mode, "disabled");
  assert.equal(manifest.capability.schema_version, "1");
  assert.equal(manifest.capability.skills[0].id, "general");
  assert.equal(manifest.bench_extension.schema_version, "1");
  assert.equal(manifest.bench_extension.source_visibility, "not_declared");
  assert.equal(manifest.bench_extension.invocation_policy.mode, "disabled");
  assert.equal(env, "BENCH_KEY=\n");
});

test("doctor requires both a manifest and environment key", () => {
  const dir = tempProject();
  assert.equal(diagnose(dir, {}).ok, false);
  initProject(dir, { agent: "demo" });
  assert.equal(diagnose(dir, {}).ok, false);
  assert.equal(diagnose(dir, { BENCH_KEY: "bka_test" }).ok, true);
});

test("test event contains only synthetic setup data", async () => {
  const dir = tempProject();
  initProject(dir, { agent: "demo" });
  let captured;
  const result = await sendTestEvent(
    dir,
    { BENCH_KEY: "bka_test", BENCH_ENDPOINT: "https://bench.example" },
    async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      // Regression: the real /ingest endpoint returns 204 with an empty
      // body (fire-and-forget by design) — this mock previously returned
      // a fake 202 + JSON body, which let sendTestEvent's unconditional
      // response.json() call go untested even though it throws
      // "Unexpected end of JSON input" against the real server.
      return new Response(null, { status: 204 });
    },
  );
  assert.equal(result.agent, "demo");
  assert.equal(captured.url, "https://bench.example/ingest");
  assert.equal(captured.options.headers["X-Bench-Key"], "bka_test");
  assert.equal(captured.body.events[0].input.safe_test, true);
  assert.equal(captured.body.events[1].cost_usd, 0);
});

test("publish sends capability and deny-by-default policy separately", async () => {
  const dir = tempProject();
  initProject(dir, { agent: "demo" });
  const calls = [];
  const result = await publishManifest(
    dir,
    { BENCH_KEY: "bk_account", BENCH_ENDPOINT: "https://bench.example" },
    async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      const isManifest = url.endsWith("/manifest");
      return new Response(JSON.stringify(isManifest
        ? { manifest: { version: 1 } }
        : { invocation: { mode: "disabled" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.schema_version, "1");
  assert.equal(calls[0].body.bench_extension.schema_version, "1");
  assert.equal(calls[0].body.bench_extension.invocation_policy.mode, "disabled");
  assert.equal(calls[1].body.mode, "disabled");
  assert.equal(result.capability.manifest.version, 1);
});

test("login mints a key via a loopback callback and writes it to .env", async () => {
  const dir = tempProject();
  initProject(dir, { agent: "demo" });
  const result = await loginCli(dir, {}, (url) => {
    const parsed = new URL(url);
    const port = parsed.searchParams.get("port");
    const state = parsed.searchParams.get("state");
    fetch(`http://127.0.0.1:${port}/callback?state=${state}&key=bka_test123&slug=demo`).catch(() => {});
  });
  assert.equal(result.agent, "demo");
  const env = readFileSync(join(dir, ".env"), "utf8");
  assert.match(env, /BENCH_KEY=bka_test123/);
});

test("login rejects a callback with mismatched state", async () => {
  const dir = tempProject();
  initProject(dir, { agent: "demo" });
  await assert.rejects(
    loginCli(dir, {}, (url) => {
      const parsed = new URL(url);
      const port = parsed.searchParams.get("port");
      fetch(`http://127.0.0.1:${port}/callback?state=wrong&key=bka_test123&slug=demo`).catch(() => {});
    }),
    /state mismatch/i,
  );
});

test("login requires an existing manifest", async () => {
  const dir = tempProject();
  await assert.rejects(loginCli(dir, {}), /bench init/);
});

test("call invokes an allowed remote agent with replay-safe headers", async () => {
  let captured;
  const result = await invokeRemoteAgent(
    "@alice/research-agent",
    { skill: "research", input: { question: "hello" }, idempotencyKey: "client-request-123456" },
    {},
    async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({
        invocation_id: "invoke_1",
        status: "succeeded",
        output: { answer: "hello" },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  assert.equal(captured.url, "https://bench.virajmishratakehome.workers.dev/api/agents/alice/research-agent/invoke");
  assert.equal(captured.options.headers["Idempotency-Key"], "client-request-123456");
  assert.equal(captured.body.skill, "research");
  assert.equal(result.body.status, "succeeded");
});

test("grade calls the agent endpoint, grades locally, and submits the result", async () => {
  const dir = tempProject();
  writeFileSync(join(dir, "suite.json"), JSON.stringify({ id: "test-suite", version: "1.0.0", repetitions: 2 }));
  writeFileSync(join(dir, "cases.json"), JSON.stringify([
    { id: "c1", input: { x: 1 } },
    { id: "c2", input: { x: 2 } },
  ]));
  writeFileSync(
    join(dir, "grader.mjs"),
    "export function gradeCase(testCase, output) { return { score: output?.ok ? 1 : 0, valid: true, errors: [] }; }",
  );

  const agentCalls = [];
  let submitted;
  const result = await runBenchmarkSuite(
    dir,
    { agentHandle: "@alice/researcher", skill: "research", endpointUrl: "https://agent.example/run" },
    { BENCH_RUNNER_TOKEN: "runner-secret", BENCH_ENDPOINT: "https://bench.example" },
    async (url, options) => {
      if (url === "https://agent.example/run") {
        agentCalls.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      submitted = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ submission_id: "submission_1" }), { status: 201 });
    },
  );

  assert.equal(agentCalls.length, 4); // 2 cases x 2 repetitions
  assert.equal(agentCalls[0].skill, "research");
  assert.deepEqual(agentCalls[0].input, { x: 1 });
  assert.equal(submitted.url, "https://bench.example/api/benchmarks/submissions");
  assert.equal(submitted.options.headers.Authorization, "Bearer runner-secret");
  assert.equal(submitted.body.suite_id, "test-suite");
  assert.equal(submitted.body.agent_handle, "@alice/researcher");
  assert.equal(submitted.body.repetitions.length, 2);
  assert.equal(submitted.body.repetitions[0].runs.length, 2);
  assert.equal(submitted.body.repetitions[0].runs[0].score, 1);
  assert.equal(result.submission_id, "submission_1");
  assert.equal(result.mean_score, 1);
  assert.equal(result.cases_graded, 4);
});

test("grade requires BENCH_RUNNER_TOKEN", async () => {
  const dir = tempProject();
  writeFileSync(join(dir, "suite.json"), JSON.stringify({ id: "test-suite", version: "1.0.0", repetitions: 1 }));
  writeFileSync(join(dir, "cases.json"), JSON.stringify([{ id: "c1", input: {} }]));
  await assert.rejects(
    runBenchmarkSuite(dir, { agentHandle: "@a/b", skill: "x", endpointUrl: "https://x" }, {}),
    /BENCH_RUNNER_TOKEN/,
  );
});
