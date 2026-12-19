// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Equipped-item Affinity Tag classifier (3-tier: PoB2 `{tags:...}` -> ModsView -> pattern fallback).
 */

import { stripRichLinks } from "@pob4agents/core";
import { type CraftDataStore, stripNumbersToPattern } from "@pob4agents/craft";
import { looksLikeAffinityGrantLine } from "@pob4agents/game-data";
import type { AffinityMatchedSlot, AffinityTag } from "@pob4agents/schema";
import type { EquippedItemDetail } from "./flask_synergy.js";

/** Non-weapon equipped inventory slots always eligible when active & shown. */
const AFFINITY_ARMOUR_JEWELLERY_SLOTS: ReadonlySet<string> = new Set([
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Ring 3",
  "Belt",
]);

const AFFINITY_PRIMARY_WEAPON_SLOTS: ReadonlySet<string> = new Set(["Weapon 1", "Weapon 2"]);
const AFFINITY_SWAP_WEAPON_SLOTS: ReadonlySet<string> = new Set([
  "Weapon 1 Swap",
  "Weapon 2 Swap",
  "Weapon 1 Set 3",
  "Weapon 2 Set 3",
]);

/** Official PoE2 Equipped Inventory slots eligible for Affinity counting (excludes Flasks/Charms/Jewels). */
export const AFFINITY_ELIGIBLE_SLOTS: ReadonlySet<string> = new Set([
  ...AFFINITY_PRIMARY_WEAPON_SLOTS,
  ...AFFINITY_ARMOUR_JEWELLERY_SLOTS,
]);

const MAX_POB_TAGS_SEGMENT_CHARS = 512;
const RUNE_MARKER_RE = /\{rune\}|\(rune\)|\(符文\)/i;
const KEYED_HEADER_LINE_RE =
  /^(?:Rarity|Item Class|Item Level|Quality(?:\s*\([^)]{1,40}\))?|Sockets|Armour|Evasion|Energy Shield|Ward|Block(?:\s+Chance)?|Physical Damage|Elemental Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Weapon Range|Reload Time|Spirit|LevelReq|Level|Str|Dex|Int|Implicits|Unique ID|Variant|Selected Variant|Radius|Limited to|Catalyst|Requires|Note)\s*[:：]/i;
const STANDALONE_REQUIREMENTS_RE = /^Requirements\s*[:：]?$/i;
const FLAG_HEADER_LINE_RE =
  /^(?:Corrupted|Sanctified|Mirrored|Unidentified|-{4,}|已腐化|已污染|已汙染|已神圣化|已聖化|已复制|已複製|未鉴定|未鑑定)$/i;

const RAW_TAG_TO_AFFINITY: ReadonlyMap<string, readonly AffinityTag[]> = new Map([
  ["fire", ["Fire"]],
  ["fire_damage", ["Fire"]],
  ["fire_resistance", ["Fire", "Resistance"]],
  ["cold", ["Cold"]],
  ["cold_damage", ["Cold"]],
  ["cold_resistance", ["Cold", "Resistance"]],
  ["lightning", ["Lightning"]],
  ["lightning_damage", ["Lightning"]],
  ["lightning_resistance", ["Lightning", "Resistance"]],
  ["chaos", ["Chaos"]],
  ["chaos_damage", ["Chaos"]],
  ["chaos_resistance", ["Chaos", "Resistance"]],
  ["physical", ["Physical"]],
  ["physical_damage", ["Physical"]],
  ["minion", ["Minion"]],
  ["minion_damage", ["Minion"]],
  ["minion_resistance", ["Minion", "Resistance"]],
  ["minion_speed", ["Minion", "Speed"]],
  ["life", ["Life"]],
  ["flat_life_regen", ["Life"]],
  ["life_flask", ["Life"]],
  ["mana", ["Mana"]],
  ["armour", ["Armour"]],
  ["evasion", ["Evasion"]],
  ["energy_shield", ["Energy Shield"]],
  ["critical", ["Critical"]],
  ["caster_critical", ["Critical", "Caster"]],
  ["speed", ["Speed"]],
  ["caster_speed", ["Speed", "Caster"]],
  ["aura", ["Aura"]],
  ["attack", ["Attack"]],
  ["has_attack_mod", ["Attack"]],
  ["caster", ["Caster"]],
  ["caster_damage", ["Caster"]],
  ["resistance", ["Resistance"]],
  ["elemental_resistance", ["Resistance"]],
  ["ailment", ["Ailment"]],
  ["bleed", ["Ailment"]],
  ["poison", ["Ailment"]],
  ["curse", ["Curse"]],
]);

