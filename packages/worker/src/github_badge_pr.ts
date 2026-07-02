import { Buffer } from "node:buffer";
import { createSign } from "node:crypto";
import type { Context } from "hono";
import { baseUrl, jsonForScript, slugify } from "./lib";
import type { AgentRow, Env, UserRow } from "./types";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2026-03-10";
const GITHUB_REPO_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

type GitHubBadgeStatus =
  | "not_configured"
  | "repo_missing"
  | "invalid_repo"
  | "install_required"
  | "ready";

class GitHubApiError extends Error {
  status: number;
  payload: unknown;

  constructor(status: number, message: string, payload: unknown) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.payload = payload;
  }
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shell(body: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Bench GitHub App</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font: 15px -apple-system, system-ui, sans-serif; background:#0b0d12; color:#e6e8ec; max-width: 520px; margin: 80px auto; padding: 0 24px; }
  .card { background:#13161d; border:1px solid #232733; border-radius:12px; padding:28px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { color:#9aa1ad; line-height:1.5; }
  a { color:#8ab4ff; }
</style></head>
<body><div class="card">${body}</div></body></html>`;
}

function appConfigured(env: Env): boolean {
  return !!(
    env.GITHUB_APP_CLIENT_ID?.trim()
    && env.GITHUB_APP_PRIVATE_KEY?.trim()
    && env.GITHUB_APP_SLUG?.trim()
  );
}

function appInstallUrl(env: Env, state?: string): string {
  const url = new URL(`https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`);
  if (state) url.searchParams.set("state", state);
  return url.toString();
}

function parseGithubRepo(url: string | null | undefined): { owner: string; repo: string } | null {
  if (!url) return null;
  const match = GITHUB_REPO_URL_RE.exec(url.trim());
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

function base64Url(input: string | Uint8Array): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function createAppJwt(env: Env): string {
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!clientId || !privateKey) throw new Error("GitHub App is not configured");
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    iat: now - 60,
    exp: now + 9 * 60,
    iss: clientId,
  }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(privateKey);
  return `${header}.${payload}.${base64Url(signature)}`;
}

async function githubJson(
  path: string,
  opts: {
    bearer: string;
    method?: string;
    body?: unknown;
  },
): Promise<any> {
  const response = await fetch(`${GITHUB_API}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${opts.bearer}`,
      "User-Agent": "bench-github-app",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const message = typeof payload?.message === "string" ? payload.message : `GitHub API request failed (${response.status})`;
    throw new GitHubApiError(response.status, message, payload);
  }
  return payload;
}

async function resolveOwnedAgent(env: Env, userId: string, slug: string): Promise<AgentRow | null> {
  return await env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(userId, slug)
    .first<AgentRow>();
}

function badgeMarkdownFor(env: Env, login: string, agent: AgentRow): {
  profileUrl: string;
  badgeUrl: string;
  markdown: string;
} {
  const origin = baseUrl(env);
  const profileUrl = `${origin}/u/${login}/${agent.slug}`;
  const badgeUrl = `${origin}/badge/${login}/${agent.slug}.svg`;
  return {
    profileUrl,
    badgeUrl,
    markdown: `[![${agent.slug}](${badgeUrl})](${profileUrl})`,
  };
}

export function insertBadgeIntoReadme(readme: string, badgeMarkdown: string, badgeUrl: string): {
  changed: boolean;
  content: string;
  reason?: "already_present";
} {
  const normalized = readme.replace(/\r\n/g, "\n");
  if (normalized.includes(badgeUrl) || normalized.includes(badgeMarkdown)) {
    return { changed: false, content: normalized, reason: "already_present" };
  }
  if (!normalized.trim()) {
    return { changed: true, content: `${badgeMarkdown}\n` };
  }

  const firstLineBreak = normalized.indexOf("\n");
  if (normalized.startsWith("# ") || normalized.startsWith("## ")) {
    if (firstLineBreak === -1) {
      return { changed: true, content: `${normalized}\n\n${badgeMarkdown}\n` };
    }
    const head = normalized.slice(0, firstLineBreak);
    const tail = normalized.slice(firstLineBreak + 1).replace(/^\n*/, "");
    return {
      changed: true,
      content: `${head}\n\n${badgeMarkdown}\n${tail}`.replace(/\n{3,}/g, "\n\n"),
    };
  }

  return {
    changed: true,
    content: `${badgeMarkdown}\n\n${normalized}`.replace(/\n{3,}/g, "\n\n"),
  };
}

async function installationForRepo(env: Env, owner: string, repo: string): Promise<{ id: number }> {
  const jwt = createAppJwt(env);
  const payload = await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`, {
    bearer: jwt,
  });
  return { id: payload.id };
}

async function installationToken(env: Env, installationId: number): Promise<string> {
  const jwt = createAppJwt(env);
  const payload = await githubJson(`/app/installations/${installationId}/access_tokens`, {
    bearer: jwt,
    method: "POST",
    body: {
      permissions: {
        contents: "write",
        pull_requests: "write",
      },
    },
  });
  return String(payload.token ?? "");
}

async function githubBadgePrereqs(
  env: Env,
  user: UserRow,
  slug: string,
): Promise<
  | { agent: AgentRow; owner: string; repo: string }
  | { error: Response }
> {
  const agent = await resolveOwnedAgent(env, user.id, slug);
  if (!agent) return { error: Response.json({ error: "agent not found" }, { status: 404 }) };
  if (!agent.is_public) {
    return { error: Response.json({ error: "make the agent public before opening a README badge PR" }, { status: 409 }) };
  }
  if (!agent.repo_url) return { error: Response.json({ error: "set a GitHub repo URL in Settings first" }, { status: 400 }) };
  const repo = parseGithubRepo(agent.repo_url);
  if (!repo) return { error: Response.json({ error: "repo_url must be a valid GitHub repository URL" }, { status: 400 }) };
  return { agent, owner: repo.owner, repo: repo.repo };
}

function jsonStatus(
  c: Context<Ctx>,
  status: GitHubBadgeStatus,
  extras: Record<string, unknown> = {},
): Response {
  return c.json({ status, ...extras });
}

export async function getGithubBadgePrStatusHandler(c: Context<Ctx>): Promise<Response> {
  const user = c.get("user");
  const slug = c.req.param("slug") ?? "";
  const agent = await resolveOwnedAgent(c.env, user.id, slug);
  if (!agent) return c.json({ error: "agent not found" }, 404);

  if (!agent.repo_url) {
    return jsonStatus(c, "repo_missing", {
      message: "Add this agent's GitHub repo URL in Settings before opening a badge PR.",
    });
  }

  const repo = parseGithubRepo(agent.repo_url);
  if (!repo) {
    return jsonStatus(c, "invalid_repo", {
      message: "The saved repo URL is not a valid GitHub repository URL.",
    });
  }

  if (!appConfigured(c.env)) {
    return jsonStatus(c, "not_configured", {
      message: "The GitHub App is not configured on this deployment yet.",
    });
  }

  try {
    await installationForRepo(c.env, repo.owner, repo.repo);
    return jsonStatus(c, "ready", { repo: `${repo.owner}/${repo.repo}` });
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) {
      return jsonStatus(c, "install_required", {
        repo: `${repo.owner}/${repo.repo}`,
        install_url: appInstallUrl(c.env),
        message: "Install the Bench GitHub App on this repository, then come back to open the PR.",
      });
    }
    if (error instanceof GitHubApiError) throw error;
    // A malformed GITHUB_APP_PRIVATE_KEY (e.g. literal \n instead of real
    // newlines from a pasted secret) throws a plain crypto Error from JWT
    // signing, not a GitHubApiError — that's a configuration problem, not
    // an unhandled crash the owner should see as a raw 500.
    return jsonStatus(c, "not_configured", {
      message: "The GitHub App credentials on this deployment could not be used to sign a request. Check GITHUB_APP_PRIVATE_KEY.",
    });
  }
}

