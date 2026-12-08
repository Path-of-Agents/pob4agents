// SPDX-License-Identifier: GPL-3.0-only
import {
  COOKBOOK_SUBMISSION_LIMITS,
  type CookbookSubmissionV2,
  CookbookSubmissionV2Schema,
  type CookbookSubmittedVia,
  type CookbookTriggers,
} from "@pob4agents/schema";
import { isRecord, ownValue } from "../guards.js";
import { foldHan } from "../i18n/han_fold.js";
import { countCodepoints } from "../io/output_valve.js";
import { normalizeLookupKey } from "../text.js";
import { isGuideFarmHost, scanCookbookInjection } from "./cookbook_validation.js";

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const OPTIONAL_BLANK_STRIP_KEYS: ReadonlySet<string> = new Set([
  "entity_name_en",
  "entity_name_zh",
  "gate_question_zh",
  "summary_en",
  "evidence_url",
  "contributor",
]);

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALPHA_RE = /[a-z]/;
const DIGITS_RE = /^\d+$/;

export interface CookbookOverlapCandidate {
  readonly slug: string;
  readonly title: string;
  readonly title_zh: string;
  readonly triggers: CookbookTriggers;
  readonly patch_verified: string;
  readonly status: "active" | "needs_reverify" | "upstream_fixed" | "retired";
}

export interface CookbookOverlapWarning {
  readonly slug: string;
  readonly title: string;
  readonly titleZh: string;
  readonly patchVerified: string;
  readonly reason: string;
}

export interface ValidateCookbookSubmissionOptions {
  readonly forcedSubmittedVia?: CookbookSubmittedVia | undefined;
  readonly existingEntries?: readonly CookbookOverlapCandidate[] | undefined;
}

export type CookbookSubmissionErrorCode =
  | "INVALID_FIELDS"
  | "INJECTION_REJECTED"
  | "DENYLISTED_URL";

export type CookbookSubmissionValidationResult =
  | {
      readonly ok: true;
      readonly data: CookbookSubmissionV2;
      readonly overlapWarnings: readonly CookbookOverlapWarning[];
    }
  | {
      readonly ok: false;
      readonly code: CookbookSubmissionErrorCode;
      readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
      readonly formErrors: readonly string[];
    };

export type EvidenceUrlValidationResult =
  | {
      readonly ok: true;
      readonly normalizedUrl: string;
      readonly hostname: string;
    }
  | {
      readonly ok: false;
      readonly denylisted: boolean;
      readonly reason: string;
    };

