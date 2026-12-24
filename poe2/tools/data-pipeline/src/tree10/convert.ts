// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray } from "../types.js";
import {
  type ConvertedTree10,
  cleanTreeText,
  parseIntId,
  readBool,
  readCleanStats,
  readInt,
  readNum,
  readStr,
  type Tree10Ascendancy,
  type Tree10Class,
  type Tree10Connection,
  type Tree10Group,
  type Tree10Node,
  type Tree10NodeOption,
  type Tree10SkillOverride,
  type Tree10UnlockConstraint,
  type Tree10VariantEffect,
} from "./types.js";

interface RawOverrideEntry {
  readonly skill: number;
  readonly name: string;
  readonly ascendancyId: string | undefined;
  readonly isNotable: boolean;
  readonly stats: readonly string[];
  readonly grantedSkillName: string | undefined;
}

interface ParsedClassesBundle {
  readonly classes: Tree10Class[];
  readonly classNameByIndex: Map<number, string>;
  readonly ascendancyIdToName: Map<string, string>;
  readonly classOverridePairs: Map<number, Map<string, number>>;
  readonly ascOverridePairs: Map<number, Map<string, number>>;
  readonly ascSharedBaseMap: Map<string, string[]>;
}

function parseSkillOverrides(rawRoot: Record<string, unknown>): Map<number, RawOverrideEntry> {
  const out = new Map<number, RawOverrideEntry>();
  const rawOverrides = Object.hasOwn(rawRoot, "skillOverrides") ? rawRoot.skillOverrides : null;
  if (!isRecord(rawOverrides)) {
    return out;
  }
  for (const [key, val] of Object.entries(rawOverrides)) {
    if (!isRecord(val)) {
      continue;
    }
    const skill = readInt(val, "skill") ?? parseIntId(key);
    if (skill === null) {
      continue;
    }
    const grantedRaw = Object.hasOwn(val, "grantedSkill") ? val.grantedSkill : null;
    const grantedSkillName = isRecord(grantedRaw)
      ? (readStr(grantedRaw, "baseType") ?? readStr(grantedRaw, "typeLine"))
      : undefined;
    out.set(skill, {
      skill,
      name: cleanTreeText(readStr(val, "name") ?? ""),
      ascendancyId: readStr(val, "ascendancyId"),
      isNotable: readBool(val, "isNotable"),
      stats: readCleanStats(Object.hasOwn(val, "stats") ? val.stats : null),
      grantedSkillName:
        grantedSkillName !== undefined && grantedSkillName.length > 0
          ? cleanTreeText(grantedSkillName)
          : undefined,
    });
  }
  return out;
}

function addOverridePair(
  target: Map<number, Map<string, number>>,
  baseNodeId: number,
  ownerName: string,
  overrideSkillId: number,
): void {
  let inner = target.get(baseNodeId);
  if (inner === undefined) {
    inner = new Map<string, number>();
    target.set(baseNodeId, inner);
  }
  inner.set(ownerName, overrideSkillId);
}

