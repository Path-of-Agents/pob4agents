// SPDX-License-Identifier: GPL-3.0-only
import {
  isLuaTable,
  type LuaTableValue,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  orderedLuaTableValues,
} from "../lua/lua_reader.js";
import type {
  Tree10Ascendancy,
  Tree10Class,
  Tree10Connection,
  Tree10Group,
  Tree10Node,
  Tree10NodeOption,
  Tree10UnlockConstraint,
  Tree10VariantRequirement,
} from "./types.js";

const PLACEHOLDER_CLASSES: readonly Tree10Class[] = [
  { integerId: 0, name: "Marauder", base_str: 15, base_dex: 7, base_int: 7, ascendancies: [] },
  { integerId: 5, name: "Templar", base_str: 11, base_dex: 7, base_int: 11, ascendancies: [] },
];

const RE_BLIGHTED_NODE_OVERLAY =
  /BlightedNotableFrame|anointpassiveskillscreenframe|deliriumpassiveskillscreenjewelsocket|voicesjewelframe/i;

function hasBlightedNodeOverlay(raw: LuaValue | undefined): boolean {
  if (typeof raw === "string") {
    return RE_BLIGHTED_NODE_OVERLAY.test(raw);
  }
  if (!isLuaTable(raw)) return false;
  for (const v of raw.array) {
    if (typeof v === "string" && RE_BLIGHTED_NODE_OVERLAY.test(v)) return true;
  }
  for (const v of Object.values(raw.entries)) {
    if (typeof v === "string" && RE_BLIGHTED_NODE_OVERLAY.test(v)) return true;
  }
  return false;
}

const NODE_BOOL_KEYS = [
  "isAscendancyStart",
  "isNotable",
  "isKeystone",
  "isJewelSocket",
  "containJewelSocket",
  "noRadius",
  "sinister",
  "isMastery",
  "isOnlyImage",
  "isBlighted",
  "isProxy",
  "isAttribute",
  "isFreeAllocate",
  "isQuestFlagNode",
  "isQuestReward",
  "isOnlyWeaponSet",
  "isHideConnection",
  "applyToArmour",
  "isSwitchable",
  "isMultipleChoice",
  "isMultipleChoiceOption",
  "isMultipleChoiceVariant",
  "isSkillOverride",
] as const;

type NodeBoolKey = (typeof NODE_BOOL_KEYS)[number];

export const readNumList = (val: LuaValue | undefined): number[] =>
  isLuaTable(val)
    ? orderedLuaTableValues(val).filter(
        (x): x is number => typeof x === "number" && Number.isFinite(x),
      )
    : [];

export const readStrList = (val: LuaValue | undefined): string[] =>
  isLuaTable(val)
    ? orderedLuaTableValues(val).filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];

