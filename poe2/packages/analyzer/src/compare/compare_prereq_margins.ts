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
  readonly preEquipAvailable?: number | undefined;
  readonly equipShortfall?: number | undefined;
}

export interface CompareAttributesPrereqDiff {
  readonly str: CompareAttributePrereqEntry;
  readonly dex: CompareAttributePrereqEntry;
  readonly int: CompareAttributePrereqEntry;
  readonly hasShortfall: boolean;
}

interface ParsedItemAttrProfile {
  readonly str: number;
  readonly dex: number;
  readonly int: number;
  readonly reqStr: number;
  readonly reqDex: number;
  readonly reqInt: number;
}

interface ParsedGearGrants {
  readonly spirit: number;
  readonly str: number;
  readonly dex: number;
  readonly int: number;
  readonly maxReqStr: number;
  readonly maxReqDex: number;
  readonly maxReqInt: number;
  readonly items: readonly ParsedItemAttrProfile[];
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
  const items: ParsedItemAttrProfile[] = [];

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
    items.push({
      str: grants.str,
      dex: grants.dex,
      int: grants.int,
      reqStr: item.requirements.str,
      reqDex: item.requirements.dex,
      reqInt: item.requirements.int,
    });
  }

  return { spirit, str, dex, int, maxReqStr, maxReqDex, maxReqInt, items };
}

/**
 * Simulate legal PoE2 equip order starting from pre-gear base attributes (`mainCurrent - mainGrants`).
 * An item's OWN attribute grants can NEVER satisfy its OWN equip requirements (`reqStr`/`reqDex`/`reqInt`);
 * another already-equippable item may unlock it, while self-dependent or mutually circular items produce
 * a non-zero equip-order shortfall.
 */
function simulateEquipOrderShortfalls(
  base: {
    readonly str: number | null;
    readonly dex: number | null;
    readonly int: number | null;
  },
  refItems: readonly ParsedItemAttrProfile[],
): {
  readonly availStr: number | null;
  readonly availDex: number | null;
  readonly availInt: number | null;
  readonly strShortfall: number;
  readonly dexShortfall: number;
  readonly intShortfall: number;
} {
  let curStr: number | null = base.str !== null ? Math.max(0, base.str) : null;
  let curDex: number | null = base.dex !== null ? Math.max(0, base.dex) : null;
  let curInt: number | null = base.int !== null ? Math.max(0, base.int) : null;
  const pending = [...refItems];

  const meets = (req: number, cur: number | null): boolean =>
    req <= 0 || cur === null || req <= cur;

  let progressed = true;
  while (progressed && pending.length > 0) {
    progressed = false;
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const it = pending[i];
      if (it === undefined) continue;
      if (meets(it.reqStr, curStr) && meets(it.reqDex, curDex) && meets(it.reqInt, curInt)) {
        if (curStr !== null) curStr += it.str;
        if (curDex !== null) curDex += it.dex;
        if (curInt !== null) curInt += it.int;
        pending.splice(i, 1);
        progressed = true;
      }
    }
  }

  let strShortfall = 0;
  let dexShortfall = 0;
  let intShortfall = 0;
  for (const it of pending) {
    if (curStr !== null && it.reqStr > 0 && it.reqStr > curStr) {
      strShortfall = Math.max(strShortfall, it.reqStr - curStr);
    }
    if (curDex !== null && it.reqDex > 0 && it.reqDex > curDex) {
      dexShortfall = Math.max(dexShortfall, it.reqDex - curDex);
    }
    if (curInt !== null && it.reqInt > 0 && it.reqInt > curInt) {
      intShortfall = Math.max(intShortfall, it.reqInt - curInt);
    }
  }
  return {
    availStr: curStr !== null ? roundTo(curStr, 2) : null,
    availDex: curDex !== null ? roundTo(curDex, 2) : null,
    availInt: curInt !== null ? roundTo(curInt, 2) : null,
    strShortfall: roundTo(strShortfall, 2),
    dexShortfall: roundTo(dexShortfall, 2),
    intShortfall: roundTo(intShortfall, 2),
  };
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

  const equipOrder = simulateEquipOrderShortfalls(
    {
      str: mainStr !== null ? mainStr - mainGrants.str : null,
      dex: mainDex !== null ? mainDex - mainGrants.dex : null,
      int: mainInt !== null ? mainInt - mainGrants.int : null,
    },
    refGrants.items,
  );

  const buildEntry = (
    mainCurrent: number | null,
    gearDelta: number,
    required: number,
    preEquipAvailable: number | null,
    equipShortfall: number,
  ): CompareAttributePrereqEntry => {
    if (mainCurrent === null) {
      return {
        mainCurrent: 0,
        gearDelta: roundTo(gearDelta, 2),
        mainPostEquip: Math.max(0, roundTo(gearDelta, 2)),
        required: roundTo(required, 2),
        netMarginAfterEquip: 0,
        shortfall: 0,
      };
    }
    const mainPostEquip = roundTo(mainCurrent + gearDelta, 2);
    const postEquipShortfall = Math.max(0, roundTo(required - mainPostEquip, 2));
    const shortfall = Math.max(postEquipShortfall, equipShortfall);
    const rawMargin = roundTo(mainPostEquip - required, 2);
    const netMarginAfterEquip =
      equipShortfall > 0 ? Math.min(rawMargin, -equipShortfall) : rawMargin;
    return {
      mainCurrent: roundTo(mainCurrent, 2),
      gearDelta: roundTo(gearDelta, 2),
      mainPostEquip,
      required: roundTo(required, 2),
      netMarginAfterEquip,
      shortfall,
      ...(equipShortfall > 0 && preEquipAvailable !== null
        ? { preEquipAvailable, equipShortfall }
        : {}),
    };
  };

  const str = buildEntry(
    mainStr,
    refGrants.str - mainGrants.str,
    reqStr,
    equipOrder.availStr,
    equipOrder.strShortfall,
  );
  const dex = buildEntry(
    mainDex,
    refGrants.dex - mainGrants.dex,
    reqDex,
    equipOrder.availDex,
    equipOrder.dexShortfall,
  );
  const int = buildEntry(
    mainInt,
    refGrants.int - mainGrants.int,
    reqInt,
    equipOrder.availInt,
    equipOrder.intShortfall,
  );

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
