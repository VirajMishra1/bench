/**
 * Safe MVP remote invocation gateway.
 *
 * This gateway only invokes an immutable, advertised `protocol: "https"`
 * interface after an owner explicitly enables a policy. It never reads or
 * forwards publisher credentials.
 *
 * DNS-rebinding limitation: manifest validation blocks literal localhost,
 * private, and link-local addresses, but Workers does not expose a DNS-pinning
 * primitive here. A public hostname can change DNS after publication. Keep
 * this handler behind explicit rollout controls until egress can be enforced
 * by an outbound proxy/Worker with DNS-aware policy. Redirects are disabled,
 * request/response sizes and duration are bounded, and all agents remain
 * deny-by-default.
 */

import type { Context } from "hono";
import type {
  AgentInvocationPolicyRow,
  AgentRow,
  CapabilityManifestRow,
  CapabilityManifestV1,
  Env,
  UserRow,
} from "./types";
import { resolveAuthedUser } from "./request_auth";
import { validateCapabilityManifest } from "./capabilities";
import { redactValue } from "./redact";
import { nowIso, uid } from "./lib";
import { sha256 } from "./auth";

const MAX_INPUT_BYTES = 32 * 1024;
const MAX_REQUEST_BYTES = MAX_INPUT_BYTES + 2048;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,128}$/;
const SKILL_ID = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

type InvocationFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

interface GatewayDeps {
  fetcher?: InvocationFetch;
  now?: () => string;
  timeoutMs?: number;
}

interface InvocationRequest {
  skill: string;
  input: unknown;
}

interface InvocationRow {
  id: string;
  agent_id: string;
  manifest_id: string;
  manifest_version: number;
  caller_user_id: string | null;
  caller_key: string;
  idempotency_hash: string;
  request_fingerprint: string;
  skill_id: string;
  input_json: string;
  status: string;
  error_code: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  decided_at: string | null;
  decided_by_user_id: string | null;
}

interface EvidenceRow {
  upstream_http_status: number | null;
  content_type: string | null;
  response_bytes: number;
  output_json: string | null;
}

type ParsedBody =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 | 415; error: string };

class InvocationTimeoutError extends Error {}
class ResponseTooLargeError extends Error {
  constructor(readonly observedBytes: number) {
    super("upstream response exceeds 1 MiB");
  }
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export async function readBoundedJsonRequest(
  request: Request,
  maxBytes = MAX_REQUEST_BYTES,
): Promise<ParsedBody> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/json")) {
    return { ok: false, status: 415, error: "content-type must be application/json" };
  }

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: "request body is too large" };
  }

  const reader = request.body?.getReader();
  if (!reader) return { ok: false, status: 400, error: "JSON body is required" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: "request body is too large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "unable to read request body" };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400, error: "invalid JSON" };
  }
}

export async function readBoundedResponse(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<{ text: string; bytes: number }> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new ResponseTooLargeError(declared);
  }
  if (!response.body) return { text: "", bytes: 0 };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ResponseTooLargeError(total);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), bytes: total };
}

export async function fetchWithTimeout(
  fetcher: InvocationFetch,
  endpoint: string,
  body: unknown,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetcher(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (controller.signal.aborted) throw new InvocationTimeoutError("upstream timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function consumeDailyQuota(
  env: Pick<Env, "DB">,
  agentId: string,
  quotaDay: string,
  limit: number,
  updatedAt: string,
): Promise<number | null> {
  if (!Number.isInteger(limit) || limit < 1) return null;
  const row = await env.DB
    .prepare(
      `INSERT INTO remote_invocation_daily_quota
         (agent_id, quota_day, used, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(agent_id, quota_day) DO UPDATE SET
         used = used + 1,
         updated_at = excluded.updated_at
       WHERE used < ?
       RETURNING used`,
    )
    .bind(agentId, quotaDay, updatedAt, limit)
    .first<{ used: number }>();
  return row?.used ?? null;
}

function parseInvocationRequest(value: unknown):
  | { ok: true; value: InvocationRequest }
  | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "body must be an object" };
  }
  const record = value as Record<string, unknown>;
  const extra = Object.keys(record).find((key) => key !== "skill" && key !== "input");
  if (extra) return { ok: false, error: `unknown field "${extra}"` };
  if (typeof record.skill !== "string" || !SKILL_ID.test(record.skill)) {
    return { ok: false, error: "skill must be a lowercase skill id" };
  }
  if (!Object.prototype.hasOwnProperty.call(record, "input")) {
    return { ok: false, error: "input is required" };
  }
  const serialized = JSON.stringify(record.input);
  if (serialized === undefined || byteLength(serialized) > MAX_INPUT_BYTES) {
    return { ok: false, error: "input exceeds 32 KiB" };
  }
  return { ok: true, value: { skill: record.skill, input: record.input } };
}

