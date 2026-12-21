// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure isomorphic Pale Sovereign's Demand (苍白王谕) Affinity catalog index & lookup primitives.
 * Uses `Map` + `foldHan` with zero `Object.prototype` collisions and zero `node:*` imports.
 */

import { AppError, EXIT_CODES, foldHan, stripRichLinks } from "@pob4agents/core";
import {
  type AffinityCatalog,
  type AffinityCatalogEntry,
  AffinityCatalogSchema,
  type ItemAffinityModInfo,
} from "@pob4agents/schema";

const TRAILING_DOMAIN_SUFFIXES = [
  "(explicit)",
  "(implicit)",
  "(fractured)",
  "(crafted)",
  "(corrupted)",
  "(mutated)",
] as const;
const GRANT_PREFIX_RE = /^(?:grants |获得 ?|赋予 ?)/i;
const AFFINITY_GRANT_LINE_EN_RE =
  /^(?:grants |获得 ?|赋予 ?)?(?:lesser|moderate|greater) [a-z-]+(?: [a-z-]+)* affinity$/i;
const AFFINITY_GRANT_LINE_ZH_RE = /^(?:获得 ?|赋予 ?)?(?:低阶|中阶|高阶)[\u4e00-\u9fff]{1,12}亲和$/;

/** Official tri-realm display names & bidirectional aliases for `Pale Sovereign's Demand`. */
export const PALE_SOVEREIGN_OFFICIAL_NAMES = {
  en: "Pale Sovereign's Demand",
  cn: "苍白王谕",
  tw: "蒼白君主的號令",
  officialAliases: ["苍白君主的号令"] as const,
} as const;

const PALE_SOVEREIGN_FOLDED_NAMES: ReadonlySet<string> = new Set([
  "pale sovereign's demand",
  "pale sovereigns demand",
  PALE_SOVEREIGN_OFFICIAL_NAMES.cn,
  ...PALE_SOVEREIGN_OFFICIAL_NAMES.officialAliases,
]);

/** Linear O(n) stripping of leading `{...}` PoB2 metadata brace tags without regex backtracking. */
function stripLeadingBraceTags(raw: string): string {
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && raw.charCodeAt(i) <= 32) {
      i += 1;
    }
    if (i >= len || raw.charCodeAt(i) !== 123) {
      break;
    }
    const closeIdx = raw.indexOf("}", i + 1);
    if (closeIdx === -1) {
      break;
    }
    i = closeIdx + 1;
  }
  return raw.slice(i).trim();
}

/** Linear O(n) stripping of trailing domain parentheticals (`(explicit)`, `(fractured)`, ...). */
function stripTrailingDomainSuffix(text: string): string {
  const cur = text.trim();
  const low = cur.toLowerCase();
  for (const suffix of TRAILING_DOMAIN_SUFFIXES) {
    if (low.endsWith(suffix)) {
      return cur.slice(0, cur.length - suffix.length).trimEnd();
    }
  }
  return cur;
}

function normalizeItemTitleForMatch(text: string): string {
  return foldHan(text)
    .replace(/[\u2018\u2019\u2032`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when a display name or item title identifies `Pale Sovereign's Demand` (EN/CN/TW). */
export function isPaleSovereignName(name: string): boolean {
  const norm = normalizeItemTitleForMatch(name);
  if (norm.length === 0) {
    return false;
  }
  if (PALE_SOVEREIGN_FOLDED_NAMES.has(norm)) {
    return true;
  }
  for (const candidate of PALE_SOVEREIGN_FOLDED_NAMES) {
    if (norm.includes(candidate)) {
      return true;
    }
  }
  return false;
}

/** True when raw item text or explicit item metadata represents `Pale Sovereign's Demand`. */
export function isPaleSovereignItem(rawText: string, itemName?: string, nameZh?: string): boolean {
  if (itemName !== undefined && isPaleSovereignName(itemName)) {
    return true;
  }
  if (nameZh !== undefined && isPaleSovereignName(nameZh)) {
    return true;
  }
  const headLines = rawText.split(/\r?\n/).slice(0, 8);
  for (const line of headLines) {
    if (isPaleSovereignName(line)) {
      return true;
    }
  }
  return false;
}

/** Normalize an Affinity modifier line or bare affinity name for `Map` lookup (EN/CN/TW). */
export function normalizeAffinityLookupText(raw: string): string {
  const cleaned = stripTrailingDomainSuffix(stripLeadingBraceTags(stripRichLinks(raw)));
  const folded = foldHan(cleaned).replace(/\s+/g, " ").trim().toLowerCase();
  return folded.replace(GRANT_PREFIX_RE, "").trim();
}

/** True when a raw modifier line looks like an Affinity grant line even before catalog lookup. */
export function looksLikeAffinityGrantLine(raw: string): boolean {
  const stripped = stripTrailingDomainSuffix(stripLeadingBraceTags(stripRichLinks(raw)));
  if (stripped.length === 0) {
    return false;
  }
  const folded = foldHan(stripped).replace(/\s+/g, " ").trim();
  return AFFINITY_GRANT_LINE_EN_RE.test(folded) || AFFINITY_GRANT_LINE_ZH_RE.test(folded);
}

export interface AffinityCatalogIndex {
  readonly catalog: AffinityCatalog;
  readonly byStatId: ReadonlyMap<string, AffinityCatalogEntry>;
  readonly byKey: ReadonlyMap<string, AffinityCatalogEntry>;
  readonly byNormalizedText: ReadonlyMap<string, AffinityCatalogEntry>;
  lookupByStatId(statId: string): AffinityCatalogEntry | null;
  lookupByText(rawText: string): AffinityCatalogEntry | null;
}

/** Validate raw JSON into a strict `AffinityCatalog` with uniqueness invariants. */
export function parseAffinityCatalog(raw: unknown): AffinityCatalog {
  const parsed = AffinityCatalogSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const loc = first !== undefined ? first.path.join(".") : "root";
    const msg = first !== undefined ? first.message : parsed.error.message;
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      `Invalid affinity_catalog.json.gz at '${loc}': ${msg}`,
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
    );
  }
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const entry of parsed.data.entries) {
    if (seenIds.has(entry.statId)) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        `Duplicate Affinity statId '${entry.statId}' in affinity_catalog.json.gz.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    if (seenKeys.has(entry.key)) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        `Duplicate Affinity key '${entry.key}' in affinity_catalog.json.gz.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    seenIds.add(entry.statId);
    seenKeys.add(entry.key);
  }
  return parsed.data;
}

