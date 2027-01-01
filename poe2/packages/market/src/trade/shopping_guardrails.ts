// SPDX-License-Identifier: GPL-3.0-only
import { roundDecimals as roundTo } from "@pob4agents/core";
import type { Trade2Currency, Trade2Realm } from "@pob4agents/schema";
import {
  type CxPriceBook,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  resolveCxCanonicalKey,
} from "../prices/cx_valuation.js";
import { applyTradeFilters, buildTrade2Shortlink, lockSecurableQuery } from "./securable.js";

export type ShoppingEconomyBasis =
  "intl_cx_live" | "intl_cx_reference" | "cn_poecurrency_live" | "offline_baseline";

export interface ShoppingMissingTranslation {
  readonly slot: string;
  readonly kind: "unique" | "base" | "gem";
  readonly englishName: string;
  readonly realm: Trade2Realm;
}

export function convertExToCurrency(
  amountEx: number,
  currency: Trade2Currency,
  priceBook?: CxPriceBook | undefined,
): number {
  if (currency === "exalted") {
    return roundTo(amountEx, 2);
  }
  if (currency === "chaos") {
    const rate = priceBook?.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX;
    return roundTo(amountEx / Math.max(0.0001, rate), 2);
  }
  const divRate = priceBook?.divineRateEx ?? DEFAULT_DIVINE_RATE_EX;
  return roundTo(amountEx / Math.max(0.0001, divRate), 3);
}

/**
 * Extract the clean unique item title (e.g. `"Hoghunt"` instead of `"Hoghunt, Runemastered Felled Greatclub"`).
 */
export function extractCleanUniqueName(item: {
  readonly name: string;
  readonly title?: string | undefined;
  readonly baseType: string;
  readonly rarity: string;
  readonly rawText?: string | undefined;
}): string {
  const rawName = item.name.trim();
  if (item.rarity.trim().toLowerCase() !== "unique") {
    return rawName;
  }
  const base = item.baseType.trim();
  const stripTrailingBase = (text: string): string => {
    const trimmed = text.trim();
    if (base.length === 0) {
      return trimmed;
    }
    const suffix = `, ${base}`;
    if (trimmed.length > suffix.length && trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
      return trimmed.slice(0, trimmed.length - suffix.length).trim();
    }
    return trimmed;
  };

  if (item.title !== undefined && item.title.trim().length > 0) {
    return stripTrailingBase(item.title);
  }
  if (item.rawText !== undefined && item.rawText.trim().length > 0) {
    const lines = item.rawText
      .replaceAll("\r\n", "\n")
      .replaceAll("\r", "\n")
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0);
    const rarIdx = lines.findIndex((ln) => /^Rarity:\s*UNIQUE\b/i.test(ln));
    if (rarIdx >= 0 && lines[rarIdx + 1] !== undefined) {
      const titleLine = lines[rarIdx + 1] ?? "";
      if (titleLine.length > 0 && titleLine.toLowerCase() !== base.toLowerCase()) {
        return stripTrailingBase(titleLine);
      }
    }
  }
  return stripTrailingBase(rawName);
}

export function lookupShoppingPriceEx(
  name: string,
  priceBook?: CxPriceBook | undefined,
): number | null {
  if (priceBook === undefined) {
    return null;
  }
  const trimmed = name.trim();
  const key = resolveCxCanonicalKey(trimmed);
  const direct = priceBook.pricesByKey[key];
  if (direct !== undefined && direct > 0) {
    return direct;
  }
  const distKey = resolveCxCanonicalKey(`distilled_${trimmed}`);
  const distHit = priceBook.pricesByKey[distKey];
  if (distHit !== undefined && distHit > 0) {
    return distHit;
  }
  if (/^liquid\s+/i.test(trimmed)) {
    const swapped = resolveCxCanonicalKey(trimmed.replace(/^liquid\s+/i, "distilled "));
    const swappedHit = priceBook.pricesByKey[swapped];
    if (swappedHit !== undefined && swappedHit > 0) {
      return swappedHit;
    }
  }
  return null;
}

export function determineShoppingEconomyBasis(
  realm: Trade2Realm,
  priceBook?: CxPriceBook | undefined,
): ShoppingEconomyBasis {
  if (priceBook === undefined || priceBook.sourceSummary === "offline_baseline") {
    return "offline_baseline";
  }
  if (realm === "cn" && priceBook.sourceSummary === "poecurrency_cn") {
    return "cn_poecurrency_live";
  }
  return realm === "intl" ? "intl_cx_live" : "intl_cx_reference";
}

export function localizeTermWithFallback(
  enName: string,
  kind: "unique" | "base" | "gem",
  slot: string,
  realm: Trade2Realm,
  map: Readonly<Record<string, string>> | undefined,
  missing: ShoppingMissingTranslation[],
): string {
  if (realm === "intl" || enName.trim().length === 0) {
    return enName;
  }
  let hit: string | undefined;
  if (map !== undefined) {
    if (Object.hasOwn(map, enName)) {
      hit = map[enName];
    } else {
      const low = enName.toLowerCase();
      if (Object.hasOwn(map, low)) {
        hit = map[low];
      }
    }
  }
  if (hit !== undefined && hit.trim().length > 0) {
    return hit;
  }
  missing.push({ slot, kind, englishName: enName, realm });
  return enName;
}

export interface ShoppingLineageSupportEntry {
  readonly name: string;
  readonly level: number;
  readonly quality: number;
  readonly tradeUrl: string;
  readonly note: string;
}

