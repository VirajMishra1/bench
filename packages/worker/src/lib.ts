import type { Env } from "./types";

export function baseUrl(env: Env): string {
  return env.BASE_URL || "https://bench.virajmishratakehome.workers.dev";
}

export function jsonForScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

export function uid(prefix = ""): string {
  const r = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  return prefix ? `${prefix}_${r}` : r;
}

export function token(prefix = "bk"): string {
  const r = crypto.randomUUID().replace(/-/g, "");
  return `${prefix}_${r}`;
}

/**
 * Rewrites any "@login" vanity path to its canonical target, or null if the
 * path isn't a vanity path at all:
 *   /@login             → /u/login
 *   /@login/slug         → /u/login/slug
 *   /badge/@login/slug   → /badge/login/slug
 *   /embed/@login/slug   → /embed/login/slug
 *   /og/@login/slug      → /og/login/slug
 *
 * Deliberately does not use Hono route patterns for this. Five routes across
 * this app used to register the vanity form as "/@:login" (or
 * "/prefix/@:login/:slug") — a literal prefix character glued directly onto
 * a ":param" within one segment. That syntax never matches any request in
 * Hono (confirmed by testing an unrelated prefix character too: "/x:login"
 * also never matches "/xFoo" — a general Hono routing limitation, not
 * specific to "@"). Every one of these vanity URLs — including the one
 * dashboard.html's own settings copy advertises to users — silently fell
 * through to the SPA fallback instead of redirecting or 404ing, in every
 * environment, since they were written.
 *
 * Hono's regex param-constraint syntax ("/:handle{@.+}") looked like a fix,
 * but decodes "%" in the *pattern* at registration time while leaving the
 * *request* path undecoded at match time when a wildcard route is also
 * registered elsewhere in the app — both the "@..." and literal "%40..."
 * constrained patterns end up compiled to look for the same decoded "@"
 * prefix, so neither matches the "%40..." form Cloudflare's edge actually
 * delivers (it percent-encodes a literal "@" in the request path before the
 * Worker ever sees it). Plain string checks on the raw, undecoded path
 * sidestep all of that ambiguity.
 */
export function vanityHandleRedirect(path: string): string | null {
  if (path.startsWith("/@") || path.startsWith("/%40")) {
    const rest = path.startsWith("/%40") ? path.slice(4) : path.slice(2);
    return rest ? `/u/${rest}` : null;
  }
  const match = path.match(/^(\/(?:badge|embed|og))\/(?:@|%40)(.+)$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function sseChunk(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}
