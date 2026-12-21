// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import type { ExtremeCloneRemovalDelta, ExtremeInjectAllocateSpec } from "@pob4agents/schema";
import { MANIFOLD_MASTER_NODE_ID } from "../tree/weapon_set.js";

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

export function classMaxWeaponSets(
  ascendancyName: string | undefined,
  allocatedNodeIds?: ReadonlySet<number>,
): 2 | 3 {
  const ascLow = (ascendancyName ?? "").trim().toLowerCase();
  const isMasterAtArms =
    ascLow === "master at arms" || ascLow === "万兵之主" || ascLow === "萬兵之主";
  if (!isMasterAtArms) {
    return 2;
  }
  if (allocatedNodeIds !== undefined && !allocatedNodeIds.has(MANIFOLD_MASTER_NODE_ID)) {
    return 2;
  }
  return 3;
}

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

export interface ParsedXmlHygieneSummary {
  readonly cloneGroupsDetected: readonly ExtremeCloneRemovalDelta[];
  readonly cleanedXml: string;
  readonly customModifierBlocks: readonly string[];
  readonly missingUniqueMetadata: ReadonlyArray<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }>;
  readonly preservedRawTags: readonly string[];
  readonly verisiumAnvilAlerts: readonly string[];
  readonly hasRunicWard: boolean;
  readonly hasUhtredsChalice: boolean;
  readonly hasKalandrasTouch: boolean;
  readonly blueflameConversionPct: number | null;
}

function escapeXmlRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip synthetic `*(Supports)` clone skill groups and `removed="true"` groups from XML,
 * returning cleaned XML plus structured removal records.
 */
export function detectAndStripCloneSkillGroups(xml: string): {
  readonly cleanedXml: string;
  readonly detected: readonly ExtremeCloneRemovalDelta[];
} {
  const detected: ExtremeCloneRemovalDelta[] = [];
  let groupIndex = 0;
  const skillTagRe = /<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/gi;

  const cleanedXml = xml.replace(skillTagRe, (fullMatch, attrs: string, body: string) => {
    groupIndex += 1;
    const labelMatch = /\blabel="([^"]*)"/i.exec(attrs);
    const label = labelMatch?.[1] ?? `Group #${groupIndex}`;
    const isSyntheticClone = /\(Supports\)\s*$/i.test(label.trim());
    const isRemovedFlag = /\bremoved="true"/i.test(attrs);
    if (!isSyntheticClone && !isRemovedFlag) {
      return fullMatch;
    }
    const hasGemEnthusiastHint = /gem\s+enthusiast|support/i.test(`${label} ${body}`);
    detected.push({
      groupIndex,
      label,
      reason: isSyntheticClone ? "synthetic_supports_clone" : "removed_flag",
      ...(hasGemEnthusiastHint
        ? {
            suspectedFalseActivation: "Gem Enthusiast (inflated support gem count via clone group)",
          }
        : {}),
    });
    return "";
  });

  return { cleanedXml, detected };
}

/**
 * Inject `Allocates <Notable>` lines into matching jewel item blocks in XML (used only on
 * isolated `__shadow` XML, never mutating `--target`).
 */
export function applyInjectAllocatesToXml(
  xml: string,
  specs: readonly ExtremeInjectAllocateSpec[],
): { readonly xml: string; readonly appliedCount: number } {
  if (specs.length === 0) {
    return { xml, appliedCount: 0 };
  }
  let outXml = xml;
  let appliedCount = 0;

  for (const spec of specs) {
    const slotPattern = new RegExp(
      `<Slot\\b[^>]*\\bname="${escapeXmlRegex(spec.slot)}"[^>]*\\bitemId="(\\d+)"[^>]*/?>`,
      "i",
    );
    const slotMatch = slotPattern.exec(outXml);
    const itemId = slotMatch?.[1];
    if (itemId === undefined) {
      continue;
    }
    const itemPattern = new RegExp(
      `(<Item\\b[^>]*\\bid="${itemId}"[^>]*>)([\\s\\S]*?)(</Item>)`,
      "i",
    );
    outXml = outXml.replace(itemPattern, (_m, open: string, body: string, close: string) => {
      const existingLow = body.toLowerCase();
      const linesToAdd = spec.allocates
        .filter((name) => !existingLow.includes(`allocates ${name.toLowerCase()}`))
        .map((name) => `Allocates ${name}`);
      if (linesToAdd.length === 0) {
        return `${open}${body}${close}`;
      }
      appliedCount += linesToAdd.length;
      const trimmedEnd = body.endsWith("\n") ? body : `${body}\n`;
      return `${open}${trimmedEnd}${linesToAdd.join("\n")}\n${close}`;
    });
  }

  return { xml: outXml, appliedCount };
}