function parseClasses(rawRoot: Record<string, unknown>): ParsedClassesBundle {
  const rawClasses = Object.hasOwn(rawRoot, "classes") ? rawRoot.classes : null;
  if (!isUnknownArray(rawClasses) || rawClasses.length === 0) {
    throw new Error("GGG 1.0 tree data.json is missing a non-empty 'classes' array.");
  }

  const classes: Tree10Class[] = [];
  const classNameByIndex = new Map<number, string>();
  const ascendancyIdToName = new Map<string, string>();
  const classOverridePairs = new Map<number, Map<string, number>>();
  const ascOverridePairs = new Map<number, Map<string, number>>();
  const ascSharedBaseMap = new Map<string, string[]>();

  for (let idx = 0; idx < rawClasses.length; idx += 1) {
    const entry = rawClasses[idx];
    if (!isRecord(entry)) continue;
    const name = (readStr(entry, "name") ?? "").trim();
    if (name.length === 0) continue;
    classNameByIndex.set(idx, name);

    const clsOvr = Object.hasOwn(entry, "overridePairs") ? entry.overridePairs : null;
    if (isRecord(clsOvr)) {
      for (const [rawBase, rawTarget] of Object.entries(clsOvr)) {
        const baseId = parseIntId(rawBase);
        const ovrId = parseIntId(rawTarget);
        if (baseId !== null && ovrId !== null) {
          addOverridePair(classOverridePairs, baseId, name, ovrId);
        }
      }
    }

    const ascendancies: Tree10Ascendancy[] = [];
    const rawAscs = Object.hasOwn(entry, "ascendancies") ? entry.ascendancies : null;
    if (isUnknownArray(rawAscs)) {
      for (const ascRaw of rawAscs) {
        if (!isRecord(ascRaw)) continue;
        const internalId = (readStr(ascRaw, "id") ?? "").trim();
        const ascName = (readStr(ascRaw, "name") ?? "").trim();
        if (internalId.length === 0 || ascName.length === 0) continue;
        ascendancyIdToName.set(internalId, ascName);
        ascendancies.push({ id: ascName, internalId, name: ascName });

        const ascOvr = Object.hasOwn(ascRaw, "overridePairs") ? ascRaw.overridePairs : null;
        if (isRecord(ascOvr)) {
          for (const [rawBase, rawTarget] of Object.entries(ascOvr)) {
            const baseId = parseIntId(rawBase);
            const ovrId = parseIntId(rawTarget);
            if (baseId !== null && ovrId !== null) {
              addOverridePair(ascOverridePairs, baseId, ascName, ovrId);
            }
          }
          const baseAscId = internalId.replace(/[a-z]+$/i, "");
          if (baseAscId !== internalId && baseAscId.length > 0) {
            const list = ascSharedBaseMap.get(baseAscId) ?? [];
            list.push(ascName);
            ascSharedBaseMap.set(baseAscId, list);
          }
        }
      }
    }

    classes.push({
      integerId: idx,
      name,
      base_str: readInt(entry, "base_str") ?? 0,
      base_dex: readInt(entry, "base_dex") ?? 0,
      base_int: readInt(entry, "base_int") ?? 0,
      ascendancies,
    });
  }

  return {
    classes,
    classNameByIndex,
    ascendancyIdToName,
    classOverridePairs,
    ascOverridePairs,
    ascSharedBaseMap,
  };
}

function buildAttributeOptions(
  skillOverrides: ReadonlyMap<number, RawOverrideEntry>,
): readonly Tree10NodeOption[] {
  const byName = new Map<string, RawOverrideEntry>();
  for (const ovr of skillOverrides.values()) {
    if (
      (ovr.name === "Strength" || ovr.name === "Dexterity" || ovr.name === "Intelligence") &&
      ovr.stats.length > 0 &&
      !byName.has(ovr.name)
    ) {
      byName.set(ovr.name, ovr);
    }
  }
  const order = [
    ["Strength", 26297, "+5 to Strength"],
    ["Dexterity", 14927, "+5 to Dexterity"],
    ["Intelligence", 57022, "+5 to Intelligence"],
  ] as const;
  return order.map(([name, fallbackId, fallbackStat]) => {
    const found = byName.get(name);
    return {
      id: found?.skill ?? fallbackId,
      name,
      stats: found && found.stats.length > 0 ? found.stats : [fallbackStat],
    };
  });
}

function buildNodeConnections(
  rawNode: Record<string, unknown>,
  emittedNodeIds: ReadonlySet<number>,
): Tree10Connection[] {
  const byTarget = new Map<number, number>();
  const rawConns = Object.hasOwn(rawNode, "connections") ? rawNode.connections : null;
  if (isUnknownArray(rawConns)) {
    for (const c of rawConns) {
      if (!isRecord(c)) continue;
      const targetId = parseIntId(Object.hasOwn(c, "to") ? c.to : c.id);
      if (targetId === null || !emittedNodeIds.has(targetId)) continue;
      byTarget.set(targetId, readInt(c, "orbit") ?? 0);
    }
  }
  const rawOut = Object.hasOwn(rawNode, "out") ? rawNode.out : null;
  if (isUnknownArray(rawOut)) {
    for (const o of rawOut) {
      const targetId = parseIntId(o);
      if (targetId === null || !emittedNodeIds.has(targetId) || byTarget.has(targetId)) continue;
      byTarget.set(targetId, 0);
    }
  }
  return [...byTarget.entries()].sort((a, b) => a[0] - b[0]).map(([id, orbit]) => ({ id, orbit }));
}

