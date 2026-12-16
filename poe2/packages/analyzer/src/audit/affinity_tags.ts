// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 Equipped-item Affinity Tag classifier (3-tier: PoB2 `{tags:...}` -> ModsView -> pattern fallback).
 */

import { looksLikeAffinityGrantLine, stripRichLinks } from "@pob4agents/core";
import { type CraftDataStore, stripNumbersToPattern } from "@pob4agents/craft";
import type { AffinityMatchedSlot, AffinityTag } from "@pob4agents/schema";
import type { EquippedItemDetail } from "./flask_synergy.js";

/** Official PoE2 Equipped Inventory slots eligible for Affinity counting (excludes Flasks/Charms/Jewels/Swap). */
export const AFFINITY_ELIGIBLE_SLOTS: ReadonlySet<string> = new Set([
  "Weapon 1",
  "Weapon 2",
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

const POB_TAGS_BRACE_RE = /\{tags:([^}]+)\}/i;
const POB_LEADING_BRACES_RE = /^(?:\{[^}]*\}\s*)+/;
const RUNE_MARKER_RE = /\{rune\}|\(rune\)|\(符文\)/i;
const HEADER_LINE_RE =
  /^(?:Rarity|Item Class|Item Level|Quality|Sockets|Armour|Evasion|Energy Shield|Ward|Block|Physical Damage|Elemental Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Weapon Range|Reload Time|Spirit|Requirements|LevelReq|Level|Str|Dex|Int|Implicits|Unique ID|Variant|Selected Variant|Radius|Limited to|Catalyst|Corrupted|Sanctified|Mirrored|Unidentified|Requires|Note|--------)/i;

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
    /\b(?:maximum life|life regeneration|regenerate .* life|life leech|recouped as life|life on kill|life on hit)\b/i,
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

function classifyLineTags(
  rawLine: string,
  patternMap: Map<string, ReadonlySet<AffinityTag>> | null,
): {
  readonly tags: readonly AffinityTag[];
  readonly source: AffinityMatchedSlot["tagSource"];
  readonly cleanLine: string;
} {
  const trimmed = stripRichLinks(rawLine).trim();
  const cleanLine = trimmed.replace(POB_LEADING_BRACES_RE, "").trim();
  if (cleanLine.length === 0 || RUNE_MARKER_RE.test(trimmed)) {
    return { tags: [], source: "item_mod_tag", cleanLine };
  }

  const tagMatch = POB_TAGS_BRACE_RE.exec(trimmed);
  if (tagMatch?.[1] !== undefined) {
    const rawTags = tagMatch[1].split(",").map((s) => s.trim());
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
  return { tags: [...matched], source: "pattern_classifier", cleanLine };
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
    if (HEADER_LINE_RE.test(line)) {
      if (/^Implicits\s*:/i.test(line)) {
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
