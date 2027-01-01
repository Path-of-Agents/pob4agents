// SPDX-License-Identifier: GPL-3.0-only
import { roundTo } from "../worker_adapter.js";
import type { CompareSlotAttributionReport } from "./compare_slots.js";
import {
  type ActiveItemSetSnapshot,
  parseActiveItemSetSnapshot,
  type WeaponSetNumber,
} from "./compare_slots_plan.js";

export interface CompareAttributePrereqEntry {
  readonly mainCurrent: number;
  readonly gearDelta: number;
  readonly mainPostEquip: number;
  readonly required: number;
  readonly netMarginAfterEquip: number;
  readonly shortfall: number;
}

export interface CompareAttributesPrereqDiff {
  readonly str: CompareAttributePrereqEntry;
  readonly dex: CompareAttributePrereqEntry;
  readonly int: CompareAttributePrereqEntry;
  readonly hasShortfall: boolean;
}

interface ParsedGearGrants {
  readonly spirit: number;
  readonly str: number;
  readonly dex: number;
  readonly int: number;
  readonly maxReqStr: number;
  readonly maxReqDex: number;
  readonly maxReqInt: number;
}

const SHARED_AND_ACTIVE_SLOTS_BY_WS: Readonly<Record<WeaponSetNumber, ReadonlySet<string>>> = {
  1: new Set([
    "Weapon 1",
    "Weapon 2",
    "Helmet",
    "Body Armour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring 1",
    "Ring 2",
    "Belt",
  ]),
  2: new Set([
    "Weapon 1 Swap",
    "Weapon 2 Swap",
    "Helmet",
    "Body Armour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring 1",
    "Ring 2",
    "Belt",
  ]),
  3: new Set([
    "Weapon 1 Set 3",
    "Weapon 2 Set 3",
    "Helmet",
    "Body Armour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring 1",
    "Ring 2",
    "Belt",
  ]),
};

const HEADER_SPIRIT_RE = /^Spirit\s*:\s*(\d+)/i;
const FLAT_SPIRIT_MOD_RE = /^\+(\d+)\s+to\s+Spirit\b/i;
const FLAT_STR_RE = /^\+(\d+)\s+to\s+Strength\b/i;
const FLAT_DEX_RE = /^\+(\d+)\s+to\s+Dexterity\b/i;
const FLAT_INT_RE = /^\+(\d+)\s+to\s+Intelligence\b/i;
const FLAT_ALL_ATTR_RE = /^\+(\d+)\s+to\s+all\s+Attributes\b/i;
const FLAT_STR_DEX_RE = /^\+(\d+)\s+to\s+Strength\s+and\s+Dexterity\b/i;
const FLAT_STR_INT_RE = /^\+(\d+)\s+to\s+Strength\s+and\s+Intelligence\b/i;
const FLAT_DEX_INT_RE = /^\+(\d+)\s+to\s+Dexterity\s+and\s+Intelligence\b/i;

function stripModTags(line: string): string {
  let out = line.trim();
  while (out.startsWith("{")) {
    const closeIdx = out.indexOf("}");
    if (closeIdx < 0) break;
    out = out.slice(closeIdx + 1).trim();
  }
  return out;
}

function parseItemGrants(rawText: string): {
  readonly spirit: number;
  readonly str: number;
  readonly dex: number;
  readonly int: number;
} {
  let spirit = 0;
  let str = 0;
  let dex = 0;
  let int = 0;
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of lines) {
    const clean = stripModTags(rawLine);
    if (clean.length === 0) continue;
    const hSp = HEADER_SPIRIT_RE.exec(clean);
    if (hSp?.[1] !== undefined) {
      spirit += Number.parseInt(hSp[1], 10);
      continue;
    }
    const mSp = FLAT_SPIRIT_MOD_RE.exec(clean);
    if (mSp?.[1] !== undefined) {
      spirit += Number.parseInt(mSp[1], 10);
      continue;
    }
    const mAll = FLAT_ALL_ATTR_RE.exec(clean);
    if (mAll?.[1] !== undefined) {
      const n = Number.parseInt(mAll[1], 10);
      str += n;
      dex += n;
      int += n;
      continue;
    }
    const mSd = FLAT_STR_DEX_RE.exec(clean);
    if (mSd?.[1] !== undefined) {
      const n = Number.parseInt(mSd[1], 10);
      str += n;
      dex += n;
      continue;
    }
    const mSi = FLAT_STR_INT_RE.exec(clean);
    if (mSi?.[1] !== undefined) {
      const n = Number.parseInt(mSi[1], 10);
      str += n;
      int += n;
      continue;
    }
    const mDi = FLAT_DEX_INT_RE.exec(clean);
    if (mDi?.[1] !== undefined) {
      const n = Number.parseInt(mDi[1], 10);
      dex += n;
      int += n;
      continue;
    }
    const mStr = FLAT_STR_RE.exec(clean);
    if (mStr?.[1] !== undefined) {
      str += Number.parseInt(mStr[1], 10);
      continue;
    }
    const mDex = FLAT_DEX_RE.exec(clean);
    if (mDex?.[1] !== undefined) {
      dex += Number.parseInt(mDex[1], 10);
      continue;
    }
    const mInt = FLAT_INT_RE.exec(clean);
    if (mInt?.[1] !== undefined) {
      int += Number.parseInt(mInt[1], 10);
    }
  }
  return { spirit, str, dex, int };
}

