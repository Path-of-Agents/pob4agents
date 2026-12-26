// SPDX-License-Identifier: GPL-3.0-only
import type { Trade2StatFilter } from "@pob4agents/schema";
import {
  cloneTrade2StatFilter,
  normalizeStatMatchText,
  type Trade2StatCatalog,
} from "./stat_options.js";

const ITEM_META_HEADER_RE =
  /^(?:Rarity|Item Class|Unique ID|Item Level|Quality|Sockets|Radius|LevelReq|Requires|Implicits|Rune|Variant|Selected Variant|Has Alt Variant|League|Source|Crafted|Prefix|Suffix|Armour|Evasion(?: Rating)?|Energy Shield|Block Chance|Physical Damage|Elemental Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Weapon Range|Spirit|Charm Slots|Limited to|Requirements|稀\s*有\s*度|物品类别|物品種類|物品等级|物品等級)\s*[:：]/i;
const ITEM_STANDALONE_FLAG_RE =
  /^(?:Corrupted|Twice Corrupted|Mirrored|Sanctified|Unidentified|Split|已腐化|已复制|已複製|圣化|聖化)$/i;
const NON_EXPLICIT_MOD_TAG_RE = /^\{(?:implicit|enchant|rune)\}/i;
const NON_EXPLICIT_SUFFIX_RE = /\((?:implicit|enchant|rune)\)\s*$/i;
const LEADING_POB_TAG_RE = /^\{([^}]+)\}/;
const SELECTED_VARIANT_RE = /^Selected Variant:\s*(\d+)$/i;
const IMPLICITS_COUNT_RE = /^Implicits:\s*(\d+)$/i;

function matchesSelectedVariant(
  tagList: readonly string[],
  selectedVariant: number | null,
): boolean {
  if (selectedVariant === null) {
    return true;
  }
  for (const tag of tagList) {
    const low = tag.toLowerCase();
    if (!low.startsWith("variant:")) {
      continue;
    }
    const nums = low
      .slice("variant:".length)
      .split(",")
      .map((part) => Number.parseInt(part.trim(), 10))
      .filter((n) => Number.isInteger(n));
    if (nums.length > 0 && !nums.includes(selectedVariant)) {
      return false;
    }
  }
  return true;
}

/**
 * Extract 100% exact-matched explicit option-bearing stat filters (`compound_id` or `value_option`)
 * from a Unique item's raw PoB2/clipboard text. Never guesses on fuzzy or ambiguous lines.
 */
export function extractExactOptionStatFiltersFromItemRaw(
  rawText: string,
  catalog: Trade2StatCatalog,
): readonly Trade2StatFilter[] {
  const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  let selectedVariant: number | null = null;
  const hasSeparators = lines.some((l) => l.trim().startsWith("--------"));
  for (const line of lines) {
    const m = SELECTED_VARIANT_RE.exec(line.trim());
    if (m?.[1] !== undefined) {
      const parsed = Number.parseInt(m[1], 10);
      if (Number.isInteger(parsed)) {
        selectedVariant = parsed;
      }
    }
  }

  let inTopHeader = hasSeparators;
  let skippedHeaderTitles = 0;
  let remainingImplicits = 0;
  const filters: Trade2StatFilter[] = [];
  const seenKeys = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith("--------")) {
      inTopHeader = false;
      continue;
    }
    if (inTopHeader) {
      continue;
    }
    const implMatch = IMPLICITS_COUNT_RE.exec(trimmed);
    if (implMatch?.[1] !== undefined) {
      const parsedCount = Number.parseInt(implMatch[1], 10);
      remainingImplicits = Number.isInteger(parsedCount) && parsedCount > 0 ? parsedCount : 0;
      skippedHeaderTitles = 2;
      continue;
    }
    if (ITEM_META_HEADER_RE.test(trimmed) || ITEM_STANDALONE_FLAG_RE.test(trimmed)) {
      continue;
    }
    if (!hasSeparators && skippedHeaderTitles < 2) {
      skippedHeaderTitles += 1;
      continue;
    }
    if (remainingImplicits > 0) {
      remainingImplicits -= 1;
      continue;
    }

    let modText = trimmed;
    let isNonExplicit = false;
    const tags: string[] = [];
    for (;;) {
      if (NON_EXPLICIT_MOD_TAG_RE.test(modText)) {
        isNonExplicit = true;
        break;
      }
      const tagMatch = LEADING_POB_TAG_RE.exec(modText);
      if (tagMatch?.[1] === undefined) {
        break;
      }
      tags.push(tagMatch[1]);
      modText = modText.slice(tagMatch[0].length).trim();
    }
    if (
      isNonExplicit ||
      modText.length === 0 ||
      NON_EXPLICIT_SUFFIX_RE.test(modText) ||
      !matchesSelectedVariant(tags, selectedVariant)
    ) {
      continue;
    }

    const norm = normalizeStatMatchText(modText);
    const hits = catalog.optionEntriesByExactNormalizedText.get(norm);
    if (hits === undefined || hits.length === 0) {
      continue;
    }
    const explicitHits = hits.filter((entry) => entry.groupType.toLowerCase() === "explicit");
    if (explicitHits.length !== 1) {
      continue;
    }
    const matched = explicitHits[0];
    if (matched === undefined) {
      continue;
    }
    const dedupKey = `${matched.filter.id}|${String(matched.filter.value?.option ?? "")}`;
    if (!seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      filters.push(cloneTrade2StatFilter(matched.filter));
    }
  }

  return filters;
}
