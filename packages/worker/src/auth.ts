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
export interface RecipeFields {
  model?: string;
  framework?: string;
  architecture?: string;
  tools?: string[];
}

function normalizeRecipe(recipe?: RecipeFields) {
  const tools = recipe?.tools
    ?.slice(0, 20)
    .map((tool) => tool.trim().slice(0, 60))
    .filter(Boolean);

  return {
    model: recipe?.model?.trim().slice(0, 60) || null,
    framework: recipe?.framework?.trim().slice(0, 60) || null,
    architecture: recipe?.architecture?.trim().slice(0, 100) || null,
    tools: tools?.length ? JSON.stringify(tools) : null,
  };
}

export async function getOrCreateAgent(
  env: Env,
  userId: string,
  slug: string,
  displayName?: string,
  recipe?: RecipeFields,
): Promise<AgentRow> {
  const existing = await env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(userId, slug)
    .first<AgentRow>();

  const normalizedRecipe = normalizeRecipe(recipe);

  if (existing) {
    const setClauses: string[] = [];
    const bindings: unknown[] = [];
    const addUpdate = (column: string, value: string | null) => {
      setClauses.push(`${column} = ?`);
      bindings.push(value);
    };

    if (recipe?.model !== undefined && normalizedRecipe.model !== existing.model) {
      addUpdate("model", normalizedRecipe.model);
    }
    if (recipe?.framework !== undefined && normalizedRecipe.framework !== existing.framework) {
      addUpdate("framework", normalizedRecipe.framework);
    }
    if (recipe?.architecture !== undefined && normalizedRecipe.architecture !== existing.architecture) {
      addUpdate("architecture", normalizedRecipe.architecture);
    }
    if (recipe?.tools !== undefined && normalizedRecipe.tools !== existing.tools) {
      addUpdate("tools", normalizedRecipe.tools);
    }

    if (!setClauses.length) return existing;

    await env.DB
      .prepare(`UPDATE agents SET ${setClauses.join(", ")} WHERE id = ?`)
      .bind(...bindings, existing.id)
      .run();

    const updated = await env.DB
      .prepare("SELECT * FROM agents WHERE id = ?")
      .bind(existing.id)
      .first<AgentRow>();
    return updated!;
  }

  // Honor per-user `private_by_default` toggle.
  const owner = await env.DB
    .prepare("SELECT private_by_default FROM users WHERE id = ?")
    .bind(userId)
    .first<{ private_by_default: number | null }>();
  const defaultPublic = owner?.private_by_default ? 0 : 1;

  const id = uid("agent");
  await env.DB
    .prepare(
      `INSERT INTO agents (
         id, user_id, slug, display_name, is_public,
         hide_inputs, hide_outputs,
         model, framework, architecture, tools
       )
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      slug,
      displayName ?? slug,
      defaultPublic,
      normalizedRecipe.model,
      normalizedRecipe.framework,
      normalizedRecipe.architecture,
      normalizedRecipe.tools,
    )
    .run();

  const fresh = await env.DB
    .prepare("SELECT * FROM agents WHERE id = ?")
    .bind(id)
    .first<AgentRow>();

  return fresh!;
}

/**
 * Session cookie helpers — HMAC-signed user_id + server-validated expiry.
 * Format: <user_id>.<expires_unix_seconds>.<hex_hmac>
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

async function hmacVerify(secret: string, payload: string, signature: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const bytes = Uint8Array.from(
    signature.match(/.{2}/g) ?? [],
    (byte) => parseInt(byte, 16),
  );
  return crypto.subtle.verify(
    "HMAC",
    key,
    bytes,
    new TextEncoder().encode(payload),
  );
}

export async function makeSessionCookie(env: Env, userId: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE;
  const payload = `${userId}.${expires}`;
  const sig = await hmacSign(env.SESSION_SECRET, payload);
  const value = `${payload}.${sig}`;
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function getUserFromCookies(env: Env, cookieHeader: string | null): Promise<UserRow | null> {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
  if (!match) return null;

  const [userId, expiresRaw, sig] = match[1].split(".");
  if (!userId || !expiresRaw || !sig) return null;
  const expires = Number(expiresRaw);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) {
    return null;
  }

  if (!await hmacVerify(env.SESSION_SECRET, `${userId}.${expires}`, sig)) return null;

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

/**
 * Per-agent ingest keys (bka_ prefix, distinct from the account-wide bk_
 * token) — scoped to exactly one agent so an owner can revoke a single
 * agent's ingest access without rotating every other agent's credential.
 */
export async function mintAgentIngestKey(): Promise<{ token: string; hash: string; suffix: string }> {
  const raw = `bka_${crypto.randomUUID().replace(/-/g, "")}`;
  const hash = await sha256(raw);
  return { token: raw, hash, suffix: raw.slice(-4) };
}

/**
 * Resolve a per-agent ingest key to its agent + owning user. Returns null
 * for unknown or revoked keys. No KV cache here (unlike getUserByToken) —
 * agent keys are rotated/revoked far less often than they're minted, and
 * the ingest path already pays one D1 round trip either way.
 */
export async function getAgentByIngestKey(
  env: Env,
  token: string,
): Promise<{ agent: AgentRow; owner: UserRow } | null> {
  if (!token || !token.startsWith("bka_")) return null;

  const hash = await sha256(token);
  const agent = await env.DB
    .prepare("SELECT * FROM agents WHERE ingest_key_hash = ? AND ingest_key_revoked_at IS NULL")
    .bind(hash)
    .first<AgentRow>();
  if (!agent) return null;

  const owner = await env.DB
    .prepare("SELECT * FROM users WHERE id = ?")
    .bind(agent.user_id)
    .first<UserRow>();
  if (!owner) return null;

  return { agent, owner };
}
