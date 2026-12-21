// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseSemverTuple } from "@pob4agents/core";
import {
  extractLuaReturnTableBody,
  luaTopLevelFields,
  parseTreeVersionTuple,
  selectLatestTreeVersion,
  splitTopLevelLuaEntries,
  stripLuaComments,
} from "@pob4agents/game-data";
import { locatePoe2Assets } from "../asset_locator.js";
import { resolveGameDir } from "../paths.js";
import { readTreeLuaNodes, type TreeLuaNodeOption } from "./nodes.js";
import { TREE_1_0_ASSET_FILENAME, TREE_1_0_VERSION } from "./overlay.js";

const LUA_OWN_FIELD_SCAN_RE =
  /(?:\[\s*(?:"([^"\\]*)"|'([^'\\]*)')\s*\]|\b([A-Za-z_][A-Za-z0-9_]*)\b)\s*=\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|\[(=*)\[[\s\S]*?\]\6\]|(\d+(?:\.\d+)?)|\b(true|false)\b|(\{))|\[(=*)\[[\s\S]*?\]\10\]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
const MAX_QUEST_TABLE_DEPTH = 16;

export interface QuestRewardKeys {
  readonly booleanKeys: readonly string[];
  readonly optionKeys: readonly string[];
}

interface ParsedOwnQuestFields {
  readonly useConfig: boolean;
  readonly hasOptions: boolean;
  readonly scalars: ReadonlyMap<string, string>;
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

export function loadQuestKeysFromLua(engineDir: string): QuestRewardKeys | null {
  const qrPath = path.join(resolveGameDir(engineDir), "Data", "QuestRewards.lua");
  if (!fs.existsSync(qrPath)) {
    return null;
  }
  const keys = parseQuestRewardKeysFromLua(fs.readFileSync(qrPath, "utf8"));
  return keys.booleanKeys.length > 0 || keys.optionKeys.length > 0 ? keys : null;
}

export interface TreeQuestRewardNode {
  readonly nodeId: number;
  readonly name: string;
  readonly stringId: string;
  readonly isFreeAllocate: boolean;
  readonly isChoice: boolean;
  readonly stats: readonly string[];
  readonly options: readonly TreeLuaNodeOption[];
  readonly spiritBonus: number;
  readonly resistBonus: Readonly<Record<string, number>>;
}

export interface LoadTreeQuestRewardOptions {
  readonly treeVersion?: string | undefined;
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly allowBundledFallback?: boolean | undefined;
}

export interface LoadedQuestRewardsDualAbi {
  readonly mode: "quest_rewards_lua" | "tree_nodes";
  readonly sourcePath: string;
  readonly luaKeys?: QuestRewardKeys | undefined;
  readonly treeNodes?: readonly TreeQuestRewardNode[] | undefined;
  readonly totalSpiritAvailable: number;
}

const MAX_TREE_QUEST_LUA_BYTES = 32 * 1024 * 1024;
const MANIFEST_VERSION_ATTR_RE = /<Version\b[^>]*\bnumber\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const TREE_QUEST_ABI_MIN_MINOR = 27;
const SPIRIT_BONUS_RE = /\+(\d+)\s+to\s+spirit\b/i;
const ALL_ELE_RES_RE = /\+(\d+)%\s+to\s+all\s+elemental\s+resistances\b/i;
const SINGLE_RES_RE = /\+(\d+)%\s+to\s+(fire|cold|lightning|chaos)\s+resistance\b/i;

function extractQuestNodeBonuses(stats: readonly string[]): {
  readonly spiritBonus: number;
  readonly resistBonus: Readonly<Record<string, number>>;
} {
  let spiritBonus = 0;
  const resistMap = new Map<string, number>();
  for (const line of stats) {
    const sp = SPIRIT_BONUS_RE.exec(line);
    if (sp?.[1] !== undefined) {
      spiritBonus += Number.parseInt(sp[1], 10);
    }
    const allRes = ALL_ELE_RES_RE.exec(line);
    if (allRes?.[1] !== undefined) {
      const amt = Number.parseInt(allRes[1], 10);
      for (const el of ["Fire", "Cold", "Lightning"] as const) {
        resistMap.set(el, (resistMap.get(el) ?? 0) + amt);
      }
      continue;
    }
    const singleRes = SINGLE_RES_RE.exec(line);
    if (singleRes?.[1] !== undefined && singleRes[2] !== undefined) {
      const amt = Number.parseInt(singleRes[1], 10);
      const el = singleRes[2].charAt(0).toUpperCase() + singleRes[2].slice(1).toLowerCase();
      resistMap.set(el, (resistMap.get(el) ?? 0) + amt);
    }
  }
  const resistBonus: Record<string, number> = {};
  for (const [el, amt] of resistMap.entries()) {
    resistBonus[el] = amt;
  }
  return { spiritBonus, resistBonus };
}

/**
 * Extract all `isQuestReward = true` permanent quest/logbook reward passive nodes
 * from PoB2 `v0.27.0+` `TreeData/1_0/tree.lua` (or bundled `tree_1_0.lua.gz`).
 */
export function parseQuestRewardNodesFromTreeLua(
  treeLuaText: string,
): readonly TreeQuestRewardNode[] {
  const out: TreeQuestRewardNode[] = [];
  for (const node of readTreeLuaNodes(treeLuaText)) {
    if (!node.isQuestReward) {
      continue;
    }
    const options = node.options ?? [];
    const isChoice = node.isMultipleChoiceVariant || options.length > 0;
    const { spiritBonus, resistBonus } = extractQuestNodeBonuses(node.stats);
    out.push({
      nodeId: node.id,
      name: node.name,
      stringId: node.stringId,
      isFreeAllocate: node.isFreeAllocate,
      isChoice,
      stats: node.stats,
      options,
      spiritBonus,
      resistBonus,
    });
  }
  out.sort((a, b) => a.nodeId - b.nodeId);
  return out;
}

function findNativeTreeLuaForQuests(engineDir: string, treeVersion?: string): string | null {
  const gameDir = resolveGameDir(engineDir);
  const tdRoot = path.join(gameDir, "TreeData");
  if (!fs.existsSync(tdRoot)) {
    return null;
  }
  const requested = treeVersion?.trim();
  if (requested && requested.length > 0) {
    const direct = path.join(tdRoot, requested, "tree.lua");
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return direct;
    }
  }
  const tree10 = path.join(tdRoot, TREE_1_0_VERSION, "tree.lua");
  if (fs.existsSync(tree10) && fs.statSync(tree10).isFile()) {
    return tree10;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tdRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || parseTreeVersionTuple(entry.name) === null) {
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
  const latest = selectLatestTreeVersion([...candidates.keys()], "");
  return latest.length > 0 ? (candidates.get(latest) ?? null) : null;
}

function readBundledTree10LuaForQuests(
  options: LoadTreeQuestRewardOptions,
): { readonly filePath: string; readonly text: string } | null {
  let gzPath: string | null = null;
  const directDataDir = options.dataDir?.trim();
  if (directDataDir && directDataDir.length > 0) {
    const cand = path.join(path.resolve(directDataDir), TREE_1_0_ASSET_FILENAME);
    if (fs.existsSync(cand)) {
      gzPath = cand;
    }
  } else {
    try {
      const assets = locatePoe2Assets({
        assetsDir: options.assetsDir,
        execPath: options.execPath,
        env: options.env,
      });
      const cand = path.join(assets.dataDir, TREE_1_0_ASSET_FILENAME);
      if (fs.existsSync(cand)) {
        gzPath = cand;
      }
    } catch {
      return null;
    }
  }
  if (gzPath === null) {
    return null;
  }
  try {
    const buf = fs.readFileSync(gzPath);
    if (buf.byteLength < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
      return null;
    }
    const text = zlib
      .gunzipSync(buf, { maxOutputLength: MAX_TREE_QUEST_LUA_BYTES })
      .toString("utf8");
    return text.length > 0 ? { filePath: gzPath, text } : null;
  } catch {
    return null;
  }
}

function stripBuildMetadata(version: string): string {
  const trimmed = version.trim();
  const plusIdx = trimmed.indexOf("+");
  return plusIdx >= 0 ? trimmed.slice(0, plusIdx).trim() : trimmed;
}

function isEngineManifestTreeQuestAbi(engineDir: string): string | null {
  const manifestPath = path.join(resolveGameDir(engineDir), "manifest.xml");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    if (!fs.statSync(manifestPath).isFile()) {
      return null;
    }
    const xml = fs.readFileSync(manifestPath, "utf8");
    const match = MANIFEST_VERSION_ATTR_RE.exec(xml);
    const rawVer = (match?.[1] ?? match?.[2] ?? "").trim();
    if (rawVer.length === 0) {
      return null;
    }
    const tuple = parseSemverTuple(stripBuildMetadata(rawVer));
    if (tuple === null) {
      return null;
    }
    return tuple[0] > 0 || (tuple[0] === 0 && tuple[1] >= TREE_QUEST_ABI_MIN_MINOR)
      ? manifestPath
      : null;
  } catch {
    return null;
  }
}

function loadNativeTreeQuestRewardNodes(
  engineDir: string,
  treeVersion?: string,
): { readonly sourcePath: string; readonly nodes: readonly TreeQuestRewardNode[] } | null {
  const checked = new Set<string>();
  const tryPath = (
    filePath: string | null,
  ): { readonly sourcePath: string; readonly nodes: readonly TreeQuestRewardNode[] } | null => {
    if (filePath === null || checked.has(filePath)) {
      return null;
    }
    checked.add(filePath);
    try {
      const nodes = parseQuestRewardNodesFromTreeLua(fs.readFileSync(filePath, "utf8"));
      if (nodes.length > 0) {
        return { sourcePath: filePath, nodes };
      }
    } catch {
      // Ignore unreadable or malformed tree.lua and continue probing.
    }
    return null;
  };

  const direct = tryPath(findNativeTreeLuaForQuests(engineDir, treeVersion));
  if (direct !== null) {
    return direct;
  }
  if (treeVersion !== undefined && treeVersion.trim().length > 0) {
    const latest = tryPath(findNativeTreeLuaForQuests(engineDir));
    if (latest !== null) {
      return latest;
    }
  }
  return null;
}

export function loadQuestRewardNodesFromTree(
  engineDir?: string,
  options: LoadTreeQuestRewardOptions = {},
): { readonly sourcePath: string; readonly nodes: readonly TreeQuestRewardNode[] } | null {
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    const native = loadNativeTreeQuestRewardNodes(engineDir, options.treeVersion);
    if (native !== null) {
      return native;
    }
  }
  if (options.allowBundledFallback !== false) {
    const bundled = readBundledTree10LuaForQuests(options);
    if (bundled !== null) {
      const nodes = parseQuestRewardNodesFromTreeLua(bundled.text);
      if (nodes.length > 0) {
        return { sourcePath: bundled.filePath, nodes };
      }
    }
  }
  return null;
}

