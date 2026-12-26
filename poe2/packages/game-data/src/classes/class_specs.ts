// SPDX-License-Identifier: GPL-3.0-only
import { toAsciiLower } from "@pob4agents/core";

export interface Poe2ClassSpec {
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
  readonly ascendancyInternalId: string;
}

function spec(
  className: string,
  ascendancyName: string,
  classId: number,
  ascendId: number,
  ascendancyInternalId: string,
): Poe2ClassSpec {
  return { className, ascendancyName, classId, ascendId, ascendancyInternalId };
}

/**
 * Authoritative PoE2 1.0 class & ascendancy ID table matching `TreeData/1_0/tree.lua`
 * (`integerId` -> `classId`, 1-based ascendancy index -> `ascendId`, `internalId` -> `ascendancyInternalId`).
 */
export const POE2_CLASS_SPECS: readonly Poe2ClassSpec[] = [
  spec("Ranger", "", 2, 0, ""),
  spec("Ranger", "Deadeye", 2, 1, "Ranger1"),
  spec("Ranger", "Pathfinder", 2, 2, "Ranger3"),
  spec("Huntress", "", 8, 0, ""),
  spec("Huntress", "Amazon", 8, 1, "Huntress1"),
  spec("Huntress", "Spirit Walker", 8, 2, "Huntress2"),
  spec("Huntress", "Ritualist", 8, 3, "Huntress3"),
  spec("Warrior", "", 6, 0, ""),
  spec("Warrior", "Titan", 6, 1, "Warrior1"),
  spec("Warrior", "Warbringer", 6, 2, "Warrior2"),
  spec("Warrior", "Smith of Kitava", 6, 3, "Warrior3"),
  spec("Mercenary", "", 9, 0, ""),
  spec("Mercenary", "Tactician", 9, 1, "Mercenary1"),
  spec("Mercenary", "Witchhunter", 9, 2, "Mercenary2"),
  spec("Mercenary", "Gemling Legionnaire", 9, 3, "Mercenary3"),
  spec("Druid", "", 11, 0, ""),
  spec("Druid", "Oracle", 11, 1, "Druid1"),
  spec("Druid", "Shaman", 11, 2, "Druid2"),
  spec("Witch", "", 1, 0, ""),
  spec("Witch", "Infernalist", 1, 1, "Witch1"),
  spec("Witch", "Blood Mage", 1, 2, "Witch2"),
  spec("Witch", "Lich", 1, 3, "Witch3"),
  spec("Witch", "Abyssal Lich", 1, 4, "Witch3b"),
  spec("Sorceress", "", 7, 0, ""),
  spec("Sorceress", "Stormweaver", 7, 1, "Sorceress1"),
  spec("Sorceress", "Chronomancer", 7, 2, "Sorceress2"),
  spec("Sorceress", "Disciple of Varashta", 7, 3, "Sorceress3"),
  spec("Monk", "", 10, 0, ""),
  spec("Monk", "Martial Artist", 10, 1, "Monk1"),
  spec("Monk", "Invoker", 10, 2, "Monk2"),
  spec("Monk", "Acolyte of Chayula", 10, 3, "Monk3"),
  spec("Duelist", "", 3, 0, ""),
  spec("Duelist", "Master at Arms", 3, 1, "Duelist1"),
  spec("Duelist", "Knight", 3, 2, "Duelist2"),
  spec("Shadow", "", 4, 0, ""),
  spec("Shadow", "Assassin", 4, 1, "Shadow1"),
  spec("Shadow", "Infiltrator", 4, 2, "Shadow2"),
] as const;

const BASE_SPEC_BY_CLASS_LOWER = new Map<string, Poe2ClassSpec>();
const ASCEND_SPEC_BY_CLASS_AND_ASC_LOWER = new Map<string, Poe2ClassSpec>();
const ASCEND_SPEC_BY_ASC_LOWER = new Map<string, Poe2ClassSpec>();

for (const entry of POE2_CLASS_SPECS) {
  const clsKey = toAsciiLower(entry.className);
  if (entry.ascendancyName.length === 0) {
    BASE_SPEC_BY_CLASS_LOWER.set(clsKey, entry);
  } else {
    const ascKey = toAsciiLower(entry.ascendancyName);
    ASCEND_SPEC_BY_CLASS_AND_ASC_LOWER.set(`${clsKey}::${ascKey}`, entry);
    ASCEND_SPEC_BY_ASC_LOWER.set(ascKey, entry);
  }
}

export type ResolvedPoe2BuildClassSpec =
  | { readonly kind: "none" }
  | { readonly kind: "matched"; readonly spec: Poe2ClassSpec }
  | {
      readonly kind: "invalid_ascendancy";
      readonly className: string;
      readonly ascendClassName: string;
    };

/**
 * Resolve `<Build className="..." ascendClassName="..."/>` against the canonical PoE2 1.0
 * class/ascendancy table. Returns `invalid_ascendancy` whenever a non-empty, non-`"None"`
 * `ascendClassName` cannot be unambiguously matched to `className` (never silently downgrades).
 */
export function resolvePoe2ClassSpecForBuild(
  rawClassName: string | null | undefined,
  rawAscendClassName: string | null | undefined,
): ResolvedPoe2BuildClassSpec {
  const className = rawClassName?.trim() ?? "";
  const ascendClassName = rawAscendClassName?.trim() ?? "";
  const clsKey = toAsciiLower(className);
  const ascKey = toAsciiLower(ascendClassName);
  const hasAscend = ascKey.length > 0 && ascKey !== "none";

  if (hasAscend) {
    if (clsKey.length === 0) {
      const uniqueAsc = ASCEND_SPEC_BY_ASC_LOWER.get(ascKey);
      if (uniqueAsc !== undefined) {
        return { kind: "matched", spec: uniqueAsc };
      }
      return { kind: "invalid_ascendancy", className, ascendClassName };
    }
    const exact = ASCEND_SPEC_BY_CLASS_AND_ASC_LOWER.get(`${clsKey}::${ascKey}`);
    if (exact !== undefined) {
      return { kind: "matched", spec: exact };
    }
    return { kind: "invalid_ascendancy", className, ascendClassName };
  }

  if (clsKey.length === 0) {
    return { kind: "none" };
  }
  const baseSpec = BASE_SPEC_BY_CLASS_LOWER.get(clsKey);
  if (baseSpec !== undefined) {
    return { kind: "matched", spec: baseSpec };
  }
  return { kind: "none" };
}
