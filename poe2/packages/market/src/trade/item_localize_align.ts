// SPDX-License-Identifier: GPL-3.0-only
import {
  foldHan,
  hasPrototypePollutionKey,
  isRecord,
  readOptionalBoolean,
  readOptionalString,
} from "@pob4agents/core";

const DNT_ITEM_RE = /\[DNT\]/i;

/**
 * Strictly Simplified-only characters (never used in Traditional Chinese) that disambiguate CN
 * item names containing fold-ambiguous characters like `覆` (e.g. `覆颜面具`, `覆皮之铠`).
 */
const STRICT_SIMPLIFIED_CHAR_RE = /[颜铠灭铁颚剑蜡节师镶钉长圆圣遗双]/;

export function hasTraditionalHan(text: string): boolean {
  if (STRICT_SIMPLIFIED_CHAR_RE.test(text)) {
    return false;
  }
  return foldHan(text) !== text;
}

export interface TwDualCanonicalEntry {
  readonly canonicalTw: string;
  readonly aliasesTw: readonly string[];
}

/**
 * Official TW canonical names for the 6+ PoE2 1.0 dual-Traditional-Chinese base collisions
 * (where two Traditional Chinese translations exist for one English base in bundled/live data).
 * Both canonical and alias TW names remain registered for reverse (`zh -> en`) and TW-passthrough
 * lookups so neither name is ever swallowed during tri-realm alignment.
 */
export const TW_DUAL_BASE_CANONICAL: ReadonlyMap<string, TwDualCanonicalEntry> = new Map([
  ["Studded Boots", { canonicalTw: "鑲釘長靴", aliasesTw: ["鉚釘長靴"] }],
  ["Runeforged Studded Boots", { canonicalTw: "符鍛鑲釘長靴", aliasesTw: ["符鍛鉚釘長靴"] }],
  ["Clamping Trap", { canonicalTw: "鉗咬陷阱", aliasesTw: ["猛夾陷阱"] }],
  ["Messer", { canonicalTw: "梅瑟劍", aliasesTw: ["單手刀"] }],
  ["Waxing Quarterstaff", { canonicalTw: "月盈細杖", aliasesTw: ["白蠟細杖"] }],
  ["Runeforged Felled Greatclub", { canonicalTw: "符鍛伐倒巨棍棒", aliasesTw: ["符鍛墮落巨棍棒"] }],
  [
    "Runemastered Felled Greatclub",
    { canonicalTw: "符煉伐倒巨棍棒", aliasesTw: ["符煉墮落巨棍棒"] },
  ],
]);

/**
 * Official TW canonical names for dual-Traditional-Chinese unique collisions.
 */
export const TW_DUAL_UNIQUE_CANONICAL: ReadonlyMap<string, TwDualCanonicalEntry> = new Map([
  ["Blood Price", { canonicalTw: "血之代價", aliasesTw: ["血償"] }],
  ["Keeper of the Arc", { canonicalTw: "弧之守護者", aliasesTw: ["電弧守護者"] }],
  ["Zerphi's Serape", { canonicalTw: "澤佛伊披肩", aliasesTw: ["澤菲披肩"] }],
]);

interface ParsedItemGroup {
  readonly normals: readonly string[];
  readonly uniques: ReadonlyArray<readonly [string, string]>;
}

function parseItemGroups(itemsDoc: unknown): {
  readonly byGroupId: ReadonlyMap<string, ParsedItemGroup>;
  readonly validUniques: ReadonlySet<string>;
  readonly validBases: ReadonlySet<string>;
} {
  const byGroupId = new Map<string, ParsedItemGroup>();
  const validUniques = new Set<string>();
  const validBases = new Set<string>();
  if (!isRecord(itemsDoc) || !Array.isArray(itemsDoc.result)) {
    return { byGroupId, validUniques, validBases };
  }
  for (const grp of itemsDoc.result) {
    if (!isRecord(grp) || !Array.isArray(grp.entries)) {
      continue;
    }
    const groupId = readOptionalString(grp, "id")?.trim() ?? "";
    const normals: string[] = [];
    const uniques: Array<readonly [string, string]> = [];
    for (const entry of grp.entries) {
      if (!isRecord(entry)) {
        continue;
      }
      const itemType = readOptionalString(entry, "type")?.trim() ?? "";
      const name = readOptionalString(entry, "name")?.trim() ?? "";
      const text = readOptionalString(entry, "text")?.trim() ?? "";
      if (
        itemType.length === 0 ||
        DNT_ITEM_RE.test(itemType) ||
        DNT_ITEM_RE.test(name) ||
        DNT_ITEM_RE.test(text)
      ) {
        continue;
      }
      validBases.add(itemType);
      const isUnique = isRecord(entry.flags) && readOptionalBoolean(entry.flags, "unique") === true;
      if (isUnique) {
        if (name.length > 0) {
          uniques.push([name, itemType]);
          validUniques.add(name);
        }
      } else {
        normals.push(itemType);
      }
    }
    if (groupId.length > 0 && !byGroupId.has(groupId)) {
      byGroupId.set(groupId, { normals, uniques });
    }
  }
  return { byGroupId, validUniques, validBases };
}

