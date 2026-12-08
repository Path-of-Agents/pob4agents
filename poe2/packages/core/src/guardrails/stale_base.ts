// SPDX-License-Identifier: GPL-3.0-only

import type { StaleBasePrefix, StaleBaseWarning } from "@pob4agents/schema";
import { CrossGameError } from "../errors.js";
import { ownValue } from "../guards.js";
import { foldHan } from "../i18n/han_fold.js";
import { echoArg, escapeRegExp, isAscii } from "../text.js";
import { extractScannableItemParts } from "./matcher.js";

const LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

function splitStaleBasePrefix(trimmed: string): readonly [StaleBasePrefix, string] | null {
  let prefix: StaleBasePrefix;
  let prefixLen: number;
  if (trimmed.length > 6 && trimmed.slice(0, 6).toLowerCase() === "expert") {
    prefix = "Expert";
    prefixLen = 6;
  } else if (trimmed.length > 8 && trimmed.slice(0, 8).toLowerCase() === "advanced") {
    prefix = "Advanced";
    prefixLen = 8;
  } else {
    return null;
  }
  const afterPrefix = trimmed.slice(prefixLen);
  const rest = afterPrefix.trimStart();
  if (rest.length === afterPrefix.length || rest.length === 0 || LINE_BREAK_RE.test(rest)) {
    return null;
  }
  return [prefix, rest];
}

/**
 * `#34-B3`: Detect legacy PoE2 `0.1` `Expert` / `Advanced` item base prefixes.
 * MUST emit a structured `stale-base` warning rather than silently collapsing to `baseSlug`.
 */
export function detectStaleBase(rawBase: string | null | undefined): StaleBaseWarning | null {
  if (rawBase === undefined || rawBase === null) {
    return null;
  }
  const trimmed = rawBase.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const split = splitStaleBasePrefix(trimmed);
  if (split === null) {
    return null;
  }
  const [legacyPrefix, canonicalBase] = split;
  return {
    kind: "stale-base",
    code: "POE2-STALE-BASE",
    legacyPrefix,
    rawBase: trimmed,
    ...(canonicalBase.length > 0 ? { canonicalBase } : {}),
    patchRemoved: "0.2.0",
    message: `Legacy PoE2 0.1 '${legacyPrefix}' base prefix in '${echoArg(trimmed)}' was removed in Patch 0.2.0+; base item stats and modifier tiers may no longer match live PoE2 1.0+ items.`,
    remediation:
      canonicalBase.length > 0
        ? `Re-copy the item from a live PoE2 1.0+ client or check the updated base tier (stripped name: '${echoArg(canonicalBase)}').`
        : "Re-copy the item from a live PoE2 1.0+ client.",
  };
}

/**
 * Scan raw Ctrl+C item text for a legacy `0.1` `Expert` / `Advanced` base line (`#34-B3`).
 */
export function detectStaleBaseInItemText(
  rawItemText: string | null | undefined,
): StaleBaseWarning | null {
  const parts = extractScannableItemParts(rawItemText);
  if (parts.baseLine !== null) {
    const hit = detectStaleBase(parts.baseLine);
    if (hit !== null) {
      return hit;
    }
  }
  if (parts.uniqueTitle !== null) {
    const hit = detectStaleBase(parts.uniqueTitle);
    if (hit !== null) {
      return hit;
    }
  }
  return null;
}

/**
 * PoE1-only bases and uniques, with why each is not in PoE2. A copy of the
 * oracle's `craft/en_bases.py` table: keep the two in step.
 */
