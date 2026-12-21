// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import type { ExtremeInjectAllocateSpec } from "@pob4agents/schema";

export interface AscendancyLockRule {
  readonly id: string;
  readonly itemOrModPattern: RegExp;
  readonly requiredAscendancy: string;
  readonly requiredAscendancyAliases: readonly string[];
  readonly label: string;
  readonly reason: string;
}

export const POE2_ASCENDANCY_LOCK_RULES: readonly AscendancyLockRule[] = [
  {
    id: "prosperos_coin_assassin_only",
    itemOrModPattern: /prospero'?s\s+coin|普罗斯佩罗|普羅佩羅/i,
    requiredAscendancy: "Assassin",
    requiredAscendancyAliases: ["assassin", "刺客"],
    label: "Prospero's Coin (Assassin exclusive)",
    reason: "Prospero's Coin requires the Assassin ascendancy (Shadow).",
  },
  {
    id: "druid1_oracle_only",
    itemOrModPattern: /\bdruid1\b|oracle\s+exclusive|神谕专属/i,
    requiredAscendancy: "Oracle",
    requiredAscendancyAliases: ["oracle", "druid1", "神谕", "神諭"],
    label: "Druid1 / Oracle exclusive",
    reason: "Druid1 passive/mod pool is restricted to the Oracle ascendancy.",
  },
  {
    id: "shaman_bonded_only",
    itemOrModPattern: /\bbonded:/i,
    requiredAscendancy: "Shaman",
    requiredAscendancyAliases: ["shaman", "萨满", "薩滿"],
    label: "Shaman Bonded: rune lines",
    reason: "Bonded: socketed augment modifiers only activate for the Shaman ascendancy.",
  },
] as const;

export interface ModPoolExclusionRule {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
}

export const POE2_POOL_EXCLUSION_RULES: readonly ModPoolExclusionRule[] = [
  {
    id: "ingenious_belt_only",
    label: "Ingenious (Belt only)",
    reason: "Ingenious modifier only rolls on Belt slots; non-belt placements are illegal.",
  },
  {
    id: "emerald_no_duration",
    label: "Emerald jewel has no Skill Effect Duration mod",
    reason: "Emerald rare jewel pool cannot roll generic Skill Effect Duration.",
  },
  {
    id: "sapphire_no_generic_cdr",
    label: "Sapphire jewel has no generic Cooldown Recovery Rate mod",
    reason: "Sapphire rare jewel pool cannot roll generic Cooldown Recovery Rate.",
  },
  {
    id: "body_armour_three_prefix_cap",
    label: "Rare Body Armour / Vile Robe max 3 prefixes",
    reason:
      "Rare body armours (including Vile Robe) cannot exceed 3 prefixes (no 4-prefix chest or illegal 4th flat Mana prefix).",
  },
] as const;

export const PRESERVED_RAW_TAG_CHECKS: ReadonlyArray<{
  readonly tag: string;
  readonly pattern: RegExp;
}> = [
  { tag: "{enchant}", pattern: /\{enchant\}/i },
  { tag: "{rune}", pattern: /\{rune\}/i },
  { tag: "Catalyst", pattern: /\b(?:Catalyst|Quality\s*\([^)]+\))/i },
  { tag: "Runic Ward", pattern: /\bRunic\s+Ward\b/i },
  { tag: "Twice Corrupted", pattern: /\bTwice\s+Corrupted\b/i },
  { tag: "isSocketBound", pattern: /\bisSocketBound\b|Socket\s+Bound|Cannot\s+be\s+removed/i },
];

export function checkAscendancyLockViolation(
  text: string,
  ascendancyName: string | undefined,
): AscendancyLockRule | null {
  const ascLow = (ascendancyName ?? "").trim().toLowerCase();
  for (const rule of POE2_ASCENDANCY_LOCK_RULES) {
    if (!rule.itemOrModPattern.test(text)) {
      continue;
    }
    const matchesAsc = rule.requiredAscendancyAliases.some((alias) => ascLow.includes(alias));
    if (!matchesAsc) {
      return rule;
    }
  }
  return null;
}