export interface AlignedTrade2MetaItems {
  readonly baseEnToLocal: ReadonlyMap<string, string>;
  readonly uniqueEnToLocal: ReadonlyMap<string, string>;
  readonly baseAliasesEnToLocal: ReadonlyMap<string, readonly string[]>;
  readonly uniqueAliasesEnToLocal: ReadonlyMap<string, readonly string[]>;
  readonly intlValidBases: ReadonlySet<string>;
  readonly intlValidUniques: ReadonlySet<string>;
  readonly targetValidBases: ReadonlySet<string>;
  readonly targetValidUniques: ReadonlySet<string>;
}

function recordAlias(target: Map<string, string[]>, en: string, loc: string): void {
  const list = target.get(en);
  if (list === undefined) {
    target.set(en, [loc]);
  } else if (!list.includes(loc)) {
    list.push(loc);
  }
}

/**
 * Align `intl` and `target` Trade2 `/api/trade2/data/items` documents per item group (`group.id`),
 * skipping `[DNT]` entries, preserving multi-alias pairs without swallowing dual-TW variants,
 * and applying singleton-base unique fallback when a group's length differs.
 */
export function alignTrade2MetaItems(
  intlItemsDoc: unknown,
  targetItemsDoc: unknown,
): AlignedTrade2MetaItems {
  const intl = parseItemGroups(intlItemsDoc);
  const target = targetItemsDoc === intlItemsDoc ? intl : parseItemGroups(targetItemsDoc);
  const baseEnToLocal = new Map<string, string>();
  const uniqueEnToLocal = new Map<string, string>();
  const baseAliasesEnToLocal = new Map<string, string[]>();
  const uniqueAliasesEnToLocal = new Map<string, string[]>();

  const intlUniquesByBase = new Map<string, Set<string>>();
  const targetUniquesByBase = new Map<string, Set<string>>();

  for (const [groupId, intlGrp] of intl.byGroupId) {
    const targetGrp = target.byGroupId.get(groupId);
    if (targetGrp === undefined) {
      continue;
    }
    if (intlGrp.normals.length > 0 && intlGrp.normals.length === targetGrp.normals.length) {
      for (let i = 0; i < intlGrp.normals.length; i += 1) {
        const en = intlGrp.normals[i];
        const loc = targetGrp.normals[i];
        if (en !== undefined && loc !== undefined) {
          recordAlias(baseAliasesEnToLocal, en, loc);
          if (!baseEnToLocal.has(en)) {
            baseEnToLocal.set(en, loc);
          }
        }
      }
    }
    if (intlGrp.uniques.length > 0 && intlGrp.uniques.length === targetGrp.uniques.length) {
      const intlNameCounts = new Map<string, number>();
      const targetNameCounts = new Map<string, number>();
      for (const [name] of intlGrp.uniques) {
        intlNameCounts.set(name, (intlNameCounts.get(name) ?? 0) + 1);
      }
      for (const [name] of targetGrp.uniques) {
        targetNameCounts.set(name, (targetNameCounts.get(name) ?? 0) + 1);
      }
      for (let i = 0; i < intlGrp.uniques.length; i += 1) {
        const enU = intlGrp.uniques[i];
        const locU = targetGrp.uniques[i];
        if (enU !== undefined && locU !== undefined) {
          recordAlias(uniqueAliasesEnToLocal, enU[0], locU[0]);
          if (!uniqueEnToLocal.has(enU[0])) {
            uniqueEnToLocal.set(enU[0], locU[0]);
          }
          // Only derive base mapping from a unique row when that unique name is distinct in both
          // realms (avoids corrupting Ruby/Emerald/Sapphire via reordered Grand Spectrum rows).
          if (intlNameCounts.get(enU[0]) === 1 && targetNameCounts.get(locU[0]) === 1) {
            recordAlias(baseAliasesEnToLocal, enU[1], locU[1]);
            if (!baseEnToLocal.has(enU[1])) {
              baseEnToLocal.set(enU[1], locU[1]);
            }
          }
        }
      }
    }
    for (const [name, base] of intlGrp.uniques) {
      const set = intlUniquesByBase.get(base) ?? new Set<string>();
      set.add(name);
      intlUniquesByBase.set(base, set);
    }
    for (const [name, base] of targetGrp.uniques) {
      const set = targetUniquesByBase.get(base) ?? new Set<string>();
      set.add(name);
      targetUniquesByBase.set(base, set);
    }
  }

  // Singleton-base fallback for groups where unique counts differ across realms.
  for (const [enBase, enNames] of intlUniquesByBase) {
    if (enNames.size !== 1) {
      continue;
    }
    const locBase = baseEnToLocal.get(enBase);
    if (locBase === undefined) {
      continue;
    }
    const locNames = targetUniquesByBase.get(locBase);
    if (locNames === undefined || locNames.size !== 1) {
      continue;
    }
    const enName = [...enNames][0];
    const locName = [...locNames][0];
    if (enName !== undefined && locName !== undefined) {
      recordAlias(uniqueAliasesEnToLocal, enName, locName);
      if (!uniqueEnToLocal.has(enName)) {
        uniqueEnToLocal.set(enName, locName);
      }
    }
  }

  return {
    baseEnToLocal,
    uniqueEnToLocal,
    baseAliasesEnToLocal,
    uniqueAliasesEnToLocal,
    intlValidBases: intl.validBases,
    intlValidUniques: intl.validUniques,
    targetValidBases: target.validBases,
    targetValidUniques: target.validUniques,
  };
}

