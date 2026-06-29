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
  AgentManifestVerificationRow,
  AgentRow,
  CapabilityInterface,
  CapabilityInterfaceProtocol,
  CapabilityManifestRow,
  CapabilityManifestV1,
  CapabilityProvenance,
  CapabilitySkill,
  Env,
  InvocationPolicyInput,
  InvocationPolicyMode,
  ManifestVerificationKind,
  UserRow,
} from "./types";
import { nowIso, safeJson, uid } from "./lib";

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
const PROVENANCE_KEYS = new Set([
  "schema_version",
  "source_repository",
  "source_visibility",
  "source_commit",
  "license",
  "provider_name",
  "benchmark_claims",
  "retention_policy",
  "invocation_policy",
]);
const BENCHMARK_CLAIM_KEYS = new Set(["suite_id", "suite_version", "submission_id"]);
const RETENTION_KEYS = new Set(["input_days", "output_days", "event_days", "training_use"]);
const INVOCATION_SNAPSHOT_KEYS = new Set(["mode"]);
const SOURCE_VISIBILITIES = new Set([
  "not_declared",
  "open_source",
  "source_available",
  "closed_source",
]);
const TRAINING_USES = new Set([
  "not_declared",
  "none",
  "owner_only",
  "provider_allowed",
]);
// GitHub usernames: 1-39 chars, alphanumeric/hyphen, no leading/trailing hyphen
// is not fully enforced here — we only need a bound tight enough to make the
// later raw.githubusercontent.com path interpolation injection-proof.
const GITHUB_REPO_URL = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/?$/;
const LICENSE_ID = /^[A-Za-z0-9.+-]{1,40}$/;
const SOURCE_COMMIT = /^[a-f0-9]{7,64}$/i;
const BENCHMARK_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_CHALLENGE_RESPONSE_BYTES = 4096;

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

function defaultProvenance(
  overrides: Partial<Pick<
    CapabilityProvenance,
    "source_repository" | "source_visibility" | "source_commit" | "license" | "provider_name"
  >> = {},
): CapabilityProvenance {
  return {
    schema_version: "1",
    source_repository: overrides.source_repository ?? null,
    source_visibility: overrides.source_visibility ?? "not_declared",
    source_commit: overrides.source_commit ?? null,
    license: overrides.license ?? null,
    provider_name: overrides.provider_name ?? null,
    benchmark_claims: [],
    retention_policy: {
      input_days: null,
      output_days: null,
      event_days: null,
      training_use: "not_declared",
    },
    invocation_policy: { mode: "not_declared" },
  };
}

function validateRetentionDays(value: unknown, field: string): ValidationResult<number | null> {
  if (value == null) return { ok: true, value: null };
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 3650) {
    return { ok: false, error: `${field} must be null or an integer from 0 to 3650` };
  }
  return { ok: true, value: value as number };
}