export const POE1_ONLY_BASES: Readonly<Record<string, string>> = {
  "viridian jewel":
    "PoE1 jewel base; PoE2 uses Ruby, Emerald, Sapphire, Diamond, and Time-Lost Jewels.",
  "crimson jewel":
    "PoE1 jewel base; PoE2 uses Ruby, Emerald, Sapphire, Diamond, and Time-Lost Jewels.",
  "cobalt jewel":
    "PoE1 jewel base; PoE2 uses Ruby, Emerald, Sapphire, Diamond, and Time-Lost Jewels.",
  "prismatic jewel":
    "PoE1 jewel base; PoE2 uses Ruby, Emerald, Sapphire, Diamond, and Time-Lost Jewels.",
  "murderous eye jewel": "PoE1 Abyss jewel base; Abyss jewels do not exist in PoE2.",
  "searching eye jewel": "PoE1 Abyss jewel base; Abyss jewels do not exist in PoE2.",
  "hypnotic eye jewel": "PoE1 Abyss jewel base; Abyss jewels do not exist in PoE2.",
  "ghastly eye jewel": "PoE1 Abyss jewel base; Abyss jewels do not exist in PoE2.",
  "cluster jewel": "PoE1 Cluster Jewels do not exist in PoE2.",
  "small cluster jewel": "PoE1 Cluster Jewels do not exist in PoE2.",
  "medium cluster jewel": "PoE1 Cluster Jewels do not exist in PoE2.",
  "large cluster jewel": "PoE1 Cluster Jewels do not exist in PoE2.",
  "vaal regalia":
    "PoE1 ES Body Armour base; PoE2 uses Vile Robe / Ancestral Robe / Altar Robe (`Body_Armours_int`).",
  "astral plate":
    "PoE1 Armour Body base; PoE2 uses Conquered Plate / Ornate Plate (`Body_Armours_str`).",
  "stygian vise":
    "PoE1 Abyssal Socket belt; PoE2 belts have Charm slots (`Utility Belt`, `Heavy Belt`).",
  mageblood: "PoE1 unique Utility Flask belt; PoE2 has no Utility Flasks.",
  "hubris circlet":
    "PoE1 ES Helmet base; PoE2 uses Kamasan Tiara / Ancestral Tiara (`Helmets_int`).",
  "sorcerer boots":
    "PoE1 ES Boots base; PoE2 uses Sekhema Sandals / Silken Slippers (`Boots_int`).",
  "sorcerer gloves":
    "PoE1 ES Gloves base; PoE2 uses Sirenscale Gloves / Sombre Gloves (`Gloves_int`).",
  "spiked gloves": "PoE1 Atlas gloves base; not in PoE2.",
  "fingerless silk gloves": "PoE1 Atlas gloves base; not in PoE2.",
  "gripped gloves": "PoE1 Atlas gloves base; not in PoE2.",
  "two-toned boots": "PoE1 Atlas boots base; not in PoE2.",
  "opal ring": "PoE1 Atlas ring base; PoE2 uses Breach Ring / Amethyst Ring / Prismatic Ring.",
  "steel ring": "PoE1 Atlas ring base; not in PoE2.",
  "vermillion ring": "PoE1 Atlas ring base; not in PoE2.",
  "crystal belt": "PoE1 Atlas belt base; not in PoE2.",
  "marble amulet": "PoE1 Atlas amulet base; PoE2 uses Solar Amulet / Stellar Amulet.",
  "blue pearl amulet": "PoE1 Atlas amulet base; not in PoE2.",
  "bone helmet": "PoE1 Atlas helmet base; not in PoE2.",
  "titanium spirit shield":
    "PoE1 Spirit Shield base; PoE2 uses Foci (`Foci`) instead of Spirit Shields.",
  "archon kite shield": "PoE1 Kite Shield base; PoE2 uses Crest Shields (`Shields_str_int`).",
  "imbued wand": "PoE1 wand base; PoE2 uses Attuned Wand / Siphoning Wand / Volatile Wand.",
  "profane wand": "PoE1 wand base; PoE2 uses Attuned Wand / Withered Wand.",
  "opal wand": "PoE1 wand base; PoE2 uses Attuned Wand / Galvanic Wand.",
  "thicket bow": "PoE1 bow base; PoE2 uses Dualstring Bow / Gemini Bow / Obliterator Bow.",
  "imperial bow": "PoE1 bow base; PoE2 uses Dualstring Bow / Gemini Bow.",
  "spine bow": "PoE1 bow base; PoE2 uses Dualstring Bow / Gemini Bow.",
  "jeweled foil":
    "PoE1 thrusting sword base; not verified in PoE2 (if a same-named 1.0 sword base ships, recalibrate after 1.0 client unpack).",
  "jewelled foil":
    "PoE1 thrusting sword base; not verified in PoE2 (if a same-named 1.0 sword base ships, recalibrate after 1.0 client unpack).",
  "quicksilver flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "granite flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "jade flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "quartz flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "diamond flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "silver flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "amethyst flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "bismuth flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "basalt flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "sulphur flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  "stibnite flask": "PoE1 Utility Flask; PoE2 only has Life/Mana Flasks and Belt Charms.",
  progenesis: "PoE1 unique Amethyst Flask; not in PoE2.",
  瓦尔法衣: "PoE1 ES 胸甲底材（Vaal Regalia），PoE2 对应先祖长袍 / 邪恶长袍（Vile Robe）。",
  星芒战铠: "PoE1 护甲胸甲底材（Astral Plate），PoE2 不存在。",
  冥河腰带: "PoE1 深渊插槽腰带（Stygian Vise），PoE2 不存在。",
  魔血: "PoE1 传奇功能药剂腰带（Mageblood），PoE2 无功能药剂。",
  星团珠宝: "PoE1 星团珠宝（Cluster Jewel），PoE2 不存在。",
  水银药剂: "PoE1 功能药剂（Quicksilver Flask），PoE2 仅保留血/蓝药与腰带咒符。",
  坚岩药剂: "PoE1 功能药剂（Granite Flask），PoE2 仅保留血/蓝药与腰带咒符。",
};

