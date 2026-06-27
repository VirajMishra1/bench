/**
 * request_auth.ts — shared auth/CSRF resolution for requireUser in index.ts.
 *
 * Extracted so the cookie-vs-token resolution and the CSRF check can be
 * driven directly in tests without a Workers runtime (index.ts itself can't
 * be imported under plain Node — it transitively pulls in cloudflare:workers
 * via `export { AgentDO } from "./do/agent"`).
 */

import type { Env, UserRow } from "./types";
import { getUserFromCookies, getUserByToken } from "./auth";

export const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export interface ResolvedAuth {
  user: UserRow;
  viaCookie: boolean;
}

/**
 * Resolve a request to its authenticated user: browser session cookie first,
 * falling back to an account X-Bench-Key (lets server-to-server callers like
 * the GitHub Action hit the dashboard API without a cookie jar).
 */
export async function resolveAuthedUser(
  env: Env,
  cookieHeader: string | null,
  tokenHeader: string | null,
): Promise<ResolvedAuth | null> {
  const cookieUser = await getUserFromCookies(env, cookieHeader);
  if (cookieUser) return { user: cookieUser, viaCookie: true };
  if (tokenHeader) {
    const tokenUser = await getUserByToken(env, tokenHeader);
    if (tokenUser) return { user: tokenUser, viaCookie: false };
  }
  return null;
}

/**
 * CSRF check for cookie-authenticated mutating requests. Token-authenticated
 * requests are exempt — a browser never attaches a custom X-Bench-Key header
 * to a cross-site request, so that auth path is CSRF-immune by construction.
 */
export function csrfOk(method: string, origin: string | null | undefined, expectedOrigin: string): boolean {
  if (!MUTATING_METHODS.has(method)) return true;
  return !!origin && origin === expectedOrigin;
}
