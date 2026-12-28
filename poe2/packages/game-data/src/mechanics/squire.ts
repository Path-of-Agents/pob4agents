// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  readOptionalString,
  readStringOr,
} from "@pob4agents/core";
import {
  SQUIRE_EQUIPMENT_SLOT_NAMES,
  type SquireDefensiveOffhandKind,
  type SquireDefensiveOffhandRisk,
  type SquireEquipmentSlotName,
} from "@pob4agents/schema";
import { normalizePoe2EquipmentSlot } from "../guardrails/gates.js";

export const SQUIRE_EQUIPMENT_SLOTS: readonly SquireEquipmentSlotName[] =
  SQUIRE_EQUIPMENT_SLOT_NAMES;

export const SQUIRE_EQUIPMENT_SLOT_SET: ReadonlySet<string> = new Set(SQUIRE_EQUIPMENT_SLOT_NAMES);

export const SQUIRE_ASCENDANCY_NODE_ID = 52006 as const;
export const SQUIRE_SKILL_ID = "SquireCompanionPlayer" as const;
export const SQUIRE_GEM_ID = "Metadata/Items/Gems/SkillGemSquireCompanion" as const;
export const SQUIRE_GEM_GAME_ID = "Metadata/Items/Gems/SkillGemAscendancySquireCompanion" as const;
export const SQUIRE_SKILL_NAME = "Summon Squire" as const;
export const SQUIRE_SKILL_NAME_ZH_CN = "召唤侍从" as const;
export const SQUIRE_SKILL_NAME_ZH_TW = "召喚侍從" as const;
export const SQUIRE_HIDDEN_OFFHAND_STAT =
  "does_not_use_item_granted_skills_except_block_parry" as const;
export const SQUIRE_ITEM_SET_TITLE_PREFIX = "[Squire]" as const;
export const SQUIRE_DEFAULT_ITEM_SET_TITLE = "[Squire] Equipment" as const;
export const SQUIRE_ANTI_PRUNING_ADVISORY =
  "Summon Squire (Esteemed Mentor): DPS is player-only (Squire DPS unsimulated); keep Strength (Sturdy Ally), Life, Presence AoE & main-hand Rally %." as const;

const SQUIRE_PREFIX_LOWER = SQUIRE_ITEM_SET_TITLE_PREFIX.toLowerCase();
const SQUIRE_NAME_ALIASES: ReadonlySet<string> = new Set([
  "summon squire",
  "squirecompanion",
  "squirecompanionplayer",
  SQUIRE_SKILL_NAME_ZH_CN,
  SQUIRE_SKILL_NAME_ZH_TW,
]);
const SQUIRE_GEM_IDS_LOWER: ReadonlySet<string> = new Set([
  SQUIRE_GEM_ID.toLowerCase(),
  SQUIRE_GEM_GAME_ID.toLowerCase(),
  "metadata/items/gem/skillgemascendancysquirecompanion",
  "metadata/items/gem/skillgemsquirecompanion",
]);

const SHIELD_ITEM_TYPES: ReadonlySet<string> = new Set(["shield", "tower shield", "crest shield"]);
const PARRY_ITEM_TYPES: ReadonlySet<string> = new Set(["buckler", "targe"]);
const GRANTS_SKILL_PREFIX = "grants skill:";
const GRANTS_RAISE_SHIELD_SUFFIX = "raise shield";
const GRANTS_PARRY_SUFFIXES: readonly string[] = ["parry", "off-hand parry", "offhand parry"];

export function isSquireEquipmentSlotName(slot: string): slot is SquireEquipmentSlotName {
  return SQUIRE_EQUIPMENT_SLOT_SET.has(slot);
}

/**
 * Normalize and validate a CLI slot argument for `pob2 items --squire --slot <slot>`.
 * Rejects player-only slots (e.g. `Ring 1`, `Amulet`, `Belt`, `Flask 1`) with `POE2-INVALID-SLOT`.
 */
