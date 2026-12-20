// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { isTruthyEnv, ownValue, POB2_ENV_KEYS } from "@pob4agents/core";
import {
  extractLuaTableBody,
  type NodeUnlockConstraint,
  parseLuaIntTable,
  parseTreeVersionTuple,
  selectLatestTreeVersion,
  splitTopLevelLuaEntries,
} from "@pob4agents/game-data";
import { resolveGameDir } from "../paths.js";
import { parsePassiveNamesByStringIdFromLua, readTreeLuaNodes } from "./nodes.js";
import {
  materializeTree10Overlay,
  probeTree10OverlayAvailability,
  TREE_1_0_VERSION,
} from "./overlay.js";

export {
  type LoadedQuestRewardsDualAbi,
  type LoadTreeQuestRewardOptions,
  loadQuestKeysFromLua,
  loadQuestRewardNodesFromTree,
  loadQuestRewardsDualAbi,
  parseQuestRewardKeysFromLua,
  parseQuestRewardNodesFromTreeLua,
  type QuestRewardKeys,
  type TreeQuestRewardNode,
} from "./quest_rewards.js";

const LUA_INT_ID_RE = /(?:\[\s*"integerId"\s*\]|\bintegerId\b)\s*=\s*(\d+)/;
const LUA_RESPEC_TABLE_RE = /\bgoldRespecPrices\s*=\s*\{/;

const FIELD_STR_RE: Readonly<Record<string, RegExp>> = {
  name: /(?:\[\s*"name"\s*\]|\bname\b)\s*=\s*"([^"]*)"/,
  id: /(?:\[\s*"id"\s*\]|\bid\b)\s*=\s*"([^"]*)"/,
  internalId: /(?:\[\s*"internalId"\s*\]|\binternalId\b)\s*=\s*"([^"]*)"/,
  ascendancyName: /(?:\[\s*"ascendancyName"\s*\]|\bascendancyName\b)\s*=\s*"([^"]*)"/,
};

export interface RuntimeClassEntry {
  readonly className: string;
  readonly ascendancyName: string;
  readonly classId: number;
  readonly ascendId: number;
  readonly ascendancyInternalId: string;
}

export interface TreeNodeMeta {
  readonly nodeId: number;
  readonly name: string;
  readonly ascendancyName: string;
  readonly isAscendancy: boolean;
  readonly isClassStart: boolean;
  readonly isAscendancyStart: boolean;
  readonly isJewelSocket: boolean;
  readonly isKeystone: boolean;
  readonly isNotable: boolean;
  readonly isMastery: boolean;
  readonly unlockConstraint?: NodeUnlockConstraint | undefined;
}

export interface RespecCostEstimate {
  readonly available: boolean;
  readonly currency: "Gold";
  readonly level: number | null;
  readonly unitPrice: number | null;
  readonly normalMultiplier: 1;
  readonly ascendancyMultiplier: 5;
  readonly normalNodesRemoved: number;
  readonly ascendancyNodesRemoved: number;
  readonly skippedStartNodes: number;
  readonly normalGold: number | null;
  readonly ascendancyGold: number | null;
  readonly totalGold: number | null;
  readonly source: string | null;
  readonly reason: string | null;
}

export interface TreeGrantedSkillEntry {
  readonly nodeId: number;
  readonly skillName: string;
  readonly level: number;
}

const TREE_GRANTS_SKILL_RE = /^Grants\s+Skill:\s*(?:Level\s+(\d+)\s+)?(.+)$/i;

export interface TreeLuaLocation {
  readonly version: string;
  readonly filePath: string;
}