function githubSetupMessageBody(env: Env, setupAction: string, state: string): string {
  const dashboardUrl = `${baseUrl(env)}/dashboard`;
  const payload = jsonForScript({
    type: "bench:github-app-installed",
    state,
    setup_action: setupAction,
  });
  return `
    <h1>${setupAction === "install" ? "GitHub App connected" : "GitHub App updated"}</h1>
    <p>Bench can now check the repository installation and open the README badge pull request.</p>
    <p>You can close this window if it does not close automatically.</p>
    <p><a href="${escapeHtml(dashboardUrl)}">Return to your dashboard</a></p>
    <script>
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(${payload}, ${JSON.stringify(new URL(baseUrl(env)).origin)});
        }
      } catch {}
      setTimeout(() => { try { window.close(); } catch {} }, 150);
    </script>
  `;
}

export async function githubAppSetupPage(c: Context<Ctx>): Promise<Response> {
  const state = c.req.query("state") ?? "";
  const setupAction = c.req.query("setup_action") ?? "install";
  return c.html(shell(githubSetupMessageBody(c.env, setupAction, state)));
}

function prBranchName(agent: AgentRow): string {
  return `bench/add-badge-${slugify(agent.slug || "agent").slice(0, 40) || "agent"}`;
}

function branchRef(branch: string): string {
  return `refs/heads/${branch}`;
}

