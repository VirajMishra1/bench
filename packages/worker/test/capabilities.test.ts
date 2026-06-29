import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error -- experimental Node API, no @types/node coverage yet
import { DatabaseSync } from "node:sqlite";
import {
  getOwnerCapabilityHandler,
  getPublicCapabilityHandler,
  importA2ACard,
  postImportManifestHandler,
  postVerifyEndpointHandler,
  postVerifyRepoHandler,
  putOwnerCapabilityManifestHandler,
  putOwnerInvocationPolicyHandler,
  serializeOwnerPolicy,
  serializePublicPolicy,
  validateCapabilityManifest,
  validateInvocationPolicy,
  validateProvenance,
} from "../src/capabilities";
import type { Env, UserRow } from "../src/types";

const validManifest = {
  schema_version: "1",
  description: "Researches a question and returns a cited report.",
  skills: [
    {
      id: "web-research",
      name: "Web research",
      description: "Find and synthesize primary sources.",
      tags: ["Research", "citations", "Research"],
      input_modes: ["text/plain"],
      output_modes: ["text/markdown"],
      examples: ["Compare two observability products."],
    },
  ],
  interfaces: [{ protocol: "a2a", url: "https://agent.example.com/a2a" }],
};

test("capability manifest validation produces a bounded canonical shape", () => {
  const result = validateCapabilityManifest(validManifest);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.skills[0].tags, ["research", "citations"]);
  assert.equal(result.value.interfaces[0].url, "https://agent.example.com/a2a");
});