export function checkPoolExclusionViolation(input: {
  readonly slot?: string | undefined;
  readonly baseName?: string | undefined;
  readonly label: string;
  readonly modLines?: readonly string[] | undefined;
  readonly prefixCount?: number | undefined;
}): ModPoolExclusionRule | null {
  const combined = `${input.label} ${(input.modLines ?? []).join(" ")}`;
  const slotLow = (input.slot ?? "").trim().toLowerCase();
  const baseLow = (input.baseName ?? "").trim().toLowerCase();

  if (/\bingenious\b/i.test(combined) && slotLow.length > 0 && !slotLow.includes("belt")) {
    return POE2_POOL_EXCLUSION_RULES[0] ?? null;
  }
  const isEmerald = baseLow.includes("emerald") || /\bemerald\b/i.test(input.label);
  if (isEmerald && /\bskill\s+effect\s+duration\b/i.test(combined)) {
    return POE2_POOL_EXCLUSION_RULES[1] ?? null;
  }
  const isSapphire = baseLow.includes("sapphire") || /\bsapphire\b/i.test(input.label);
  if (
    isSapphire &&
    /\bcooldown\s+recovery\s+rate\b/i.test(combined) &&
    !/\b(?:travel|warcry|guard|blink)\s+cooldown\b/i.test(combined)
  ) {
    return POE2_POOL_EXCLUSION_RULES[2] ?? null;
  }
  const isChest =
    slotLow.includes("body") ||
    slotLow.includes("chest") ||
    baseLow.includes("vile robe") ||
    /\bvile\s+robe\b/i.test(input.label);
  if (isChest && input.prefixCount !== undefined && input.prefixCount > 3) {
    return POE2_POOL_EXCLUSION_RULES[3] ?? null;
  }
  return null;
}

export function parseInjectAllocatesSpecs(
  rawSpecs: readonly string[],
): readonly ExtremeInjectAllocateSpec[] {
  const out: ExtremeInjectAllocateSpec[] = [];
  for (const raw of rawSpecs) {
    const trimmed = raw.trim();
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid --inject-allocates value '${echoArg(raw)}'; expected '<slot>:<node1>,<node2>'.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Example: --inject-allocates 'Jewel 1:Heavy Buffer,Lightning Rod'",
        },
      );
    }
    const slot = trimmed.slice(0, colonIdx).trim();
    const allocates = trimmed
      .slice(colonIdx + 1)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (slot.length === 0 || allocates.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid --inject-allocates value '${echoArg(raw)}'; slot and at least one notable are required.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    out.push({ slot, allocates });
  }
  return out;
}

/**
 * Linear O(n) parser for `N% of Cold/Lightning/Elemental Damage Converted to Fire Damage`
 * (zero regex backtracking / ReDoS-proof).
 */
export function extractBlueflameConversionPctLinear(text: string): number | null {
  const suffixes = [
    "% of cold damage converted to fire",
    "% of lightning damage converted to fire",
    "% of elemental damage converted to fire",
  ] as const;
  for (const rawLine of text.split(/\r?\n/)) {
    const low = rawLine.trim().toLowerCase().replace(/\s+/g, " ");
    for (const suffix of suffixes) {
      const idx = low.indexOf(suffix);
      if (idx <= 0) {
        continue;
      }
      let start = idx;
      while (start > 0) {
        const code = low.charCodeAt(start - 1);
        if (code >= 48 && code <= 57) {
          start -= 1;
        } else {
          break;
        }
      }
      if (start < idx) {
        const parsed = Number.parseInt(low.slice(start, idx), 10);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
  }
  return null;
}

export {
  applyInjectAllocatesToXml,
  decodeXmlEntitiesLinear,
  detectAndStripCloneSkillGroups,
  insertSupportGemIntoSkillGroupXml,
  inspectXmlHygiene,
  MAX_SUPPORTS_PER_ACTIVE_GROUP,
  type ParsedXmlHygieneSummary,
  replaceSupportGemInSkillGroupXml,
  updateBuildMainSocketGroupXml,
} from "./xml_hygiene.js";
