import type { Context } from "hono";
import type { Env, UserRow } from "./types";
import { uid } from "./lib";
import { mintApiToken, makeSessionCookie } from "./auth";
import { recordActivationEvent } from "./activation_metrics";

/**
 * GitHub OAuth handlers.
 *
 * Setup (one-time):
 *   1. github.com/settings/developers → New OAuth App
 *      Homepage:      https://bench.virajmishratakehome.workers.dev
 *      Callback URL:  https://bench.virajmishratakehome.workers.dev/auth/github/callback
 *   2. Set GITHUB_OAUTH_CLIENT_ID in wrangler.jsonc vars
 *   3. wrangler secret put GITHUB_OAUTH_CLIENT_SECRET
 *   4. wrangler secret put SESSION_SECRET (random 32+ chars)
 */

const STATE_COOKIE = "bench_oauth_state";

export async function oauthStart(c: Context<{ Bindings: Env }>): Promise<Response> {
  const clientId = c.env.GITHUB_OAUTH_CLIENT_ID;
  if (!clientId || clientId.startsWith("FILL_")) {
    return c.json({ error: "GitHub OAuth not configured" }, 503);
  }

  const state = crypto.randomUUID();
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "read:user");
  url.searchParams.set("state", state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: url.toString(),
      "Set-Cookie": `${STATE_COOKIE}=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
    },
  });
}

export async function oauthCallback(c: Context<{ Bindings: Env }>): Promise<Response> {
  const code = c.req.query("code");
  const state = c.req.query("state");
  const cookieHeader = c.req.header("cookie") ?? "";
  const cookieState = cookieHeader.match(new RegExp(`${STATE_COOKIE}=([^;]+)`))?.[1];

  if (!code || !state || !cookieState || state !== cookieState) {
    return c.json({ error: "invalid oauth state" }, 400);
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: c.env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: c.env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
    }),
  });
  const tokenJson = await tokenRes.json<{ access_token?: string; error?: string }>();
  if (!tokenJson.access_token) {
    return c.json({ error: "oauth exchange failed", detail: tokenJson.error }, 500);
  }

  const ghRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      "User-Agent": "Bench",
      Accept: "application/vnd.github+json",
    },
  });
  if (!ghRes.ok) return c.json({ error: "github user fetch failed" }, 500);
  const gh = await ghRes.json<{ id: number; login: string; avatar_url: string }>();

  // Upsert user
  const existing = await c.env.DB
    .prepare("SELECT * FROM users WHERE github_id = ?")
    .bind(String(gh.id))
    .first<UserRow>();

  let userId: string;
  let apiTokenForDisplay: string | null = null;

  if (existing) {
    userId = existing.id;
    await c.env.DB
      .prepare("UPDATE users SET github_login = ?, avatar_url = ? WHERE id = ?")
      .bind(gh.login, gh.avatar_url, userId)
      .run();
  } else {
    userId = uid("user");
    const { token, hash } = await mintApiToken();
    apiTokenForDisplay = token;
    await c.env.DB
      .prepare(
        `INSERT INTO users (id, github_id, github_login, avatar_url, api_token)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(userId, String(gh.id), gh.login, gh.avatar_url, hash)
      .run();
    // Fire-and-forget: best-effort activation counter (never blocks signup).
    recordActivationEvent(c.env, "signup", userId).catch(() => {});
  }

  const sessionCookie = await makeSessionCookie(c.env, userId);
  const clearState = `${STATE_COOKIE}=; Path=/; Max-Age=0`;
  const redirect = apiTokenForDisplay
    ? `/dashboard?welcome=1#token=${encodeURIComponent(apiTokenForDisplay)}`
    : "/dashboard";

  return new Response(null, {
    status: 302,
    headers: [
      ["Set-Cookie", sessionCookie],
      ["Set-Cookie", clearState],
      ["Location", redirect],
    ] as unknown as Headers,
  });
}