const PATTERN_TAG_RULES: ReadonlyArray<readonly [RegExp, readonly AffinityTag[]]> = [
  [/\bto all elemental resistances\b/i, ["Fire", "Cold", "Lightning", "Resistance"]],
  [/\bfire resistance\b/i, ["Fire", "Resistance"]],
  [/\bcold resistance\b/i, ["Cold", "Resistance"]],
  [/\blightning resistance\b/i, ["Lightning", "Resistance"]],
  [/\bchaos resistance\b/i, ["Chaos", "Resistance"]],
  [/\b(?:fire damage|fire skills|fire penetration|ignite)\b/i, ["Fire"]],
  [/\b(?:cold damage|cold skills|cold penetration|freeze|chill)\b/i, ["Cold"]],
  [
    /\b(?:lightning damage|lightning skills|lightning penetration|shock|electrocute)\b/i,
    ["Lightning"],
  ],
  [/\b(?:chaos damage|chaos skills|withered|poison)\b/i, ["Chaos"]],
  [/\b(?:physical damage|physical skills|impale|bleed(?:ing)?)\b/i, ["Physical"]],
  [/\b(?:minions?|companions?)\b/i, ["Minion"]],
  [
    /\b(?:maximum life|life regeneration|life leech|recouped as life|life on kill|life on hit)\b/i,
    ["Life"],
  ],
  [
    /\b(?:maximum mana|mana regeneration|mana cost|mana on kill|recouped as mana|mana leech)\b/i,
    ["Mana"],
  ],
  [/\barmour\b/i, ["Armour"]],
  [/\bevasion rating\b/i, ["Evasion"]],
  [/\benergy shield\b/i, ["Energy Shield"]],
  [/\bcritical (?:hit|strike|damage)\b/i, ["Critical"]],
  [/\battack speed\b/i, ["Attack", "Speed"]],
  [/\bcast speed\b/i, ["Caster", "Speed"]],
  [/\b(?:movement speed|skill speed|projectile speed)\b/i, ["Speed"]],
  [/\baura skills?\b/i, ["Aura"]],
  [
    /\b(?:attack damage|attack skills?|accuracy rating|melee|bow|crossbow|mace|quarterstaff|spear)\b/i,
    ["Attack"],
  ],
  [/\b(?:spell damage|spell skills?|all spell skills)\b/i, ["Caster"]],
  [/\b(?:ailments?|ignite|chill|freeze|shock|poison|bleed(?:ing)?|electrocute)\b/i, ["Ailment"]],
  [/\bcurse(?:s|d)?\b/i, ["Curse"]],
];

const globalPatternTagCache = new WeakMap<CraftDataStore, Map<string, ReadonlySet<AffinityTag>>>();

function mapRawTagsToAffinity(rawTags: readonly string[]): AffinityTag[] {
  const out = new Set<AffinityTag>();
  for (const rawTag of rawTags) {
    const mapped = RAW_TAG_TO_AFFINITY.get(rawTag.trim().toLowerCase());
    if (mapped !== undefined) {
      for (const tag of mapped) {
        out.add(tag);
      }
    }
  }
  return [...out];
}

