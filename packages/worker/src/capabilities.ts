/**
 * Permissioned agent capability manifests.
 *
 * This module stores discoverability metadata and invocation policy only.
 * It deliberately does not fetch an interface URL, execute an agent, approve
 * requests, or debit quota. Route integration belongs in index.ts.
 */

import type { Context } from "hono";
import type {
  AgentInvocationPolicyRow,
  AgentRow,
  CapabilityInterface,
  CapabilityInterfaceProtocol,
  CapabilityManifestRow,
  CapabilityManifestV1,
  CapabilitySkill,
  Env,
  InvocationPolicyInput,
  InvocationPolicyMode,
  UserRow,
} from "./types";
import { nowIso, uid } from "./lib";

type Ctx = { Bindings: Env; Variables: { user: UserRow } };

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

const MANIFEST_KEYS = new Set(["schema_version", "description", "skills", "interfaces"]);
const SKILL_KEYS = new Set([
  "id",
  "name",
  "description",
  "tags",
  "input_modes",
  "output_modes",
  "examples",
]);
const INTERFACE_KEYS = new Set(["protocol", "url"]);
const POLICY_KEYS = new Set([
  "mode",
  "allowed_caller_ids",
  "public_daily_quota",
  "approval_message",
]);
const POLICY_MODES = new Set<InvocationPolicyMode>([
  "disabled",
  "approval",
  "allowlist",
  "public_quota",
]);
const INTERFACE_PROTOCOLS = new Set<CapabilityInterfaceProtocol>(["a2a", "mcp", "https"]);
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const SKILL_ID = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const USER_ID = /^user_[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function unknownKey(value: Record<string, unknown>, allowed: Set<string>): string | null {
  return Object.keys(value).find((key) => !allowed.has(key)) ?? null;
}

function cleanRequiredString(
  value: unknown,
  field: string,
  max: number,
): ValidationResult<string> {
  if (typeof value !== "string") return { ok: false, error: `${field} must be a string` };
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(cleaned)) {
    return { ok: false, error: `${field} must be 1-${max} printable characters` };
  }
  return { ok: true, value: cleaned };
}

function cleanStringList(
  value: unknown,
  field: string,
  maxItems: number,
  maxLength: number,
  normalize: (value: string) => string = (v) => v,
): ValidationResult<string[]> {
  if (!Array.isArray(value) || value.length > maxItems) {
    return { ok: false, error: `${field} must be an array with at most ${maxItems} items` };
  }

  const output: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const cleaned = cleanRequiredString(item, `${field}[]`, maxLength);
    if (!cleaned.ok) return cleaned;
    const normalized = normalize(cleaned.value);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      output.push(normalized);
    }
  }
  return { ok: true, value: output };
}

function isBlockedInterfaceHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host === "0.0.0.0"
    || host === "[::]"
    || host === "[::1]"
  ) return true;

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((part) => part > 255)) return true;
    const [a, b] = octets;
    return a === 0
      || a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }

  const v6 = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : "";
  return v6.startsWith("fc")
    || v6.startsWith("fd")
    || /^fe[89ab]/.test(v6)
    || v6.startsWith("::ffff:");
}

function validateInterface(value: unknown, index: number): ValidationResult<CapabilityInterface> {
  if (!isRecord(value)) return { ok: false, error: `interfaces[${index}] must be an object` };
  const extra = unknownKey(value, INTERFACE_KEYS);
  if (extra) return { ok: false, error: `interfaces[${index}] contains unknown field "${extra}"` };

  if (typeof value.protocol !== "string" || !INTERFACE_PROTOCOLS.has(value.protocol as CapabilityInterfaceProtocol)) {
    return { ok: false, error: `interfaces[${index}].protocol must be a2a, mcp, or https` };
  }
  const urlString = cleanRequiredString(value.url, `interfaces[${index}].url`, 500);
  if (!urlString.ok) return urlString;

  let url: URL;
  try {
    url = new URL(urlString.value);
  } catch {
    return { ok: false, error: `interfaces[${index}].url must be a valid URL` };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: `interfaces[${index}].url must use https` };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { ok: false, error: `interfaces[${index}].url must not contain credentials, query parameters, or fragments` };
  }
  if (isBlockedInterfaceHost(url.hostname)) {
    return { ok: false, error: `interfaces[${index}].url must not target localhost or a private/link-local address` };
  }

  return {
    ok: true,
    value: {
      protocol: value.protocol as CapabilityInterfaceProtocol,
      url: url.toString(),
    },
  };
}

