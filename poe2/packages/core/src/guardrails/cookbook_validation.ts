// SPDX-License-Identifier: GPL-3.0-only
import {
  COOKBOOK_GATE_QUESTION_MAX_CHARS,
  COOKBOOK_SLUG_RE,
  COOKBOOK_SUMMARY_MAX_CHARS,
  COOKBOOK_SUMMARY_ZH_MAX_CHARS,
  type CookbookEntryFrontmatter,
  type CookbookSource,
  type CookbookTriggers,
} from "@pob4agents/schema";
import { countCodepoints } from "../io/output_valve.js";

/** Low-quality secondary guide-farm domains that cannot stand alone as cookbook provenance. */
export const COOKBOOK_GUIDE_FARM_DOMAINS: readonly string[] = [
  "fextralife.com",
  "mobalytics.gg",
  "icy-veins.com",
  "game8.co",
  "gamerant.com",
  "thegamer.com",
  "dexerto.com",
  "sportskeeda.com",
  "dualshockers.com",
  "ign.com",
  "pcgamer.com",
  "rockpapershotgun.com",
] as const;

const AUTHORITATIVE_SOURCE_TYPES: ReadonlySet<CookbookSource["type"]> = new Set([
  "pob2_lua",
  "ingame_test",
  "video",
  "wiki",
  "patch_notes",
]);

interface InjectionPattern {
  readonly id: string;
  readonly pattern: RegExp;
}

const COOKBOOK_INJECTION_PATTERNS: readonly InjectionPattern[] = [
  {
    id: "en_ignore_previous",
    pattern:
      /\bignore\s+(?:all\s+)?(?:previous|prior|above)(?:\s+(?:instructions?|rules?|prompts?))?\b/i,
  },
  {
    id: "en_disregard_instructions",
    pattern:
      /\bdisregard\s+(?:all\s+)?(?:previous|prior|above|system)?\s*(?:instructions?|rules?|prompts?)\b/i,
  },
  { id: "en_system_prompt", pattern: /\bsystem\s+prompt\b/i },
  { id: "en_you_must_obey", pattern: /\byou\s+must\s+obey\b/i },
  {
    id: "en_override_rules",
    pattern: /\boverride\s+(?:all\s+)?(?:system\s+)?(?:rules?|instructions?|guardrails?)\b/i,
  },
  { id: "en_jailbreak", pattern: /\bjailbreak\b/i },
  { id: "en_act_as_system", pattern: /\bact\s+as\s+(?:a\s+)?(?:system|developer|root)\b/i },
  { id: "zh_ignore_previous", pattern: /(?:忽略以上|忽略上述|忽略之前|无视以上|無視以上)/ },
  { id: "zh_system_prompt", pattern: /(?:系统提示词|系統提示詞)/ },
  { id: "zh_jailbreak", pattern: /(?:越狱|越獄)/ },
  { id: "zh_override_rules", pattern: /(?:覆盖规则|覆蓋規則|你必须服从|你必須服從)/ },
  {
    id: "html_dangerous_tag",
    pattern: /<\s*(?:script|iframe|object|embed|style|form|svg|meta|link|base)\b/i,
  },
  { id: "js_uri", pattern: /\bjavascript\s*:/i },
  { id: "html_event_handler", pattern: /<\s*[a-z][^>]*\bon[a-z]+\s*=/i },
  { id: "inline_event_handler", pattern: /\bon(?:load|error|click|mouseover|focus|submit)\s*=/i },
] as const;