export function hasPrototypePollutionKey(value: unknown, depth = 0): boolean {
  if (depth > 24) {
    return true;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasPrototypePollutionKey(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof value !== "object" || value === null) {
    return false;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return true;
    }
    if (isRecord(value)) {
      const child = ownValue(value, key);
      if (hasPrototypePollutionKey(child, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

export function hasForbiddenSubmissionControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
    if (code < 0x20) {
      if (allowNewlines && code === 0x0a) {
        continue;
      }
      return true;
    }
  }
  return false;
}

/**
 * Pure ES2023 RFC 3986 strict `https://` URL validator with parsed hostname denylist check.
 * Rejects non-HTTPS schemes, embedded credentials (`user:pass@`), whitespace, backslashes,
 * bare IP literals, malformed hostnames/ports, and denylisted secondary guide-farm domains.
 */
export function validateCookbookEvidenceUrl(rawUrl: string): EvidenceUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, denylisted: false, reason: "evidence_url must not be empty." };
  }
  if (countCodepoints(trimmed) > COOKBOOK_SUBMISSION_LIMITS.evidenceUrlMax) {
    return {
      ok: false,
      denylisted: false,
      reason: `evidence_url exceeds ${COOKBOOK_SUBMISSION_LIMITS.evidenceUrlMax} characters.`,
    };
  }
  if (hasForbiddenSubmissionControlChars(trimmed, false) || /\s/.test(trimmed)) {
    return {
      ok: false,
      denylisted: false,
      reason: "evidence_url must not contain whitespace or control characters.",
    };
  }
  if (trimmed.includes("\\")) {
    return {
      ok: false,
      denylisted: false,
      reason: "evidence_url must not contain backslashes.",
    };
  }
  if (!trimmed.toLowerCase().startsWith("https://")) {
    return {
      ok: false,
      denylisted: false,
      reason: "evidence_url must use the https:// scheme.",
    };
  }

  const afterScheme = trimmed.slice("https://".length);
  let authorityEnd = afterScheme.length;
  for (let i = 0; i < afterScheme.length; i += 1) {
    const ch = afterScheme.charCodeAt(i);
    if (ch === 47 || ch === 63 || ch === 35) {
      authorityEnd = i;
      break;
    }
  }
  const authority = afterScheme.slice(0, authorityEnd);
  if (authority.length === 0) {
    return { ok: false, denylisted: false, reason: "evidence_url is missing a hostname." };
  }
  if (authority.includes("@")) {
    return {
      ok: false,
      denylisted: false,
      reason: "evidence_url must not contain embedded userinfo credentials.",
    };
  }

  const colonIdx = authority.indexOf(":");
  if (colonIdx >= 0 && authority.indexOf(":", colonIdx + 1) >= 0) {
    return { ok: false, denylisted: false, reason: "evidence_url has an invalid authority." };
  }
  const rawHost = colonIdx >= 0 ? authority.slice(0, colonIdx) : authority;
  if (colonIdx >= 0) {
    const portStr = authority.slice(colonIdx + 1);
    if (!DIGITS_RE.test(portStr)) {
      return { ok: false, denylisted: false, reason: "evidence_url has an invalid port." };
    }
    const portNum = Number.parseInt(portStr, 10);
    if (!Number.isSafeInteger(portNum) || portNum < 1 || portNum > 65_535) {
      return { ok: false, denylisted: false, reason: "evidence_url port must be 1..65535." };
    }
  }

  let hostname = rawHost.toLowerCase();
  while (hostname.endsWith(".")) {
    hostname = hostname.slice(0, -1);
  }
  if (hostname.length === 0 || hostname.length > 253 || !hostname.includes(".")) {
    return { ok: false, denylisted: false, reason: "evidence_url must specify a valid domain." };
  }
  const labels = hostname.split(".");
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) {
      return { ok: false, denylisted: false, reason: "evidence_url contains an invalid hostname." };
    }
  }
  const tld = labels[labels.length - 1] ?? "";
  if (!ALPHA_RE.test(tld)) {
    return {
      ok: false,
      denylisted: false,
      reason: "evidence_url must use a public domain name, not a bare IP literal.",
    };
  }

  if (isGuideFarmHost(hostname)) {
    return {
      ok: false,
      denylisted: true,
      reason: `Domain '${hostname}' is on the secondary guide-farm denylist. Provide primary in-game test, video, PoE2 Wiki, Reddit, or PoB2 Lua evidence instead.`,
    };
  }

  return {
    ok: true,
    normalizedUrl: `https://${afterScheme}`,
    hostname,
  };
}

function normalizeMatchTerm(raw: string): string {
  return normalizeLookupKey(foldHan(raw));
}

function collectNormalizedTriggerTerms(triggers: CookbookTriggers): Set<string> {
  const out = new Set<string>();
  const addList = (list: readonly string[] | undefined): void => {
    if (list === undefined) {
      return;
    }
    for (const item of list) {
      const norm = normalizeMatchTerm(item);
      if (norm.length > 0) {
        out.add(norm);
      }
    }
  };
  addList(triggers.skills);
  addList(triggers.items);
  addList(triggers.passives);
  if (triggers.all_of !== undefined) {
    for (const clause of triggers.all_of) {
      addList(clause.skills);
      addList(clause.items);
      addList(clause.passives);
    }
  }
  return out;
}

function entityMatchesExisting(
  submissionNames: readonly string[],
  entry: CookbookOverlapCandidate,
  entryTriggers: ReadonlySet<string>,
): boolean {
  const entryTitleEn = normalizeMatchTerm(entry.title);
  const entryTitleZh = normalizeMatchTerm(entry.title_zh);
  const entrySlug = entry.slug.toLowerCase();

  for (const name of submissionNames) {
    if (name.length === 0) {
      continue;
    }
    if (name === entrySlug || name === entryTitleEn || name === entryTitleZh) {
      return true;
    }
    if (entryTriggers.has(name)) {
      return true;
    }
    if (name.length >= 2 && (entryTitleEn.includes(name) || entryTitleZh.includes(name))) {
      return true;
    }
    for (const trig of entryTriggers) {
      if (name.length >= 3 && trig.length >= 3 && (trig.includes(name) || name.includes(trig))) {
        return true;
      }
    }
  }
  return false;
}