/**
 * Dual-ABI quest reward loader covering both PoB2 `v0.27.0+` (`TreeData/1_0/tree.lua`
 * `isQuestReward=true` nodes or `manifest.xml >= 0.27.0`) and legacy `v0.26.0`
 * (`Data/QuestRewards.lua`).
 *
 * Priority is intentionally `tree_nodes` first when native `tree.lua` declares
 * `isQuestReward` nodes or `manifest.xml >= 0.27.0`, so an orphaned `Data/QuestRewards.lua`
 * left behind by an in-place `0.26.0 -> 0.27.0` upgrade never degrades ABI detection.
 */
export function loadQuestRewardsDualAbi(
  engineDir?: string,
  options: LoadTreeQuestRewardOptions = {},
): LoadedQuestRewardsDualAbi | null {
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    const nativeTree = loadNativeTreeQuestRewardNodes(engineDir, options.treeVersion);
    if (nativeTree !== null) {
      const totalSpiritAvailable = nativeTree.nodes.reduce((acc, n) => acc + n.spiritBonus, 0);
      return {
        mode: "tree_nodes",
        sourcePath: nativeTree.sourcePath,
        treeNodes: nativeTree.nodes,
        totalSpiritAvailable,
      };
    }

    const modernManifestPath = isEngineManifestTreeQuestAbi(engineDir);
    if (modernManifestPath !== null) {
      if (options.allowBundledFallback !== false) {
        const bundled = readBundledTree10LuaForQuests(options);
        if (bundled !== null) {
          const nodes = parseQuestRewardNodesFromTreeLua(bundled.text);
          if (nodes.length > 0) {
            const totalSpiritAvailable = nodes.reduce((acc, n) => acc + n.spiritBonus, 0);
            return {
              mode: "tree_nodes",
              sourcePath: bundled.filePath,
              treeNodes: nodes,
              totalSpiritAvailable,
            };
          }
        }
      }
      return {
        mode: "tree_nodes",
        sourcePath: modernManifestPath,
        treeNodes: [],
        totalSpiritAvailable: 0,
      };
    }

    const qrPath = path.join(resolveGameDir(engineDir), "Data", "QuestRewards.lua");
    if (fs.existsSync(qrPath)) {
      const luaKeys = parseQuestRewardKeysFromLua(fs.readFileSync(qrPath, "utf8"));
      if (luaKeys.booleanKeys.length > 0 || luaKeys.optionKeys.length > 0) {
        return {
          mode: "quest_rewards_lua",
          sourcePath: qrPath,
          luaKeys,
          totalSpiritAvailable: 100,
        };
      }
    }
  }
  if (options.allowBundledFallback !== false) {
    const bundled = readBundledTree10LuaForQuests(options);
    if (bundled !== null) {
      const nodes = parseQuestRewardNodesFromTreeLua(bundled.text);
      if (nodes.length > 0) {
        const totalSpiritAvailable = nodes.reduce((acc, n) => acc + n.spiritBonus, 0);
        return {
          mode: "tree_nodes",
          sourcePath: bundled.filePath,
          treeNodes: nodes,
          totalSpiritAvailable,
        };
      }
    }
  }
  return null;
}
