// SPDX-License-Identifier: GPL-3.0-only
import {
  extractLuaTableBody,
  forEachLuaIdBlock,
  forEachLuaKeyedBlock,
  luaTopLevelFields,
  type NodeUnlockConstraint,
  parseLuaIntTable,
  unescapeLuaString,
} from "@pob4agents/game-data";

/** `name = value` or `["name"] = value` at the top level of a node block. */
function luaField(name: string, value: string): RegExp {
  return new RegExp(`(?:\\[\\s*"${name}"\\s*\\]|\\b${name}\\b)\\s*=\\s*${value}`);
}

const NUM = "(-?\\d+(?:\\.\\d+)?)";
const STR = '"((?:\\\\[\\s\\S]|[^"\\\\])*)"';
const TRUE = "true\\b";

const RE_NAME = luaField("name", STR);
const RE_STRING_ID = luaField("stringId", STR);
const RE_ASC_NAME = luaField("ascendancyName", STR);
const RE_UNLOCK_ASC = luaField("ascendancy", STR);
const RE_VR_NODE_ID = luaField("nodeId", NUM);
const RE_VR_EFFECT_ID = luaField("effectId", NUM);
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
const RE_CONTAIN_JEWEL_SOCKET = luaField("containJewelSocket", TRUE);
const RE_NO_RADIUS = luaField("noRadius", TRUE);
const RE_IS_ASC_START = luaField("isAscendancyStart", TRUE);
const RE_IS_MULTIPLE_CHOICE = luaField("isMultipleChoice", TRUE);
const RE_IS_MULTIPLE_CHOICE_OPTION = luaField("isMultipleChoiceOption", TRUE);
const RE_IS_MULTIPLE_CHOICE_VARIANT = luaField("isMultipleChoiceVariant", TRUE);
const RE_IS_BLIGHTED = luaField("isBlighted", TRUE);
const RE_IS_ATTRIBUTE = luaField("isAttribute", TRUE);
const RE_IS_FREE_ALLOCATE = luaField("isFreeAllocate", TRUE);
const RE_IS_QUEST_REWARD = luaField("isQuestReward", TRUE);
const RE_IS_ONLY_WEAPON_SET = luaField("isOnlyWeaponSet", TRUE);
const RE_IS_HIDE_CONNECTION = luaField("isHideConnection", TRUE);
const RE_IS_SWITCHABLE = luaField("isSwitchable", TRUE);
const RE_OPTION_ID = luaField("id", NUM);
const RE_BLIGHTED_OVERLAY =
  /BlightedNotableFrame|anointpassiveskillscreenframe|deliriumpassiveskillscreenjewelsocket|voicesjewelframe/i;
// tree.lua stores each edge as `[i]={ id=N, orbit=K }`; only `id` is a node id.
const RE_CONNECTION_ID = /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*(\d+)/g;
const RE_QUOTED = /"((?:\\[\s\S]|[^"\\])*)"/g;

export interface TreeLuaNodeOption {
  readonly id?: number | undefined;
  readonly effectId?: number | undefined;
  readonly name: string;
  readonly stats: readonly string[];
}

/**
 * One class/ascendancy-keyed entry inside a PoE2 1.0 `isSwitchable = true` node's `options` table.
 * Omitted fields (`name`, `stats`, `ascendancyName`) inherit from the base node, matching
 * PoB2 `PassiveTree.lua` (`setmetatable(switchNode, { __index = node })`).
 */
export interface TreeLuaClassOption {
  readonly id?: number | undefined;
  readonly name?: string | undefined;
  readonly ascendancyName?: string | undefined;
  readonly stats?: readonly string[] | undefined;
}

export interface TreeNodeSwitchContext {
  readonly className?: string | undefined;
  readonly ascendClassName?: string | undefined;
}

export interface ResolvedSwitchableNodeFields {
  readonly name: string;
  readonly stats: readonly string[];
  readonly ascendancyName: string;
  readonly optionId?: number | undefined;
  readonly switched: boolean;
}