export interface FindTreeLuaOptions {
  readonly allowOverlay?: boolean | undefined;
  readonly assetsDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

function matchStrField(block: string, field: keyof typeof FIELD_STR_RE): string {
  const pat = ownValue(FIELD_STR_RE, field);
  if (!pat) {
    return "";
  }
  const m = pat.exec(block);
  return m?.[1]?.trim() ?? "";
}

export function parseJewelSlotsFromLua(treeLuaText: string): Map<number, number> {
  const body = extractLuaTableBody(treeLuaText, "jewelSlots", { topLevelReturn: true });
  const out = new Map<number, number>();
  if (body === null) {
    return out;
  }
  const raw = parseLuaIntTable(body);
  const sortedKeys = [...raw.keys()].sort((a, b) => a - b);
  for (const luaIdx of sortedKeys) {
    const nodeId = raw.get(luaIdx);
    if (luaIdx >= 1 && nodeId !== undefined) {
      // Lua jewelSlots is 1-based; WeGame PassiveJewel_<row> is 0-based.
      out.set(luaIdx - 1, nodeId);
    }
  }
  return out;
}

export function parseTreeNodesFromLua(treeLuaText: string): Map<number, TreeNodeMeta> {
  const out = new Map<number, TreeNodeMeta>();
  const nodes = readTreeLuaNodes(treeLuaText);
  if (nodes.length === 0) {
    return out;
  }
  const jewelSlotNodeIds = new Set<number>(parseJewelSlotsFromLua(treeLuaText).values());
  for (const node of nodes) {
    out.set(node.id, {
      nodeId: node.id,
      name: node.name,
      ascendancyName: node.ascendancyName,
      isAscendancy: node.ascendancyName.length > 0,
      isClassStart:
        node.hasClassesStart || (node.classStartIndex !== null && node.classStartIndex >= 0),
      isAscendancyStart: node.isAscendancyStart,
      isJewelSocket:
        node.isJewelSocket ||
        jewelSlotNodeIds.has(node.id) ||
        node.name.toLowerCase() === "jewel socket",
      isKeystone: node.isKeystone,
      isNotable: node.isNotable,
      isMastery: node.isMastery,
      ...(node.unlockConstraint !== undefined ? { unlockConstraint: node.unlockConstraint } : {}),
    });
  }
  return out;
}

export function enumerateJewelSocketsFromLua(treeLuaText: string): readonly number[] {
  const ids = new Set<number>();
  for (const nid of parseJewelSlotsFromLua(treeLuaText).values()) {
    ids.add(nid);
  }
  for (const meta of parseTreeNodesFromLua(treeLuaText).values()) {
    if (meta.isJewelSocket) {
      ids.add(meta.nodeId);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

export function parseClassSpecsFromLua(treeLuaText: string): readonly RuntimeClassEntry[] {
  const body = extractLuaTableBody(treeLuaText, "classes", { topLevelReturn: true });
  if (body === null) {
    return [];
  }
  const entries: RuntimeClassEntry[] = [];
  for (const clsBlock of splitTopLevelLuaEntries(body)) {
    const ascBody = extractLuaTableBody(clsBlock, "ascendancies");
    const head = ascBody !== null ? clsBlock.replace(ascBody, "") : clsBlock;
    const clsName = matchStrField(head, "name");
    const idMatch = LUA_INT_ID_RE.exec(head);
    if (!clsName || !idMatch?.[1]) {
      continue;
    }
    const clsId = Number.parseInt(idMatch[1], 10);
    entries.push({
      className: clsName,
      ascendancyName: "",
      classId: clsId,
      ascendId: 0,
      ascendancyInternalId: "",
    });
    if (ascBody === null) {
      continue;
    }
    const ascBlocks = splitTopLevelLuaEntries(ascBody);
    for (let i = 0; i < ascBlocks.length; i += 1) {
      const ascBlock = ascBlocks[i] ?? "";
      const aName = matchStrField(ascBlock, "name");
      if (!aName) {
        continue;
      }
      const aInternal =
        matchStrField(ascBlock, "internalId") ||
        matchStrField(ascBlock, "id") ||
        `${clsName}${i + 1}`;
      entries.push({
        className: clsName,
        ascendancyName: aName,
        classId: clsId,
        ascendId: i + 1,
        ascendancyInternalId: aInternal,
      });
    }
  }
  return entries;
}

export function parseGoldRespecPricesFromLua(miscLuaText: string): Map<number, number> {
  const match = LUA_RESPEC_TABLE_RE.exec(miscLuaText);
  if (match === null) {
    return new Map();
  }
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let endIdx = -1;
  for (let i = start; i < miscLuaText.length; i += 1) {
    const ch = miscLuaText[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }
  if (endIdx <= start) {
    return new Map();
  }
  return parseLuaIntTable(miscLuaText.slice(start + 1, endIdx));
}

function makeUnavailableRespec(
  level: number | null,
  unitPrice: number | null,
  normalNodesRemoved: number,
  ascendancyNodesRemoved: number,
  skippedStartNodes: number,
  source: string | null,
  reason: string,
): RespecCostEstimate {
  return {
    available: false,
    currency: "Gold",
    level,
    unitPrice,
    normalMultiplier: 1,
    ascendancyMultiplier: 5,
    normalNodesRemoved,
    ascendancyNodesRemoved,
    skippedStartNodes,
    normalGold: null,
    ascendancyGold: null,
    totalGold: null,
    source,
    reason,
  };
}

export function estimateRespecCost(
  removedNodeIds: readonly number[],
  options: {
    readonly catalog: ReadonlyMap<number, TreeNodeMeta> | null;
    readonly goldPrices: ReadonlyMap<number, number> | null;
    readonly level: number | null;
  },
): RespecCostEstimate {
  const { catalog, goldPrices, level } = options;
  const catalogOk = catalog !== null && catalog.size > 0;
  let normalNodesRemoved = 0;
  let ascendancyNodesRemoved = 0;
  let skippedStartNodes = 0;

  for (const nid of removedNodeIds) {
    const meta = catalog?.get(nid);
    if (meta !== undefined && (meta.isClassStart || meta.isAscendancyStart)) {
      skippedStartNodes += 1;
      continue;
    }
    if (meta?.isAscendancy) {
      ascendancyNodesRemoved += 1;
    } else {
      normalNodesRemoved += 1;
    }
  }

  if (goldPrices === null || goldPrices.size === 0) {
    return makeUnavailableRespec(
      level,
      null,
      normalNodesRemoved,
      ascendancyNodesRemoved,
      skippedStartNodes,
      null,
      "Local PoB2 Data/Misc.lua goldRespecPrices table not found; respec cost unavailable.",
    );
  }
  const unitPrice = level !== null ? (goldPrices.get(level) ?? null) : null;
  if (unitPrice === null) {
    return makeUnavailableRespec(
      level,
      null,
      normalNodesRemoved,
      ascendancyNodesRemoved,
      skippedStartNodes,
      "Data/Misc.lua:goldRespecPrices",
      `Character level ${String(level)} not found in local goldRespecPrices table.`,
    );
  }
  if (normalNodesRemoved + ascendancyNodesRemoved > 0 && !catalogOk) {
    return makeUnavailableRespec(
      level,
      unitPrice,
      normalNodesRemoved,
      ascendancyNodesRemoved,
      skippedStartNodes,
      "Data/Misc.lua:goldRespecPrices",
      "Local TreeData node metadata unavailable to distinguish normal (1x) vs ascendancy (5x) nodes.",
    );
  }

  const normalGold = normalNodesRemoved * unitPrice;
  const ascendancyGold = ascendancyNodesRemoved * unitPrice * 5;
  return {
    available: true,
    currency: "Gold",
    level,
    unitPrice,
    normalMultiplier: 1,
    ascendancyMultiplier: 5,
    normalNodesRemoved,
    ascendancyNodesRemoved,
    skippedStartNodes,
    normalGold,
    ascendancyGold,
    totalGold: normalGold + ascendancyGold,
    source: "Data/Misc.lua:goldRespecPrices",
    reason: null,
  };
}

function isRealEngineForImplicitOverlay(
  gameDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
): boolean {
  const explicitPath = env[POB2_ENV_KEYS.TREE_1_0_LUA_PATH]?.trim();
  if (explicitPath && explicitPath.length > 0) {
    return true;
  }
  return fs.existsSync(path.join(gameDir, "Classes", "PassiveTree.lua"));
}

function collectNativeTreeCandidates(tdRoot: string): Map<string, string> | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tdRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = new Map<string, string>();
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.name.trim() !== entry.name ||
      parseTreeVersionTuple(entry.name) === null
    ) {
      continue;
    }
    const luaPath = path.join(tdRoot, entry.name, "tree.lua");
    if (fs.existsSync(luaPath)) {
      candidates.set(entry.name, luaPath);
    }
  }
  return candidates;
}

/**
 * Read-only detection of the latest available PoE2 passive tree version for `engineDir`
 * (including the 1.0 overlay when active) without decompressing `tree_1_0.lua.gz` or
 * writing any cache files to disk.
 */
export function detectLatestTreeVersion(
  engineDir: string,
  options: FindTreeLuaOptions = {},
): string | null {
  const env = options.env ?? process.env;
  const gameDir = resolveGameDir(engineDir);
  const tdRoot = path.join(gameDir, "TreeData");
  const overlayDisabled =
    options.allowOverlay === false || isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_TREE_1_0_OVERLAY]);