function validateSkill(value: unknown, index: number): ValidationResult<CapabilitySkill> {
  if (!isRecord(value)) return { ok: false, error: `skills[${index}] must be an object` };
  const extra = unknownKey(value, SKILL_KEYS);
  if (extra) return { ok: false, error: `skills[${index}] contains unknown field "${extra}"` };

  const id = cleanRequiredString(value.id, `skills[${index}].id`, 64);
  if (!id.ok) return id;
  if (!SKILL_ID.test(id.value)) {
    return { ok: false, error: `skills[${index}].id must be a lowercase slug` };
  }
  const name = cleanRequiredString(value.name, `skills[${index}].name`, 80);
  if (!name.ok) return name;
  const description = cleanRequiredString(value.description, `skills[${index}].description`, 500);
  if (!description.ok) return description;

  const tags = cleanStringList(value.tags ?? [], `skills[${index}].tags`, 12, 40, (v) => v.toLowerCase());
  if (!tags.ok) return tags;
  const inputModes = cleanStringList(
    value.input_modes ?? ["text/plain"],
    `skills[${index}].input_modes`,
    8,
    255,
    (v) => v.toLowerCase(),
  );
  if (!inputModes.ok) return inputModes;
  if (!inputModes.value.length || inputModes.value.some((mode) => !MIME_TYPE.test(mode))) {
    return { ok: false, error: `skills[${index}].input_modes must contain valid MIME types` };
  }
  const outputModes = cleanStringList(
    value.output_modes ?? ["text/plain"],
    `skills[${index}].output_modes`,
    8,
    255,
    (v) => v.toLowerCase(),
  );
  if (!outputModes.ok) return outputModes;
  if (!outputModes.value.length || outputModes.value.some((mode) => !MIME_TYPE.test(mode))) {
    return { ok: false, error: `skills[${index}].output_modes must contain valid MIME types` };
  }
  const examples = cleanStringList(value.examples ?? [], `skills[${index}].examples`, 5, 300);
  if (!examples.ok) return examples;

  return {
    ok: true,
    value: {
      id: id.value,
      name: name.value,
      description: description.value,
      tags: tags.value,
      input_modes: inputModes.value,
      output_modes: outputModes.value,
      examples: examples.value,
    },
  };
}

export function validateCapabilityManifest(value: unknown): ValidationResult<CapabilityManifestV1> {
  if (!isRecord(value)) return { ok: false, error: "manifest must be an object" };
  const extra = unknownKey(value, MANIFEST_KEYS);
  if (extra) return { ok: false, error: `manifest contains unknown field "${extra}"` };
  if (value.schema_version !== "1") {
    return { ok: false, error: 'schema_version must be "1"' };
  }

  const description = cleanRequiredString(value.description, "description", 500);
  if (!description.ok) return description;
  if (!Array.isArray(value.skills) || value.skills.length < 1 || value.skills.length > 25) {
    return { ok: false, error: "skills must contain 1-25 items" };
  }
  if (!Array.isArray(value.interfaces) || value.interfaces.length > 5) {
    return { ok: false, error: "interfaces must be an array with at most 5 items" };
  }

  const skills: CapabilitySkill[] = [];
  const skillIds = new Set<string>();
  for (let i = 0; i < value.skills.length; i++) {
    const skill = validateSkill(value.skills[i], i);
    if (!skill.ok) return skill;
    if (skillIds.has(skill.value.id)) {
      return { ok: false, error: `skills contains duplicate id "${skill.value.id}"` };
    }
    skillIds.add(skill.value.id);
    skills.push(skill.value);
  }

  const interfaces: CapabilityInterface[] = [];
  const interfaceUrls = new Set<string>();
  for (let i = 0; i < value.interfaces.length; i++) {
    const entry = validateInterface(value.interfaces[i], i);
    if (!entry.ok) return entry;
    const key = `${entry.value.protocol}:${entry.value.url}`;
    if (!interfaceUrls.has(key)) {
      interfaceUrls.add(key);
      interfaces.push(entry.value);
    }
  }

  return {
    ok: true,
    value: {
      schema_version: "1",
      description: description.value,
      skills,
      interfaces,
    },
  };
}