const POE1_CJK_KEYS: readonly string[] = Object.keys(POE1_ONLY_BASES).filter((k) => !isAscii(k));
const POE1_ASCII_RE = new RegExp(
  `(?<![a-z0-9])(?:${Object.keys(POE1_ONLY_BASES)
    .filter((k) => isAscii(k))
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|")})(?![a-z0-9])`,
);

/** The PoE1-only base or unique `rawBase` names, matched as the oracle does, or null. */
export function findPoe1OnlyBase(
  rawBase: string,
): { readonly trigger: string; readonly detail: string } | null {
  const s = rawBase.trim();
  if (s.length === 0) {
    return null;
  }
  const low = s.toLowerCase();
  let hitKey: string | null;
  if (Object.hasOwn(POE1_ONLY_BASES, low)) {
    hitKey = low;
  } else if (isAscii(s)) {
    hitKey = POE1_ASCII_RE.exec(low)?.[0] ?? null;
  } else {
    const folded = foldHan(s);
    hitKey = Object.hasOwn(POE1_ONLY_BASES, folded)
      ? folded
      : (POE1_CJK_KEYS.find((k) => folded.includes(k)) ?? POE1_ASCII_RE.exec(low)?.[0] ?? null);
  }
  const detail = hitKey !== null ? ownValue(POE1_ONLY_BASES, hitKey) : undefined;
  return detail === undefined ? null : { trigger: s, detail };
}

export function checkPoe1BaseHallucination(rawBase: string): void {
  const hit = findPoe1OnlyBase(rawBase);
  if (hit !== null) {
    const { trigger: s, detail } = hit;
    throw new CrossGameError({
      game: "poe2",
      detectedGame: "poe1",
      trigger: echoArg(s),
      error: `'${echoArg(s)}' is a PoE1-only base/item and does not exist in PoE2 1.0+. ${detail}`,
      remediation:
        "Use a valid PoE2 1.0+ base item (e.g. Vile Robe, Attuned Wand, Emerald, Breach Ring, Solar Amulet).",
      equivalentCommand: 'pob2 craft odds --base "Vile Robe" --want "T1 Energy Shield"',
      ruleId: "CRAFT_POE1_BASE",
    });
  }
}