export interface ShoppingGemForGuardrail {
  readonly name: string;
  readonly isSupport: boolean;
  readonly level: number;
  readonly quality?: number | undefined;
  readonly isLineage?: boolean | undefined;
}

export interface UniqueVarianceInput {
  readonly slot: string;
  readonly cleanName: string;
  readonly baseType: string;
  readonly rawText: string;
}

const HIGH_VARIANCE_UNIQUE_NAMES: ReadonlySet<string> = new Set([
  "against the darkness",
  "astramentis",
  "blueflame bracers",
  "controlled metamorphosis",
  "dream fragments",
  "from nothing",
  "headhunter",
  "heart of the well",
  "heroic tragedy",
  "ingenuity",
  "kalandra's touch",
  "megalomaniac",
  "morior invictus",
  "pale sovereign's demand",
  "prism of belief",
  "rathpith globe",
  "temporalis",
  "the adorned",
  "undying hate",
]);

const VARIANT_LINE_RE = /(?:^|\n)\s*(?:Selected\s+)?Variant\s*:|\{variant:[^}]+\}/i;
const CORRUPTED_LINE_RE = /(?:^|\n)\s*Corrupted\s*(?:\n|$)|\{corrupted\}/i;
const MULTI_SOCKET_RE = /(?:^|\n)\s*Sockets\s*:\s*([^\n]+)/i;
const MOD_RANGE_RE = /\{range:[^}]+\}/i;

/**
 * Detect PoE2 unique items whose actual build-matching price can diverge drastically (5x-50x+)
 * from naive minimum-roll floor/overview pricing due to wide rolls, variants, jewel mods,
 * extra sockets, or corruptions.
 */
export function detectHighVarianceUniqueWarning(input: UniqueVarianceInput): string | undefined {
  const reasons: string[] = [];
  const lowName = input.cleanName.trim().toLowerCase();
  if (HIGH_VARIANCE_UNIQUE_NAMES.has(lowName)) {
    reasons.push("known wide-roll / multi-variant chase unique");
  }
  const slotLow = input.slot.trim().toLowerCase();
  const baseLow = input.baseType.trim().toLowerCase();
  if (slotLow.includes("jewel") || baseLow.includes("diamond") || baseLow.includes("jewel")) {
    reasons.push("unique jewel mod pool varies widely");
  }
  const normalizedRaw = input.rawText.replaceAll("\r\n", "\n");
  if (VARIANT_LINE_RE.test(normalizedRaw)) {
    reasons.push("multi-variant unique");
  }
  if (CORRUPTED_LINE_RE.test(normalizedRaw)) {
    reasons.push("corrupted copy / implicit variance");
  }
  const sockMatch = MULTI_SOCKET_RE.exec(normalizedRaw);
  if (sockMatch?.[1] !== undefined) {
    const socketCount = (sockMatch[1].match(/[SRGBAW]/gi) ?? []).length;
    if (socketCount >= 3) {
      reasons.push(`${socketCount}-socket variance`);
    }
  }
  if (reasons.length === 0 && MOD_RANGE_RE.test(normalizedRaw)) {
    reasons.push("explicit roll range");
  }
  if (reasons.length === 0) {
    return undefined;
  }
  return `[unique-roll-variance] [${input.slot}] '${input.cleanName}' (${reasons.join("; ")}): floor/overview price reflects minimum rolls and can differ greatly from high-roll/variant/corrupted copies; verify exact rolls via the L0 Trade2 link.`;
}

/**
 * Flag drop-only Lineage Supports (`isLineage: true`, max 1 per character) and build
 * securable L0 Trade2 shortlinks so players never mistake them for cheap Uncut Support Gems.
 */
export function buildLineageSupportEntries(
  gems: readonly ShoppingGemForGuardrail[] | undefined,
  realm: Trade2Realm,
  league: string,
  currency: Trade2Currency,
  gemToLocal?: Readonly<Record<string, string>> | undefined,
  missingTranslations?: ShoppingMissingTranslation[],
): {
  readonly entries: readonly ShoppingLineageSupportEntry[];
  readonly warnings: readonly string[];
} {
  if (gems === undefined || gems.length === 0) {
    return { entries: [], warnings: [] };
  }
  const entries: ShoppingLineageSupportEntry[] = [];
  const warnings: string[] = [];
  const missingTarget = missingTranslations ?? [];
  const seen = new Set<string>();
  for (const gem of gems) {
    if (gem.isLineage !== true) {
      continue;
    }
    const name = gem.name.trim();
    const key = name.toLowerCase();
    if (name.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const localizedType = localizeTermWithFallback(
      name,
      "gem",
      "LineageSupport",
      realm,
      gemToLocal,
      missingTarget,
    );
    const q = applyTradeFilters(
      lockSecurableQuery({
        query: { status: { option: "securable" }, type: localizedType, stats: [] },
        sort: { price: "asc" },
      }),
      { currency },
    );
    const link = buildTrade2Shortlink(realm, league, q, { format: "gzip_path" });
    entries.push({
      name,
      level: gem.level,
      quality: gem.quality ?? 0,
      tradeUrl: link.url,
      note: "Drop-only Lineage Support (max 1 per character; not obtainable via Uncut Support Gems).",
    });
    warnings.push(
      `[lineage-support] '${name}' is a drop-only Lineage Support (max 1 per character; cannot be cut from Uncut Support Gems) — check its L0 Trade2 link before committing.`,
    );
  }
  return { entries, warnings };
}