function buildSwitchOptions(
  nodeId: number,
  ascendancyId: string | undefined,
  classesBundle: ParsedClassesBundle,
  skillOverrides: ReadonlyMap<number, RawOverrideEntry>,
): Map<string, Tree10NodeOption> | undefined {
  const out = new Map<string, Tree10NodeOption>();

  const clsPairs = classesBundle.classOverridePairs.get(nodeId);
  if (clsPairs !== undefined) {
    for (const [clsName, ovrId] of clsPairs.entries()) {
      const ovr = skillOverrides.get(ovrId);
      if (ovr !== undefined) {
        out.set(clsName, { id: ovr.skill, name: ovr.name, stats: ovr.stats });
      }
    }
  }

  if (ascendancyId !== undefined) {
    const sharedVariants = classesBundle.ascSharedBaseMap.get(ascendancyId);
    if (sharedVariants !== undefined) {
      const ascPairs = classesBundle.ascOverridePairs.get(nodeId);
      for (const variantAscName of sharedVariants) {
        const ovrId = ascPairs?.get(variantAscName);
        const ovr = ovrId !== undefined ? skillOverrides.get(ovrId) : undefined;
        out.set(
          variantAscName,
          ovr !== undefined
            ? { ascendancyName: variantAscName, id: ovr.skill, name: ovr.name, stats: ovr.stats }
            : { ascendancyName: variantAscName },
        );
      }
    }
  }

  return out.size > 0 ? out : undefined;
}

function parseUnlockConstraint(
  rawNode: Record<string, unknown>,
  emittedNodeIds: ReadonlySet<number>,
  classesBundle: ParsedClassesBundle,
  skillOverrides: ReadonlyMap<number, RawOverrideEntry>,
  referencedOverrideIds: Set<number>,
): Tree10UnlockConstraint | undefined {
  const rawUnlock = Object.hasOwn(rawNode, "unlockConstraint") ? rawNode.unlockConstraint : null;
  if (!isRecord(rawUnlock)) return undefined;
  const rawReqNodes = Object.hasOwn(rawUnlock, "nodes") ? rawUnlock.nodes : null;
  if (!isUnknownArray(rawReqNodes)) return undefined;
  const reqNodes: number[] = [];
  for (const rn of rawReqNodes) {
    const rid = parseIntId(rn);
    if (rid !== null) {
      reqNodes.push(rid);
      if (!emittedNodeIds.has(rid) && skillOverrides.has(rid)) {
        referencedOverrideIds.add(rid);
      }
    }
  }
  if (reqNodes.length === 0) return undefined;
  const rawAsc = readStr(rawUnlock, "ascendancy");
  const mappedAsc =
    rawAsc !== undefined ? (classesBundle.ascendancyIdToName.get(rawAsc) ?? rawAsc) : undefined;
  return { ...(mappedAsc !== undefined ? { ascendancy: mappedAsc } : {}), nodes: reqNodes };
}

function parseVariantEffects(rawNode: Record<string, unknown>): Tree10VariantEffect[] | undefined {
  const rawVariants = Object.hasOwn(rawNode, "variantEffects") ? rawNode.variantEffects : null;
  if (!isUnknownArray(rawVariants) || rawVariants.length === 0) return undefined;
  const out: Tree10VariantEffect[] = [];
  for (const v of rawVariants) {
    if (isRecord(v)) {
      out.push({ stats: readCleanStats(Object.hasOwn(v, "stats") ? v.stats : null) });
    }
  }
  return out.length > 0 ? out : undefined;
}