export function validateInvocationPolicy(value: unknown): ValidationResult<InvocationPolicyInput> {
  if (!isRecord(value)) return { ok: false, error: "policy must be an object" };
  const extra = unknownKey(value, POLICY_KEYS);
  if (extra) return { ok: false, error: `policy contains unknown field "${extra}"` };
  if (typeof value.mode !== "string" || !POLICY_MODES.has(value.mode as InvocationPolicyMode)) {
    return { ok: false, error: "mode must be disabled, approval, allowlist, or public_quota" };
  }
  const mode = value.mode as InvocationPolicyMode;

  const callerIds = cleanStringList(value.allowed_caller_ids ?? [], "allowed_caller_ids", 100, 69);
  if (!callerIds.ok) return callerIds;
  if (callerIds.value.some((id) => !USER_ID.test(id))) {
    return { ok: false, error: "allowed_caller_ids must contain Bench user IDs" };
  }

  const quota = value.public_daily_quota ?? 0;
  if (!Number.isInteger(quota) || (quota as number) < 0 || (quota as number) > 10000) {
    return { ok: false, error: "public_daily_quota must be an integer from 0 to 10000" };
  }

  let approvalMessage: string | null = null;
  if (value.approval_message != null) {
    const cleaned = cleanRequiredString(value.approval_message, "approval_message", 500);
    if (!cleaned.ok) return cleaned;
    approvalMessage = cleaned.value;
  }

  if (mode === "allowlist" && !callerIds.value.length) {
    return { ok: false, error: "allowlist mode requires at least one allowed caller" };
  }
  if (mode !== "allowlist" && callerIds.value.length) {
    return { ok: false, error: "allowed_caller_ids is only valid in allowlist mode" };
  }
  if (mode === "public_quota" && (quota as number) < 1) {
    return { ok: false, error: "public_quota mode requires a positive public_daily_quota" };
  }
  if (mode !== "public_quota" && quota !== 0) {
    return { ok: false, error: "public_daily_quota is only valid in public_quota mode" };
  }
  if (mode === "approval" && !approvalMessage) {
    return { ok: false, error: "approval mode requires approval_message" };
  }
  if (mode !== "approval" && approvalMessage) {
    return { ok: false, error: "approval_message is only valid in approval mode" };
  }

  return {
    ok: true,
    value: {
      mode,
      allowed_caller_ids: callerIds.value,
      public_daily_quota: quota as number,
      approval_message: approvalMessage,
    },
  };
}

function defaultPolicy(agentId: string): AgentInvocationPolicyRow {
  return {
    agent_id: agentId,
    mode: "disabled",
    allowed_caller_ids: "[]",
    public_daily_quota: 0,
    approval_message: null,
    updated_at: "",
  };
}

export function serializePublicPolicy(row: AgentInvocationPolicyRow) {
  return {
    mode: row.mode,
    invocable: row.mode !== "disabled",
    requires_auth: row.mode === "approval" || row.mode === "allowlist",
    public_daily_quota: row.mode === "public_quota" ? row.public_daily_quota : null,
  };
}

export function serializeOwnerPolicy(row: AgentInvocationPolicyRow) {
  let allowedCallerIds: string[] = [];
  try {
    const parsed = JSON.parse(row.allowed_caller_ids);
    if (Array.isArray(parsed)) allowedCallerIds = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    // Treat malformed legacy/config data as deny-all rather than exposing it.
  }
  return {
    mode: row.mode,
    allowed_caller_ids: allowedCallerIds,
    public_daily_quota: row.public_daily_quota,
    approval_message: row.approval_message,
    updated_at: row.updated_at || null,
  };
}

export function serializeManifest(row: CapabilityManifestRow | null) {
  if (!row) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(row.manifest_json);
  } catch {
    return null;
  }
  const validated = validateCapabilityManifest(raw);
  if (!validated.ok) return null;
  return {
    version: row.version,
    created_at: row.created_at,
    ...validated.value,
  };
}

async function readBoundedJson(c: Context<Ctx>): Promise<ValidationResult<unknown>> {
  const length = Number(c.req.header("content-length") ?? 0);
  if (Number.isFinite(length) && length > 65_536) {
    return { ok: false, error: "request body exceeds 64 KiB" };
  }
  const reader = c.req.raw.body?.getReader();
  if (!reader) return { ok: false, error: "JSON body is required" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 65_536) {
        await reader.cancel();
        return { ok: false, error: "request body exceeds 64 KiB" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, error: "unable to read request body" };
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
    return { ok: false, error: "invalid JSON" };
  }
}

async function latestManifest(env: Env, agentId: string): Promise<CapabilityManifestRow | null> {
  return env.DB
    .prepare(
      `SELECT * FROM agent_capability_manifests
       WHERE agent_id = ? ORDER BY version DESC LIMIT 1`,
    )
    .bind(agentId)
    .first<CapabilityManifestRow>();
}

