// SPDX-License-Identifier: GPL-3.0-only
import { parseColonHeaderValue } from "@pob4agents/core";

export const CASTER_TYPES: ReadonlySet<string> = new Set(["wand", "staff", "sceptre"]);

export const MARTIAL_WEAPON_TYPES: ReadonlySet<string> = new Set([
  "bow",
  "crossbow",
  "quarterstaff",
  "warstaff",
  "one hand mace",
  "two hand mace",
  "spear",
  "talisman",
  "one hand sword",
  "two hand sword",
  "one hand axe",
  "two hand axe",
  "claw",
  "dagger",
  "flail",
  "trap",
  "weapon",
]);

export const ARMOUR_TYPES: ReadonlySet<string> = new Set([
  "helmet",
  "body armour",
  "gloves",
  "boots",
  "shield",
  "tower shield",
  "crest shield",
  "targe",
  "buckler",
  "focus",
  "armour",
]);

const ITEM_TYPE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bquartersta(?:ff|ves)\b/, "quarterstaff"],
  [/\bsceptres?\b/, "sceptre"],
  [/\bwands?\b/, "wand"],
  [/\b(?:staff|staves)\b/, "staff"],
  [/\bcrossbows?\b/, "crossbow"],
  [/\b(?:long|short|recurve|composite|compound)?bows?\b/, "bow"],
  [/\bbucklers?\b/, "buckler"],
  [/\btarges?\b/, "targe"],
  [/\btower\s+shields?\b/, "tower shield"],
  [/\bcrest\s+shields?\b/, "crest shield"],
  [/\bshields?\b/, "shield"],
  [/\bfocus(?:es)?\b/, "focus"],
  [/\bspears?\b/, "spear"],
  [/\btalismans?\b/, "talisman"],
  [/\b(?:two[- ]hand(?:ed)?\s+maces?|2h\s+maces?)\b/, "two hand mace"],
  [/\b(?:war)?maces?\b/, "one hand mace"],
  [
    /\b(?:two[- ]hand(?:ed)?\s+swords?|2h\s+swords?|greatswords?|longswords?|claymores?|greatblades?)\b/,
    "two hand sword",
  ],
  [
    /\b(?:one[- ]hand(?:ed)?\s+swords?|1h\s+swords?|broadswords?|shortswords?|swords?|cutlass(?:es)?|falchions?|messers?|scimitars?)\b/,
    "one hand sword",
  ],
  [
    /\b(?:two[- ]hand(?:ed)?\s+axes?|2h\s+axes?|greataxes?|battleaxes?|poleaxes?|halberds?|glaives?)\b/,
    "two hand axe",
  ],
  [
    /\b(?:one[- ]hand(?:ed)?\s+axes?|1h\s+axes?|handaxes?|broadaxes?|waraxes?|axes?|hatchets?|cleavers?)\b/,
    "one hand axe",
  ],
  [/\b(?:daggers?|dirks?|knives?|knife|cinquedeas?|shanks?|mail breakers?)\b/, "dagger"],
  [/\bclaws?\b/, "claw"],
  [/\bflails?\b/, "flail"],
  [/\btraps?\b/, "trap"],
  [/\b(?:helmets?|helms?|greathelms?)\b/, "helmet"],
  [/\bboots?\b/, "boots"],
  [/\bgloves?\b/, "gloves"],
  [/\b(?:body\s+armours?|coats?|robes?|jackets?|armours?)\b/, "body armour"],
];

const MOD_OR_FLAG_LINE_RE =
  /^(?:[+\-\d{]|allocates\b|grants\b|breaks\b|adds\b|requires\b|corrupted$|mirrored$|sanctified$|unidentified$)/i;

export function matchItemTypeInText(textLow: string): string {
  if (textLow.length === 0) {
    return "";
  }
  for (const [pattern, mapped] of ITEM_TYPE_RULES) {
    if (pattern.test(textLow)) {
      return mapped;
    }
  }
  return "";
}

function extractHeaderBaseLine(rawText: string): string {
  const plainHeaderLines: string[] = [];
  let maxHeaderLines = 2;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const st = rawLine.trim();
    if (st.length === 0) {
      continue;
    }
    if (st.startsWith("--------")) {
      break;
    }
    if (parseColonHeaderValue(st, "Item Class") !== null) {
      continue;
    }
    const rarity = parseColonHeaderValue(st, "Rarity");
    if (rarity !== null) {
      const rarLow = rarity.toLowerCase();
      if (rarLow === "normal" || rarLow === "magic") {
        maxHeaderLines = 1;
      }
      continue;
    }
    if (st.includes(":") || MOD_OR_FLAG_LINE_RE.test(st)) {
      break;
    }
    plainHeaderLines.push(st);
    if (plainHeaderLines.length >= maxHeaderLines) {
      break;
    }
  }

  return (plainHeaderLines[plainHeaderLines.length - 1] ?? "").toLowerCase();
}

export function inferItemTypeFromText(rawText: string, baseLow: string): string {
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("--------") || parseColonHeaderValue(trimmed, "Implicits") !== null) {
      break;
    }
    const itemClass = parseColonHeaderValue(trimmed, "Item Class");
    if (itemClass !== null) {
      const fromClass = matchItemTypeInText(itemClass.toLowerCase());
      if (fromClass.length > 0) {
        return fromClass;
      }
      break;
    }
  }
  if (baseLow.length > 0) {
    return matchItemTypeInText(baseLow);
  }
  const headerBaseLow = extractHeaderBaseLine(rawText);
  return matchItemTypeInText(headerBaseLow);
}