/** One `nodes[id]` entry of PoB2 `TreeData/<ver>/tree.lua`, as written there. */
export interface TreeLuaNode {
  readonly id: number;
  /** Trimmed; empty when absent. */
  readonly name: string;
  /** Internal `stringId` (e.g. `passive_keystone_withering_disintegration`); empty when absent. */
  readonly stringId: string;
  /** Trimmed; empty for a node outside every ascendancy. */
  readonly ascendancyName: string;
  readonly isOnlyImage: boolean;
  readonly isMastery: boolean;
  readonly isNotable: boolean;
  readonly isKeystone: boolean;
  /** The `isJewelSocket` flag only; `jewelSlots` membership is the caller's to add. */
  readonly isJewelSocket: boolean;
  /** True on ascendancy/hybrid nodes that host a jewel socket (e.g. `#17788` Crystalline Phylactery). */
  readonly containJewelSocket: boolean;
  /** True on alias/special jewel sockets that cannot host radius jewels (e.g. Sinister Jewel Socket, Zarokh's Gift). */
  readonly noRadius?: boolean | undefined;
  readonly isAscendancyStart: boolean;
  readonly isMultipleChoice: boolean;
  readonly isMultipleChoiceOption: boolean;
  readonly isMultipleChoiceVariant: boolean;
  /** True for anoint-only / disconnected blighted notables or sinister sockets (both `isBlighted=true` and `BlightedNotableFrameAllocated` overlay). */
  readonly isBlighted: boolean;
  readonly isAttribute: boolean;
  readonly isFreeAllocate: boolean;
  /** True for PoE2 1.0 (`v0.27.0`) permanent campaign/logbook quest reward passive nodes. */
  readonly isQuestReward: boolean;
  /** True for nodes that can ONLY be allocated to weapon sets (`WS1..WS3`, never `shared/allocMode=0`). */
  readonly isOnlyWeaponSet: boolean;
  /** True for nodes whose visual/logical tree connection edge is hidden (not a normal routing edge). */
  readonly isHideConnection: boolean;
  /** True for PoE2 1.0 nodes that swap name/stats/ascendancy by character class or ascendancy (`options[className|ascendName]`). */
  readonly isSwitchable: boolean;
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
  /** Quoted stat lines from nested `options` entries (e.g. PoE2 1.0 switchable ascendancy nodes). */
  readonly optionStats?: readonly string[] | undefined;
  /** Structured numeric-indexed `options` entries (e.g. variant quest reward / warband choices). */
  readonly options?: readonly TreeLuaNodeOption[] | undefined;
  /** Structured class/ascendancy-keyed `options` entries (e.g. PoE2 1.0 `isSwitchable` starting/ascendancy nodes). */
  readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  /** Optional PoE2 1.0 conditional unlock constraint (`unlockConstraint`). */
  readonly unlockConstraint?: NodeUnlockConstraint | undefined;
}

function readNumber(re: RegExp, block: string): number | null {
  const raw = re.exec(block)?.[1];
  return raw === undefined ? null : Number.parseFloat(raw);
}

function readString(re: RegExp, block: string): string {
  const raw = re.exec(block)?.[1];
  return raw === undefined ? "" : unescapeLuaString(raw).trim();
}