/** Build an immutable `Map`-backed lookup index over an `AffinityCatalog`. */
export function createAffinityCatalogIndex(catalog: AffinityCatalog): AffinityCatalogIndex {
  const byStatId = new Map<string, AffinityCatalogEntry>();
  const byKey = new Map<string, AffinityCatalogEntry>();
  const byNormalizedText = new Map<string, AffinityCatalogEntry>();

  for (const entry of catalog.entries) {
    byStatId.set(entry.statId, entry);
    byKey.set(entry.key, entry);
    const aliases = [
      entry.nameEn,
      entry.nameCn,
      entry.nameTw,
      entry.grantTextEn,
      entry.grantTextCn,
      entry.grantTextTw,
      `获得 ${entry.nameEn}`,
    ];
    for (const alias of aliases) {
      const norm = normalizeAffinityLookupText(alias);
      if (norm.length > 0 && !byNormalizedText.has(norm)) {
        byNormalizedText.set(norm, entry);
      }
    }
  }

  return {
    catalog,
    byStatId,
    byKey,
    byNormalizedText,
    lookupByStatId(statId: string): AffinityCatalogEntry | null {
      return byStatId.get(statId.trim()) ?? null;
    },
    lookupByText(rawText: string): AffinityCatalogEntry | null {
      const norm = normalizeAffinityLookupText(rawText);
      if (norm.length === 0) {
        return null;
      }
      return byNormalizedText.get(norm) ?? null;
    },
  };
}

/** Project a catalog entry + matched raw line into an `ItemAffinityModInfo` record. */
export function toItemAffinityModInfo(
  rawText: string,
  entry: AffinityCatalogEntry,
): ItemAffinityModInfo {
  let maxThreshold = 1;
  for (const t of entry.thresholds) {
    if (t.minItems > maxThreshold) {
      maxThreshold = t.minItems;
    }
  }
  return {
    rawText,
    statId: entry.statId,
    tier: entry.tier,
    key: entry.key,
    nameEn: entry.nameEn,
    nameCn: entry.nameCn,
    nameTw: entry.nameTw,
    requiredTags: [...entry.requiredTags],
    maxThreshold,
    thresholds: entry.thresholds.map((t) => ({ ...t })),
    conflictFlags: [...entry.conflictFlags],
  };
}

/** Return explicit mutual-exclusion notice for ignore-resistance Affinity tier 5 effects (or `null`). */
export function formatAffinityIgnoreResMutualExclusionNote(
  effectEn: string,
  style: "full" | "compact" = "full",
): string | null {
  const low = effectEn.toLowerCase();
  const elemZh = low.includes("ignore enemy lightning resistance")
    ? "闪电"
    : low.includes("ignore enemy fire resistance")
      ? "火焰"
      : low.includes("ignore enemy cold resistance")
        ? "冰霜"
        : null;
  if (elemZh === null) {
    return null;
  }
  if (style === "compact") {
    return `互斥提醒: 令${elemZh}/元素穿透归零，与抗性反转互斥`;
  }
  const rakiataHint = elemZh === "闪电" ? "（如 Rakiata's Flow）" : "";
  return `互斥提醒：无视敌方${elemZh}抗性（视作 0%）会令${elemZh}/元素穿透归零，并与抗性反转${rakiataHint}互斥`;
}