export function safeRecordFromMap(
  map: ReadonlyMap<string, string>,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [k, v] of map) {
    if (!hasPrototypePollutionKey(Object.defineProperty({}, k, { value: 0 }))) {
      out[k] = v;
    }
  }
  return out;
}

export interface DisambiguationOutcome {
  readonly resolved?: string | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly ambiguous?: readonly string[] | undefined;
}

/**
 * Disambiguate multi-candidate CJK translations for `tw` or `cn` without swallowing dual-TW names:
 * 1. Exact intersection with live `/api/trade2/data/items` (`liveTargetValid`).
 * 2. Official TW canonical tie-breaker when >=2 TW candidates exist (e.g. `Studded Boots` -> `鑲釘長靴`
 *    while preserving `鉚釘長靴` as a valid alias).
 * 3. Script separation across ANY candidate count (>=2, including 2 TW + 1 CN sets) so CN resolves
 *    uniquely when 1 Simplified candidate exists and TW resolves uniquely when 1 Traditional exists.
 */
export function disambiguateCandidatesForRealm(
  enKey: string,
  candidates: readonly string[],
  realm: "tw" | "cn",
  liveTargetValid: ReadonlySet<string>,
  canonicalOverrides?: ReadonlyMap<string, TwDualCanonicalEntry> | undefined,
): DisambiguationOutcome {
  const uniqueCands = [...new Set(candidates.map((c) => c.trim()).filter((c) => c.length > 0))];
  if (uniqueCands.length === 0) {
    return {};
  }

  if (liveTargetValid.size > 0) {
    const liveMatches = uniqueCands.filter((c) => liveTargetValid.has(c));
    if (liveMatches.length === 1 && liveMatches[0] !== undefined) {
      return { resolved: liveMatches[0], aliases: liveMatches };
    }
    if (liveMatches.length > 1 && realm === "tw") {
      const override = canonicalOverrides?.get(enKey);
      if (override !== undefined && liveMatches.includes(override.canonicalTw)) {
        return { resolved: override.canonicalTw, aliases: liveMatches };
      }
    }
  }

  if (realm === "tw") {
    const override = canonicalOverrides?.get(enKey);
    if (override !== undefined) {
      if (liveTargetValid.size === 0 || liveTargetValid.has(override.canonicalTw)) {
        return {
          resolved: override.canonicalTw,
          aliases: [override.canonicalTw, ...override.aliasesTw],
        };
      }
      const liveAlias = override.aliasesTw.find((a) => liveTargetValid.has(a));
      if (liveAlias !== undefined) {
        return { resolved: liveAlias, aliases: [liveAlias] };
      }
    }
  }

  if (uniqueCands.length === 1 && uniqueCands[0] !== undefined) {
    const only = uniqueCands[0];
    if (realm === "tw") {
      return hasTraditionalHan(only) ? { resolved: only } : { ambiguous: uniqueCands };
    }
    return !hasTraditionalHan(only) ? { resolved: only } : {};
  }

  const tradCands = uniqueCands.filter((c) => hasTraditionalHan(c));
  const simpCands = uniqueCands.filter((c) => !hasTraditionalHan(c));

  if (realm === "cn") {
    if (simpCands.length === 1 && simpCands[0] !== undefined) {
      return { resolved: simpCands[0] };
    }
    return simpCands.length > 1 ? { ambiguous: simpCands } : {};
  }

  // realm === "tw"
  if (tradCands.length === 1 && tradCands[0] !== undefined) {
    return { resolved: tradCands[0] };
  }
  return { ambiguous: tradCands.length > 0 ? tradCands : uniqueCands };
}
