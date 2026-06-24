import type { Env, UserRow, AgentRow } from "./types";
import { uid } from "./lib";

const TOKEN_CACHE_TTL = 60;

export async function sha256(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Resolve a Bench API token to its user row.
 * Hot path: hit KV cache first (60s TTL), then D1.
 *
 * Returns null for unknown / revoked tokens.
 */
export async function getUserByToken(env: Env, token: string): Promise<UserRow | null> {
  if (!token || !token.startsWith("bk_")) return null;

  const tokenHash = await sha256(token);
  const cacheKey = `token:${tokenHash}`;

  const cached = await env.CACHE.get(cacheKey, "json").catch(() => null);
  if (cached) return cached as UserRow;

  const row = await env.DB
    .prepare("SELECT * FROM users WHERE api_token = ?")
    .bind(tokenHash)
    .first<UserRow>();

  if (row) {
    await env.CACHE.put(cacheKey, JSON.stringify(row), { expirationTtl: TOKEN_CACHE_TTL });
  }
  return row;
}

/**
 * Look up an agent by (user_id, slug). Auto-creates if missing.
 * First call for a new slug from the SDK triggers creation.
 */
export async function getOrCreateAgent(
  env: Env,
  userId: string,
  slug: string,
  displayName?: string,
): Promise<AgentRow> {
  const existing = await env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(userId, slug)
    .first<AgentRow>();

  if (existing) return existing;

  // Honor per-user `private_by_default` toggle.
  const owner = await env.DB
    .prepare("SELECT private_by_default FROM users WHERE id = ?")
    .bind(userId)
    .first<{ private_by_default: number | null }>();
  const defaultPublic = owner?.private_by_default ? 0 : 1;

  const id = uid("agent");
  await env.DB
    .prepare(
      `INSERT INTO agents (id, user_id, slug, display_name, is_public)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, slug, displayName ?? slug, defaultPublic)
    .run();

  const fresh = await env.DB
    .prepare("SELECT * FROM agents WHERE id = ?")
    .bind(id)
    .first<AgentRow>();

  return fresh!;
}

/**
 * Session cookie helpers — HMAC-signed user_id cookie.
 * Format: <user_id>.<hex_hmac>
 */
const COOKIE_NAME = "bench_session";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

async function hmacSign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function makeSessionCookie(env: Env, userId: string): Promise<string> {
  const secret = env.SESSION_SECRET ?? "dev-secret-change-me";
  const sig = await hmacSign(secret, userId);
  const value = `${userId}.${sig}`;
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function getUserFromCookies(env: Env, cookieHeader: string | null): Promise<UserRow | null> {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
  if (!match) return null;

  const [userId, sig] = match[1].split(".");
  if (!userId || !sig) return null;

  const secret = env.SESSION_SECRET ?? "dev-secret-change-me";
  const expected = await hmacSign(secret, userId);
  if (expected !== sig) return null;

  return env.DB
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();
}

/**
 * Mint a new Bench API token. Returned token is shown ONCE to the user.
 * Only its SHA-256 hash is stored in users.api_token.
 */
export async function mintApiToken(): Promise<{ token: string; hash: string }> {
  const raw = `bk_${crypto.randomUUID().replace(/-/g, "")}`;
  const hash = await sha256(raw);
  return { token: raw, hash };
}