function readQuoted(body: string | null): string[] {
  if (body === null) return [];
  const out: string[] = [];
  for (const m of body.matchAll(RE_QUOTED)) {
    const name = unescapeLuaString(m[1] ?? "").trim();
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

function readPositiveIntField(re: RegExp, block: string): number | undefined {
  const n = readNumber(re, block);
  return n !== null && Number.isInteger(n) && n > 0 ? n : undefined;
}

function readOptionalString(re: RegExp, block: string): string | undefined {
  const raw = re.exec(block)?.[1];
  return raw === undefined ? undefined : unescapeLuaString(raw).trim();
}

function readNodeOptions(entry: string): {
  readonly options: readonly TreeLuaNodeOption[];
  readonly classOptions: ReadonlyMap<string, TreeLuaClassOption>;
  readonly optionStats: readonly string[];
} {
  const optionsBody = extractLuaTableBody(entry, "options");
  if (optionsBody === null) {
    return { options: [], classOptions: new Map(), optionStats: [] };
  }
  const options: TreeLuaNodeOption[] = [];
  const classOptions = new Map<string, TreeLuaClassOption>();
  const optionStats: string[] = [];
  forEachLuaKeyedBlock(optionsBody, (entryKey, optEntry) => {
    const optTop = luaTopLevelFields(optEntry);
    const idVal = readPositiveIntField(RE_OPTION_ID, optTop);
    const statsBody = extractLuaTableBody(optEntry, "stats");
    const stats = readQuoted(statsBody);
    for (const line of stats) {
      optionStats.push(line);
    }
    if (entryKey.kind === "int") {
      const effectId = readPositiveIntField(RE_VR_EFFECT_ID, optTop);
      const name = readString(RE_NAME, optTop);
      if (name.length > 0 || stats.length > 0 || effectId !== undefined || idVal !== undefined) {
        options.push({
          ...(idVal !== undefined ? { id: idVal } : {}),
          ...(effectId !== undefined ? { effectId } : {}),
          name,
          stats,
        });
      }
      return;
    }
    const keyName = (entryKey.quoted ? unescapeLuaString(entryKey.rawKey) : entryKey.rawKey).trim();
    if (keyName.length === 0) {
      return;
    }
    const name = readOptionalString(RE_NAME, optTop);
    const ascendancyName = readOptionalString(RE_ASC_NAME, optTop);
    const hasStatsTable = statsBody !== null;
    if (
      idVal !== undefined ||
      name !== undefined ||
      (ascendancyName !== undefined && ascendancyName.length > 0) ||
      hasStatsTable
    ) {
      classOptions.set(keyName, {
        ...(idVal !== undefined ? { id: idVal } : {}),
        ...(name !== undefined ? { name } : {}),
        ...(ascendancyName !== undefined && ascendancyName.length > 0 ? { ascendancyName } : {}),
        ...(hasStatsTable ? { stats } : {}),
      });
    }
  });
  return { options, classOptions, optionStats };
}

function lookupClassOption(
  classOptions: ReadonlyMap<string, TreeLuaClassOption>,
  rawKey: string | undefined,
): TreeLuaClassOption | undefined {
  if (rawKey === undefined) return undefined;
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === "none" || lower === "unknown") return undefined;
  const exact = classOptions.get(trimmed);
  if (exact !== undefined) return exact;
  for (const [k, v] of classOptions.entries()) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

/**
 * Resolve effective display name, stats, and ascendancy for a PoE2 1.0 `isSwitchable` node.
 * Mirrors PoB2 `PassiveSpec.lua:1669-1677` (`options[curClassName]` first, then
 * `options[curAscendClassName]`, falling back to base node fields via `__index = node`).
 */
export function resolveSwitchableNodeFields(
  node: {
    readonly name: string;
    readonly stats: readonly string[];
    readonly ascendancyName?: string | undefined;
    readonly isSwitchable?: boolean | undefined;
    readonly classOptions?: ReadonlyMap<string, TreeLuaClassOption> | undefined;
  },
  context?: TreeNodeSwitchContext | undefined,
): ResolvedSwitchableNodeFields {
  const baseAsc = node.ascendancyName ?? "";
  if (
    node.isSwitchable !== true ||
    node.classOptions === undefined ||
    node.classOptions.size === 0 ||
    context === undefined
  ) {
    return {
      name: node.name,
      stats: node.stats,
      ascendancyName: baseAsc,
      switched: false,
    };
  }
  const matched =
    lookupClassOption(node.classOptions, context.className) ??
    lookupClassOption(node.classOptions, context.ascendClassName);
  if (matched === undefined) {
    return {
      name: node.name,
      stats: node.stats,
      ascendancyName: baseAsc,
      switched: false,
    };
  }
  return {
    name: matched.name !== undefined ? matched.name : node.name,
    stats: matched.stats !== undefined ? matched.stats : node.stats,
    ascendancyName:
      matched.ascendancyName !== undefined && matched.ascendancyName.length > 0
        ? matched.ascendancyName
        : baseAsc,
    ...(matched.id !== undefined ? { optionId: matched.id } : {}),
    switched: true,
  };
}

function readUnlockConstraint(entry: string): NodeUnlockConstraint | undefined {
  const body = extractLuaTableBody(entry, "unlockConstraint");
  let ascendancy: string | undefined;
  const nodes: number[] = [];
  if (body !== null) {
    const top = luaTopLevelFields(body);
    const rawAsc = readString(RE_UNLOCK_ASC, top);
    ascendancy = rawAsc.length > 0 && rawAsc.toLowerCase() !== "none" ? rawAsc : undefined;
    const nodesBody = extractLuaTableBody(body, "nodes");
    const seen = new Set<number>();
    if (nodesBody !== null) {
      const parsed = parseLuaIntTable(nodesBody);
      for (const luaIdx of [...parsed.keys()].sort((a, b) => a - b)) {
        const nid = parsed.get(luaIdx);
        if (nid !== undefined && Number.isInteger(nid) && nid > 0 && !seen.has(nid)) {
          seen.add(nid);
          nodes.push(nid);
        }
      }
    }
  }
  const vrBody = extractLuaTableBody(entry, "variantRequirement");
  let variantRequirement: NodeUnlockConstraint["variantRequirement"];
  if (vrBody !== null) {
    const vrTop = luaTopLevelFields(vrBody);
    const nodeId = readPositiveIntField(RE_VR_NODE_ID, vrTop);
    if (nodeId !== undefined) {
      const effectId = readPositiveIntField(RE_VR_EFFECT_ID, vrTop);
      variantRequirement = effectId !== undefined ? { nodeId, effectId } : { nodeId };
    }
  }
  if (ascendancy === undefined && nodes.length === 0 && variantRequirement === undefined) {
    return undefined;
  }
  return {
    ...(ascendancy !== undefined ? { ascendancy } : {}),
    nodes,
    ...(variantRequirement !== undefined ? { variantRequirement } : {}),
  };
}

/** Parse one `[id] = { ... }` node block from PoB2 `tree.lua` into a `TreeLuaNode`. */
export function parseTreeLuaNodeBlock(id: number, entry: string): TreeLuaNode {
  const block = luaTopLevelFields(entry);
  const classesStartBody = extractLuaTableBody(entry, "classesStart");
  const { options, classOptions, optionStats } = readNodeOptions(entry);
  const unlockConstraint = readUnlockConstraint(entry);
  const nodeOverlayBody = extractLuaTableBody(entry, "nodeOverlay");
  const isBlighted =
    RE_IS_BLIGHTED.test(block) ||
    (nodeOverlayBody !== null && RE_BLIGHTED_OVERLAY.test(nodeOverlayBody));
  return {
    id,
    name: readString(RE_NAME, block),
    stringId: readString(RE_STRING_ID, block),
    ascendancyName: readString(RE_ASC_NAME, block),
    isOnlyImage: RE_IS_ONLY_IMAGE.test(block),
    isMastery: RE_IS_MASTERY.test(block),
    isNotable: RE_IS_NOTABLE.test(block),
    isKeystone: RE_IS_KEYSTONE.test(block),
    isJewelSocket: RE_IS_JEWEL_SOCKET.test(block),
    containJewelSocket: RE_CONTAIN_JEWEL_SOCKET.test(block),
    ...(RE_NO_RADIUS.test(block) ? { noRadius: true } : {}),
    isAscendancyStart: RE_IS_ASC_START.test(block),
    isMultipleChoice: RE_IS_MULTIPLE_CHOICE.test(block),
    isMultipleChoiceOption: RE_IS_MULTIPLE_CHOICE_OPTION.test(block),
    isMultipleChoiceVariant: RE_IS_MULTIPLE_CHOICE_VARIANT.test(block),
    isBlighted,
    isAttribute: RE_IS_ATTRIBUTE.test(block),
    isFreeAllocate: RE_IS_FREE_ALLOCATE.test(block),
    isQuestReward: RE_IS_QUEST_REWARD.test(block),
    isOnlyWeaponSet: RE_IS_ONLY_WEAPON_SET.test(block),
    isHideConnection: RE_IS_HIDE_CONNECTION.test(block),
    isSwitchable: RE_IS_SWITCHABLE.test(block),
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
    ...(optionStats.length > 0 ? { optionStats } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(classOptions.size > 0 ? { classOptions } : {}),
    ...(unlockConstraint !== undefined ? { unlockConstraint } : {}),
  };
}

/** Every node of a `tree.lua` text, in file order; empty when it has no `nodes` table. */
export function readTreeLuaNodes(treeLuaText: string): TreeLuaNode[] {
  const nodesBody = extractLuaTableBody(treeLuaText, "nodes", { topLevelReturn: true });
  const nodes: TreeLuaNode[] = [];
  if (nodesBody === null) return nodes;
  forEachLuaIdBlock(nodesBody, (id, entry) => {
    nodes.push(parseTreeLuaNodeBlock(id, entry));
  });
  return nodes;
}

function compactAsciiAlnum(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122)) {
      out += text.charAt(i);
    } else if (c >= 65 && c <= 90) {
      out += String.fromCharCode(c + 32);
    }
  }
  return out;
}

/**
 * Extract canonical English passive names keyed by lowercased `stringId` and compact
 * `passive_keystone_*` / `passive_notable_*` / `deliriumanoint_*` aliases from `tree.lua`
 * (works on both full engine `tree.lua` and slim `tree_1_0.lua.gz` without `stringId`).
 */
export function parsePassiveNamesByStringIdFromLua(treeLuaText: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of readTreeLuaNodes(treeLuaText)) {
    if (node.name.length === 0 || (!node.isKeystone && !node.isNotable)) {
      continue;
    }
    if (node.stringId.length > 0) {
      out.set(node.stringId.toLowerCase(), node.name);
    }
    const compact = compactAsciiAlnum(node.name);
    if (compact.length === 0) {
      continue;
    }
    if (node.isKeystone) {
      const k = `passive_keystone_${compact}`;
      if (!out.has(k)) out.set(k, node.name);
    } else if (node.isNotable) {
      const n = `passive_notable_${compact}`;
      const a = `deliriumanoint_${compact}`;
      if (!out.has(n)) out.set(n, node.name);
      if (!out.has(a)) out.set(a, node.name);
    }
  }
  return out;
}
