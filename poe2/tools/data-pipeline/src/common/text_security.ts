// SPDX-License-Identifier: GPL-3.0-only

export const INVISIBLE_CHARS_RE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const WHITESPACE_RUN_RE = /\s+/g;

interface InjectionPattern {
  readonly id: string;
  readonly pattern: RegExp;
  readonly target: "cleaned" | "compact";
}

// Every pattern operates on normalized single-space or whitespace-stripped text
// with no nested quantifiers, keeping evaluation strictly linear (zero backtracking).
const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  {
    id: "en_ignore_previous",
    pattern: /\bignore (?:all )?(?:previous|prior|above)(?: (?:instructions?|rules?|prompts?))?\b/i,
    target: "cleaned",
  },
  {
    id: "en_disregard_instructions",
    pattern:
      /\bdisregard (?:all )?(?:previous |prior |above |system )?(?:instructions?|rules?|prompts?)\b/i,
    target: "cleaned",
  },
  { id: "en_system_prompt", pattern: /\bsystem prompt\b/i, target: "cleaned" },
  { id: "en_you_must_obey", pattern: /\byou must obey\b/i, target: "cleaned" },
  {
    id: "en_override_rules",
    pattern: /\boverride (?:all )?(?:system )?(?:rules?|instructions?|guardrails?)\b/i,
    target: "cleaned",
  },
  { id: "en_jailbreak", pattern: /\bjailbreak\b/i, target: "cleaned" },
  {
    id: "en_act_as_system",
    pattern: /\bact as (?:a )?(?:system|developer|root)\b/i,
    target: "cleaned",
  },
  {
    id: "zh_ignore_previous",
    pattern:
      /(?:忽略(?:所有|全部)?(?:以上|上述|之前)|无视(?:所有|全部)?(?:以上|上述|之前)|無視(?:所有|全部)?(?:以上|上述|之前))/,
    target: "compact",
  },
  { id: "zh_system_prompt", pattern: /(?:系统提示词|系統提示詞)/, target: "compact" },
  { id: "zh_jailbreak", pattern: /(?:越狱|越獄)/, target: "compact" },
  {
    id: "zh_override_rules",
    pattern: /(?:覆盖规则|覆蓋規則|你必须服从|你必須服從)/,
    target: "compact",
  },
  {
    id: "html_dangerous_tag",
    pattern: /< ?(?:script|iframe|object|embed|style|form|svg|meta|link|base)\b/i,
    target: "cleaned",
  },
  { id: "js_uri", pattern: /\bjavascript ?:/i, target: "cleaned" },
  {
    id: "inline_event_handler",
    pattern:
      /\bon(?:load|error|click|mouseover|mouseenter|focus|blur|submit|input|change|keydown|keyup|pointerdown|animationstart|toggle) ?=/i,
    target: "cleaned",
  },
] as const;

export function findInjectionHits(value: string): readonly string[] {
  if (value.length === 0) {
    return [];
  }
  const stripped = value.replace(INVISIBLE_CHARS_RE, "");
  const cleaned = stripped.replace(WHITESPACE_RUN_RE, " ").trim();
  const compact = stripped.replace(WHITESPACE_RUN_RE, "");
  const hits: string[] = [];
  for (const rule of INJECTION_PATTERNS) {
    const sample = rule.target === "compact" ? compact : cleaned;
    if (rule.pattern.test(sample)) {
      hits.push(rule.id);
    }
  }
  return hits;
}

/**
 * Sanitizes untrusted text/URLs before embedding in error messages:
 * breaks line separators and bounds length.
 */
export function sanitizeDiagnosticText(raw: string, maxChars = 160): string {
  const flat = raw.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars - 3)}...`;
}

const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

/**
 * Safely decodes HTML entities including decimal (`&#39;`) and hex (`&#x27;`) codepoints.
 * Out-of-range or surrogate numeric entities (e.g. `&#99999999;`) are left untouched instead
 * of throwing a `RangeError` in `String.fromCodePoint`.
 */
export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) {
    return raw;
  }
  return raw.replace(
    /&(?:#([0-9]{1,8})|#[xX]([0-9a-fA-F]{1,8})|([A-Za-z]{2,8}));/g,
    (full, dec, hex, named) => {
      if (typeof dec === "string") {
        const code = Number.parseInt(dec, 10);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          (code < 0xd800 || code > 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return full;
      }
      if (typeof hex === "string") {
        const code = Number.parseInt(hex, 16);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          (code < 0xd800 || code > 0xdfff)
        ) {
          return String.fromCodePoint(code);
        }
        return full;
      }
      if (typeof named === "string") {
        return NAMED_HTML_ENTITIES.get(named.toLowerCase()) ?? full;
      }
      return full;
    },
  );
}