function convertSingleNode(
  skill: number,
  val: Record<string, unknown>,
  emittedNodeIds: ReadonlySet<number>,
  classesBundle: ParsedClassesBundle,
  skillOverrides: ReadonlyMap<number, RawOverrideEntry>,
  attributeOptions: readonly Tree10NodeOption[],
  referencedOverrideIds: Set<number>,
): Tree10Node {
  const ascId = readStr(val, "ascendancyId");
  const ascendancyName =
    ascId !== undefined ? classesBundle.ascendancyIdToName.get(ascId) : undefined;
  const isAscendancyStart = readBool(val, "isAscendancyStart");
  const rawName = cleanTreeText(readStr(val, "name") ?? "");
  const name = isAscendancyStart && ascendancyName !== undefined ? ascendancyName : rawName;
  const stats = readCleanStats(Object.hasOwn(val, "stats") ? val.stats : null);
  const isNotable = readBool(val, "isNotable");
  const isKeystone = readBool(val, "isKeystone");
  const isJewelSocket = readBool(val, "isJewelSocket");
  const isMastery = readBool(val, "isMastery");
  const isOnlyImage = readBool(val, "isOnlyImage") || isMastery;
  const isGenericAttribute = readBool(val, "isGenericAttribute") || readBool(val, "isAttribute");
  const nodeIdTag = readStr(val, "id") ?? "";
  const isSinister =
    isJewelSocket &&
    (nodeIdTag.startsWith("voices_jewel_slot") ||
      name.toLowerCase().includes("sinister") ||
      name === "Zarokh's Gift");
  const containJewelSocket = isJewelSocket && isNotable && ascendancyName !== undefined;

  let classesStart: string[] | undefined;
  const rawClassStartIdx = Object.hasOwn(val, "classStartIndex") ? val.classStartIndex : null;
  if (isUnknownArray(rawClassStartIdx)) {
    const mapped: string[] = [];
    for (const rawIdx of rawClassStartIdx) {
      const idx = parseIntId(rawIdx);
      const clsName = idx !== null ? classesBundle.classNameByIndex.get(idx) : undefined;
      if (clsName !== undefined) mapped.push(clsName);
    }
    if (mapped.length > 0) classesStart = mapped;
  }

  const unlockConstraint = parseUnlockConstraint(
    val,
    emittedNodeIds,
    classesBundle,
    skillOverrides,
    referencedOverrideIds,
  );
  const variantEffects = parseVariantEffects(val);
  const switchOptions = buildSwitchOptions(skill, ascId, classesBundle, skillOverrides);
  const group = readInt(val, "group");
  const orbit = readInt(val, "orbit");
  const orbitIndex = readInt(val, "orbitIndex");
  const grantedStrength = readInt(val, "grantedStrength");
  const grantedDexterity = readInt(val, "grantedDexterity");
  const grantedIntelligence = readInt(val, "grantedIntelligence");
  const grantedPassivePoints = readInt(val, "grantedPassivePoints");

  return {
    skill,
    name,
    stats,
    ...(group !== undefined ? { group } : {}),
    ...(orbit !== undefined ? { orbit } : {}),
    ...(orbitIndex !== undefined ? { orbitIndex } : {}),
    connections: buildNodeConnections(val, emittedNodeIds),
    ...(classesStart !== undefined ? { classesStart } : {}),
    ...(ascendancyName !== undefined ? { ascendancyName } : {}),
    ...(isAscendancyStart ? { isAscendancyStart: true } : {}),
    ...(isNotable ? { isNotable: true } : {}),
    ...(isKeystone ? { isKeystone: true } : {}),
    ...(isJewelSocket ? { isJewelSocket: true } : {}),
    ...(containJewelSocket ? { containJewelSocket: true } : {}),
    ...(isSinister ? { noRadius: true, sinister: true } : {}),
    ...(isMastery ? { isMastery: true } : {}),
    ...(isOnlyImage ? { isOnlyImage: true } : {}),
    ...(readBool(val, "isBlighted") ? { isBlighted: true } : {}),
    ...(readBool(val, "isProxy") ? { isProxy: true } : {}),
    ...(readBool(val, "isQuestFlagNode") ? { isQuestFlagNode: true } : {}),
    ...(isGenericAttribute ? { isAttribute: true, attributeOptions } : {}),
    ...(switchOptions !== undefined ? { isSwitchable: true, switchOptions } : {}),
    ...(readBool(val, "isMultipleChoice") ? { isMultipleChoice: true } : {}),
    ...(readBool(val, "isMultipleChoiceOption") ? { isMultipleChoiceOption: true } : {}),
    ...(readBool(val, "isMultipleChoiceVariant") ? { isMultipleChoiceVariant: true } : {}),
    ...(grantedStrength ? { grantedStrength } : {}),
    ...(grantedDexterity ? { grantedDexterity } : {}),
    ...(grantedIntelligence ? { grantedIntelligence } : {}),
    ...(grantedPassivePoints ? { grantedPassivePoints } : {}),
    ...(unlockConstraint !== undefined ? { unlockConstraint } : {}),
    ...(variantEffects !== undefined ? { variantEffects } : {}),
  };
}