test("capability manifests reject ambiguous or unsafe public metadata", () => {
  const unknown = validateCapabilityManifest({ ...validManifest, system_prompt: "secret" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.match(unknown.error, /unknown field/);

  const duplicate = structuredClone(validManifest);
  duplicate.skills.push(structuredClone(duplicate.skills[0]));
  const duplicateResult = validateCapabilityManifest(duplicate);
  assert.equal(duplicateResult.ok, false);
  if (!duplicateResult.ok) assert.match(duplicateResult.error, /duplicate id/);

  for (const url of [
    "http://agent.example.com/a2a",
    "https://user:secret@agent.example.com/a2a",
    "https://127.0.0.1/a2a",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost./a2a",
    "https://api.localhost./a2a",
    "https://[::ffff:7f00:1]/a2a",
    "https://agent.example.com/a2a?token=secret",
  ]) {
    const candidate = structuredClone(validManifest);
    candidate.interfaces[0].url = url;
    assert.equal(validateCapabilityManifest(candidate).ok, false, `${url} should be rejected`);
  }
});

test("invocation policies are deny-by-default and mode fields cannot bleed across", () => {
  assert.deepEqual(validateInvocationPolicy({ mode: "disabled" }), {
    ok: true,
    value: {
      mode: "disabled",
      allowed_caller_ids: [],
      public_daily_quota: 0,
      approval_message: null,
    },
  });
  assert.equal(validateInvocationPolicy({ mode: "allowlist" }).ok, false);
  assert.equal(
    validateInvocationPolicy({ mode: "allowlist", allowed_caller_ids: ["user_abc123"] }).ok,
    true,
  );
  assert.equal(
    validateInvocationPolicy({ mode: "public_quota", public_daily_quota: 50 }).ok,
    true,
  );
  assert.equal(
    validateInvocationPolicy({
      mode: "public_quota",
      public_daily_quota: 50,
      allowed_caller_ids: ["user_abc123"],
    }).ok,
    false,
  );
  assert.equal(
    validateInvocationPolicy({ mode: "approval", approval_message: "Ask me on GitHub." }).ok,
    true,
  );
});

test("public policy serialization never leaks owner-only policy details", () => {
  const row = {
    agent_id: "agent_a",
    mode: "allowlist" as const,
    allowed_caller_ids: '["user_secret1","user_secret2"]',
    public_daily_quota: 0,
    approval_message: null,
    updated_at: "2026-06-27T00:00:00.000Z",
  };
  const publicPolicy = serializePublicPolicy(row);
  assert.deepEqual(publicPolicy, {
    mode: "allowlist",
    invocable: true,
    requires_auth: true,
    public_daily_quota: null,
  });
  assert.doesNotMatch(JSON.stringify(publicPolicy), /user_secret/);

  const ownerPolicy = serializeOwnerPolicy(row);
  assert.deepEqual(ownerPolicy.allowed_caller_ids, ["user_secret1", "user_secret2"]);
});

test("migration enforces invocation-policy invariants at the database boundary", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.join(here, "..", "migrations");
  const sqlite = new DatabaseSync(":memory:");
  try {
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
      sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
    }
    sqlite
      .prepare("INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)")
      .run("user_owner", "1", "owner", "token");
    sqlite
      .prepare("INSERT INTO agents (id, user_id, slug, display_name) VALUES (?, ?, ?, ?)")
      .run("agent_a", "user_owner", "bot", "Bot");

    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO agent_invocation_policies
           (agent_id, mode, allowed_caller_ids, public_daily_quota, approval_message, updated_at)
           VALUES (?, 'public_quota', '[]', 0, NULL, ?)`,
        )
        .run("agent_a", "2026-06-27T00:00:00.000Z");
    });

    sqlite
      .prepare(
        `INSERT INTO agent_invocation_policies
         (agent_id, mode, allowed_caller_ids, public_daily_quota, approval_message, updated_at)
         VALUES (?, 'public_quota', '[]', 10, NULL, ?)`,
      )
      .run("agent_a", "2026-06-27T00:00:00.000Z");
    assert.equal(
      (sqlite.prepare("SELECT mode FROM agent_invocation_policies WHERE agent_id = ?").get("agent_a") as any).mode,
      "public_quota",
    );
  } finally {
    sqlite.close();
  }
});

function freshDb() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.join(here, "..", "migrations");
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  sqlite
    .prepare("INSERT INTO users (id, github_id, github_login, api_token) VALUES (?, ?, ?, ?)")
    .run("user_owner", "1", "owner", "token");
  sqlite
    .prepare(
      "INSERT INTO agents (id, user_id, slug, display_name, is_public) VALUES (?, ?, ?, ?, 1)",
    )
    .run("agent_a", "user_owner", "bot", "Research Bot");
  return sqlite;
}

function fakeDb(sqlite: any) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          args = values;
          return statement;
        },
        async first<T>() {
          return (sqlite.prepare(sql).get(...args) ?? null) as T | null;
        },
        async run() {
          const result = sqlite.prepare(sql).run(...args);
          return { meta: { changes: result.changes } };
        },
      };
      return statement;
    },
  };
}

function fakeContext(opts: {
  sqlite: any;
  params: Record<string, string>;
  body?: unknown;
  owner?: boolean;
  omitLength?: boolean;
}) {
  const env = { DB: fakeDb(opts.sqlite) } as unknown as Env;
  const user = {
    id: "user_owner",
    github_id: "1",
    github_login: "owner",
    avatar_url: null,
    api_token: "token",
    created_at: "2026-06-27T00:00:00.000Z",
  } satisfies UserRow;
  let captured: { body: any; status: number } | null = null;
  const bodyText = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const context = {
    env,
    get(name: string) {
      if (name === "user" && opts.owner) return user;
      return undefined;
    },
    req: {
      raw: new Request("https://bench.example.test/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bodyText,
      }),
      param(name: string) {
        return opts.params[name];
      },
      header(name: string) {
        if (name.toLowerCase() === "content-length" && !opts.omitLength) return String(bodyText.length);
        return undefined;
      },
      async text() {
        return bodyText;
      },
    },
    json(body: unknown, status = 200) {
      captured = { body, status };
      return captured;
    },
  };
  return { context, response: () => captured! };
}

test("capability upload stops an oversized streamed body without Content-Length", async () => {
  const sqlite = freshDb();
  try {
    const request = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      omitLength: true,
      body: { ...validManifest, description: "x".repeat(70_000) },
    });
    await putOwnerCapabilityManifestHandler(request.context as any);
    assert.equal(request.response().status, 400);
    assert.match(request.response().body.error, /exceeds 64 KiB/);
  } finally {
    sqlite.close();
  }
});

test("handlers append versions and keep owner policy details off the public route", async () => {
  const sqlite = freshDb();
  try {
    const first = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: validManifest,
    });
    await putOwnerCapabilityManifestHandler(first.context as any);
    assert.equal(first.response().status, 201);
    assert.equal(first.response().body.manifest.version, 1);

    const secondManifest = structuredClone(validManifest);
    secondManifest.description = "A safer second version.";
    const second = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: secondManifest,
    });
    await putOwnerCapabilityManifestHandler(second.context as any);
    assert.equal(second.response().body.manifest.version, 2);

    const policy = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: { mode: "allowlist", allowed_caller_ids: ["user_friend"] },
    });
    await putOwnerInvocationPolicyHandler(policy.context as any);
    assert.deepEqual(policy.response().body.invocation.allowed_caller_ids, ["user_friend"]);

    const publicRequest = fakeContext({
      sqlite,
      params: { login: "owner", slug: "bot" },
      owner: false,
    });
    await getPublicCapabilityHandler(publicRequest.context as any);
    assert.equal(publicRequest.response().body.manifest.version, 2);
    assert.equal(publicRequest.response().body.invocation.mode, "allowlist");
    assert.doesNotMatch(JSON.stringify(publicRequest.response().body), /user_friend/);

    const ownerRequest = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
    });
    await getOwnerCapabilityHandler(ownerRequest.context as any);
    assert.deepEqual(ownerRequest.response().body.invocation.allowed_caller_ids, ["user_friend"]);

    sqlite.prepare("UPDATE agents SET is_public = 0 WHERE id = ?").run("agent_a");
    const privatePublicRequest = fakeContext({
      sqlite,
      params: { login: "owner", slug: "bot" },
      owner: false,
    });
    await getPublicCapabilityHandler(privatePublicRequest.context as any);
    assert.equal(privatePublicRequest.response().status, 404);
  } finally {
    sqlite.close();
  }
});

test("provenance validation accepts well-formed claims and rejects unsafe ones", () => {
  const empty = validateProvenance(null);
  assert.deepEqual(empty, {
    ok: true,
    value: {
      schema_version: "1",
      source_repository: null,
      source_visibility: "not_declared",
      source_commit: null,
      license: null,
      provider_name: null,
      benchmark_claims: [],
      retention_policy: {
        input_days: null,
        output_days: null,
        event_days: null,
        training_use: "not_declared",
      },
      invocation_policy: { mode: "not_declared" },
    },
  });

  const valid = validateProvenance({
    source_repository: "https://github.com/acme/research-agent",
    license: "MIT",
    provider_name: "Acme Corp",
  });
  assert.deepEqual(valid, {
    ok: true,
    value: {
      schema_version: "1",
      source_repository: "https://github.com/acme/research-agent",
      source_visibility: "open_source",
      source_commit: null,
      license: "MIT",
      provider_name: "Acme Corp",
      benchmark_claims: [],
      retention_policy: {
        input_days: null,
        output_days: null,
        event_days: null,
        training_use: "not_declared",
      },
      invocation_policy: { mode: "not_declared" },
    },
  });

  const extension = validateProvenance({
    schema_version: "1",
    source_repository: "https://github.com/acme/research-agent",
    source_visibility: "open_source",
    source_commit: "abcdef1234567",
    license: "Apache-2.0",
    benchmark_claims: [{
      suite_id: "grounded-research",
      suite_version: "1.0.0",
      submission_id: "submission_verified",
    }],
    retention_policy: {
      input_days: 0,
      output_days: 30,
      event_days: 90,
      training_use: "none",
    },
    invocation_policy: { mode: "approval" },
  });
  assert.equal(extension.ok, true);
  if (extension.ok) {
    assert.equal(extension.value.source_commit, "abcdef1234567");
    assert.equal(extension.value.benchmark_claims[0].submission_id, "submission_verified");
    assert.equal(extension.value.retention_policy.output_days, 30);
    assert.equal(extension.value.invocation_policy.mode, "approval");
  }

  assert.equal(validateProvenance({ extra: "nope" }).ok, false);
  assert.equal(validateProvenance({ source_repository: "https://gitlab.com/acme/agent" }).ok, false);
  assert.equal(validateProvenance({ source_repository: "not a url" }).ok, false);
  assert.equal(validateProvenance({ license: "this is not a license id at all" }).ok, false);
  assert.equal(validateProvenance({ license: "UNLICENSED" }).ok, false);
  assert.equal(validateProvenance({ source_visibility: "open_source", license: "MIT" }).ok, false);
  assert.equal(validateProvenance({ source_commit: "not-a-commit" }).ok, false);
  assert.equal(validateProvenance({ retention_policy: { input_days: 3651 } }).ok, false);
});

const validAgentCard = {
  name: "Research Bot",
  description: "Researches a question and returns a cited report.",
  url: "https://agent.example.com/a2a",
  provider: { organization: "Acme Corp" },
  license: "Apache-2.0",
  skills: [
    {
      id: "web-research",
      name: "Web research",
      description: "Find and synthesize primary sources.",
      tags: ["research"],
      inputModes: ["text/plain"],
      outputModes: ["text/markdown"],
    },
  ],
};

test("A2A agent card import maps camelCase fields onto the bench manifest shape", () => {
  const imported = importA2ACard(validAgentCard);
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.value.manifest.skills[0].input_modes[0], "text/plain");
  assert.equal(imported.value.manifest.interfaces[0].url, "https://agent.example.com/a2a");
  assert.equal(imported.value.provenance.provider_name, "Acme Corp");
  assert.equal(imported.value.provenance.license, "Apache-2.0");
  assert.equal(imported.value.provenance.source_repository, null);
});

test("A2A agent card import rejects cards without skills and unsafe interface urls", () => {
  assert.equal(importA2ACard({ ...validAgentCard, skills: [] }).ok, false);
  assert.equal(importA2ACard({ ...validAgentCard, url: "https://localhost/a2a" }).ok, false);
});

test("manifest publishing stores provenance alongside the immutable version", async () => {
  const sqlite = freshDb();
  try {
    const request = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: {
        ...validManifest,
        provenance: { source_repository: "https://github.com/acme/research-agent", license: "MIT" },
      },
    });
    await putOwnerCapabilityManifestHandler(request.context as any);
    assert.equal(request.response().status, 201);
    assert.equal(request.response().body.manifest.provenance.source_repository, "https://github.com/acme/research-agent");
    assert.equal(request.response().body.manifest.provenance.license, "MIT");

    const rejected = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: { ...validManifest, provenance: { source_repository: "ftp://not-github" } },
    });
    await putOwnerCapabilityManifestHandler(rejected.context as any);
    assert.equal(rejected.response().status, 400);
  } finally {
    sqlite.close();
  }
});

test("manifest publishing stores a versioned Bench extension and verifies benchmark references", async () => {
  const sqlite = freshDb();
  try {
    sqlite
      .prepare(
        `INSERT INTO benchmark_submissions
         (id, suite_version_id, agent_id, status, submitted_at, completed_at,
          verified_at, verification_method, runner_version)
         VALUES (?, 'suitever_grounded_research_1_0_0', ?, 'completed', ?, ?, ?, ?, ?)`,
      )
      .run(
        "submission_verified",
        "agent_a",
        "2026-06-29T00:00:00.000Z",
        "2026-06-29T00:01:00.000Z",
        "2026-06-29T00:02:00.000Z",
        "bench-controlled-runner",
        "1.0.0",
      );

    const extension = {
      schema_version: "1",
      source_repository: "https://github.com/acme/research-agent",
      source_visibility: "open_source",
      source_commit: "abcdef1234567",
      license: "MIT",
      provider_name: "Acme",
      benchmark_claims: [{
        suite_id: "grounded-research",
        suite_version: "1.0.0",
        submission_id: "submission_verified",
      }],
      retention_policy: {
        input_days: 0,
        output_days: 30,
        event_days: 90,
        training_use: "none",
      },
      invocation_policy: { mode: "disabled" },
    };
    const request = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: { ...validManifest, bench_extension: extension },
    });
    await putOwnerCapabilityManifestHandler(request.context as any);
    assert.equal(request.response().status, 201);
    assert.deepEqual(request.response().body.manifest.bench_extension, extension);
    assert.deepEqual(request.response().body.manifest.provenance, extension);

    const invalid = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: {
        ...validManifest,
        bench_extension: {
          ...extension,
          benchmark_claims: [{
            suite_id: "grounded-research",
            suite_version: "1.0.0",
            submission_id: "submission_someone_else",
          }],
        },
      },
    });
    await putOwnerCapabilityManifestHandler(invalid.context as any);
    assert.equal(invalid.response().status, 400);
    assert.match(invalid.response().body.error, /not a verified submission/);
  } finally {
    sqlite.close();
  }
});

test("importing an inline A2A agent card publishes a new manifest version", async () => {
  const sqlite = freshDb();
  try {
    const request = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: { card: validAgentCard },
    });
    await postImportManifestHandler(request.context as any);
    assert.equal(request.response().status, 201);
    assert.equal(request.response().body.manifest.version, 1);
    assert.equal(request.response().body.manifest.provenance.provider_name, "Acme Corp");
  } finally {
    sqlite.close();
  }
});

async function withMockedFetch<T>(impl: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("importing an A2A agent card by url fetches it under SSRF guards", async () => {
  const sqlite = freshDb();
  try {
    const calls: string[] = [];
    await withMockedFetch(
      (async (url: string) => {
        calls.push(url);
        return new Response(JSON.stringify(validAgentCard), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
      async () => {
        const request = fakeContext({
          sqlite,
          params: { slug: "bot" },
          owner: true,
          body: { url: "https://agent.example.com/.well-known/agent-card.json" },
        });
        await postImportManifestHandler(request.context as any);
        assert.equal(request.response().status, 201);
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0], "https://agent.example.com/.well-known/agent-card.json");

    const blocked = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: { url: "https://localhost/agent-card.json" },
    });
    await postImportManifestHandler(blocked.context as any);
    assert.equal(blocked.response().status, 400);
  } finally {
    sqlite.close();
  }
});

test("repository ownership verification checks a signed file at a hardcoded GitHub raw host", async () => {
  const sqlite = freshDb();
  try {
    const publish = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: {
        ...validManifest,
        provenance: { source_repository: "https://github.com/acme/research-agent" },
      },
    });
    await putOwnerCapabilityManifestHandler(publish.context as any);
    const version = publish.response().body.manifest.version;

    const failing = await withMockedFetch(
      (async () => new Response("nope", { status: 404 })) as typeof fetch,
      async () => {
        const request = fakeContext({
          sqlite,
          params: { slug: "bot", version: String(version) },
          owner: true,
          body: {},
        });
        await postVerifyRepoHandler(request.context as any);
        return request.response();
      },
    );
    assert.equal(failing.body.verification.status, "failed");
    const token = failing.body.verification.challenge_token;
    assert.ok(token);

    const succeeding = await withMockedFetch(
      (async (url: string) => {
        assert.match(url as string, /^https:\/\/raw\.githubusercontent\.com\/acme\/research-agent\/HEAD\//);
        return new Response(`bench-verify=${token}\n`, { status: 200 });
      }) as typeof fetch,
      async () => {
        const request = fakeContext({
          sqlite,
          params: { slug: "bot", version: String(version) },
          owner: true,
          body: {},
        });
        await postVerifyRepoHandler(request.context as any);
        return request.response();
      },
    );
    assert.equal(succeeding.body.verification.status, "verified");
    assert.equal(succeeding.body.verification.challenge_token, token);

    const owner = fakeContext({ sqlite, params: { slug: "bot" }, owner: true });
    await getOwnerCapabilityHandler(owner.context as any);
    assert.equal(owner.response().body.verification.repository_verified, true);
    assert.equal(owner.response().body.verification.endpoint_verified, false);
  } finally {
    sqlite.close();
  }
});

test("endpoint ownership verification only accepts a target already published in the manifest", async () => {
  const sqlite = freshDb();
  try {
    const publish = fakeContext({
      sqlite,
      params: { slug: "bot" },
      owner: true,
      body: validManifest,
    });
    await putOwnerCapabilityManifestHandler(publish.context as any);
    const version = publish.response().body.manifest.version;

    const rejected = fakeContext({
      sqlite,
      params: { slug: "bot", version: String(version) },
      owner: true,
      body: { interface_url: "https://attacker.example.com/a2a" },
    });
    await postVerifyEndpointHandler(rejected.context as any);
    assert.equal(rejected.response().status, 400);

    const result = await withMockedFetch(
      (async (url: string) => {
        const token = (url as string).split("/").pop();
        return new Response(`${token}\n`, { status: 200 });
      }) as typeof fetch,
      async () => {
        const request = fakeContext({
          sqlite,
          params: { slug: "bot", version: String(version) },
          owner: true,
          body: {},
        });
        await postVerifyEndpointHandler(request.context as any);
        return request.response();
      },
    );
    assert.equal(result.body.verification.status, "verified");

    const publicRequest = fakeContext({ sqlite, params: { login: "owner", slug: "bot" }, owner: false });
    await getPublicCapabilityHandler(publicRequest.context as any);
    assert.equal(publicRequest.response().body.verification.endpoint_verified, true);
    assert.equal(publicRequest.response().body.live_callable, false);
  } finally {
    sqlite.close();
  }
});