function collectActiveGearGrants(snap: ActiveItemSetSnapshot): ParsedGearGrants {
  const activeSlots = SHARED_AND_ACTIVE_SLOTS_BY_WS[snap.activeWeaponSet];
  let spirit = 0;
  let str = 0;
  let dex = 0;
  let int = 0;
  let maxReqStr = 0;
  let maxReqDex = 0;
  let maxReqInt = 0;

  for (const [slotName, item] of snap.slotItemByName.entries()) {
    if (!activeSlots.has(slotName) && !slotName.toLowerCase().includes("jewel")) {
      continue;
    }
    const grants = parseItemGrants(item.raw);
    spirit += grants.spirit;
    str += grants.str;
    dex += grants.dex;
    int += grants.int;
    if (item.requirements.str > maxReqStr) maxReqStr = item.requirements.str;
    if (item.requirements.dex > maxReqDex) maxReqDex = item.requirements.dex;
    if (item.requirements.int > maxReqInt) maxReqInt = item.requirements.int;
  }

  return { spirit, str, dex, int, maxReqStr, maxReqDex, maxReqInt };
}

function readOptionalFiniteStat(
  stats: Readonly<Record<string, unknown>> | undefined,
  xmlFallback: number | null,
  key: string,
): number | null {
  if (stats !== undefined) {
    const val = stats[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return xmlFallback;
}

export function computePostEquipPrereqMargins(params: {
  readonly mainXml: string;
  readonly refXml: string;
  readonly mainStats?: Readonly<Record<string, unknown>> | undefined;
  readonly refStats?: Readonly<Record<string, unknown>> | undefined;
  readonly slotAttribution?: CompareSlotAttributionReport | undefined;
  readonly extractPlayerStat: (xml: string, statName: string) => number | null;
}): {
  readonly gearSpiritDelta: number;
  readonly attributes?: CompareAttributesPrereqDiff | undefined;
} {
  const mainSnap = parseActiveItemSetSnapshot(params.mainXml);
  const refSnap = parseActiveItemSetSnapshot(params.refXml);
  const mainGrants = collectActiveGearGrants(mainSnap);
  const refGrants = collectActiveGearGrants(refSnap);

  let gearSpiritDelta: number;
  const evaluatedSlots =
    params.slotAttribution?.allSlots.filter(
      (r) => r.evalMode !== "error" && r.evalMode !== "skipped" && r.spiritDelta !== undefined,
    ) ?? [];
  if (evaluatedSlots.length > 0) {
    gearSpiritDelta = roundTo(
      evaluatedSlots.reduce((acc, row) => acc + (row.spiritDelta ?? 0), 0),
      2,
    );
  } else {
    gearSpiritDelta = roundTo(refGrants.spirit - mainGrants.spirit, 2);
  }

  const mainStr = readOptionalFiniteStat(
    params.mainStats,
    params.extractPlayerStat(params.mainXml, "Str"),
    "Str",
  );
  const mainDex = readOptionalFiniteStat(
    params.mainStats,
    params.extractPlayerStat(params.mainXml, "Dex"),
    "Dex",
  );
  const mainInt = readOptionalFiniteStat(
    params.mainStats,
    params.extractPlayerStat(params.mainXml, "Int"),
    "Int",
  );

  if (mainStr === null && mainDex === null && mainInt === null) {
    return { gearSpiritDelta };
  }

  const reqStr = Math.max(
    refGrants.maxReqStr,
    readOptionalFiniteStat(
      params.refStats,
      params.extractPlayerStat(params.refXml, "ReqStr"),
      "ReqStr",
    ) ?? 0,
  );
  const reqDex = Math.max(
    refGrants.maxReqDex,
    readOptionalFiniteStat(
      params.refStats,
      params.extractPlayerStat(params.refXml, "ReqDex"),
      "ReqDex",
    ) ?? 0,
  );
  const reqInt = Math.max(
    refGrants.maxReqInt,
    readOptionalFiniteStat(
      params.refStats,
      params.extractPlayerStat(params.refXml, "ReqInt"),
      "ReqInt",
    ) ?? 0,
  );

  const buildEntry = (
    mainCurrent: number,
    gearDelta: number,
    required: number,
  ): CompareAttributePrereqEntry => {
    const mainPostEquip = roundTo(mainCurrent + gearDelta, 2);
    const netMarginAfterEquip = roundTo(mainPostEquip - required, 2);
    return {
      mainCurrent: roundTo(mainCurrent, 2),
      gearDelta: roundTo(gearDelta, 2),
      mainPostEquip,
      required: roundTo(required, 2),
      netMarginAfterEquip,
      shortfall: Math.max(0, roundTo(required - mainPostEquip, 2)),
    };
  };

  const str = buildEntry(mainStr ?? 0, refGrants.str - mainGrants.str, reqStr);
  const dex = buildEntry(mainDex ?? 0, refGrants.dex - mainGrants.dex, reqDex);
  const int = buildEntry(mainInt ?? 0, refGrants.int - mainGrants.int, reqInt);

  return {
    gearSpiritDelta,
    attributes: {
      str,
      dex,
      int,
      hasShortfall: str.shortfall > 0 || dex.shortfall > 0 || int.shortfall > 0,
    },
  };
}