async function findOpenPr(token: string, owner: string, repo: string, headOwner: string, branch: string): Promise<any | null> {
  const payload = await githubJson(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&head=${encodeURIComponent(`${headOwner}:${branch}`)}`,
    { bearer: token },
  );
  return Array.isArray(payload) && payload.length ? payload[0] : null;
}

async function ensureBranch(token: string, owner: string, repo: string, baseBranch: string, branch: string): Promise<void> {
  const ref = await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
    bearer: token,
  });
  try {
    await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, {
      bearer: token,
      method: "POST",
      body: {
        ref: branchRef(branch),
        sha: ref.object.sha,
      },
    });
  } catch (error) {
    if (!(error instanceof GitHubApiError) || error.status !== 422) throw error;
  }
}

async function getReadme(token: string, owner: string, repo: string, ref?: string): Promise<any> {
  const suffix = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  return await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme${suffix}`, {
    bearer: token,
  });
}

function decodeGithubContent(content: string): string {
  return Buffer.from(content.replace(/\n/g, ""), "base64").toString("utf8");
}

function encodeGithubContent(content: string): string {
  return Buffer.from(content, "utf8").toString("base64");
}

export async function postGithubBadgePrHandler(c: Context<Ctx>): Promise<Response> {
  if (!appConfigured(c.env)) {
    return c.json({ error: "GitHub App is not configured on this deployment." }, 503);
  }

  const user = c.get("user");
  const slug = c.req.param("slug") ?? "";
  const prereqs = await githubBadgePrereqs(c.env, user, slug);
  if ("error" in prereqs) return prereqs.error;

  const { agent, owner, repo } = prereqs;
  let installationId: number;
  try {
    installationId = (await installationForRepo(c.env, owner, repo)).id;
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) {
      return c.json({
        error: "Install the Bench GitHub App on this repository first.",
        code: "github_app_install_required",
        install_url: appInstallUrl(c.env),
      }, 409);
    }
    if (error instanceof GitHubApiError) throw error;
    // Same non-GitHubApiError case as the status handler (malformed
    // GITHUB_APP_PRIVATE_KEY) — report it as a configuration problem
    // instead of an unhandled 500.
    return c.json({
      error: "The GitHub App credentials on this deployment could not be used to sign a request. Check GITHUB_APP_PRIVATE_KEY.",
      code: "github_app_misconfigured",
    }, 503);
  }

  const token = await installationToken(c.env, installationId);
  const repoMeta = await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { bearer: token });
  const defaultBranch = String(repoMeta.default_branch || "main");
  const branch = prBranchName(agent);
  const existingPr = await findOpenPr(token, owner, repo, owner, branch);
  if (existingPr?.html_url) {
    return c.json({ status: "existing_pr", pr_url: existingPr.html_url });
  }

  await ensureBranch(token, owner, repo, defaultBranch, branch);

  let readme: any;
  try {
    readme = await getReadme(token, owner, repo, branch);
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) {
      return c.json({ error: "This repository does not have a README that Bench can patch." }, 409);
    }
    throw error;
  }

  const badge = badgeMarkdownFor(c.env, user.github_login, agent);
  const current = decodeGithubContent(String(readme.content || ""));
  const updated = insertBadgeIntoReadme(current, badge.markdown, badge.badgeUrl);
  if (!updated.changed) {
    return c.json({ status: "already_present", message: "README already contains the Bench badge." }, 409);
  }

  await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeURIComponent(readme.path)}`, {
    bearer: token,
    method: "PUT",
    body: {
      message: `docs: add Bench badge for ${agent.slug}`,
      content: encodeGithubContent(updated.content),
      sha: readme.sha,
      branch,
    },
  });

  const pr = await githubJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
    bearer: token,
    method: "POST",
    body: {
      title: `Add Bench badge for ${agent.slug}`,
      head: branch,
      base: defaultBranch,
      body: [
        `Adds the Bench README badge for \`@${user.github_login}/${agent.slug}\`.`,
        "",
        "Markdown:",
        "",
        "```md",
        badge.markdown,
        "```",
      ].join("\n"),
      maintainer_can_modify: true,
    },
  });

  return c.json({ status: "created", pr_url: pr.html_url }, 201);
}