function getGlobalModsviewPatternTagMap(
  store: CraftDataStore | undefined,
): Map<string, ReadonlySet<AffinityTag>> | null {
  if (store === undefined) {
    return null;
  }
  const cached = globalPatternTagCache.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map<string, Set<AffinityTag>>();
  for (const cls of Object.values(store.catalog.modsView.classes)) {
    for (const pool of Object.values(cls.pools)) {
      for (const mod of pool) {
        const mappedTags = mapRawTagsToAffinity(mod.tags);
        if (mappedTags.length === 0) {
          continue;
        }
        for (const subLine of mod.stat_text.split(/\r?\n/)) {
          const pat = stripNumbersToPattern(subLine);
          if (pat.length === 0) {
            continue;
          }
          let bucket = map.get(pat);
          if (bucket === undefined) {
            bucket = new Set<AffinityTag>();
            map.set(pat, bucket);
          }
          for (const tag of mappedTags) {
            bucket.add(tag);
          }
        }
      }
    }
  }
  globalPatternTagCache.set(store, map);
  return map;
}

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

/** Linear O(n) check for `"Regenerate <amount> Life ..."` without regex backtracking. */
function matchesRegenerateLifePhrase(cleanLine: string): boolean {
  const low = cleanLine.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < low.length) {
    const regenIdx = low.indexOf("regenerate ", searchFrom);
    if (regenIdx === -1) {
      return false;
    }
    const windowEnd = Math.min(low.length, regenIdx + 48);
    const windowSlice = low.slice(regenIdx, windowEnd);
    const lifePos = windowSlice.indexOf(" life");
    if (lifePos !== -1) {
      const afterLife = regenIdx + lifePos + 5;
      const nextCh = afterLife < low.length ? low.charCodeAt(afterLife) : 0;
      const isWordEnd =
        afterLife >= low.length ||
        !((nextCh >= 97 && nextCh <= 122) || (nextCh >= 48 && nextCh <= 57) || nextCh === 95);
      if (isWordEnd) {
        return true;
      }
    }
    searchFrom = regenIdx + 11;
  }
  return false;
}

function extractPobTagList(line: string): readonly string[] {
  const lower = line.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const startIdx = lower.indexOf("{tags:", pos);
    if (startIdx === -1) {
      return [];
    }
    const bodyStart = startIdx + 6;
    const endIdx = lower.indexOf("}", bodyStart);
    if (endIdx === -1) {
      return [];
    }
    const segLen = endIdx - bodyStart;
    if (segLen > 0 && segLen <= MAX_POB_TAGS_SEGMENT_CHARS) {
      const parts = line
        .slice(bodyStart, endIdx)
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        return parts;
      }
    }
    pos = endIdx + 1;
  }
  return [];
}

function classifyLineTags(
  rawLine: string,
  patternMap: Map<string, ReadonlySet<AffinityTag>> | null,
): {
  readonly tags: readonly AffinityTag[];
  readonly source: AffinityMatchedSlot["tagSource"];
  readonly cleanLine: string;
} {
  const trimmed = stripRichLinks(rawLine).trim();
  const cleanLine = stripLeadingBraceTags(trimmed);
  if (cleanLine.length === 0 || RUNE_MARKER_RE.test(trimmed)) {
    return { tags: [], source: "item_mod_tag", cleanLine };
  }

  const rawTags = extractPobTagList(trimmed);
  if (rawTags.length > 0) {
    const mapped = mapRawTagsToAffinity(rawTags);
    if (mapped.length > 0) {
      return { tags: mapped, source: "item_mod_tag", cleanLine };
    }
  }

  if (patternMap !== null) {
    const pat = stripNumbersToPattern(cleanLine);
    const catalogTags = patternMap.get(pat);
    if (catalogTags !== undefined && catalogTags.size > 0) {
      return { tags: [...catalogTags], source: "modsview_catalog", cleanLine };
    }
  }

  const matched = new Set<AffinityTag>();
  for (const [re, tags] of PATTERN_TAG_RULES) {
    if (re.test(cleanLine)) {
      for (const t of tags) {
        matched.add(t);
      }
    }
  }
  if (matchesRegenerateLifePhrase(cleanLine)) {
    matched.add("Life");
  }
  return { tags: [...matched], source: "pattern_classifier", cleanLine };
}