function convertGroups(
  rawGroupsObj: Record<string, unknown>,
  emittedNodeIds: ReadonlySet<number>,
): Tree10Group[] {
  const groups: Tree10Group[] = [];
  for (const [rawGid, gVal] of Object.entries(rawGroupsObj)) {
    const gid = parseIntId(rawGid);
    if (gid === null || !isRecord(gVal)) continue;
    const x = readNum(gVal, "x");
    const y = readNum(gVal, "y");
    if (x === undefined || y === undefined) continue;
    const orbits: number[] = [];
    const rawOrbits = Object.hasOwn(gVal, "orbits") ? gVal.orbits : null;
    if (isUnknownArray(rawOrbits)) {
      for (const o of rawOrbits) {
        const oi = parseIntId(o);
        if (oi !== null) orbits.push(oi);
      }
    }
    const gNodes: number[] = [];
    const rawGNodes = Object.hasOwn(gVal, "nodes") ? gVal.nodes : null;
    if (isUnknownArray(rawGNodes)) {
      for (const n of rawGNodes) {
        const nid = parseIntId(n);
        if (nid !== null && emittedNodeIds.has(nid)) gNodes.push(nid);
      }
    }
    if (gNodes.length === 0) continue;
    groups.push({
      id: gid,
      x,
      y,
      orbits,
      nodes: gNodes,
      ...(readBool(gVal, "isProxy") ? { isProxy: true } : {}),
    });
  }
  groups.sort((a, b) => a.id - b.id);
  return groups;
}

