// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { inferQuestRewardActFromStringId } from "@pob4agents/core";
import {
  type BloodmarkedModRecord,
  type CharmEmpowermentRecord,
  POE2_BASE_RENAME_PAIRS,
  parseCharmEmpowermentsLuaText,
  parseModBloodmarkedLuaText,
  parseRenamedBasesLuaText,
  type QuestRewardRecord,
} from "@pob4agents/game-data";
import {
  loadQuestRewardNodesFromTree,
  resolveGameDir,
  type TreeQuestRewardNode,
} from "@pob4agents/lua-bridge";

function inferTreeQuestRewardType(node: TreeQuestRewardNode): string {
  if (node.spiritBonus > 0) {
    return "Spirit";
  }
  if (Object.keys(node.resistBonus).length > 0) {
    return "Resistance";
  }
  if (node.isChoice) {
    return "Choice";
  }
  const joined = node.stats.join(" ").toLowerCase();
  if (joined.includes("life") || joined.includes("mana")) {
    return "LifeMana";
  }
  return "Reward";
}

/**
 * Convert `v0.27.0+` `TreeData/1_0/tree.lua` `isQuestReward=true` passive nodes into
 * `QuestRewardRecord[]` (`sourceAbi: "tree_nodes"`, `useConfig: false`, `configKey: null`).
 */
export function treeQuestNodesToRewardRecords(
  nodes: readonly TreeQuestRewardNode[],
): QuestRewardRecord[] {
  const out: QuestRewardRecord[] = [];
  for (const node of nodes) {
    const actInfo = inferQuestRewardActFromStringId(node.stringId);
    const stat = node.stats.join("\n").trim();
    const options = node.options
      .map((opt) => opt.stats.join("\n").trim())
      .filter((text) => text.length > 0);
    const reward =
      node.stats.length > 0
        ? node.stats.join("; ")
        : options.map((opt) => opt.replace(/\s+/g, " ")).join(" | ") || node.name;
    out.push({
      id: node.stringId.length > 0 ? `tree:${node.nodeId}:${node.stringId}` : `tree:${node.nodeId}`,
      act: actInfo.label,
      actNumber: actInfo.act,
      description: actInfo.label,
      area: actInfo.label,
      info: node.name,
      type: inferTreeQuestRewardType(node),
      stat,
      reward,
      questPoints: 0,
      areaLevel: null,
      useConfig: false,
      configKey: null,
      options,
      hasOptions: node.isChoice,
      isPermanent: true,
      nodeId: node.nodeId,
      sourceAbi: "tree_nodes",
    });
  }
  out.sort((a, b) => (a.actNumber ?? 99) - (b.actNumber ?? 99) || a.id.localeCompare(b.id));
  return out;
}

export function loadTreeQuestRewardRecords(params: {
  readonly engineDir?: string | undefined;
  readonly dataDir: string;
  readonly assetsDir?: string | undefined;
  readonly allowBundledFallback: boolean;
}): readonly QuestRewardRecord[] {
  const loaded = loadQuestRewardNodesFromTree(params.engineDir, {
    dataDir: params.dataDir,
    assetsDir: params.assetsDir,
    allowBundledFallback: params.allowBundledFallback,
  });
  if (loaded === null || loaded.nodes.length === 0) {
    return [];
  }
  return treeQuestNodesToRewardRecords(loaded.nodes);
}

function readFirstExistingLuaFile(candidates: readonly string[]): string | null {
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return fs.readFileSync(cand, "utf8");
    }
  }
  return null;
}

export function loadEngineBloodmarkedMods(
  engineDir?: string,
  explicitPath?: string,
): readonly BloodmarkedModRecord[] {
  const candidates: string[] = [];
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    candidates.push(explicitPath);
  }
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    candidates.push(path.join(resolveGameDir(engineDir), "Data", "ModBloodmarked.lua"));
  }
  const text = readFirstExistingLuaFile(candidates);
  return text !== null ? parseModBloodmarkedLuaText(text) : [];
}

export function loadEngineRenamedBases(
  engineDir?: string,
  explicitPath?: string,
): Readonly<Record<string, string>> {
  const merged = new Map<string, string>();
  for (const [legacy, current] of POE2_BASE_RENAME_PAIRS) {
    merged.set(legacy, current);
  }
  const candidates: string[] = [];
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    candidates.push(explicitPath);
  }
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    candidates.push(path.join(resolveGameDir(engineDir), "Data", "RenamedBases_1_0.lua"));
  }
  const text = readFirstExistingLuaFile(candidates);
  if (text !== null) {
    for (const [legacy, current] of Object.entries(parseRenamedBasesLuaText(text))) {
      merged.set(legacy, current);
    }
  }
  return Object.fromEntries([...merged.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

export function loadEngineCharmEmpowerments(
  engineDir?: string,
  explicitPath?: string,
): readonly CharmEmpowermentRecord[] {
  const candidates: string[] = [];
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    candidates.push(explicitPath);
  }
  if (engineDir !== undefined && engineDir.trim().length > 0) {
    candidates.push(path.join(resolveGameDir(engineDir), "Data", "CharmEmpowerments.lua"));
  }
  const text = readFirstExistingLuaFile(candidates);
  return text !== null ? parseCharmEmpowermentsLuaText(text) : [];
}
