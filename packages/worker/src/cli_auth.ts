/**
 * cli_auth.ts — browser-mediated CLI login ("bench login").
 *
 * `bench init` can scaffold a local manifest but has no way to mint a scoped
 * bka_ ingest key by itself: minting requires an authenticated browser
 * session and an agent row, neither of which an unauthenticated local CLI
 * process has. This is the same shape as `gh auth login -w` / `vercel login`:
 * the CLI starts a loopback HTTP server, opens this page in the user's
 * browser, the user approves while signed in, and the worker redirects the
 * browser straight back to the CLI's local callback with the freshly minted
 * key.
 *
 * The callback target is always `http://127.0.0.1:<port>/callback` — the
 * host is a hardcoded literal, never taken from user input, so there is no
 * open-redirect path for the key to leak off the user's own machine.
 */

import type { Context } from "hono";
import type { Env, UserRow } from "./types";
import { getOrCreateAgent, getUserFromCookies, mintAgentIngestKey } from "./auth";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };

const SLUG_RE = /^[a-zA-Z0-9_-]{1,60}$/;
const STATE_RE = /^[A-Za-z0-9_-]{8,128}$/;
const PORT_RE = /^\d{2,5}$/;

function escape(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shell(body: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Bench CLI login</title>
<style>
  body { font: 15px -apple-system, system-ui, sans-serif; background:#0b0d12; color:#e6e8ec; max-width: 480px; margin: 80px auto; padding: 0 24px; }
  .card { background:#13161d; border:1px solid #232733; border-radius:12px; padding:28px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { color:#9aa1ad; line-height:1.5; }
  .btn { display:inline-block; background:#3b82f6; color:#fff; border:none; padding:10px 18px; border-radius:8px; font-size:14px; cursor:pointer; text-decoration:none; }
  .btn.secondary { background:transparent; border:1px solid #232733; color:#9aa1ad; margin-left:8px; }
  code { background:#1c2029; padding:2px 6px; border-radius:4px; }
</style></head>
<body><div class="card">${body}</div></body></html>`;
}

function badRequest(c: Context<Ctx>): Response {
  return c.html(
    shell(`<h1>Invalid login link</h1><p>This Bench CLI login link is malformed or expired. Run <code>bench login</code> again.</p>`),
    400,
  );
}

export async function cliAuthPage(c: Context<Ctx>): Promise<Response> {
  const state = c.req.query("state") ?? "";
  const portRaw = c.req.query("port") ?? "";
  const slug = c.req.query("slug") ?? "";
  const displayName = c.req.query("name") || slug;

  if (!STATE_RE.test(state) || !PORT_RE.test(portRaw) || !SLUG_RE.test(slug)) return badRequest(c);
  const port = parseInt(portRaw, 10);
  if (port < 1024 || port > 65535) return badRequest(c);

  const user = await getUserFromCookies(c.env, c.req.header("cookie") ?? null);
  if (!user) {
    return c.html(
      shell(
        `<h1>Sign in to Bench</h1>
         <p>The Bench CLI on your machine wants to connect to your account.</p>
         <a class="btn" href="/auth/github">Sign in with GitHub</a>
         <p style="margin-top:16px">After signing in, run <code>bench login</code> again to finish connecting.</p>`,
      ),
    );
  }

  return c.html(
    shell(
      `<h1>Connect Bench CLI</h1>
       <p>A CLI on your machine wants to mint an ingest key for agent <code>${escape(slug)}</code>
          (${escape(displayName)}) under your account <code>@${escape(user.github_login)}</code>.</p>
       <form method="POST" action="/api/cli-auth/approve">
         <input type="hidden" name="state" value="${escape(state)}">
         <input type="hidden" name="port" value="${escape(portRaw)}">
         <input type="hidden" name="slug" value="${escape(slug)}">
         <input type="hidden" name="display_name" value="${escape(displayName)}">
         <button class="btn" type="submit">Approve</button>
         <a class="btn secondary" href="javascript:window.close()">Cancel</a>
       </form>`,
    ),
  );
}

export async function cliAuthApproveHandler(c: Context<Ctx>): Promise<Response> {
  const user = c.get("user");
  const body = await c.req.parseBody();
  const state = String(body.state ?? "");
  const portRaw = String(body.port ?? "");
  const slug = String(body.slug ?? "");
  const displayName = String(body.display_name ?? "").trim();

  if (!STATE_RE.test(state) || !PORT_RE.test(portRaw) || !SLUG_RE.test(slug)) {
    return c.json({ error: "invalid cli-auth parameters" }, 400);
  }
  const port = parseInt(portRaw, 10);
  if (port < 1024 || port > 65535) {
    return c.json({ error: "invalid callback port" }, 400);
  }

  const agent = await getOrCreateAgent(c.env, user.id, slug, displayName || undefined);
  const { token, hash, suffix } = await mintAgentIngestKey();
  await c.env.DB
    .prepare(`UPDATE agents SET ingest_key_hash = ?, ingest_key_suffix = ?, ingest_key_revoked_at = NULL WHERE id = ?`)
    .bind(hash, suffix, agent.id)
    .run();

  // Host is a hardcoded loopback literal — never derived from input — so this
  // redirect cannot be steered off the user's own machine.
  const target = `http://127.0.0.1:${port}/callback?state=${encodeURIComponent(state)}&key=${encodeURIComponent(token)}&slug=${encodeURIComponent(agent.slug)}`;
  return new Response(null, { status: 302, headers: { Location: target } });
}