  const hasOverlay10 = (): boolean =>
    !overlayDisabled &&
    probeTree10OverlayAvailability({
      engineDir,
      runtimeDir: options.runtimeDir,
      cacheDir: options.cacheDir,
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env,
    }) !== null;

  if (!fs.existsSync(tdRoot)) {
    return options.allowOverlay === true && hasOverlay10() ? TREE_1_0_VERSION : null;
  }
  const candidates = collectNativeTreeCandidates(tdRoot);
  if (candidates === null) {
    return null;
  }
  const versions = [...candidates.keys()];
  if (
    !candidates.has(TREE_1_0_VERSION) &&
    !overlayDisabled &&
    (options.allowOverlay === true || isRealEngineForImplicitOverlay(gameDir, env)) &&
    hasOverlay10()
  ) {
    versions.push(TREE_1_0_VERSION);
  }
  if (versions.length === 0) {
    return null;
  }
  const bestVersion = selectLatestTreeVersion(versions, "");
  return bestVersion.length > 0 ? bestVersion : null;
}

export function findTreeLua(
  engineDir: string,
  treeVersion?: string | undefined,
  options: FindTreeLuaOptions = {},
): TreeLuaLocation | null {
  const env = options.env ?? process.env;
  const gameDir = resolveGameDir(engineDir);
  const tdRoot = path.join(gameDir, "TreeData");
  const overlayDisabled =
    options.allowOverlay === false || isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_TREE_1_0_OVERLAY]);

  const tryOverlay10 = (): TreeLuaLocation | null => {
    if (overlayDisabled) {
      return null;
    }
    const overlay = materializeTree10Overlay({
      engineDir,
      runtimeDir: options.runtimeDir,
      cacheDir: options.cacheDir,
      assetsDir: options.assetsDir,
      execPath: options.execPath,
      env,
    });
    return overlay !== null ? { version: overlay.version, filePath: overlay.filePath } : null;
  };

  if (treeVersion && treeVersion.trim().length > 0) {
    const cleaned = treeVersion.trim();
    const direct = path.join(tdRoot, cleaned, "tree.lua");
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return { version: cleaned, filePath: direct };
    }
    if (cleaned === TREE_1_0_VERSION) {
      const ov = tryOverlay10();
      if (ov !== null) {
        return ov;
      }
    }
  }
  if (!fs.existsSync(tdRoot)) {
    return options.allowOverlay === true ? tryOverlay10() : null;
  }
  const candidates = collectNativeTreeCandidates(tdRoot);
  if (candidates === null) {
    return null;
  }
  if (
    !candidates.has(TREE_1_0_VERSION) &&
    !overlayDisabled &&
    (options.allowOverlay === true || isRealEngineForImplicitOverlay(gameDir, env))
  ) {
    const ov = tryOverlay10();
    if (ov !== null) {
      candidates.set(ov.version, ov.filePath);
    }
  }
  if (candidates.size === 0) {
    return null;
  }
  const bestVersion = selectLatestTreeVersion([...candidates.keys()], "");
  const bestPath = bestVersion.length > 0 ? candidates.get(bestVersion) : undefined;
  return bestPath !== undefined ? { version: bestVersion, filePath: bestPath } : null;
}

