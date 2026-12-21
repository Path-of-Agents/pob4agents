// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
import type { ParsedGemLuaEntry, ParsedSkillQualityEntry } from "./gem_quality_parser.js";

export const UNOBTAINABLE_1_0_LABEL = "[1.0已移除/不可获取]";

export type GemUnobtainableReason =
  | "absent_from_engine_gems"
  | "hidden"
  | "tier_zero_non_lineage"
  | "no_longer_obtainable_text"
  | "patch_1_0_removed";

export interface GemObtainabilityInput {
  readonly name: string;
  readonly isSupport: boolean;
  readonly hasLoadedEngineGems: boolean;
  readonly luaGem?: ParsedGemLuaEntry | undefined;
  readonly luaSkill?: ParsedSkillQualityEntry | undefined;
  readonly isLineage?: boolean | undefined;
  readonly description?: string | undefined;
  readonly statLines?: readonly string[] | undefined;
}

export interface GemObtainabilityResult {
  readonly obtainable: boolean;
  readonly label?: string | undefined;
  readonly reasons: readonly GemUnobtainableReason[];
  readonly note?: string | undefined;
}

export interface FilteredUnobtainableGemSummary {
  readonly name: string;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly label: string;
  readonly reasons: readonly GemUnobtainableReason[];
  readonly note?: string | undefined;
}

const NO_LONGER_OBTAINABLE_RE = /\bcan\s+no\s+longer\s+be\s+obtained\b/i;

const PN_1_0_OBTAINABLE_NOTE = "PoE2 1.0 Patch Notes: Can no longer be obtained.";
const PN_1_0_DELETED_NOTE =
  "PoE2 1.0 Patch Notes: Can no longer be obtained; existing versions deleted upon logging in.";
const PN_1_0_ELE_PEN_NOTE =
  "PoE2 1.0 Patch Notes: Can no longer be obtained; existing items converted to Elemental Penetration.";
const PN_1_0_ARMOUR_BREAK_NOTE =
  "PoE2 1.0 Patch Notes: Can no longer be obtained; existing gems now grant Break Endurance benefits.";
const PN_1_0_RAPID_ATTACKS_NOTE =
  "PoE2 1.0 Patch Notes: Can no longer be obtained (existing copies renamed to Frantic Rapid Attacks).";

/**
 * Authoritative PoE2 1.0 Patch Notes `Can no longer be obtained` gem overlay.
 * Covers both engine-loaded gaps in PoB2 v0.26.0 (e.g. Brutus' Brain, Catha's Brilliance,
 * Alignment I/II, Refutation, Catharsis) and pure-offline queries when no engine is installed.
 */
const PATCH_1_0_REMOVED_GEMS_BY_LOWER: Readonly<Record<string, string>> = Object.freeze({
  refutation: PN_1_0_OBTAINABLE_NOTE,
  admixture: PN_1_0_OBTAINABLE_NOTE,
  "alignment i": PN_1_0_OBTAINABLE_NOTE,
  "alignment ii": PN_1_0_OBTAINABLE_NOTE,
  "alignment iii": PN_1_0_OBTAINABLE_NOTE,
  "armour break": PN_1_0_ARMOUR_BREAK_NOTE,
  "armour break i": PN_1_0_ARMOUR_BREAK_NOTE,
  "armour break ii": PN_1_0_ARMOUR_BREAK_NOTE,
  "armour break iii": PN_1_0_ARMOUR_BREAK_NOTE,
  "barbs iii": PN_1_0_OBTAINABLE_NOTE,
  "bleed i": PN_1_0_OBTAINABLE_NOTE,
  "bleed ii": PN_1_0_OBTAINABLE_NOTE,
  "bleed iii": PN_1_0_OBTAINABLE_NOTE,
  "bleed iv": PN_1_0_OBTAINABLE_NOTE,
  blindside: PN_1_0_OBTAINABLE_NOTE,
  "bounty ii": PN_1_0_OBTAINABLE_NOTE,
  "branching fissures": PN_1_0_OBTAINABLE_NOTE,
  "branching fissures i": PN_1_0_OBTAINABLE_NOTE,
  "branching fissures ii": PN_1_0_OBTAINABLE_NOTE,
  "brutus' brain": PN_1_0_OBTAINABLE_NOTE,
  "catha's brilliance": PN_1_0_OBTAINABLE_NOTE,
  catharsis: PN_1_0_DELETED_NOTE,
  "cold penetration": PN_1_0_ELE_PEN_NOTE,
  commiserate: PN_1_0_OBTAINABLE_NOTE,
  "crackling barrier": PN_1_0_OBTAINABLE_NOTE,
  excise: PN_1_0_OBTAINABLE_NOTE,
  execrate: PN_1_0_OBTAINABLE_NOTE,
  "fire penetration": PN_1_0_ELE_PEN_NOTE,
  "fire penetration i": PN_1_0_ELE_PEN_NOTE,
  "fire penetration ii": PN_1_0_OBTAINABLE_NOTE,
  incision: PN_1_0_OBTAINABLE_NOTE,
  "inexorable critical": PN_1_0_OBTAINABLE_NOTE,
  "inexorable critical i": PN_1_0_OBTAINABLE_NOTE,
  "inexorable critical ii": PN_1_0_OBTAINABLE_NOTE,
  "avowed inexorable critical": PN_1_0_OBTAINABLE_NOTE,
  "lightning penetration": PN_1_0_ELE_PEN_NOTE,
  overreach: PN_1_0_OBTAINABLE_NOTE,
  "persistent ground iii": PN_1_0_OBTAINABLE_NOTE,
  "pin ii": PN_1_0_OBTAINABLE_NOTE,
  "pin iii": PN_1_0_OBTAINABLE_NOTE,
  "pinpoint critical": PN_1_0_OBTAINABLE_NOTE,
  "poison i": PN_1_0_OBTAINABLE_NOTE,
  "poison ii": PN_1_0_OBTAINABLE_NOTE,
  "poison iii": PN_1_0_OBTAINABLE_NOTE,
  "practical magic ii": PN_1_0_OBTAINABLE_NOTE,
  "projectile acceleration iii": PN_1_0_OBTAINABLE_NOTE,
  ballistics: PN_1_0_OBTAINABLE_NOTE,
  "rapid attacks iii": PN_1_0_RAPID_ATTACKS_NOTE,
  "frantic rapid attacks": PN_1_0_RAPID_ATTACKS_NOTE,
  "reinforced totems i": PN_1_0_OBTAINABLE_NOTE,
  "reinforced totems ii": PN_1_0_OBTAINABLE_NOTE,
  "remnant potency iii": PN_1_0_OBTAINABLE_NOTE,
  "rending apex": PN_1_0_OBTAINABLE_NOTE,
  syzygy: PN_1_0_OBTAINABLE_NOTE,
  "upwelling i": PN_1_0_OBTAINABLE_NOTE,
  "upwelling ii": PN_1_0_OBTAINABLE_NOTE,
  "urgent totems iii": PN_1_0_OBTAINABLE_NOTE,
  volatility: PN_1_0_DELETED_NOTE,
});