function parseManifest(row: CapabilityManifestRow): CapabilityManifestV1 | null {
  try {
    const result = validateCapabilityManifest(JSON.parse(row.manifest_json));
    return result.ok ? result.value : null;
  } catch {
    return null;
  }
}

function parseAllowedCallers(policy: AgentInvocationPolicyRow): string[] {
  try {
    const parsed = JSON.parse(policy.allowed_caller_ids);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function parseOutput(text: string, contentType: string | null): unknown {
  if (!text) return null;
  if (contentType?.toLowerCase().includes("json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function readEvidence(env: Env, invocationId: string): Promise<EvidenceRow | null> {
  return env.DB
    .prepare(
      `SELECT upstream_http_status, content_type, response_bytes, output_json
       FROM remote_invocation_evidence WHERE invocation_id = ?`,
    )
    .bind(invocationId)
    .first<EvidenceRow>();
}

function decodedOutput(evidence: EvidenceRow | null): unknown {
  if (!evidence?.output_json) return null;
  try {
    return JSON.parse(evidence.output_json);
  } catch {
    return null;
  }
}

async function respondForInvocation(
  c: Context<{ Bindings: Env; Variables: { user: UserRow } }>,
  invocation: InvocationRow,
  replayed: boolean,
) {
  const evidence = await readEvidence(c.env, invocation.id);
  const body = {
    invocation_id: invocation.id,
    status: invocation.status,
    skill: invocation.skill_id,
    output: decodedOutput(evidence),
    replayed,
    error: invocation.error_code,
  };
  if (invocation.status === "succeeded") return c.json(body, 200);
  if (
    invocation.status === "pending_approval"
    || invocation.status === "approved"
    || invocation.status === "reserved"
    || invocation.status === "dispatching"
  ) {
    return c.json(body, 202);
  }
  if (invocation.status === "rejected") return c.json(body, 403);
  if (invocation.status === "rejected_quota") return c.json(body, 429);
  if (invocation.status === "timed_out") return c.json(body, 504);
  return c.json(body, 502);
}

async function updateStatus(
  env: Env,
  id: string,
  status: string,
  now: string,
  errorCode: string | null = null,
): Promise<void> {
  await env.DB
    .prepare(
      `UPDATE remote_agent_invocations
       SET status = ?, error_code = ?,
           started_at = CASE WHEN ? = 'dispatching' THEN COALESCE(started_at, ?) ELSE started_at END,
           completed_at = CASE
             WHEN ? IN ('succeeded','failed','timed_out','response_too_large','rejected_quota')
             THEN ? ELSE completed_at END
       WHERE id = ?`,
    )
    .bind(status, errorCode, status, now, status, now, id)
    .run();
}

async function storeEvidence(
  env: Env,
  invocationId: string,
  response: Response,
  bytes: number,
  output: unknown,
  recordedAt: string,
): Promise<void> {
  const contentType = response.headers.get("content-type")?.slice(0, 255) ?? null;
  await env.DB
    .prepare(
      `INSERT INTO remote_invocation_evidence
         (invocation_id, upstream_http_status, content_type, response_bytes, output_json, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      invocationId,
      response.status,
      contentType,
      bytes,
      JSON.stringify(redactValue(output)),
      recordedAt,
    )
    .run();
}

export function createRemoteInvocationHandler(deps: GatewayDeps = {}) {
  const clock = deps.now ?? nowIso;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async function remoteInvocationHandler(
    c: Context<{ Bindings: Env; Variables: { user: UserRow } }>,
  ) {
    if (!deps.fetcher && !c.env.EGRESS) {
      return c.json({
        error: "remote invocation requires a policy-enforced egress binding",
        code: "remote_invocation_egress_unavailable",
      }, 503);
    }
    const fetcher: InvocationFetch = deps.fetcher
      ?? ((input, init) => c.env.EGRESS!.fetch(input, init));

    const login = c.req.param("login") ?? "";
    const slug = c.req.param("slug") ?? "";
    const agent = await c.env.DB
      .prepare(
        `SELECT a.*, u.github_login
         FROM agents a JOIN users u ON u.id = a.user_id
         WHERE lower(u.github_login) = lower(?) AND a.slug = ? AND a.is_public = 1`,
      )
      .bind(login, slug)
      .first<AgentRow & { github_login: string }>();
    if (!agent) return c.json({ error: "agent not found" }, 404);

    const manifestRow = await c.env.DB
      .prepare(
        `SELECT * FROM agent_capability_manifests
         WHERE agent_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .bind(agent.id)
      .first<CapabilityManifestRow>();
    if (!manifestRow) return c.json({ error: "capability manifest not found" }, 404);
    const manifest = parseManifest(manifestRow);
    if (!manifest) return c.json({ error: "capability manifest is invalid" }, 409);

    const policy = await c.env.DB
      .prepare("SELECT * FROM agent_invocation_policies WHERE agent_id = ?")
      .bind(agent.id)
      .first<AgentInvocationPolicyRow>();
    if (
      !policy
      || !["approval", "allowlist", "public_quota"].includes(policy.mode)
    ) {
      return c.json({ error: "remote invocation is disabled" }, 403);
    }

    const idempotencyKey = c.req.header("idempotency-key") ?? "";
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
      return c.json({ error: "Idempotency-Key must be 16-128 safe characters" }, 400);
    }

    const body = await readBoundedJsonRequest(c.req.raw);
    if (!body.ok) return c.json({ error: body.error }, body.status);
    const request = parseInvocationRequest(body.value);
    if (!request.ok) return c.json({ error: request.error }, request.error.includes("32 KiB") ? 413 : 400);
    if (!manifest.skills.some((skill) => skill.id === request.value.skill)) {
      return c.json({ error: "skill is not advertised by this manifest" }, 400);
    }

    const endpoint = manifest.interfaces.find((entry) => entry.protocol === "https");
    if (!endpoint) {
      return c.json({ error: "manifest has no invocable protocol=https endpoint" }, 422);
    }

    const auth = await resolveAuthedUser(
      c.env,
      c.req.header("cookie") ?? null,
      c.req.header("x-bench-key") ?? null,
    );
    if ((policy.mode === "approval" || policy.mode === "allowlist") && !auth) {
      return c.json({ error: "authentication required" }, 401);
    }
    if (
      policy.mode === "allowlist"
      && (!auth || !parseAllowedCallers(policy).includes(auth.user.id))
    ) {
      return c.json({ error: "caller is not allowed" }, 403);
    }

    const callerKey = auth ? `user:${auth.user.id}` : "anonymous";
    const idempotencyHash = await sha256(idempotencyKey);
    const requestFingerprint = await sha256(JSON.stringify({
      manifest_id: manifestRow.id,
      skill: request.value.skill,
      input: request.value.input,
    }));
    const existing = await c.env.DB
      .prepare(
        `SELECT * FROM remote_agent_invocations
         WHERE agent_id = ? AND caller_key = ? AND idempotency_hash = ?`,
      )
      .bind(agent.id, callerKey, idempotencyHash)
      .first<InvocationRow>();
    let activeInvocation: InvocationRow | null = null;
    let replayed = false;
    if (existing) {
      if (existing.request_fingerprint !== requestFingerprint) {
        return c.json({ error: "Idempotency-Key was already used for a different request" }, 409);
      }
      if (existing.status !== "approved") {
        return respondForInvocation(c, existing, true);
      }
      if (policy.mode !== "approval") {
        return c.json({ error: "approval policy is no longer active" }, 409);
      }
      const dispatchAt = clock();
      activeInvocation = await c.env.DB
        .prepare(
          `UPDATE remote_agent_invocations
           SET status = 'dispatching', started_at = COALESCE(started_at, ?)
           WHERE id = ? AND status = 'approved'
           RETURNING *`,
        )
        .bind(dispatchAt, existing.id)
        .first<InvocationRow>();
      if (!activeInvocation) {
        const claimed = await c.env.DB
          .prepare("SELECT * FROM remote_agent_invocations WHERE id = ?")
          .bind(existing.id)
          .first<InvocationRow>();
        if (!claimed) return c.json({ error: "invocation not found" }, 404);
        return respondForInvocation(c, claimed, true);
      }
      replayed = true;
    }

    if (!activeInvocation) {
      const createdAt = clock();
      const invocationId = uid("invoke");
      const initialStatus = policy.mode === "approval" ? "pending_approval" : "reserved";
      const inserted = await c.env.DB
        .prepare(
          `INSERT OR IGNORE INTO remote_agent_invocations
             (id, agent_id, manifest_id, manifest_version, caller_user_id, caller_key,
              idempotency_hash, request_fingerprint, skill_id, input_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING *`,
        )
        .bind(
          invocationId,
          agent.id,
          manifestRow.id,
          manifestRow.version,
          auth?.user.id ?? null,
          callerKey,
          idempotencyHash,
          requestFingerprint,
          request.value.skill,
          JSON.stringify(redactValue(request.value.input)),
          initialStatus,
          createdAt,
        )
        .first<InvocationRow>();

      if (!inserted) {
        const raced = await c.env.DB
          .prepare(
            `SELECT * FROM remote_agent_invocations
             WHERE agent_id = ? AND caller_key = ? AND idempotency_hash = ?`,
          )
          .bind(agent.id, callerKey, idempotencyHash)
          .first<InvocationRow>();
        if (!raced) return c.json({ error: "unable to reserve invocation" }, 503);
        if (raced.request_fingerprint !== requestFingerprint) {
          return c.json({ error: "Idempotency-Key was already used for a different request" }, 409);
        }
        return respondForInvocation(c, raced, true);
      }

      if (policy.mode === "approval") {
        return respondForInvocation(c, inserted, false);
      }

      if (policy.mode === "public_quota") {
        const used = await consumeDailyQuota(
          c.env,
          agent.id,
          createdAt.slice(0, 10),
          policy.public_daily_quota,
          createdAt,
        );
        if (used === null) {
          await updateStatus(c.env, invocationId, "rejected_quota", createdAt, "daily_quota_exceeded");
          return respondForInvocation(c, { ...inserted, status: "rejected_quota", error_code: "daily_quota_exceeded" }, false);
        }
      }

      await updateStatus(c.env, invocationId, "dispatching", createdAt);
      activeInvocation = { ...inserted, status: "dispatching", started_at: createdAt };
    }

    const invocationId = activeInvocation.id;
    let upstream: Response | null = null;
    try {
      upstream = await fetchWithTimeout(
        fetcher,
        endpoint.url,
        {
          invocation_id: invocationId,
          skill: request.value.skill,
          input: request.value.input,
        },
        timeoutMs,
      );
      const bounded = await readBoundedResponse(upstream);
      const output = parseOutput(bounded.text, upstream.headers.get("content-type"));
      await storeEvidence(c.env, invocationId, upstream, bounded.bytes, output, clock());

      const status = upstream.ok ? "succeeded" : "failed";
      const errorCode = upstream.ok ? null : `upstream_http_${upstream.status}`;
      const completedAt = clock();
      await updateStatus(c.env, invocationId, status, completedAt, errorCode);
      return respondForInvocation(
        c,
        { ...activeInvocation, status, error_code: errorCode, completed_at: completedAt },
        replayed,
      );
    } catch (error) {
      const completedAt = clock();
      if (error instanceof InvocationTimeoutError) {
        await updateStatus(c.env, invocationId, "timed_out", completedAt, "upstream_timeout");
        return respondForInvocation(
          c,
          { ...activeInvocation, status: "timed_out", error_code: "upstream_timeout", completed_at: completedAt },
          replayed,
        );
      }
      if (error instanceof ResponseTooLargeError) {
        if (upstream) {
          await storeEvidence(
            c.env,
            invocationId,
            upstream,
            error.observedBytes,
            null,
            completedAt,
          );
        }
        await updateStatus(c.env, invocationId, "response_too_large", completedAt, "upstream_response_too_large");
        return respondForInvocation(
          c,
          { ...activeInvocation, status: "response_too_large", error_code: "upstream_response_too_large", completed_at: completedAt },
          replayed,
        );
      }
      await updateStatus(c.env, invocationId, "failed", completedAt, "upstream_fetch_failed");
      return respondForInvocation(
        c,
        { ...activeInvocation, status: "failed", error_code: "upstream_fetch_failed", completed_at: completedAt },
        replayed,
      );
    }
  };
}

type OwnerCtx = { Bindings: Env; Variables: { user: UserRow } };

function ownerUser(c: Context<OwnerCtx>): UserRow {
  return c.get("user");
}

function publicOwnerDecision(row: InvocationRow) {
  return {
    invocation_id: row.id,
    status: row.status,
    skill: row.skill_id,
    caller_user_id: row.caller_user_id,
    created_at: row.created_at,
    decided_at: row.decided_at,
  };
}

/** Owner-only: list pending requests with redacted-at-rest input. */
export async function listPendingInvocationsHandler(c: Context<OwnerCtx>) {
  const user = ownerUser(c);
  const slug = c.req.param("slug") ?? "";
  const rows = await c.env.DB
    .prepare(
      `SELECT i.*, caller.github_login AS caller_login
       FROM remote_agent_invocations i
       JOIN agents a ON a.id = i.agent_id
       LEFT JOIN users caller ON caller.id = i.caller_user_id
       WHERE a.user_id = ? AND a.slug = ? AND i.status = 'pending_approval'
       ORDER BY i.created_at ASC
       LIMIT 100`,
    )
    .bind(user.id, slug)
    .all<InvocationRow & { caller_login: string | null }>();

  return c.json({
    requests: rows.results.map((row) => ({
      invocation_id: row.id,
      status: row.status,
      skill: row.skill_id,
      caller: row.caller_user_id
        ? { id: row.caller_user_id, login: row.caller_login }
        : null,
      input: (() => {
        try {
          return JSON.parse(row.input_json);
        } catch {
          return null;
        }
      })(),
      created_at: row.created_at,
    })),
  });
}

async function decideInvocation(
  c: Context<OwnerCtx>,
  target: "approved" | "rejected",
) {
  const user = ownerUser(c);
  const slug = c.req.param("slug") ?? "";
  const invocationId = c.req.param("invocationId") ?? "";
  const existing = await c.env.DB
    .prepare(
      `SELECT i.*
       FROM remote_agent_invocations i
       JOIN agents a ON a.id = i.agent_id
       WHERE i.id = ? AND a.user_id = ? AND a.slug = ?`,
    )
    .bind(invocationId, user.id, slug)
    .first<InvocationRow>();
  if (!existing) return c.json({ error: "invocation not found" }, 404);
  if (existing.status === target) {
    return c.json({ invocation: publicOwnerDecision(existing) });
  }
  if (existing.status !== "pending_approval") {
    return c.json({ error: `invocation is already ${existing.status}` }, 409);
  }

  const decidedAt = nowIso();
  const updated = await c.env.DB
    .prepare(
      `UPDATE remote_agent_invocations
       SET status = ?,
           error_code = ?,
           decided_at = ?,
           decided_by_user_id = ?,
           completed_at = CASE WHEN ? = 'rejected' THEN ? ELSE completed_at END
       WHERE id = ? AND status = 'pending_approval'
       RETURNING *`,
    )
    .bind(
      target,
      target === "rejected" ? "owner_rejected" : null,
      decidedAt,
      user.id,
      target,
      decidedAt,
      existing.id,
    )
    .first<InvocationRow>();
  if (!updated) {
    return c.json({ error: "invocation decision raced with another request" }, 409);
  }
  return c.json({ invocation: publicOwnerDecision(updated) });
}

/** Owner-only: approve the fingerprint; execution waits for caller re-submit. */
export async function approveInvocationHandler(c: Context<OwnerCtx>) {
  return decideInvocation(c, "approved");
}

/** Owner-only: terminally reject a pending invocation. */
export async function rejectInvocationHandler(c: Context<OwnerCtx>) {
  return decideInvocation(c, "rejected");
}

/*
 * Route wiring (kept out of index.ts by design):
 *
 * app.get("/api/agents/:slug/invocations/pending",
 *   requireUser, listPendingInvocationsHandler);
 * app.post("/api/agents/:slug/invocations/:invocationId/approve",
 *   requireUser, approveInvocationHandler);
 * app.post("/api/agents/:slug/invocations/:invocationId/reject",
 *   requireUser, rejectInvocationHandler);
 *
 * `requireUser` supplies owner identity and cookie-CSRF enforcement.
 */
export const remoteInvocationHandler = createRemoteInvocationHandler();