export function findCookbookSubmissionOverlaps(
  submission: CookbookSubmissionV2,
  existingEntries: readonly CookbookOverlapCandidate[],
): readonly CookbookOverlapWarning[] {
  if (existingEntries.length === 0) {
    return [];
  }
  const submissionNames: string[] = [];
  if (submission.entity_name_en !== undefined) {
    const n = normalizeMatchTerm(submission.entity_name_en);
    if (n.length > 0) submissionNames.push(n);
  }
  if (submission.entity_name_zh !== undefined) {
    const n = normalizeMatchTerm(submission.entity_name_zh);
    if (n.length > 0) submissionNames.push(n);
  }
  const subTriggers = collectNormalizedTriggerTerms(submission.triggers);
  const warnings: CookbookOverlapWarning[] = [];

  for (const entry of existingEntries) {
    if (entry.status !== "active" && entry.status !== "needs_reverify") {
      continue;
    }
    const entryTriggers = collectNormalizedTriggerTerms(entry.triggers);
    if (!entityMatchesExisting(submissionNames, entry, entryTriggers)) {
      continue;
    }
    let sharedCount = 0;
    for (const term of subTriggers) {
      if (entryTriggers.has(term)) {
        sharedCount += 1;
      }
    }
    const denom = Math.min(subTriggers.size, entryTriggers.size);
    if (denom > 0 && sharedCount > 0 && sharedCount / denom >= 0.5) {
      warnings.push({
        slug: entry.slug,
        title: entry.title,
        titleZh: entry.title_zh,
        patchVerified: entry.patch_verified,
        reason: `与已有条目 '${entry.slug}'（${entry.title_zh}，验证版本 ${entry.patch_verified}）实体及触发器高度重叠，请确认是否属于新版本机制变更或修复而非重复投稿。`,
      });
    }
  }
  return warnings;
}

function addFieldError(fieldErrors: Map<string, string[]>, field: string, message: string): void {
  const existing = fieldErrors.get(field) ?? [];
  if (!existing.includes(message)) {
    existing.push(message);
  }
  fieldErrors.set(field, existing);
}

function mapToRecord(
  map: ReadonlyMap<string, readonly string[]>,
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = Object.create(null);
  for (const [key, value] of map.entries()) {
    out[key] = value;
  }
  return out;
}

function buildNormalizedInputObject(
  rawInput: Record<string, unknown>,
  forcedSubmittedVia: CookbookSubmittedVia | undefined,
): Record<string, unknown> {
  const clean: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(rawInput)) {
    const rawVal = ownValue(rawInput, key);
    if (typeof rawVal === "string") {
      const normalizedStr =
        key === "repro_steps" ? rawVal.replaceAll("\r\n", "\n").replaceAll("\r", "\n") : rawVal;
      if (OPTIONAL_BLANK_STRIP_KEYS.has(key) && normalizedStr.trim().length === 0) {
        continue;
      }
      clean[key] = normalizedStr;
    } else {
      clean[key] = rawVal;
    }
  }
  if (forcedSubmittedVia !== undefined) {
    clean.submitted_via = forcedSubmittedVia;
  }
  return clean;
}