function isMetadataHeaderLine(line: string): boolean {
  return (
    KEYED_HEADER_LINE_RE.test(line) ||
    STANDALONE_REQUIREMENTS_RE.test(line) ||
    FLAG_HEADER_LINE_RE.test(line)
  );
}

/** Extract non-header modifier lines from PoB2 or clipboard item text. */
export function extractItemModifierLines(rawText: string): string[] {
  const out: string[] = [];
  let passedHeader = false;
  let nonEmptyCount = 0;
  for (const raw of rawText.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) {
      continue;
    }
    if (/^-{4,}$/.test(line)) {
      passedHeader = true;
      continue;
    }
    if (isMetadataHeaderLine(line)) {
      if (/^Implicits\s*[:：]/i.test(line)) {
        passedHeader = true;
      }
      continue;
    }
    nonEmptyCount += 1;
    if (
      !passedHeader &&
      nonEmptyCount <= 2 &&
      !line.startsWith("{") &&
      !looksLikeAffinityGrantLine(line)
    ) {
      continue;
    }
    out.push(line);
  }
  return out;
}

/**
 * Select active, visible equipped items eligible for Affinity Tag counting.
 * Respects PoB2 `inactive`/`shown` flags so active WS2/WS3 swap weapons count when shown,
 * while inactive/hidden weapons, Flasks, Charms, Jewels, and Incursion limbs are excluded.
 */
export function selectActiveAffinityEquippedItems(
  equippedItems: readonly EquippedItemDetail[],
): EquippedItemDetail[] {
  const anyWeaponHasShownFlag = equippedItems.some((item) => {
    const slot = item.slotName.trim();
    return (
      (AFFINITY_PRIMARY_WEAPON_SLOTS.has(slot) || AFFINITY_SWAP_WEAPON_SLOTS.has(slot)) &&
      item.shown !== undefined
    );
  });

  const selected: EquippedItemDetail[] = [];
  for (const item of equippedItems) {
    if (item.inactive === true || item.shown === false) {
      continue;
    }
    const slot = item.slotName.trim();
    if (AFFINITY_ARMOUR_JEWELLERY_SLOTS.has(slot)) {
      selected.push(item);
      continue;
    }
    if (AFFINITY_PRIMARY_WEAPON_SLOTS.has(slot)) {
      selected.push(item);
      continue;
    }
    if (AFFINITY_SWAP_WEAPON_SLOTS.has(slot) && anyWeaponHasShownFlag && item.shown === true) {
      selected.push(item);
    }
  }
  return selected;
}

/**
 * Build a per-tag, per-equipped-slot deduplicated match table.
 * Each eligible equipped item contributes at most +1 per Affinity Tag regardless of how many
 * matching modifiers appear on that item.
 */
export function buildEquippedTagSlotIndex(
  eligibleItems: readonly EquippedItemDetail[],
  craftStore?: CraftDataStore | undefined,
): Map<AffinityTag, Map<string, AffinityMatchedSlot>> {
  const patternMap = getGlobalModsviewPatternTagMap(craftStore);
  const matchesByTag = new Map<AffinityTag, Map<string, AffinityMatchedSlot>>();
  for (const item of eligibleItems) {
    for (const line of extractItemModifierLines(item.rawText)) {
      const classified = classifyLineTags(line, patternMap);
      for (const tag of classified.tags) {
        let bySlot = matchesByTag.get(tag);
        if (bySlot === undefined) {
          bySlot = new Map<string, AffinityMatchedSlot>();
          matchesByTag.set(tag, bySlot);
        }
        if (!bySlot.has(item.slotName)) {
          bySlot.set(item.slotName, {
            slotName: item.slotName,
            itemName: item.itemName,
            matchedModLine: classified.cleanLine,
            tagSource: classified.source,
          });
        }
      }
    }
  }
  return matchesByTag;
}