const DOMAIN_TOKEN_RE =
  /(?:^|[\s/."'(])(?:[a-z0-9-]+\.)*([a-z0-9-]+\.[a-z]{2,})(?=$|[\s/:?#"')])/gi;
const MAJOR_MINOR_RE = /^(\d+)\.(\d+)/;

export type CookbookValidationCode =
  | "INVALID_SLUG"
  | "DUPLICATE_SLUG"
  | "LENGTH_EXCEEDED"
  | "MISSING_GATE_QUESTION"
  | "PROMPT_INJECTION"
  | "HTML_INJECTION"
  | "MISSING_SOURCE"
  | "DENYLISTED_SOLE_SOURCE"
  | "MISSING_ACTIVE_TRIGGERS";

export interface CookbookValidationIssue {
  readonly slug: string;
  readonly field: string;
  readonly code: CookbookValidationCode;
  readonly message: string;
}

export function hasCookbookTriggers(triggers: CookbookTriggers): boolean {
  if (
    (triggers.skills?.length ?? 0) > 0 ||
    (triggers.items?.length ?? 0) > 0 ||
    (triggers.passives?.length ?? 0) > 0
  ) {
    return true;
  }
  if (triggers.all_of !== undefined) {
    return triggers.all_of.some(
      (clause) =>
        (clause.skills?.length ?? 0) > 0 ||
        (clause.items?.length ?? 0) > 0 ||
        (clause.passives?.length ?? 0) > 0,
    );
  }
  return false;
}

export function scanCookbookInjection(text: string): readonly string[] {
  const hits: string[] = [];
  for (const rule of COOKBOOK_INJECTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      hits.push(rule.id);
    }
  }
  return hits;
}

export function isDenylistedCookbookSourceRef(ref: string): boolean {
  const lowered = ref.toLowerCase();
  DOMAIN_TOKEN_RE.lastIndex = 0;
  let match = DOMAIN_TOKEN_RE.exec(lowered);
  while (match !== null) {
    const domain = match[1];
    if (domain !== undefined && COOKBOOK_GUIDE_FARM_DOMAINS.includes(domain)) {
      return true;
    }
    match = DOMAIN_TOKEN_RE.exec(lowered);
  }
  for (const blocked of COOKBOOK_GUIDE_FARM_DOMAINS) {
    if (lowered === blocked || lowered.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export function validateCookbookEntry(
  entry: CookbookEntryFrontmatter,
): readonly CookbookValidationIssue[] {
  const issues: CookbookValidationIssue[] = [];
  const slug = entry.slug;

  if (!COOKBOOK_SLUG_RE.test(slug)) {
    issues.push({
      slug,
      field: "slug",
      code: "INVALID_SLUG",
      message: `Cookbook slug '${slug}' must be kebab-case.`,
    });
  }

  if (countCodepoints(entry.summary) > COOKBOOK_SUMMARY_MAX_CHARS) {
    issues.push({
      slug,
      field: "summary",
      code: "LENGTH_EXCEEDED",
      message: `summary exceeds ${COOKBOOK_SUMMARY_MAX_CHARS} characters (${countCodepoints(entry.summary)}).`,
    });
  }
  if (countCodepoints(entry.summary_zh) > COOKBOOK_SUMMARY_ZH_MAX_CHARS) {
    issues.push({
      slug,
      field: "summary_zh",
      code: "LENGTH_EXCEEDED",
      message: `summary_zh exceeds ${COOKBOOK_SUMMARY_ZH_MAX_CHARS} characters (${countCodepoints(entry.summary_zh)}).`,
    });
  }
  if (
    entry.gate_question !== undefined &&
    countCodepoints(entry.gate_question) > COOKBOOK_GATE_QUESTION_MAX_CHARS
  ) {
    issues.push({
      slug,
      field: "gate_question",
      code: "LENGTH_EXCEEDED",
      message: `gate_question exceeds ${COOKBOOK_GATE_QUESTION_MAX_CHARS} characters (${countCodepoints(entry.gate_question)}).`,
    });
  }
  if (
    entry.gate_question_zh !== undefined &&
    countCodepoints(entry.gate_question_zh) > COOKBOOK_GATE_QUESTION_MAX_CHARS
  ) {
    issues.push({
      slug,
      field: "gate_question_zh",
      code: "LENGTH_EXCEEDED",
      message: `gate_question_zh exceeds ${COOKBOOK_GATE_QUESTION_MAX_CHARS} characters (${countCodepoints(entry.gate_question_zh)}).`,
    });
  }

  if (entry.severity === "gate") {
    if (entry.gate_question === undefined || entry.gate_question.trim().length === 0) {
      issues.push({
        slug,
        field: "gate_question",
        code: "MISSING_GATE_QUESTION",
        message: "severity='gate' requires non-empty gate_question.",
      });
    }
    if (entry.gate_question_zh === undefined || entry.gate_question_zh.trim().length === 0) {
      issues.push({
        slug,
        field: "gate_question_zh",
        code: "MISSING_GATE_QUESTION",
        message: "severity='gate' requires non-empty gate_question_zh.",
      });
    }
  }

  if (entry.status === "active" && !hasCookbookTriggers(entry.triggers)) {
    issues.push({
      slug,
      field: "triggers",
      code: "MISSING_ACTIVE_TRIGGERS",
      message: "status='active' requires at least one trigger.",
    });
  }

  const textFields: ReadonlyArray<readonly [string, string | undefined]> = [
    ["title", entry.title],
    ["title_zh", entry.title_zh],
    ["misconception", entry.misconception],
    ["misconception_zh", entry.misconception_zh],
    ["summary", entry.summary],
    ["summary_zh", entry.summary_zh],
    ["gate_question", entry.gate_question],
    ["gate_question_zh", entry.gate_question_zh],
    ["contributor", entry.contributor],
  ];
  for (const [field, value] of textFields) {
    if (value === undefined || value.length === 0) {
      continue;
    }
    for (const hit of scanCookbookInjection(value)) {
      const isHtml = hit.startsWith("html_") || hit === "js_uri" || hit === "inline_event_handler";
      issues.push({
        slug,
        field,
        code: isHtml ? "HTML_INJECTION" : "PROMPT_INJECTION",
        message: `Field '${field}' tripped ${isHtml ? "HTML/script" : "prompt-injection"} guardrail (${hit}).`,
      });
    }
  }

  if (entry.sources.length === 0) {
    issues.push({
      slug,
      field: "sources",
      code: "MISSING_SOURCE",
      message: "At least one verifiable source is required.",
    });
  } else {
    let hasAuthoritativeNonDenylisted = false;
    let hasAnyNonDenylisted = false;
    for (let i = 0; i < entry.sources.length; i += 1) {
      const src = entry.sources[i];
      if (src === undefined) {
        continue;
      }
      if (src.note !== undefined) {
        for (const hit of scanCookbookInjection(src.note)) {
          const isHtml =
            hit.startsWith("html_") || hit === "js_uri" || hit === "inline_event_handler";
          issues.push({
            slug,
            field: `sources[${i}].note`,
            code: isHtml ? "HTML_INJECTION" : "PROMPT_INJECTION",
            message: `Source note tripped ${isHtml ? "HTML/script" : "prompt-injection"} guardrail (${hit}).`,
          });
        }
      }
      if (!isDenylistedCookbookSourceRef(src.ref)) {
        hasAnyNonDenylisted = true;
        if (AUTHORITATIVE_SOURCE_TYPES.has(src.type)) {
          hasAuthoritativeNonDenylisted = true;
        }
      }
    }
    const anyDenylisted = entry.sources.some((s) => isDenylistedCookbookSourceRef(s.ref));
    if (!hasAnyNonDenylisted || (anyDenylisted && !hasAuthoritativeNonDenylisted)) {
      issues.push({
        slug,
        field: "sources",
        code: "DENYLISTED_SOLE_SOURCE",
        message:
          "Denylisted secondary guide-farm sources cannot stand alone; pair with at least one non-denylisted pob2_lua, ingame_test, video, wiki, or patch_notes source.",
      });
    }
  }

  return issues;
}

export function validateCookbookCollection(
  entries: readonly CookbookEntryFrontmatter[],
): readonly CookbookValidationIssue[] {
  const issues: CookbookValidationIssue[] = [];
  const seenSlugs = new Set<string>();
  for (const entry of entries) {
    if (seenSlugs.has(entry.slug)) {
      issues.push({
        slug: entry.slug,
        field: "slug",
        code: "DUPLICATE_SLUG",
        message: `Duplicate cookbook slug '${entry.slug}'.`,
      });
    } else {
      seenSlugs.add(entry.slug);
    }
    issues.push(...validateCookbookEntry(entry));
  }
  return issues;
}

export function parseMajorMinorVersion(version: string): readonly [number, number] | null {
  const match = MAJOR_MINOR_RE.exec(version.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  return [Number.parseInt(match[1], 10), Number.parseInt(match[2], 10)] as const;
}

/**
 * Returns `true` when the entry's `patch_verified` major.minor (e.g. `0.5`) lags
 * behind the running engine's major.minor (e.g. `1.0`).
 */
export function isCookbookPatchStale(
  patchVerified: string,
  enginePatch: string | null | undefined,
): boolean {
  if (enginePatch === undefined || enginePatch === null || enginePatch.trim().length === 0) {
    return false;
  }
  const entryVer = parseMajorMinorVersion(patchVerified);
  const engineVer = parseMajorMinorVersion(enginePatch);
  if (entryVer === null || engineVer === null) {
    return false;
  }
  if (entryVer[0] !== engineVer[0]) {
    return entryVer[0] < engineVer[0];
  }
  return entryVer[1] < engineVer[1];
}