function normalizeGemLookupKey(raw: string): string {
  return raw
    .replaceAll("\u2019", "'")
    .replaceAll("\u2018", "'")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function lookupPatch10RemovedNote(
  name: string,
  luaGemName: string | undefined,
): string | undefined {
  const primary = ownValue(PATCH_1_0_REMOVED_GEMS_BY_LOWER, normalizeGemLookupKey(name));
  if (primary !== undefined) {
    return primary;
  }
  if (luaGemName !== undefined && luaGemName.length > 0) {
    return ownValue(PATCH_1_0_REMOVED_GEMS_BY_LOWER, normalizeGemLookupKey(luaGemName));
  }
  return undefined;
}

/**
 * Lightweight SSOT lookup for the PoE2 1.0 Patch Notes `Can no longer be obtained` gem overlay.
 * Shared across `data gem` (`classifyGemObtainability`) and `data supports` (`support_patch10_guard`).
 */
export function getPatch10RemovedGemNote(
  name: string,
  luaGemName?: string | undefined,
): string | undefined {
  return lookupPatch10RemovedNote(name, luaGemName);
}

/**
 * Pure obtainability classifier combining PoB2 engine metadata (`Data/Gems.lua` + `Data/Skills/*.lua`)
 * with the PoE2 1.0 Patch Notes unobtainable gem overlay.
 */
export function classifyGemObtainability(input: GemObtainabilityInput): GemObtainabilityResult {
  const reasons: GemUnobtainableReason[] = [];
  const isSupport = input.luaGem?.isSupport ?? input.luaSkill?.support ?? input.isSupport;
  const isLineage =
    input.isLineage === true ||
    input.luaGem?.isLineage === true ||
    input.luaSkill?.isLineage === true;

  if (input.hasLoadedEngineGems && input.luaGem === undefined) {
    reasons.push("absent_from_engine_gems");
  }
  if (input.luaSkill?.hidden === true) {
    reasons.push("hidden");
  }
  if (
    input.luaGem !== undefined &&
    isSupport &&
    !isLineage &&
    (input.luaGem.tier === undefined || input.luaGem.tier === 0)
  ) {
    reasons.push("tier_zero_non_lineage");
  }

  const descText = input.description ?? input.luaSkill?.description;
  const statLines = input.statLines ?? input.luaSkill?.statLines;
  if (
    (descText !== undefined && NO_LONGER_OBTAINABLE_RE.test(descText)) ||
    statLines?.some((line) => NO_LONGER_OBTAINABLE_RE.test(line)) === true
  ) {
    reasons.push("no_longer_obtainable_text");
  }

  const patch10Note = lookupPatch10RemovedNote(input.name, input.luaGem?.name);
  if (patch10Note !== undefined) {
    reasons.push("patch_1_0_removed");
  }

  if (reasons.length === 0) {
    return { obtainable: true, reasons };
  }
  return {
    obtainable: false,
    label: UNOBTAINABLE_1_0_LABEL,
    reasons,
    ...(patch10Note !== undefined ? { note: patch10Note } : {}),
  };
}
