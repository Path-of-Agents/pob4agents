// SPDX-License-Identifier: GPL-3.0-only

export const POE2_1_0_TREE_VERSION_RE = /^1_\d+/;

export const POE1_ONLY_CLASS_NAMES: ReadonlySet<string> = new Set(["marauder", "templar", "scion"]);
export const POE1_UNRELEASED_CLASS_IDS: ReadonlyMap<number, string> = new Map([
  [0, "Marauder"],
  [5, "Templar"],
]);
export const POE2_1_0_SHARED_CLASS_NAMES: ReadonlyMap<number, string> = new Map([
  [3, "Duelist"],
  [4, "Shadow"],
]);

type BuiltinClassTuple = readonly [number, string, readonly string[]];

/**
 * Official GGG PoE2 1.0.0 playable class & ascendancy table (10 classes / 27 ascendancies),
 * aligned with `assets/data/tree_1_0.lua.gz` (`integerId` and 1-based `ascendancies` order).
 */
const BUILTIN_POE2_1_0_CLASSES: readonly BuiltinClassTuple[] = [
  [1, "Witch", ["Infernalist", "Blood Mage", "Lich", "Abyssal Lich"]],
  [2, "Ranger", ["Deadeye", "Pathfinder"]],
  [3, "Duelist", ["Master at Arms", "Knight"]],
  [4, "Shadow", ["Assassin", "Infiltrator"]],
  [6, "Warrior", ["Titan", "Warbringer", "Smith of Kitava"]],
  [7, "Sorceress", ["Stormweaver", "Chronomancer", "Disciple of Varashta"]],
  [8, "Huntress", ["Amazon", "Spirit Walker", "Ritualist"]],
  [9, "Mercenary", ["Tactician", "Witchhunter", "Gemling Legionnaire"]],
  [10, "Monk", ["Martial Artist", "Invoker", "Acolyte of Chayula"]],
  [11, "Druid", ["Oracle", "Shaman"]],
];

export interface PassiveTreeClassSpec {
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
}

export interface PlayableClassInfo {
  readonly className: string;
  readonly ascendancies: Map<number, string>;
}

export function buildPassiveTreeClassLookup(
  treeVersion: string,
  dynamicSpecs?: readonly PassiveTreeClassSpec[] | undefined,
): {
  readonly playable: Map<number, PlayableClassInfo>;
  readonly unplayableNames: Map<number, string>;
} {
  const playable = new Map<number, PlayableClassInfo>();
  const unplayableNames = new Map<number, string>();

  if (dynamicSpecs !== undefined && dynamicSpecs.length > 0) {
    const grouped = new Map<number, PlayableClassInfo>();
    for (const spec of dynamicSpecs) {
      let entry = grouped.get(spec.classId);
      if (entry === undefined) {
        entry = { className: spec.className, ascendancies: new Map<number, string>() };
        grouped.set(spec.classId, entry);
      }
      if (spec.ascendId > 0 && spec.ascendancyName.trim().length > 0) {
        entry.ascendancies.set(spec.ascendId, spec.ascendancyName.trim());
      }
    }
    for (const [cid, entry] of grouped.entries()) {
      if (entry.ascendancies.size > 0) {
        playable.set(cid, entry);
      } else {
        unplayableNames.set(cid, entry.className);
      }
    }
    return { playable, unplayableNames };
  }

  const allow10Shared = POE2_1_0_TREE_VERSION_RE.test(treeVersion);
  for (const [classId, className, ascList] of BUILTIN_POE2_1_0_CLASSES) {
    if (!allow10Shared && POE2_1_0_SHARED_CLASS_NAMES.has(classId)) {
      unplayableNames.set(classId, className);
      continue;
    }
    const ascendancies = new Map<number, string>();
    for (let i = 0; i < ascList.length; i += 1) {
      const name = ascList[i];
      if (name !== undefined) {
        ascendancies.set(i + 1, name);
      }
    }
    playable.set(classId, { className, ascendancies });
  }
  for (const [cid, name] of POE1_UNRELEASED_CLASS_IDS.entries()) {
    unplayableNames.set(cid, name);
  }
  return { playable, unplayableNames };
}
