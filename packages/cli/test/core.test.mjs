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
    dependencies: { openai: "^5.0.0" },
  }));
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  const project = detectProject(dir);
  assert.equal(project.language, "typescript");
  assert.equal(project.framework, "openai");
  assert.equal(project.adapter, "@virajmishra1/bench-openai");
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
      return new Response(JSON.stringify({ accepted: 2, agent: "demo" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  assert.equal(result.accepted, 2);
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