export function discoverLatestTreeVersion(
  engineDir: string,
  defaultVersion = "1_0",
  options?: FindTreeLuaOptions | undefined,
): string {
  return detectLatestTreeVersion(engineDir, options) ?? defaultVersion;
}

export function loadTreeNodeCatalog(
  engineDir: string,
  treeVersion?: string | undefined,
): Map<number, TreeNodeMeta> | null {
  const found = findTreeLua(engineDir, treeVersion);
  if (found === null) {
    return null;
  }
  const catalog = parseTreeNodesFromLua(fs.readFileSync(found.filePath, "utf8"));
  return catalog.size > 0 ? catalog : null;
}

export function loadJewelSlotsFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
  options?: FindTreeLuaOptions | undefined,
): Map<number, number> | null {
  const found = findTreeLua(engineDir, treeVersion, options);
  if (found === null) {
    return null;
  }
  const slots = parseJewelSlotsFromLua(fs.readFileSync(found.filePath, "utf8"));
  return slots.size > 0 ? slots : null;
}

export function loadJewelSocketsFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
): readonly number[] | null {
  const found = findTreeLua(engineDir, treeVersion);
  if (found === null) {
    return null;
  }
  const sockets = enumerateJewelSocketsFromLua(fs.readFileSync(found.filePath, "utf8"));
  return sockets.length > 0 ? sockets : null;
}