/** Legacy flat provenance and the canonical Bench extension both normalize here. */
export function validateProvenance(value: unknown): ValidationResult<CapabilityProvenance> {
  if (value == null) {
    return { ok: true, value: defaultProvenance() };
  }
  if (!isRecord(value)) return { ok: false, error: "provenance must be an object" };
  const extra = unknownKey(value, PROVENANCE_KEYS);
  if (extra) return { ok: false, error: `provenance contains unknown field "${extra}"` };
  if (value.schema_version != null && value.schema_version !== "1") {
    return { ok: false, error: 'provenance.schema_version must be "1"' };
  }

  let sourceRepository: string | null = null;
  if (value.source_repository != null) {
    const cleaned = cleanRequiredString(value.source_repository, "provenance.source_repository", 200);
    if (!cleaned.ok) return cleaned;
    if (!GITHUB_REPO_URL.test(cleaned.value)) {
      return { ok: false, error: "provenance.source_repository must look like https://github.com/owner/repo" };
    }
    sourceRepository = cleaned.value.replace(/\/$/, "");
  }

  let sourceCommit: string | null = null;
  if (value.source_commit != null) {
    const cleaned = cleanRequiredString(value.source_commit, "provenance.source_commit", 64);
    if (!cleaned.ok) return cleaned;
    if (!SOURCE_COMMIT.test(cleaned.value)) {
      return { ok: false, error: "provenance.source_commit must be a 7-64 character hexadecimal commit" };
    }
    sourceCommit = cleaned.value.toLowerCase();
  }

  let license: string | null = null;
  if (value.license != null) {
    const cleaned = cleanRequiredString(value.license, "provenance.license", 40);
    if (!cleaned.ok) return cleaned;
    if (!LICENSE_ID.test(cleaned.value)) {
      return { ok: false, error: "provenance.license must be a short SPDX-style identifier" };
    }
    if (cleaned.value.toUpperCase() === "UNLICENSED") {
      return { ok: false, error: "provenance.license must not use the package-manager UNLICENSED sentinel" };
    }
    license = cleaned.value;
  }

  let providerName: string | null = null;
  if (value.provider_name != null) {
    const cleaned = cleanRequiredString(value.provider_name, "provenance.provider_name", 80);
    if (!cleaned.ok) return cleaned;
    providerName = cleaned.value;
  }

  const inferredVisibility = sourceRepository
    ? (license ? "open_source" : "source_available")
    : "not_declared";
  const sourceVisibility = value.source_visibility ?? inferredVisibility;
  if (typeof sourceVisibility !== "string" || !SOURCE_VISIBILITIES.has(sourceVisibility)) {
    return {
      ok: false,
      error: "provenance.source_visibility must be not_declared, open_source, source_available, or closed_source",
    };
  }
  if (
    (sourceVisibility === "open_source" || sourceVisibility === "source_available")
    && !sourceRepository
  ) {
    return { ok: false, error: `${sourceVisibility} requires provenance.source_repository` };
  }
  if (sourceVisibility === "open_source" && !license) {
    return { ok: false, error: "open_source requires provenance.license" };
  }
  if (sourceCommit && !sourceRepository) {
    return { ok: false, error: "provenance.source_commit requires provenance.source_repository" };
  }

  const benchmarkClaims: CapabilityProvenance["benchmark_claims"] = [];
  const rawClaims = value.benchmark_claims ?? [];
  if (!Array.isArray(rawClaims) || rawClaims.length > 20) {
    return { ok: false, error: "provenance.benchmark_claims must contain at most 20 items" };
  }
  const seenClaims = new Set<string>();
  for (let index = 0; index < rawClaims.length; index++) {
    const claim = rawClaims[index];
    if (!isRecord(claim)) {
      return { ok: false, error: `provenance.benchmark_claims[${index}] must be an object` };
    }
    const claimExtra = unknownKey(claim, BENCHMARK_CLAIM_KEYS);
    if (claimExtra) {
      return {
        ok: false,
        error: `provenance.benchmark_claims[${index}] contains unknown field "${claimExtra}"`,
      };
    }
    const suiteId = cleanRequiredString(
      claim.suite_id,
      `provenance.benchmark_claims[${index}].suite_id`,
      128,
    );
    if (!suiteId.ok) return suiteId;
    const suiteVersion = cleanRequiredString(
      claim.suite_version,
      `provenance.benchmark_claims[${index}].suite_version`,
      64,
    );
    if (!suiteVersion.ok) return suiteVersion;
    const submissionId = cleanRequiredString(
      claim.submission_id,
      `provenance.benchmark_claims[${index}].submission_id`,
      128,
    );
    if (!submissionId.ok) return submissionId;
    if (
      !BENCHMARK_REF.test(suiteId.value)
      || !BENCHMARK_REF.test(suiteVersion.value)
      || !BENCHMARK_REF.test(submissionId.value)
    ) {
      return { ok: false, error: `provenance.benchmark_claims[${index}] contains an invalid reference` };
    }
    const key = `${suiteId.value}:${suiteVersion.value}:${submissionId.value}`;
    if (!seenClaims.has(key)) {
      seenClaims.add(key);
      benchmarkClaims.push({
        suite_id: suiteId.value,
        suite_version: suiteVersion.value,
        submission_id: submissionId.value,
      });
    }
  }

  const rawRetention = value.retention_policy ?? {};
  if (!isRecord(rawRetention)) {
    return { ok: false, error: "provenance.retention_policy must be an object" };
  }
  const retentionExtra = unknownKey(rawRetention, RETENTION_KEYS);
  if (retentionExtra) {
    return { ok: false, error: `provenance.retention_policy contains unknown field "${retentionExtra}"` };
  }
  const inputDays = validateRetentionDays(rawRetention.input_days, "provenance.retention_policy.input_days");
  if (!inputDays.ok) return inputDays;
  const outputDays = validateRetentionDays(rawRetention.output_days, "provenance.retention_policy.output_days");
  if (!outputDays.ok) return outputDays;
  const eventDays = validateRetentionDays(rawRetention.event_days, "provenance.retention_policy.event_days");
  if (!eventDays.ok) return eventDays;
  const trainingUse = rawRetention.training_use ?? "not_declared";
  if (typeof trainingUse !== "string" || !TRAINING_USES.has(trainingUse)) {
    return {
      ok: false,
      error: "provenance.retention_policy.training_use must be not_declared, none, owner_only, or provider_allowed",
    };
  }

  const rawInvocation = value.invocation_policy ?? {};
  if (!isRecord(rawInvocation)) {
    return { ok: false, error: "provenance.invocation_policy must be an object" };
  }
  const invocationExtra = unknownKey(rawInvocation, INVOCATION_SNAPSHOT_KEYS);
  if (invocationExtra) {
    return { ok: false, error: `provenance.invocation_policy contains unknown field "${invocationExtra}"` };
  }
  const invocationMode = rawInvocation.mode ?? "not_declared";
  if (
    typeof invocationMode !== "string"
    || (invocationMode !== "not_declared" && !POLICY_MODES.has(invocationMode as InvocationPolicyMode))
  ) {
    return {
      ok: false,
      error: "provenance.invocation_policy.mode must be not_declared, disabled, approval, allowlist, or public_quota",
    };
  }

  return {
    ok: true,
    value: {
      schema_version: "1",
      source_repository: sourceRepository,
      source_visibility: sourceVisibility as CapabilityProvenance["source_visibility"],
      source_commit: sourceCommit,
      license,
      provider_name: providerName,
      benchmark_claims: benchmarkClaims,
      retention_policy: {
        input_days: inputDays.value,
        output_days: outputDays.value,
        event_days: eventDays.value,
        training_use: trainingUse as CapabilityProvenance["retention_policy"]["training_use"],
      },
      invocation_policy: {
        mode: invocationMode as CapabilityProvenance["invocation_policy"]["mode"],
      },
    },
  };
}