function collectSlotItemIdMap(xml: string): ReadonlyMap<string, string> {
  const itemIdToSlot = new Map<string, string>();
  const slotRe = /<Slot\b([^>]*?)\/?>/gi;
  let m = slotRe.exec(xml);
  while (m !== null) {
    const attrs = m[1] ?? "";
    const nameMatch = /\bname="([^"]+)"/i.exec(attrs);
    const idMatch = /\bitemId="(\d+)"/i.exec(attrs);
    if (nameMatch?.[1] !== undefined && idMatch?.[1] !== undefined && idMatch[1] !== "0") {
      if (!itemIdToSlot.has(idMatch[1])) {
        itemIdToSlot.set(idMatch[1], nameMatch[1]);
      }
    }
    m = slotRe.exec(xml);
  }
  return itemIdToSlot;
}

/**
 * Pure XML hygiene & metadata audit for Phase P0.
 */
export function inspectXmlHygiene(xml: string): ParsedXmlHygieneSummary {
  const cloneRes = detectAndStripCloneSkillGroups(xml);
  const customModifierBlocks: string[] = [];
  const customRe = /<Input\b[^>]*\bname="customMods"[^>]*\bstring="([^"]*)"[^>]*/gi;
  let cm = customRe.exec(xml);
  while (cm !== null) {
    const val = (cm[1] ?? "").trim();
    if (val.length > 0) {
      customModifierBlocks.push(val.slice(0, 200));
    }
    cm = customRe.exec(xml);
  }

  const preservedRawTags: string[] = [];
  for (const check of PRESERVED_RAW_TAG_CHECKS) {
    if (check.pattern.test(xml)) {
      preservedRawTags.push(check.tag);
    }
  }

  const itemIdToSlot = collectSlotItemIdMap(xml);
  const missingUniqueMetadata: Array<{
    readonly slot: string;
    readonly itemName: string;
    readonly missingField: string;
  }> = [];
  const verisiumAnvilAlerts: string[] = [];
  let hasRunicWard = /\bRunic\s+Ward\b/i.test(xml);
  let hasUhtredsChalice = false;
  let hasKalandrasTouch = false;
  let blueflameConversionPct: number | null = null;

  const itemRe = /<Item\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/Item>/gi;
  let im = itemRe.exec(xml);
  while (im !== null) {
    const itemId = im[1] ?? "";
    const body = im[2] ?? "";
    const slot = itemIdToSlot.get(itemId) ?? `Item#${itemId}`;
    const bodyLow = body.toLowerCase();

    if (bodyLow.includes("megalomaniac") && !/\ballocates\s+\S+/i.test(body)) {
      missingUniqueMetadata.push({
        slot,
        itemName: "Megalomaniac",
        missingField: "Allocates (missing notables; pass --inject-allocates)",
      });
    }
    if (bodyLow.includes("uhtred's chalice") || bodyLow.includes("uhtreds chalice")) {
      hasUhtredsChalice = true;
    }
    if (bodyLow.includes("kalandra's touch") || bodyLow.includes("kalandras touch")) {
      hasKalandrasTouch = true;
    }
    if (bodyLow.includes("runic ward")) {
      hasRunicWard = true;
    }
    if (bodyLow.includes("blueflame")) {
      const convMatch =
        /(\d+)%\s+of\s+(?:cold|lightning|elemental)\s+damage\s+converted\s+to\s+fire/i.exec(body);
      if (convMatch?.[1] !== undefined) {
        blueflameConversionPct = Number.parseInt(convMatch[1], 10);
      }
    }

    const reqLvlMatch = /LevelReq:\s*(\d+)/i.exec(body);
    const reqLvl = reqLvlMatch?.[1] !== undefined ? Number.parseInt(reqLvlMatch[1], 10) : null;
    const isUnique = /Rarity:\s*UNIQUE/i.test(body);
    if (isUnique && reqLvl !== null && reqLvl <= 55 && !bodyLow.includes("runic ward")) {
      const lines = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("Rarity:"));
      const itemTitle = lines[0] ?? slot;
      if (
        !slot.toLowerCase().includes("jewel") &&
        !slot.toLowerCase().includes("flask") &&
        !slot.toLowerCase().includes("charm")
      ) {
        verisiumAnvilAlerts.push(
          `${slot} (${itemTitle}, LevelReq ${reqLvl} <= 55): eligible for Verisium Anvil free Runic Ward upgrade; verify 1.0 Anvil base does not downgrade item mods.`,
        );
      }
    }

    im = itemRe.exec(xml);
  }

  return {
    cloneGroupsDetected: cloneRes.detected,
    cleanedXml: cloneRes.cleanedXml,
    customModifierBlocks,
    missingUniqueMetadata,
    preservedRawTags,
    verisiumAnvilAlerts,
    hasRunicWard,
    hasUhtredsChalice,
    hasKalandrasTouch,
    blueflameConversionPct,
  };
}