export function loadClassSpecsFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
  options?: FindTreeLuaOptions | undefined,
): readonly RuntimeClassEntry[] | null {
  const found = findTreeLua(engineDir, treeVersion, options);
  if (found === null) {
    return null;
  }
  const specs = parseClassSpecsFromLua(fs.readFileSync(found.filePath, "utf8"));
  return specs.length > 0 ? specs : null;
}

export function loadGoldRespecPrices(engineDir: string): Map<number, number> | null {
  const miscPath = path.join(resolveGameDir(engineDir), "Data", "Misc.lua");
  if (!fs.existsSync(miscPath)) {
    return null;
  }
  const prices = parseGoldRespecPricesFromLua(fs.readFileSync(miscPath, "utf8"));
  return prices.size > 0 ? prices : null;
}

export function parseTreeGrantedSkillsFromLua(
  treeLuaText: string,
): readonly TreeGrantedSkillEntry[] {
  const out: TreeGrantedSkillEntry[] = [];
  const seen = new Set<string>();
  for (const node of readTreeLuaNodes(treeLuaText)) {
    const statSources =
      node.optionStats !== undefined ? [...node.stats, ...node.optionStats] : node.stats;
    for (const stat of statSources) {
      const m = TREE_GRANTS_SKILL_RE.exec(stat.trim());
      const rawName = m?.[2]?.trim() ?? "";
      if (rawName.length === 0) {
        continue;
      }
      const dedupeKey = `${node.id}::${rawName.toLowerCase()}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      const level = m?.[1] !== undefined ? Number.parseInt(m[1], 10) : 1;
      out.push({
        nodeId: node.id,
        skillName: rawName,
        level: Number.isInteger(level) && level > 0 ? level : 1,
      });
    }
  }
  return out;
}

export function loadTreeGrantedSkillsFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
  options?: FindTreeLuaOptions | undefined,
): readonly TreeGrantedSkillEntry[] | null {
  const found = findTreeLua(engineDir, treeVersion, options);
  if (found === null) {
    return null;
  }
  const reqVer = treeVersion?.trim();
  if (reqVer !== undefined && reqVer.length > 0 && found.version !== reqVer) {
    return null;
  }
  const entries = parseTreeGrantedSkillsFromLua(fs.readFileSync(found.filePath, "utf8"));
  return entries.length > 0 ? entries : null;
}

export function loadPassiveNamesByStringIdFromTree(
  engineDir: string,
  treeVersion?: string | undefined,
  options?: FindTreeLuaOptions | undefined,
): Map<string, string> | null {
  const found = findTreeLua(engineDir, treeVersion, options);
  if (found === null) {
    return null;
  }
  const map = parsePassiveNamesByStringIdFromLua(fs.readFileSync(found.filePath, "utf8"));
  return map.size > 0 ? map : null;
}