function parseGithubRepo(url: string): { owner: string; repo: string } | null {
  const match = GITHUB_REPO_URL.exec(url);
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

/** Reads at most `max` bytes regardless of what Content-Length claims. */
async function readBoundedText(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, max);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(total, max));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= bytes.length) break;
    const take = Math.min(chunk.byteLength, bytes.length - offset);
    bytes.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return new TextDecoder().decode(bytes);
}

/** Maps a subset of the official A2A Agent Card spec onto our manifest + provenance. */
export function importA2ACard(
  value: unknown,
): ValidationResult<{ manifest: CapabilityManifestV1; provenance: CapabilityProvenance }> {
  if (!isRecord(value)) return { ok: false, error: "agent card must be an object" };

  const descriptionSource = value.description ?? value.name;
  const description = cleanRequiredString(descriptionSource, "description", 500);
  if (!description.ok) return description;

  if (!Array.isArray(value.skills) || value.skills.length < 1 || value.skills.length > 25) {
    return { ok: false, error: "agent card skills must contain 1-25 items" };
  }
  const skills: CapabilitySkill[] = [];
  const skillIds = new Set<string>();
  for (let i = 0; i < value.skills.length; i++) {
    const entry = value.skills[i];
    const mapped = isRecord(entry)
      ? validateSkill(
          {
            id: entry.id,
            name: entry.name,
            description: entry.description,
            tags: entry.tags ?? [],
            input_modes: entry.inputModes ?? ["text/plain"],
            output_modes: entry.outputModes ?? ["text/plain"],
            examples: entry.examples ?? [],
          },
          i,
        )
      : ({ ok: false, error: `skills[${i}] must be an object` } as const);
    if (!mapped.ok) return mapped;
    if (skillIds.has(mapped.value.id)) {
      return { ok: false, error: `skills contains duplicate id "${mapped.value.id}"` };
    }
    skillIds.add(mapped.value.id);
    skills.push(mapped.value);
  }

  const interfaces: CapabilityInterface[] = [];
  if (typeof value.url === "string" && value.url) {
    const iface = validateInterface({ protocol: "a2a", url: value.url }, 0);
    if (!iface.ok) return { ok: false, error: `card url: ${iface.error}` };
    interfaces.push(iface.value);
  }

  let providerName: string | null = null;
  if (isRecord(value.provider) && typeof value.provider.organization === "string") {
    const cleaned = cleanRequiredString(value.provider.organization, "provider.organization", 80);
    if (cleaned.ok) providerName = cleaned.value;
  }
  // Best-effort import from external data: a malformed license is dropped
  // rather than rejecting the whole card, unlike validateProvenance's strict
  // rejection on the owner-authored PUT path.
  let license: string | null = null;
  if (typeof value.license === "string" && value.license && LICENSE_ID.test(value.license)) {
    license = value.license;
  }

  return {
    ok: true,
    value: {
      manifest: { schema_version: "1", description: description.value, skills, interfaces },
      provenance: defaultProvenance({ license, provider_name: providerName }),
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

  let provenance = defaultProvenance();
  if (row.provenance_json) {
    try {
      const parsedProvenance = validateProvenance(JSON.parse(row.provenance_json));
      if (parsedProvenance.ok) provenance = parsedProvenance.value;
    } catch {
      // Malformed provenance must not break manifest serialization.
    }
  }

  return {
    version: row.version,
    created_at: row.created_at,
    provenance,
    bench_extension: provenance,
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

async function manifestVersionRow(
  env: Env,
  agentId: string,
  version: number,
): Promise<CapabilityManifestRow | null> {
  return env.DB
    .prepare(`SELECT * FROM agent_capability_manifests WHERE agent_id = ? AND version = ?`)
    .bind(agentId, version)
    .first<CapabilityManifestRow>();
}

/** Inserts the next immutable manifest version and best-effort archives it to R2. */
async function insertManifestVersion(
  env: Env,
  agent: AgentRow,
  manifest: CapabilityManifestV1,
  provenance: CapabilityProvenance,
): Promise<CapabilityManifestRow | null> {
  const id = uid("manifest");
  const createdAt = nowIso();
  await env.DB
    .prepare(
      `INSERT INTO agent_capability_manifests
         (id, agent_id, version, schema_version, manifest_json, provenance_json, created_at)
       SELECT ?, ?, COALESCE(MAX(version), 0) + 1, '1', ?, ?, ?
       FROM agent_capability_manifests WHERE agent_id = ?`,
    )
    .bind(id, agent.id, JSON.stringify(manifest), JSON.stringify(provenance), createdAt, agent.id)
    .run();

  const created = await latestManifest(env, agent.id);
  if (created && env.ARCHIVE) {
    const r2Key = `manifests/${agent.id}/v${created.version}.json`;
    try {
      await env.ARCHIVE.put(
        r2Key,
        JSON.stringify({ manifest, bench_extension: provenance, provenance, created_at: createdAt }),
        { httpMetadata: { contentType: "application/json" } },
      );
      await env.DB.prepare("UPDATE agent_capability_manifests SET r2_key = ? WHERE id = ?").bind(r2Key, id).run();
      created.r2_key = r2Key;
    } catch {
      // R2 archival is supplementary evidence storage. D1 already holds the
      // authoritative manifest_json/provenance_json, so a failed write here
      // must not block publishing the manifest version itself.
    }
  }
  return created;
}

async function getVerification(
  env: Env,
  agentId: string,
  version: number,
  kind: ManifestVerificationKind,
): Promise<AgentManifestVerificationRow | null> {
  return env.DB
    .prepare(
      `SELECT * FROM agent_manifest_verifications WHERE agent_id = ? AND manifest_version = ? AND kind = ?`,
    )
    .bind(agentId, version, kind)
    .first<AgentManifestVerificationRow>();
}

async function verificationSummary(env: Env, agentId: string, version: number) {
  const [repository, endpoint] = await Promise.all([
    getVerification(env, agentId, version, "repository"),
    getVerification(env, agentId, version, "endpoint"),
  ]);
  return {
    repository_verified: repository?.status === "verified",
    endpoint_verified: endpoint?.status === "verified",
  };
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

async function validateBenchmarkClaimOwnership(
  env: Env,
  agentId: string,
  provenance: CapabilityProvenance,
): Promise<string | null> {
  for (const claim of provenance.benchmark_claims) {
    const row = await env.DB
      .prepare(
        `SELECT s.id
         FROM benchmark_submissions s
         JOIN benchmark_suite_versions v ON v.id = s.suite_version_id
         JOIN benchmark_suites suite ON suite.id = v.suite_id
         WHERE s.id = ? AND s.agent_id = ? AND s.status = 'completed'
           AND s.verified_at IS NOT NULL AND suite.id = ? AND v.version = ?`,
      )
      .bind(
        claim.submission_id,
        agentId,
        claim.suite_id,
        claim.suite_version,
      )
      .first<{ id: string }>();
    if (!row) {
      return `benchmark claim ${claim.submission_id} is not a verified submission for this agent and suite version`;
    }
  }
  return null;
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

  const manifestRow = await latestManifest(c.env, row.id);
  if (!manifestRow) return c.json({ error: "capability manifest not found" }, 404);
  const manifest = serializeManifest(manifestRow);
  if (!manifest) return c.json({ error: "capability manifest not found" }, 404);
  const [policy, verification] = await Promise.all([
    invocationPolicy(c.env, row.id),
    verificationSummary(c.env, row.id, manifestRow.version),
  ]);
  const publicPolicy = serializePublicPolicy(policy);
  return c.json({
    agent: { login: row.github_login, slug: row.slug, display_name: row.display_name },
    manifest,
    invocation: publicPolicy,
    verification,
    live_callable: verification.endpoint_verified && publicPolicy.invocable,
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
  const verification = manifest
    ? await verificationSummary(c.env, agent.id, manifest.version)
    : { repository_verified: false, endpoint_verified: false };
  return c.json({
    manifest: serializeManifest(manifest),
    invocation: serializeOwnerPolicy(policy),
    verification,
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
  if (!isRecord(body.value)) return c.json({ error: "manifest must be an object" }, 400);
  const {
    provenance: provenanceInput,
    bench_extension: extensionInput,
    ...manifestFields
  } = body.value;
  if (provenanceInput != null && extensionInput != null) {
    return c.json({ error: "send bench_extension or legacy provenance, not both" }, 400);
  }

  const manifest = validateCapabilityManifest(manifestFields);
  if (!manifest.ok) return c.json({ error: manifest.error }, 400);
  const provenance = validateProvenance(extensionInput ?? provenanceInput);
  if (!provenance.ok) return c.json({ error: provenance.error }, 400);
  const invalidClaim = await validateBenchmarkClaimOwnership(c.env, agent.id, provenance.value);
  if (invalidClaim) return c.json({ error: invalidClaim }, 400);

  const created = await insertManifestVersion(c.env, agent, manifest.value, provenance.value);
  return c.json({ manifest: serializeManifest(created) }, 201);
}

/** Owner route: import an A2A Agent Card (inline or fetched) as a new manifest version. */
export async function postImportManifestHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const body = await readBoundedJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  if (!isRecord(body.value)) return c.json({ error: "request body must be an object" }, 400);

  let card: unknown;
  if (body.value.card != null) {
    card = body.value.card;
  } else if (typeof body.value.url === "string") {
    const urlCheck = validateInterface({ protocol: "https", url: body.value.url }, 0);
    if (!urlCheck.ok) return c.json({ error: `url: ${urlCheck.error}` }, 400);
    let response: Response;
    try {
      response = await fetch(urlCheck.value.url, {
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      return c.json({ error: "unable to fetch agent card url" }, 400);
    }
    if (!response.ok) return c.json({ error: `agent card url returned ${response.status}` }, 400);
    const text = await readBoundedText(response, MAX_CHALLENGE_RESPONSE_BYTES);
    try {
      card = JSON.parse(text);
    } catch {
      return c.json({ error: "agent card url did not return valid JSON" }, 400);
    }
  } else {
    return c.json({ error: "request body must contain card or url" }, 400);
  }

  const imported = importA2ACard(card);
  if (!imported.ok) return c.json({ error: imported.error }, 400);

  const created = await insertManifestVersion(c.env, agent, imported.value.manifest, imported.value.provenance);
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

function parseManifestVersionParam(c: Context<Ctx>): number | null {
  const raw = c.req.param("version") ?? "";
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) return null;
  return Number(raw);
}

async function upsertVerificationAttempt(
  env: Env,
  agentId: string,
  version: number,
  kind: ManifestVerificationKind,
  method: AgentManifestVerificationRow["method"],
  target: string,
  matched: boolean,
): Promise<AgentManifestVerificationRow> {
  const existing = await getVerification(env, agentId, version, kind);
  const challengeToken = existing && existing.target === target ? existing.challenge_token : uid("chal");
  const status = matched ? "verified" : "failed";
  const updatedAt = nowIso();
  await env.DB
    .prepare(
      `INSERT INTO agent_manifest_verifications
         (agent_id, manifest_version, kind, method, target, challenge_token, status, verified_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id, manifest_version, kind) DO UPDATE SET
         method = excluded.method,
         target = excluded.target,
         challenge_token = excluded.challenge_token,
         status = excluded.status,
         verified_at = excluded.verified_at,
         updated_at = excluded.updated_at`,
    )
    .bind(
      agentId,
      version,
      kind,
      method,
      target,
      challengeToken,
      status,
      matched ? updatedAt : null,
      updatedAt,
    )
    .run();
  return {
    agent_id: agentId,
    manifest_version: version,
    kind,
    method,
    target,
    challenge_token: challengeToken,
    status,
    verified_at: matched ? updatedAt : null,
    updated_at: updatedAt,
  };
}

/** Fetches a challenge target and returns its bounded body text, or null on any failure. */
async function fetchChallengeResponse(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    return await readBoundedText(response, MAX_CHALLENGE_RESPONSE_BYTES);
  } catch {
    return null;
  }
}

/** Reuses a pending/prior challenge token for the same target, or mints a fresh one. */
async function challengeTokenFor(
  env: Env,
  agentId: string,
  version: number,
  kind: ManifestVerificationKind,
  target: string,
): Promise<string> {
  const existing = await getVerification(env, agentId, version, kind);
  return existing && existing.target === target ? existing.challenge_token : uid("chal");
}

/**
 * Owner route: verify repository ownership of a manifest version's claimed
 * source_repository via a signed file at a hardcoded GitHub raw host. Only
 * regex-bounded owner/repo path segments are interpolated — the host itself
 * is never derived from user input, so this cannot be redirected via SSRF.
 */
export async function postVerifyRepoHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const version = parseManifestVersionParam(c);
  if (version == null) return c.json({ error: "version must be a positive integer" }, 400);

  const row = await manifestVersionRow(c.env, agent.id, version);
  if (!row) return c.json({ error: "manifest version not found" }, 404);
  const provenance = validateProvenance(safeJson<unknown>(row.provenance_json, null));
  const sourceRepository = provenance.ok ? provenance.value.source_repository : null;
  if (!sourceRepository) {
    return c.json({ error: "this manifest version has no source_repository to verify" }, 400);
  }
  const repo = parseGithubRepo(sourceRepository);
  if (!repo) return c.json({ error: "source_repository is not a recognizable GitHub repo URL" }, 400);

  const challengeToken = await challengeTokenFor(c.env, agent.id, version, "repository", sourceRepository);
  const rawUrl = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/HEAD/.well-known/bench-verify.txt`;
  const text = await fetchChallengeResponse(rawUrl);
  const matched = text != null && text.split(/\r?\n/).some((line) => line.trim() === `bench-verify=${challengeToken}`);

  const result = await upsertVerificationAttempt(
    c.env,
    agent.id,
    version,
    "repository",
    "signed_file",
    sourceRepository,
    matched,
  );
  return c.json({
    verification: { status: result.status, challenge_token: result.challenge_token },
    instructions: matched
      ? null
      : `Add a file at .well-known/bench-verify.txt in the default branch of ${sourceRepository} containing the line: bench-verify=${result.challenge_token}`,
  });
}

/**
 * Owner route: verify control of a manifest version's interface endpoint via
 * an HTTP challenge. The target must exactly match an already-validated
 * interfaces[].url on this manifest version — it can never verify ownership
 * of an arbitrary attacker-chosen URL not actually published in the manifest.
 */
export async function postVerifyEndpointHandler(c: Context<Ctx>) {
  const agent = await ownedAgent(c);
  if (!agent) return c.json({ error: "agent not found" }, 404);
  const version = parseManifestVersionParam(c);
  if (version == null) return c.json({ error: "version must be a positive integer" }, 400);

  const row = await manifestVersionRow(c.env, agent.id, version);
  if (!row) return c.json({ error: "manifest version not found" }, 404);
  const manifest = validateCapabilityManifest(safeJson<unknown>(row.manifest_json, null));
  if (!manifest.ok || !manifest.value.interfaces.length) {
    return c.json({ error: "this manifest version has no interfaces to verify" }, 400);
  }

  const body = await readBoundedJson(c);
  const requestedUrl = body.ok && isRecord(body.value) && typeof body.value.interface_url === "string"
    ? body.value.interface_url
    : null;
  let target: string;
  if (requestedUrl) {
    if (!manifest.value.interfaces.some((iface) => iface.url === requestedUrl)) {
      return c.json({ error: "interface_url must match an interface already on this manifest version" }, 400);
    }
    target = requestedUrl;
  } else if (manifest.value.interfaces.length === 1) {
    target = manifest.value.interfaces[0].url;
  } else {
    return c.json({ error: "interface_url is required when a manifest version has multiple interfaces" }, 400);
  }

  const challengeToken = await challengeTokenFor(c.env, agent.id, version, "endpoint", target);
  const challengeUrl = `${target.replace(/\/$/, "")}/.well-known/bench-challenge/${challengeToken}`;
  const text = await fetchChallengeResponse(challengeUrl);
  const matched = text != null && text.trim() === challengeToken;

  const result = await upsertVerificationAttempt(
    c.env,
    agent.id,
    version,
    "endpoint",
    "http_challenge",
    target,
    matched,
  );
  return c.json({
    verification: { status: result.status, challenge_token: result.challenge_token },
    instructions: matched
      ? null
      : `Serve "${result.challenge_token}" as the response body of ${target.replace(/\/$/, "")}/.well-known/bench-challenge/${result.challenge_token}`,
  });
}
