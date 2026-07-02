import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { Env, UserRow } from "../src/types";
import {
  getGithubBadgePrStatusHandler,
  insertBadgeIntoReadme,
  postGithubBadgePrHandler,
} from "../src/github_badge_pr";
import { baseEnv, freshDb, seedAgent, seedUser } from "./test_support";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 1024,
  privateKeyEncoding: { format: "pem", type: "pkcs1" },
  publicKeyEncoding: { format: "pem", type: "pkcs1" },
});

function withFetch(impl: typeof fetch, fn: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function appEnv(sqlite: any): Env {
  return {
    ...baseEnv(sqlite),
    GITHUB_APP_CLIENT_ID: "Iv23testclientid",
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_SLUG: "bench",
  } as Env;
}

function seedRepoAgent(sqlite: any) {
  seedUser(sqlite, { id: "user_owner", login: "owner" });
  seedAgent(sqlite, { id: "agent_bot", userId: "user_owner", slug: "bot", isPublic: 1 });
  sqlite
    .prepare("UPDATE agents SET repo_url = ? WHERE id = ?")
    .run("https://github.com/acme/research-bot", "agent_bot");
}

function context(env: Env, slug = "bot") {
  const user = {
    id: "user_owner",
    github_id: "1",
    github_login: "owner",
    avatar_url: null,
    api_token: "token_owner",
    created_at: "2026-06-30T00:00:00.000Z",
  } satisfies UserRow;
  let captured: { body: any; status: number } | null = null;
  const c = {
    env,
    get(name: string) {
      if (name === "user") return user;
      return undefined;
    },
    req: {
      param(name: string) {
        return name === "slug" ? slug : "";
      },
      query() {
        return "";
      },
    },
    json(body: unknown, status = 200) {
      captured = { body, status };
      return captured;
    },
    html(body: string, status = 200) {
      captured = { body, status };
      return captured;
    },
  };
  return { c, response: () => captured! };
}

test("insertBadgeIntoReadme adds the badge below the title and does not duplicate it", () => {
  const badge = "[![bot](https://bench.example/badge/owner/bot.svg)](https://bench.example/u/owner/bot)";
  const inserted = insertBadgeIntoReadme("# Research Bot\n\nA helpful agent.\n", badge, "https://bench.example/badge/owner/bot.svg");
  assert.equal(inserted.changed, true);
  assert.match(inserted.content, /^# Research Bot\n\n\[!\[bot]/);
  const duplicate = insertBadgeIntoReadme(inserted.content, badge, "https://bench.example/badge/owner/bot.svg");
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.reason, "already_present");
});

test("status handler reports when the GitHub App still needs installation", async () => {
  const sqlite = freshDb();
  seedRepoAgent(sqlite);
  const env = appEnv(sqlite);
  const req = context(env);

  await withFetch(async (input) => {
    const url = String(input);
    assert.match(url, /\/repos\/acme\/research-bot\/installation$/);
    return jsonResponse({ message: "Not Found" }, 404);
  }, async () => {
    await getGithubBadgePrStatusHandler(req.c as any);
  });

  assert.equal(req.response().status, 200);
  assert.equal(req.response().body.status, "install_required");
  assert.match(req.response().body.install_url, /https:\/\/github\.com\/apps\/bench\/installations\/new/);
});

test("post handler creates a README badge commit and pull request", async () => {
  const sqlite = freshDb();
  seedRepoAgent(sqlite);
  const env = appEnv(sqlite);
  const req = context(env);
  let committedReadme = "";

  await withFetch(async (input, init) => {
    const url = new URL(String(input));
    const path = `${url.pathname}${url.search}`;
    switch (path) {
      case "/repos/acme/research-bot/installation":
        return jsonResponse({ id: 99 });
      case "/app/installations/99/access_tokens":
        assert.equal(init?.method, "POST");
        return jsonResponse({ token: "ghs_test" });
      case "/repos/acme/research-bot":
        return jsonResponse({ default_branch: "main" });
      case "/repos/acme/research-bot/pulls?state=open&head=acme%3Abench%2Fadd-badge-bot":
        return jsonResponse([]);
      case "/repos/acme/research-bot/git/ref/heads/main":
        return jsonResponse({ object: { sha: "base-sha" } });
      case "/repos/acme/research-bot/git/refs":
        return jsonResponse({ ref: "refs/heads/bench/add-badge-bot" }, 201);
      case "/repos/acme/research-bot/readme?ref=bench%2Fadd-badge-bot":
        return jsonResponse({
          path: "README.md",
          sha: "readme-sha",
          content: Buffer.from("# Research Bot\n\nA helpful agent.\n", "utf8").toString("base64"),
        });
      case "/repos/acme/research-bot/contents/README.md": {
        const body = JSON.parse(String(init?.body || "{}"));
        committedReadme = Buffer.from(body.content, "base64").toString("utf8");
        assert.equal(body.branch, "bench/add-badge-bot");
        assert.equal(body.sha, "readme-sha");
        return jsonResponse({ content: { sha: "new-sha" } });
      }
      case "/repos/acme/research-bot/pulls":
        return jsonResponse({ html_url: "https://github.com/acme/research-bot/pull/12" }, 201);
      default:
        throw new Error(`Unexpected GitHub API call: ${path}`);
    }
  }, async () => {
    await postGithubBadgePrHandler(req.c as any);
  });

  assert.equal(req.response().status, 201);
  assert.equal(req.response().body.status, "created");
  assert.equal(req.response().body.pr_url, "https://github.com/acme/research-bot/pull/12");
  assert.match(committedReadme, /^# Research Bot\n\n\[!\[bot]/);
  assert.match(committedReadme, /https:\/\/bench\.virajmishratakehome\.workers\.dev\/badge\/owner\/bot\.svg/);
});

test("post handler reuses an existing open badge PR", async () => {
  const sqlite = freshDb();
  seedRepoAgent(sqlite);
  const env = appEnv(sqlite);
  const req = context(env);

  await withFetch(async (input) => {
    const path = `${new URL(String(input)).pathname}${new URL(String(input)).search}`;
    switch (path) {
      case "/repos/acme/research-bot/installation":
        return jsonResponse({ id: 99 });
      case "/app/installations/99/access_tokens":
        return jsonResponse({ token: "ghs_test" });
      case "/repos/acme/research-bot":
        return jsonResponse({ default_branch: "main" });
      case "/repos/acme/research-bot/pulls?state=open&head=acme%3Abench%2Fadd-badge-bot":
        return jsonResponse([{ html_url: "https://github.com/acme/research-bot/pull/33" }]);
      default:
        throw new Error(`Unexpected GitHub API call: ${path}`);
    }
  }, async () => {
    await postGithubBadgePrHandler(req.c as any);
  });

  assert.equal(req.response().status, 200);
  assert.equal(req.response().body.status, "existing_pr");
  assert.equal(req.response().body.pr_url, "https://github.com/acme/research-bot/pull/33");
});

// Regression: found in production while running P1 end-to-end verification.
// A malformed GITHUB_APP_PRIVATE_KEY (e.g. literal "\n" characters instead of
// real newlines, a common paste artifact when setting a PEM as a single-line
// secret) throws a plain crypto Error from JWT signing, not a GitHubApiError.
// Both handlers previously only caught GitHubApiError and re-threw everything
// else, producing a raw unhandled 500 instead of a diagnosable status.
test("status handler reports a configuration problem instead of crashing on a malformed private key", async () => {
  const sqlite = freshDb();
  seedRepoAgent(sqlite);
  const env = {
    ...baseEnv(sqlite),
    GITHUB_APP_CLIENT_ID: "Iv23testclientid",
    GITHUB_APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\\nnot-real-key-data\\n-----END RSA PRIVATE KEY-----",
    GITHUB_APP_SLUG: "bench",
  } as Env;
  const req = context(env);

  await getGithubBadgePrStatusHandler(req.c as any);

  assert.equal(req.response().status, 200);
  assert.equal(req.response().body.status, "not_configured");
  assert.match(req.response().body.message, /GITHUB_APP_PRIVATE_KEY/);
});

test("post handler reports a configuration problem instead of crashing on a malformed private key", async () => {
  const sqlite = freshDb();
  seedRepoAgent(sqlite);
  const env = {
    ...baseEnv(sqlite),
    GITHUB_APP_CLIENT_ID: "Iv23testclientid",
    GITHUB_APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\\nnot-real-key-data\\n-----END RSA PRIVATE KEY-----",
    GITHUB_APP_SLUG: "bench",
  } as Env;
  const req = context(env);

  await postGithubBadgePrHandler(req.c as any);

  assert.equal(req.response().status, 503);
  assert.equal(req.response().body.code, "github_app_misconfigured");
});