export function convertGggTree10Data(raw: unknown): ConvertedTree10 {
  if (!isRecord(raw)) {
    throw new Error("GGG 1.0 tree data.json root must be a JSON object.");
  }
  const rawNodesObj = Object.hasOwn(raw, "nodes") ? raw.nodes : null;
  const rawGroupsObj = Object.hasOwn(raw, "groups") ? raw.groups : null;
  if (!isRecord(rawNodesObj) || !isRecord(rawGroupsObj)) {
    throw new Error("GGG 1.0 tree data.json must contain 'nodes' and 'groups' objects.");
  }

  const skillOverridesMap = parseSkillOverrides(raw);
  const classesBundle = parseClasses(raw);
  const attributeOptions = buildAttributeOptions(skillOverridesMap);

  const emittedNodeRecords = new Map<number, Record<string, unknown>>();
  let skippedPlaceholderNodes = 0;

  for (const [key, val] of Object.entries(rawNodesObj)) {
    if (key === "root" || !isRecord(val)) continue;
    const skill = readInt(val, "skill") ?? parseIntId(key);
    if (skill === null) continue;
    const ascId = readStr(val, "ascendancyId");
    if (ascId !== undefined && !classesBundle.ascendancyIdToName.has(ascId)) {
      skippedPlaceholderNodes += 1;
      continue;
    }
    emittedNodeRecords.set(skill, val);
  }

  const emittedNodeIds = new Set<number>(emittedNodeRecords.keys());
  const referencedOverrideIds = new Set<number>();
  const nodes: Tree10Node[] = [];
  let notables = 0;
  let keystones = 0;
  let jewelSockets = 0;
  let unlockConstraintNodes = 0;

  for (const skill of [...emittedNodeRecords.keys()].sort((a, b) => a - b)) {
    const val = emittedNodeRecords.get(skill);
    if (val === undefined) continue;
    const node = convertSingleNode(
      skill,
      val,
      emittedNodeIds,
      classesBundle,
      skillOverridesMap,
      attributeOptions,
      referencedOverrideIds,
    );
    if (node.isNotable) notables += 1;
    if (node.isKeystone) keystones += 1;
    if (node.isJewelSocket) jewelSockets += 1;
    if (node.unlockConstraint !== undefined) unlockConstraintNodes += 1;
    nodes.push(node);
  }

  // Materialize skillOverrides referenced by unlockConstraint.nodes (e.g. Master at Arms warbands
  // 19007 Redblade, 19993 Mutewind, 20051 Brinerot) into `nodes` with their matching variant
  // host group (`orbit = 0, orbitIndex = 0`) so `PassiveSpec:Init` populates `self.nodes[id]` and
  // `PassiveSpec:BuildPathFromNode` never hits a nil index on `self.nodes[nodeId].alloc`, while
  // deliberately omitting `isNotable` so regular tree notable counts (1,326) remain exact.
  const variantHostGroupByAsc = new Map<string, number>();
  for (const node of nodes) {
    if (
      node.isMultipleChoiceVariant &&
      node.ascendancyName !== undefined &&
      node.group !== undefined &&
      !variantHostGroupByAsc.has(node.ascendancyName)
    ) {
      variantHostGroupByAsc.set(node.ascendancyName, node.group);
    }
  }
  const fallbackGroupId = [...Object.keys(rawGroupsObj)]
    .map((k) => parseIntId(k))
    .find((g): g is number => g !== null);

  const materializedOverrides: Tree10SkillOverride[] = [];
  for (const ovrId of [...referencedOverrideIds].sort((a, b) => a - b)) {
    const ovr = skillOverridesMap.get(ovrId);
    if (ovr === undefined) continue;
    const ascName =
      ovr.ascendancyId !== undefined
        ? classesBundle.ascendancyIdToName.get(ovr.ascendancyId)
        : undefined;
    const hostGroup =
      (ascName !== undefined ? variantHostGroupByAsc.get(ascName) : undefined) ?? fallbackGroupId;
    materializedOverrides.push({
      skill: ovr.skill,
      name: ovr.name,
      ...(ascName !== undefined ? { ascendancyName: ascName } : {}),
      ...(ovr.isNotable ? { isNotable: true } : {}),
      stats: ovr.stats,
      ...(ovr.grantedSkillName !== undefined ? { grantedSkillName: ovr.grantedSkillName } : {}),
    });
    nodes.push({
      skill: ovr.skill,
      name: ovr.name,
      stats: ovr.stats,
      ...(hostGroup !== undefined ? { group: hostGroup, orbit: 0, orbitIndex: 0 } : {}),
      connections: [],
      ...(ascName !== undefined ? { ascendancyName: ascName } : {}),
      isMultipleChoiceOption: true,
      isSkillOverride: true,
    });
  }
  nodes.sort((a, b) => a.skill - b.skill);

  const groups = convertGroups(rawGroupsObj, emittedNodeIds);
  const jewelSlots: number[] = [];
  const rawSlots = Object.hasOwn(raw, "jewelSlots") ? raw.jewelSlots : null;
  if (isUnknownArray(rawSlots)) {
    for (const s of rawSlots) {
      const sid = parseIntId(s);
      if (sid !== null) jewelSlots.push(sid);
    }
  }

  const playableClasses = classesBundle.classes.filter((c) => c.ascendancies.length > 0).length;
  const ascendancies = classesBundle.classes.reduce((acc, c) => acc + c.ascendancies.length, 0);

  return {
    tree: readStr(raw, "tree") ?? "Default",
    min_x: readNum(raw, "min_x") ?? -22597,
    max_x: readNum(raw, "max_x") ?? 21814,
    min_y: readNum(raw, "min_y") ?? -18720,
    max_y: readNum(raw, "max_y") ?? 20053,
    classes: classesBundle.classes,
    groups,
    nodes,
    skillOverrides: materializedOverrides,
    jewelSlots,
    summary: {
      totalNodes: nodes.length,
      treeNodes: emittedNodeRecords.size,
      overrideNodes: materializedOverrides.length,
      notables,
      keystones,
      jewelSockets,
      jewelSlots: jewelSlots.length,
      groups: groups.length,
      classes: classesBundle.classes.length,
      playableClasses,
      ascendancies,
      unlockConstraintNodes,
      skippedPlaceholderNodes,
    },
  };
}
