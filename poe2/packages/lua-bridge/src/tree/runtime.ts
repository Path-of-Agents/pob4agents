// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import {
  extractLuaReturnTableBody,
  extractLuaTableBody,
  luaTopLevelFields,
  ownValue,
  parseLuaIntTable,
  parseTreeVersionTuple,
  selectLatestTreeVersion,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "@pob4agents/core";
import { resolveGameDir } from "../engine_command.js";
import { readTreeLuaNodes } from "./nodes.js";

const LUA_INT_ID_RE = /(?:\[\s*"integerId"\s*\]|\bintegerId\b)\s*=\s*(\d+)/;
const LUA_RESPEC_TABLE_RE = /\bgoldRespecPrices\s*=\s*\{/;
const LUA_OWN_FIELD_SCAN_RE =
  /(?:\[\s*(?:"([^"\\]*)"|'([^'\\]*)')\s*\]|\b([A-Za-z_][A-Za-z0-9_]*)\b)\s*=\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|\[(=*)\[[\s\S]*?\]\6\]|(\d+(?:\.\d+)?)|\b(true|false)\b|(\{))|\[(=*)\[[\s\S]*?\]\10\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
const MAX_QUEST_TABLE_DEPTH = 16;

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

export interface QuestRewardKeys {
  readonly booleanKeys: readonly string[];
  readonly optionKeys: readonly string[];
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

function unescapeLuaQuotedString(raw: string): string {
  return raw.replace(/\\([\s\S])/g, (_m, ch: string) => {
    if (ch === "n") {
      return "\n";
    }
    if (ch === "t") {
      return "\t";
    }
    if (ch === "r") {
      return "\r";
    }
    return ch;
  });
}

interface ParsedOwnQuestFields {
  readonly useConfig: boolean;
  readonly hasOptions: boolean;
  readonly scalars: ReadonlyMap<string, string>;
}

function parseLuaOwnQuestFields(ownFields: string): ParsedOwnQuestFields {
  const scalars = new Map<string, string>();
  let useConfig = false;
  let hasOptions = false;
  const scan = new RegExp(LUA_OWN_FIELD_SCAN_RE.source, "g");
  for (let m = scan.exec(ownFields); m !== null; m = scan.exec(ownFields)) {
    const key = m[1] ?? m[2] ?? m[3];
    if (key === undefined) {
      continue;
    }
    const strRaw = m[4] ?? m[5];
    if (strRaw !== undefined) {
      if (!scalars.has(key)) {
        scalars.set(key, unescapeLuaQuotedString(strRaw).trim());
      }
      continue;
    }
    const numRaw = m[7];
    if (numRaw !== undefined) {
      if (!scalars.has(key)) {
        scalars.set(key, numRaw.trim());
      }
      continue;
    }
    const boolRaw = m[8];
    if (boolRaw !== undefined && (key === "useConfig" || key === "UseConfig")) {
      useConfig = boolRaw === "true";
      continue;
    }
    if (m[9] === "{" && key === "Options") {
      hasOptions = true;
    }
  }
  return { useConfig, hasOptions, scalars };
}

function collectQuestRewardKeys(
  tableBody: string,
  depth: number,
  booleanKeys: string[],
  optionKeys: string[],
  seenBoolean: Set<string>,
  seenOption: Set<string>,
): void {
  if (depth > MAX_QUEST_TABLE_DEPTH) {
    return;
  }
  for (const entry of splitTopLevelLuaEntries(tableBody)) {
    const ownFields = luaTopLevelFields(entry);
    const parsed = parseLuaOwnQuestFields(ownFields);
    if (parsed.useConfig) {
      const descVal = parsed.scalars.get("Description") ?? "";
      const infoVal = parsed.scalars.get("Info") ?? "";
      const typeVal = parsed.scalars.get("Type") ?? "";
      const areaVal = parsed.scalars.get("Area") ?? "";
      const actVal = parsed.scalars.get("Act") ?? "";
      let qKey = "";
      if (descVal && areaVal && infoVal) {
        // Exact PoB2 Modules/ConfigOptions.lua:72 formula: "quest" .. Description .. Area .. Info
        qKey = `quest${descVal}${areaVal}${infoVal}`;
      } else if (actVal && typeVal && areaVal) {
        qKey = `questAct${actVal}${typeVal}${areaVal}`;
      }
      if (qKey) {
        if (parsed.hasOptions) {
          if (!seenOption.has(qKey)) {
            seenOption.add(qKey);
            optionKeys.push(qKey);
          }
        } else if (!seenBoolean.has(qKey)) {
          seenBoolean.add(qKey);
          booleanKeys.push(qKey);
        }
      }
      continue;
    }
    if (entry.includes("{")) {
      collectQuestRewardKeys(entry, depth + 1, booleanKeys, optionKeys, seenBoolean, seenOption);
    }
  }
}

export function parseQuestRewardKeysFromLua(questLuaText: string): QuestRewardKeys {
  const rawRootBody = extractLuaReturnTableBody(questLuaText, { allowBareTable: true });
  if (rawRootBody === null) {
    return { booleanKeys: [], optionKeys: [] };
  }
  const rootBody = stripLuaComments(rawRootBody);
  const booleanKeys: string[] = [];
  const optionKeys: string[] = [];
  collectQuestRewardKeys(
    rootBody,
    0,
    booleanKeys,
    optionKeys,
    new Set<string>(),
    new Set<string>(),
  );
  return { booleanKeys, optionKeys };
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

export function findTreeLua(
  engineDir: string,
  treeVersion?: string | undefined,
): TreeLuaLocation | null {
  const gameDir = resolveGameDir(engineDir);
  const tdRoot = path.join(gameDir, "TreeData");
  if (!fs.existsSync(tdRoot)) {
    return null;
  }
  if (treeVersion && treeVersion.trim().length > 0) {
    const cleaned = treeVersion.trim();
    const direct = path.join(tdRoot, cleaned, "tree.lua");
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return { version: cleaned, filePath: direct };
    }
  }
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
  if (candidates.size === 0) {
    return null;
  }
  const bestVersion = selectLatestTreeVersion([...candidates.keys()], "");
  const bestPath = bestVersion.length > 0 ? candidates.get(bestVersion) : undefined;
  return bestPath !== undefined ? { version: bestVersion, filePath: bestPath } : null;
}

export function discoverLatestTreeVersion(engineDir: string, defaultVersion = "0_5"): string {
  return findTreeLua(engineDir)?.version ?? defaultVersion;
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
): Map<number, number> | null {
  const found = findTreeLua(engineDir, treeVersion);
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
): readonly RuntimeClassEntry[] | null {
  const found = findTreeLua(engineDir, treeVersion);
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
  for (const node of readTreeLuaNodes(treeLuaText)) {
    for (const stat of node.stats) {
      const m = TREE_GRANTS_SKILL_RE.exec(stat.trim());
      const rawName = m?.[2]?.trim() ?? "";
      if (rawName.length === 0) {
        continue;
      }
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
): readonly TreeGrantedSkillEntry[] | null {
  const found = findTreeLua(engineDir, treeVersion);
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

export function loadQuestKeysFromLua(engineDir: string): QuestRewardKeys | null {
  const qrPath = path.join(resolveGameDir(engineDir), "Data", "QuestRewards.lua");
  if (!fs.existsSync(qrPath)) {
    return null;
  }
  const keys = parseQuestRewardKeysFromLua(fs.readFileSync(qrPath, "utf8"));
  return keys.booleanKeys.length > 0 || keys.optionKeys.length > 0 ? keys : null;
}