export function normalizeSquireEquipmentSlot(raw: string): SquireEquipmentSlotName {
  const canon = normalizePoe2EquipmentSlot(raw, { command: "items --squire" });
  if (isSquireEquipmentSlotName(canon)) {
    return canon;
  }
  throw new AppError(
    "POE2-INVALID-SLOT",
    "InvalidArgs",
    `[POE2-INVALID-SLOT] Slot '${echoArg(canon)}' is not a Knight Squire equipment slot. Valid Squire slots (6): ${SQUIRE_EQUIPMENT_SLOT_NAMES.join(", ")}.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      details: { slot: canon, validSquireSlots: SQUIRE_EQUIPMENT_SLOT_NAMES },
    },
  );
}

export function formatSquireItemSetTitle(variantName?: string): string {
  const trimmed = variantName?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.toLowerCase() === "default") {
    return SQUIRE_DEFAULT_ITEM_SET_TITLE;
  }
  return `${SQUIRE_ITEM_SET_TITLE_PREFIX} ${trimmed}`;
}

/**
 * Linear-time, case-insensitive parser for `[Squire]` ItemSet titles matching
 * `assets/lua/agent_probes.lua` prefix detection with zero regex backtracking.
 */
export function parseSquireItemSetTitle(title: string): {
  readonly isSquire: boolean;
  readonly variantName?: string;
} {
  const trimmed = title.trim();
  if (trimmed.length < SQUIRE_PREFIX_LOWER.length) {
    return { isSquire: false };
  }
  const head = trimmed.slice(0, SQUIRE_PREFIX_LOWER.length).toLowerCase();
  if (head !== SQUIRE_PREFIX_LOWER) {
    return { isSquire: false };
  }
  const rest = trimmed.slice(SQUIRE_PREFIX_LOWER.length);
  if (rest.length === 0) {
    return { isSquire: true };
  }
  const firstCh = rest.charCodeAt(0);
  if (firstCh !== 32 && firstCh !== 9 && firstCh !== 58 && firstCh !== 45) {
    return { isSquire: false };
  }
  const label = rest.replace(/^[\s:-]+/, "").trim();
  if (label.length === 0 || label.toLowerCase() === "equipment") {
    return { isSquire: true };
  }
  return { isSquire: true, variantName: label };
}

export function isSquireItemSetTitle(title: string): boolean {
  return parseSquireItemSetTitle(title).isSquire;
}

export function selectSquireItemSetForActiveSet<
  T extends { readonly id: number | string; readonly title: string },
>(itemSets: readonly T[], activeItemSetId: number | string | null): T | null {
  const squireSets = itemSets.filter((s) => isSquireItemSetTitle(s.title));
  if (squireSets.length === 0) {
    return null;
  }
  const activeKey = activeItemSetId !== null ? String(activeItemSetId) : "";
  const activeSet =
    activeKey.length > 0 ? itemSets.find((s) => String(s.id) === activeKey) : undefined;
  const activeTitle = activeSet?.title.trim() ?? "";
  const genericSet = squireSets.find(
    (s) => parseSquireItemSetTitle(s.title).variantName === undefined,
  );
  if (activeTitle.length > 0 && !isSquireItemSetTitle(activeTitle)) {
    const activeLow = activeTitle.toLowerCase();
    if (activeLow === "default") {
      return genericSet ?? squireSets[0] ?? null;
    }
    const byVariant = squireSets.find((s) => {
      const parsed = parseSquireItemSetTitle(s.title);
      return parsed.variantName !== undefined && parsed.variantName.toLowerCase() === activeLow;
    });
    if (byVariant !== undefined) {
      return byVariant;
    }
    // Never fall back to another named variant (e.g. `[Squire] Leveling` for `Endgame`);
    // only a variant-agnostic `[Squire]` / `[Squire] Equipment` set may act as fallback.
    return genericSet ?? null;
  }
  return genericSet ?? squireSets[0] ?? null;
}

export function isSquireSkillGemIdentity(gem: {
  readonly skillId?: string | undefined;
  readonly gemId?: string | undefined;
  readonly nameSpec?: string | undefined;
  readonly name?: string | undefined;
}): boolean {
  const sid = (gem.skillId ?? "").trim().toLowerCase();
  if (sid === "squirecompanionplayer" || sid === "squirecompanionsupport") {
    return true;
  }
  const gid = (gem.gemId ?? "").trim().replaceAll("\\", "/").toLowerCase();
  if (gid.length > 0 && SQUIRE_GEM_IDS_LOWER.has(gid)) {
    return true;
  }
  const nSpec = (gem.nameSpec ?? "").trim().toLowerCase();
  if (nSpec.length > 0 && SQUIRE_NAME_ALIASES.has(nSpec)) {
    return true;
  }
  const nm = (gem.name ?? "").trim().toLowerCase();
  return nm.length > 0 && SQUIRE_NAME_ALIASES.has(nm);
}

function stripLeadingModTags(line: string): string {
  let cur = line.trim();
  while (cur.startsWith("{")) {
    const end = cur.indexOf("}");
    if (end < 0) {
      break;
    }
    cur = cur.slice(end + 1).trimStart();
  }
  return cur;
}

function parseGrantedSkillNameFromLine(rawLine: string): string | null {
  const clean = stripLeadingModTags(rawLine);
  if (!clean.toLowerCase().startsWith(GRANTS_SKILL_PREFIX)) {
    return null;
  }
  let rest = clean.slice(GRANTS_SKILL_PREFIX.length).trim();
  if (rest.toLowerCase().startsWith("level ")) {
    const afterLevel = rest.slice(6).trimStart();
    let digitEnd = 0;
    while (digitEnd < afterLevel.length) {
      const code = afterLevel.charCodeAt(digitEnd);
      if (code < 48 || code > 57) {
        break;
      }
      digitEnd += 1;
    }
    if (digitEnd > 0) {
      rest = afterLevel.slice(digitEnd).trim();
    }
  }
  return rest.length > 0 ? rest.toLowerCase() : null;
}

function isTwoHandedWeaponHint(typeLow: string, baseLow: string): boolean {
  if (typeLow.includes("two hand") || typeLow.includes("two-hand")) {
    return true;
  }
  return (
    baseLow.endsWith(" greatsword") ||
    baseLow === "greatsword" ||
    baseLow.endsWith(" longsword") ||
    baseLow === "longsword" ||
    baseLow.endsWith(" claymore") ||
    baseLow === "claymore"
  );
}

export function classifySquireDefensiveOffhandItem(item: {
  readonly slot: SquireEquipmentSlotName;
  readonly itemType?: string | undefined;
  readonly baseName?: string | undefined;
  readonly raw?: string | undefined;
}): SquireDefensiveOffhandKind | undefined {
  if (item.slot !== "Weapon 2" && item.slot !== "Weapon 1") {
    return undefined;
  }
  const typeLow = (item.itemType ?? "").trim().toLowerCase();
  const baseLow = (item.baseName ?? "").trim().toLowerCase();
  const raw = item.raw ?? "";

  if (item.slot === "Weapon 1") {
    // 1H swords/daggers have OnlyGrantedFromOffhand=true; only two-handed weapons with explicit
    // `Grants Skill: Parry` (e.g. PoE2 2H Swords) grant Parry from Weapon 1.
    if (!isTwoHandedWeaponHint(typeLow, baseLow) || raw.length === 0) {
      return undefined;
    }
    for (const rawLine of raw.split(/\r?\n/)) {
      const granted = parseGrantedSkillNameFromLine(rawLine);
      if (
        granted !== null &&
        GRANTS_PARRY_SUFFIXES.some((s) => granted === s || granted.startsWith(`${s} `))
      ) {
        return "parry";
      }
    }
    return undefined;
  }

  if (raw.length > 0) {
    for (const rawLine of raw.split(/\r?\n/)) {
      const granted = parseGrantedSkillNameFromLine(rawLine);
      if (granted === null) {
        continue;
      }
      if (GRANTS_PARRY_SUFFIXES.some((s) => granted === s || granted.startsWith(`${s} `))) {
        return "parry";
      }
      if (
        granted === GRANTS_RAISE_SHIELD_SUFFIX ||
        granted.startsWith(`${GRANTS_RAISE_SHIELD_SUFFIX} `)
      ) {
        return "shield";
      }
    }
  }

  if (
    PARRY_ITEM_TYPES.has(typeLow) ||
    baseLow.endsWith(" buckler") ||
    baseLow === "buckler" ||
    baseLow.endsWith(" targe") ||
    baseLow === "targe"
  ) {
    return "parry";
  }
  if (SHIELD_ITEM_TYPES.has(typeLow) || baseLow.endsWith(" shield") || baseLow === "shield") {
    return "shield";
  }
  return undefined;
}

export function detectSquireDefensiveOffhandRisk(
  slots: ReadonlyArray<{
    readonly slot: SquireEquipmentSlotName;
    readonly name: string;
    readonly itemType?: string | undefined;
    readonly baseName?: string | undefined;
    readonly raw?: string | undefined;
  }>,
): SquireDefensiveOffhandRisk | undefined {
  const offhand = slots.find((s) => s.slot === "Weapon 2");
  if (offhand !== undefined) {
    const kind = classifySquireDefensiveOffhandItem(offhand);
    if (kind === undefined) {
      return undefined;
    }
    const label = kind === "parry" ? "Parry off-hand / Buckler" : "Shield (Raise Shield)";
    return {
      detected: true,
      slot: "Weapon 2",
      itemName: offhand.name,
      kind,
      hiddenStat: SQUIRE_HIDDEN_OFFHAND_STAT,
      reason: `Squire off-hand '${offhand.name}' (${label}) can trigger defensive block/parry AI loops due to hidden stat '${SQUIRE_HIDDEN_OFFHAND_STAT}'; verify in-game attack cadence if Squire DPS feels stalled.`,
    };
  }
  const mainhand = slots.find((s) => s.slot === "Weapon 1");
  if (mainhand === undefined) {
    return undefined;
  }
  const mainKind = classifySquireDefensiveOffhandItem(mainhand);
  if (mainKind === undefined) {
    return undefined;
  }
  return {
    detected: true,
    slot: "Weapon 1",
    itemName: mainhand.name,
    kind: mainKind,
    hiddenStat: SQUIRE_HIDDEN_OFFHAND_STAT,
    reason: `Squire two-handed weapon '${mainhand.name}' (Parry) can trigger defensive parry AI loops due to hidden stat '${SQUIRE_HIDDEN_OFFHAND_STAT}'; verify in-game attack cadence if Squire DPS feels stalled.`,
  };
}

/**
 * Pure check for whether structured tree/skills/items payloads indicate a Knight
 * `Esteemed Mentor` (`Summon Squire`) build or carry a `[Squire]` ItemSet.
 */
export function hasSquireSignalInPayloads(input: {
  readonly allocatedNodes?: readonly number[] | undefined;
  readonly skillGroups?: readonly unknown[] | undefined;
  readonly itemSets?: readonly unknown[] | undefined;
  readonly squireItemSets?: readonly unknown[] | undefined;
}): boolean {
  if (input.allocatedNodes?.includes(SQUIRE_ASCENDANCY_NODE_ID) === true) {
    return true;
  }
  if (input.squireItemSets !== undefined) {
    for (const entry of input.squireItemSets) {
      if (isRecord(entry) && isSquireItemSetTitle(readStringOr(entry, "title"))) {
        return true;
      }
    }
  }
  if (input.itemSets !== undefined) {
    for (const entry of input.itemSets) {
      if (isRecord(entry) && isSquireItemSetTitle(readStringOr(entry, "title"))) {
        return true;
      }
    }
  }
  if (input.skillGroups !== undefined) {
    for (const grp of input.skillGroups) {
      if (!isRecord(grp)) continue;
      const rawGems =
        isUnknownArray(grp.gems) && grp.gems.length > 0
          ? grp.gems
          : isUnknownArray(grp.gemList)
            ? grp.gemList
            : [];
      for (const g of rawGems) {
        if (!isRecord(g)) continue;
        if (
          isSquireSkillGemIdentity({
            skillId: readOptionalString(g, "skillId"),
            gemId: readOptionalString(g, "gemId"),
            nameSpec: readOptionalString(g, "nameSpec"),
            name: readOptionalString(g, "name"),
          })
        ) {
          return true;
        }
      }
    }
  }
  return false;
}