function parseOptionTable(tbl: LuaTableValue): Tree10NodeOption {
  const e = tbl.entries;
  const id = luaNumber(e.id);
  const effectId = luaNumber(e.effectId);
  const name = luaString(e.name);
  const ascendancyName = luaString(e.ascendancyName);
  const stats = readStrList(e.stats);
  return {
    ...(id !== undefined && Number.isInteger(id) ? { id } : {}),
    ...(effectId !== undefined && Number.isInteger(effectId) ? { effectId } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(ascendancyName !== undefined ? { ascendancyName } : {}),
    ...(stats.length > 0 ? { stats } : {}),
  };
}

function parseNodeOptions(raw: LuaValue | undefined): {
  readonly attributeOptions?: readonly Tree10NodeOption[];
  readonly switchOptions?: ReadonlyMap<string, Tree10NodeOption>;
} {
  if (!isLuaTable(raw)) return {};
  const keys = Object.keys(raw.entries);
  if (raw.array.length > 0 || (keys.length > 0 && keys.every((k) => /^\d+$/.test(k)))) {
    const opts = orderedLuaTableValues(raw).filter(isLuaTable).map(parseOptionTable);
    return opts.length > 0 ? { attributeOptions: opts } : {};
  }
  const map = new Map<string, Tree10NodeOption>();
  for (const k of keys.sort()) {
    const v = raw.entries[k];
    if (isLuaTable(v)) map.set(k, parseOptionTable(v));
  }
  return map.size > 0 ? { switchOptions: map } : {};
}

export function parseUpstreamClasses(raw: LuaValue | undefined): Tree10Class[] {
  if (!isLuaTable(raw)) return [];
  const byId = new Map<number, Tree10Class>();
  for (const item of orderedLuaTableValues(raw)) {
    if (!isLuaTable(item)) continue;
    const e = item.entries;
    const name = luaString(e.name);
    const integerId = luaNumber(e.integerId);
    if (name === undefined || integerId === undefined) continue;
    const ascendancies: Tree10Ascendancy[] = [];
    if (isLuaTable(e.ascendancies)) {
      for (const ascVal of orderedLuaTableValues(e.ascendancies)) {
        if (!isLuaTable(ascVal)) continue;
        const ae = ascVal.entries;
        const ascName = luaString(ae.name);
        if (!ascName) continue;
        ascendancies.push({
          id: luaString(ae.id) ?? ascName,
          internalId: luaString(ae.internalId) ?? ascName,
          name: ascName,
        });
      }
    }
    const id = Math.trunc(integerId);
    byId.set(id, {
      integerId: id,
      name,
      base_str: luaNumber(e.base_str) ?? 0,
      base_dex: luaNumber(e.base_dex) ?? 0,
      base_int: luaNumber(e.base_int) ?? 0,
      ascendancies,
    });
  }
  for (const placeholder of PLACEHOLDER_CLASSES) {
    if (!byId.has(placeholder.integerId)) byId.set(placeholder.integerId, placeholder);
  }
  return [...byId.values()].sort((a, b) => a.integerId - b.integerId);
}

export function parseUpstreamGroups(raw: LuaValue | undefined): Tree10Group[] {
  if (!isLuaTable(raw)) return [];
  const groups: Tree10Group[] = [];
  for (const [k, val] of Object.entries(raw.entries)) {
    if (!/^\d+$/.test(k) || !isLuaTable(val)) continue;
    const e = val.entries;
    groups.push({
      id: Number.parseInt(k, 10),
      x: luaNumber(e.x) ?? 0,
      y: luaNumber(e.y) ?? 0,
      orbits: readNumList(e.orbits),
      nodes: readNumList(e.nodes),
      ...(luaBoolean(e.isProxy) === true ? { isProxy: true } : {}),
    });
  }
  return groups.sort((a, b) => a.id - b.id);
}

function parseConstraints(e: Readonly<Record<string, LuaValue>>): {
  readonly unlockConstraint?: Tree10UnlockConstraint;
  readonly variantRequirement?: Tree10VariantRequirement;
} {
  let unlockConstraint: Tree10UnlockConstraint | undefined;
  if (isLuaTable(e.unlockConstraint)) {
    const asc = luaString(e.unlockConstraint.entries.ascendancy);
    const nodes = readNumList(e.unlockConstraint.entries.nodes);
    if (asc !== undefined || nodes.length > 0) {
      unlockConstraint = { ...(asc !== undefined ? { ascendancy: asc } : {}), nodes };
    }
  }
  let variantRequirement: Tree10VariantRequirement | undefined;
  if (isLuaTable(e.variantRequirement)) {
    const nodeId = luaNumber(e.variantRequirement.entries.nodeId);
    const effectId = luaNumber(e.variantRequirement.entries.effectId);
    if (nodeId !== undefined && Number.isInteger(nodeId) && nodeId > 0) {
      variantRequirement = {
        nodeId,
        ...(effectId !== undefined && Number.isInteger(effectId) && effectId > 0
          ? { effectId }
          : {}),
      };
    }
  }
  return {
    ...(unlockConstraint ? { unlockConstraint } : {}),
    ...(variantRequirement ? { variantRequirement } : {}),
  };
}

export function parseUpstreamNode(skill: number, tbl: LuaTableValue): Tree10Node {
  const e = tbl.entries;
  const connections: Tree10Connection[] = isLuaTable(e.connections)
    ? orderedLuaTableValues(e.connections)
        .filter(isLuaTable)
        .flatMap((c) => {
          const cid = luaNumber(c.entries.id);
          return cid !== undefined && Number.isInteger(cid) && cid > 0
            ? [{ id: cid, orbit: luaNumber(c.entries.orbit) ?? 0 }]
            : [];
        })
    : [];
  const flags: Partial<Record<NodeBoolKey, true>> = {};
  for (const key of NODE_BOOL_KEYS) {
    if (luaBoolean(e[key]) === true) flags[key] = true;
  }
  if (hasBlightedNodeOverlay(e.nodeOverlay)) {
    flags.isBlighted = true;
  }
  const classesStart = readStrList(e.classesStart);
  const stringId = luaString(e.stringId)?.trim();
  const ascendancyName = luaString(e.ascendancyName)?.trim();
  const aliasPassiveSocket = luaString(e.aliasPassiveSocket)?.trim();
  const group = luaNumber(e.group);
  const orbit = luaNumber(e.orbit);
  const orbitIndex = luaNumber(e.orbitIndex);
  return {
    skill,
    name: luaString(e.name) ?? "",
    ...(stringId ? { stringId } : {}),
    stats: readStrList(e.stats),
    ...(group !== undefined ? { group: Math.trunc(group) } : {}),
    ...(orbit !== undefined ? { orbit: Math.trunc(orbit) } : {}),
    ...(orbitIndex !== undefined ? { orbitIndex: Math.trunc(orbitIndex) } : {}),
    connections,
    ...(classesStart.length > 0 ? { classesStart } : {}),
    ...(ascendancyName ? { ascendancyName } : {}),
    ...(aliasPassiveSocket ? { aliasPassiveSocket } : {}),
    ...flags,
    ...parseConstraints(e),
    ...parseNodeOptions(e.options),
  };
}
