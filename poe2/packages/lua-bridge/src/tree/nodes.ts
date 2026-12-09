// SPDX-License-Identifier: GPL-3.0-only
import { extractLuaTableBody, forEachLuaIdBlock, luaTopLevelFields } from "@pob4agents/core";

/** `name = value` or `["name"] = value` at the top level of a node block. */
function luaField(name: string, value: string): RegExp {
  return new RegExp(`(?:\\[\\s*"${name}"\\s*\\]|\\b${name}\\b)\\s*=\\s*${value}`);
}

const NUM = "(-?\\d+(?:\\.\\d+)?)";
const STR = '"([^"]*)"';
const TRUE = "true\\b";

const RE_NAME = luaField("name", STR);
const RE_ASC_NAME = luaField("ascendancyName", STR);
const RE_X = luaField("x", NUM);
const RE_Y = luaField("y", NUM);
const RE_GROUP = luaField("group", NUM);
const RE_ORBIT = luaField("orbit", NUM);
const RE_ORBIT_INDEX = luaField("orbitIndex", NUM);
const RE_CLASS_START_INDEX = luaField("classStartIndex", NUM);
const RE_IS_ONLY_IMAGE = luaField("isOnlyImage", TRUE);
const RE_IS_MASTERY = luaField("isMastery", TRUE);
const RE_IS_NOTABLE = luaField("isNotable", TRUE);
const RE_IS_KEYSTONE = luaField("isKeystone", TRUE);
const RE_IS_JEWEL_SOCKET = luaField("isJewelSocket", TRUE);
const RE_IS_ASC_START = luaField("isAscendancyStart", TRUE);
const RE_IS_MULTIPLE_CHOICE_OPTION = luaField("isMultipleChoiceOption", TRUE);
// tree.lua stores each edge as `[i]={ id=N, orbit=K }`; only `id` is a node id.
const RE_CONNECTION_ID = /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*(\d+)/g;
const RE_QUOTED = /"([^"]+)"/g;

/** One `nodes[id]` entry of PoB2 `TreeData/<ver>/tree.lua`, as written there. */
export interface TreeLuaNode {
  readonly id: number;
  /** Trimmed; empty when absent. */
  readonly name: string;
  /** Trimmed; empty for a node outside every ascendancy. */
  readonly ascendancyName: string;
  readonly isOnlyImage: boolean;
  readonly isMastery: boolean;
  readonly isNotable: boolean;
  readonly isKeystone: boolean;
  /** The `isJewelSocket` flag only; `jewelSlots` membership is the caller's to add. */
  readonly isJewelSocket: boolean;
  readonly isAscendancyStart: boolean;
  readonly isMultipleChoiceOption: boolean;
  /** A non-blank `classesStart` table. */
  readonly hasClassesStart: boolean;
  /** Trimmed class names quoted in `classesStart`. */
  readonly classesStart: readonly string[];
  readonly classStartIndex: number | null;
  readonly group: number | null;
  readonly orbit: number | null;
  readonly orbitIndex: number | null;
  readonly x: number | null;
  readonly y: number | null;
  /** Node ids in `connections`, in file order. */
  readonly connections: readonly number[];
  /** Quoted stat lines from `stats`, in file order. */
  readonly stats: readonly string[];
}

function readNumber(re: RegExp, block: string): number | null {
  const raw = re.exec(block)?.[1];
  return raw === undefined ? null : Number.parseFloat(raw);
}

function readQuoted(body: string | null): string[] {
  if (body === null) return [];
  const out: string[] = [];
  for (const m of body.matchAll(RE_QUOTED)) {
    const name = (m[1] ?? "").trim();
    if (name.length > 0) out.push(name);
  }
  return out;
}

function readConnections(entry: string): number[] {
  const body = extractLuaTableBody(entry, "connections");
  if (body === null) return [];
  const ids: number[] = [];
  for (const m of body.matchAll(RE_CONNECTION_ID)) {
    ids.push(Number.parseInt(m[1] ?? "", 10));
  }
  return ids;
}

/** Every node of a `tree.lua` text, in file order; empty when it has no `nodes` table. */
export function readTreeLuaNodes(treeLuaText: string): TreeLuaNode[] {
  const nodesBody = extractLuaTableBody(treeLuaText, "nodes", { topLevelReturn: true });
  const nodes: TreeLuaNode[] = [];
  if (nodesBody === null) return nodes;
  forEachLuaIdBlock(nodesBody, (id, entry) => {
    const block = luaTopLevelFields(entry);
    const classesStartBody = extractLuaTableBody(entry, "classesStart");
    nodes.push({
      id,
      name: RE_NAME.exec(block)?.[1]?.trim() ?? "",
      ascendancyName: RE_ASC_NAME.exec(block)?.[1]?.trim() ?? "",
      isOnlyImage: RE_IS_ONLY_IMAGE.test(block),
      isMastery: RE_IS_MASTERY.test(block),
      isNotable: RE_IS_NOTABLE.test(block),
      isKeystone: RE_IS_KEYSTONE.test(block),
      isJewelSocket: RE_IS_JEWEL_SOCKET.test(block),
      isAscendancyStart: RE_IS_ASC_START.test(block),
      isMultipleChoiceOption: RE_IS_MULTIPLE_CHOICE_OPTION.test(block),
      hasClassesStart: classesStartBody !== null && classesStartBody.trim().length > 0,
      classesStart: readQuoted(classesStartBody),
      classStartIndex: readNumber(RE_CLASS_START_INDEX, block),
      group: readNumber(RE_GROUP, block),
      orbit: readNumber(RE_ORBIT, block),
      orbitIndex: readNumber(RE_ORBIT_INDEX, block),
      x: readNumber(RE_X, block),
      y: readNumber(RE_Y, block),
      connections: readConnections(entry),
      stats: readQuoted(extractLuaTableBody(entry, "stats")),
    });
  });
  return nodes;
}