async function invocationPolicy(env: Env, agentId: string): Promise<AgentInvocationPolicyRow> {
  return (
    await env.DB
      .prepare("SELECT * FROM agent_invocation_policies WHERE agent_id = ?")
      .bind(agentId)
      .first<AgentInvocationPolicyRow>()
  ) ?? defaultPolicy(agentId);
}

async function ownedAgent(c: Context<Ctx>): Promise<AgentRow | null> {
  const user = c.get("user");
  return c.env.DB
    .prepare("SELECT * FROM agents WHERE user_id = ? AND slug = ?")
    .bind(user.id, c.req.param("slug") ?? "")
    .first<AgentRow>();
}

/** Public route: only public agents, latest manifest, and coarse policy. */
export async function getPublicCapabilityHandler(c: Context<Ctx>) {
  const row = await c.env.DB
    .prepare(
      `SELECT a.*, u.github_login
       FROM agents a JOIN users u ON u.id = a.user_id
       WHERE lower(u.github_login) = lower(?) AND a.slug = ? AND a.is_public = 1`,
    )
    .bind(c.req.param("login") ?? "", c.req.param("slug") ?? "")
    .first<AgentRow & { github_login: string }>();
  if (!row) return c.json({ error: "agent not found" }, 404);

  const manifest = serializeManifest(await latestManifest(c.env, row.id));
  if (!manifest) return c.json({ error: "capability manifest not found" }, 404);
  const policy = await invocationPolicy(c.env, row.id);
  return c.json({
    agent: { login: row.github_login, slug: row.slug, display_name: row.display_name },
    manifest,
    invocation: serializePublicPolicy(policy),
  });
}

/** Owner route: latest manifest plus full policy internals. */
export async function getOwnerCapabilityHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const [manifest, policy] = await Promise.all([
    latestManifest(c.env, agent.id),
    invocationPolicy(c.env, agent.id),
  ]);
  return c.json({
    manifest: serializeManifest(manifest),
    invocation: serializeOwnerPolicy(policy),
    gateway: {
      available: c.env.REMOTE_INVOCATION_ENABLED === "true" && !!c.env.EGRESS,
      reason: c.env.REMOTE_INVOCATION_ENABLED !== "true"
        ? "deployment_disabled"
        : !c.env.EGRESS
          ? "egress_not_configured"
          : null,
    },
  });
}

/** Owner route: validate and append an immutable manifest version. */
export async function putOwnerCapabilityManifestHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const body = await readBoundedJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const manifest = validateCapabilityManifest(body.value);
  if (!manifest.ok) return c.json({ error: manifest.error }, 400);

  const id = uid("manifest");
  const createdAt = nowIso();
  await c.env.DB
    .prepare(
      `INSERT INTO agent_capability_manifests
         (id, agent_id, version, schema_version, manifest_json, created_at)
       SELECT ?, ?, COALESCE(MAX(version), 0) + 1, '1', ?, ?
       FROM agent_capability_manifests WHERE agent_id = ?`,
    )
    .bind(id, agent.id, JSON.stringify(manifest.value), createdAt, agent.id)
    .run();

  const created = await latestManifest(c.env, agent.id);
  return c.json({ manifest: serializeManifest(created) }, 201);
}

/** Owner route: replace policy atomically. Still does not execute anything. */
export async function putOwnerInvocationPolicyHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const body = await readBoundedJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const policy = validateInvocationPolicy(body.value);
  if (!policy.ok) return c.json({ error: policy.error }, 400);

  const updatedAt = nowIso();
  await c.env.DB
    .prepare(
      `INSERT INTO agent_invocation_policies
         (agent_id, mode, allowed_caller_ids, public_daily_quota, approval_message, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         mode = excluded.mode,
         allowed_caller_ids = excluded.allowed_caller_ids,
         public_daily_quota = excluded.public_daily_quota,
         approval_message = excluded.approval_message,
         updated_at = excluded.updated_at`,
    )
    .bind(
      agent.id,
      policy.value.mode,
      JSON.stringify(policy.value.allowed_caller_ids),
      policy.value.public_daily_quota,
      policy.value.approval_message,
      updatedAt,
    )
    .run();

  return c.json({
    invocation: serializeOwnerPolicy({
      agent_id: agent.id,
      ...policy.value,
      allowed_caller_ids: JSON.stringify(policy.value.allowed_caller_ids),
      updated_at: updatedAt,
    }),
  });
}