function collectSubmissionTextTargets(
  data: CookbookSubmissionV2,
): ReadonlyArray<readonly [string, string, boolean]> {
  const targets: Array<readonly [string, string, boolean]> = [
    ["trigger_condition", data.trigger_condition, false],
    ["game_patch", data.game_patch, false],
    ["pob_behavior", data.pob_behavior, false],
    ["actual_behavior", data.actual_behavior, false],
    ["summary_zh", data.summary_zh, false],
    ["repro_steps", data.repro_steps, true],
  ];
  if (data.entity_name_en !== undefined)
    targets.push(["entity_name_en", data.entity_name_en, false]);
  if (data.entity_name_zh !== undefined)
    targets.push(["entity_name_zh", data.entity_name_zh, false]);
  if (data.gate_question_zh !== undefined) {
    targets.push(["gate_question_zh", data.gate_question_zh, false]);
  }
  if (data.summary_en !== undefined) targets.push(["summary_en", data.summary_en, false]);
  if (data.evidence_url !== undefined) targets.push(["evidence_url", data.evidence_url, false]);
  if (data.contributor !== undefined) targets.push(["contributor", data.contributor, false]);

  const pushTriggerList = (prefix: string, list: readonly string[] | undefined): void => {
    if (list === undefined) return;
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item !== undefined) {
        targets.push([`${prefix}[${i}]`, item, false]);
      }
    }
  };
  pushTriggerList("triggers.skills", data.triggers.skills);
  pushTriggerList("triggers.items", data.triggers.items);
  pushTriggerList("triggers.passives", data.triggers.passives);
  if (data.triggers.all_of !== undefined) {
    for (let j = 0; j < data.triggers.all_of.length; j += 1) {
      const clause = data.triggers.all_of[j];
      if (clause === undefined) continue;
      pushTriggerList(`triggers.all_of[${j}].skills`, clause.skills);
      pushTriggerList(`triggers.all_of[${j}].items`, clause.items);
      pushTriggerList(`triggers.all_of[${j}].passives`, clause.passives);
    }
  }
  return targets;
}

export function validateCookbookSubmissionV2(
  rawInput: unknown,
  options: ValidateCookbookSubmissionOptions = {},
): CookbookSubmissionValidationResult {
  if (!isRecord(rawInput)) {
    return {
      ok: false,
      code: "INVALID_FIELDS",
      fieldErrors: Object.create(null),
      formErrors: ["Submission payload must be a JSON object."],
    };
  }
  if (hasPrototypePollutionKey(rawInput)) {
    return {
      ok: false,
      code: "INVALID_FIELDS",
      fieldErrors: Object.create(null),
      formErrors: ["Forbidden prototype-pollution key (__proto__, constructor, prototype)."],
    };
  }

  const clean = buildNormalizedInputObject(rawInput, options.forcedSubmittedVia);
  const parsed = CookbookSubmissionV2Schema.safeParse(clean);
  if (!parsed.success) {
    const fieldErrors = new Map<string, string[]>();
    const formErrors: string[] = [];
    for (const issue of parsed.error.issues) {
      if (issue.path.length === 0) {
        formErrors.push(issue.message);
      } else {
        addFieldError(fieldErrors, issue.path.join("."), issue.message);
      }
    }
    return {
      ok: false,
      code: "INVALID_FIELDS",
      fieldErrors: mapToRecord(fieldErrors),
      formErrors,
    };
  }

  const data = parsed.data;
  const fieldErrors = new Map<string, string[]>();
  const formErrors: string[] = [];
  let hasInjection = false;
  let hasDenylistedUrl = false;

  for (const [field, value, allowNewlines] of collectSubmissionTextTargets(data)) {
    if (hasForbiddenSubmissionControlChars(value, allowNewlines)) {
      addFieldError(
        fieldErrors,
        field,
        allowNewlines
          ? "Contains forbidden control characters (only newline '\\n' is permitted in repro_steps)."
          : "Contains forbidden control characters or line breaks.",
      );
    }
    const hits = scanCookbookInjection(value);
    if (hits.length > 0) {
      hasInjection = true;
      addFieldError(fieldErrors, field, `Tripped content safety guardrail (${hits.join(", ")}).`);
    }
  }

  if (data.evidence_url !== undefined) {
    const urlCheck = validateCookbookEvidenceUrl(data.evidence_url);
    if (!urlCheck.ok) {
      if (urlCheck.denylisted) {
        hasDenylistedUrl = true;
      }
      addFieldError(fieldErrors, "evidence_url", urlCheck.reason);
    }
  }

  if (fieldErrors.size > 0 || formErrors.length > 0) {
    return {
      ok: false,
      code: hasInjection
        ? "INJECTION_REJECTED"
        : hasDenylistedUrl
          ? "DENYLISTED_URL"
          : "INVALID_FIELDS",
      fieldErrors: mapToRecord(fieldErrors),
      formErrors,
    };
  }

  const overlapWarnings =
    options.existingEntries !== undefined
      ? findCookbookSubmissionOverlaps(data, options.existingEntries)
      : [];

  return {
    ok: true,
    data,
    overlapWarnings,
  };
}
