// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { type GameDataStore, getGameDataStore } from "@pob4agents/game-store";
import {
  discoverLatestTreeVersion,
  findTreeLua,
  loadQuestRewardsDualAbi,
  loadTreeGrantedSkillsFromTree,
  parseClassSpecsFromLua,
  parseJewelSlotsFromLua,
  readTreeLuaNodes,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import { parseBaseItemProfilesFromLuaTexts, type WeGameBaseItemProfile } from "./base_disambig.js";
import type { WeGameConvertOptions } from "./convert.js";
import { createWeGameTranslatorFromStore } from "./fetch.js";
import { type FixedUniqueTagMap, parseFixedUniqueTagsFromLuaTexts } from "./fixed_unique_tags.js";
import { PASSIVE_JEWEL_SLOTS_1_0 } from "./jewel_slots_1_0.js";
import type { QuestRewardSpecInput } from "./quest_config.js";
import type { WeGameQuestAbi, WeGameTreeQuestNodeInput } from "./quest_passives.js";
import type { TreeGrantedSkillRef } from "./skill_binding.js";
import type { ClassSpec } from "./tables.js";
import type { TreeVariantNodeSpec } from "./variant_nodes.js";

interface CachedEngineWeGameTables {
  readonly treeVersion: string;
  readonly questAbi: WeGameQuestAbi;
  readonly treeQuestNodes?: readonly WeGameTreeQuestNodeInput[] | undefined;
  readonly treeVariantNodes?: readonly TreeVariantNodeSpec[] | undefined;
  readonly extraClassSpecs?: readonly ClassSpec[] | undefined;
  readonly jewelSlots?: Readonly<Record<number, number>> | undefined;
  readonly questBooleanKeys?: readonly string[] | undefined;
  readonly questOptionKeys?: readonly string[] | undefined;
  readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
  readonly treeGrantedSkills?: readonly TreeGrantedSkillRef[] | undefined;
  readonly treeGrantedSkillsVersion?: string | undefined;
  readonly fixedUniqueTags?: FixedUniqueTagMap | undefined;
  readonly baseProfiles?: ReadonlyMap<string, WeGameBaseItemProfile> | undefined;
}

const MAX_ENGINE_TABLES_CACHE_PER_STORE = 8;
const ENGINE_TABLES_STORE_CACHE = new WeakMap<
  GameDataStore,
  Map<string, CachedEngineWeGameTables>
>();

function fileFingerprint(filePath: string): string {
  try {
    const st = fs.statSync(filePath, { bigint: true });
    if (!st.isFile()) {
      return "-";
    }
    return `${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return "-";
  }
}

function loadCachedEngineWeGameTables(
  storeForEngine: GameDataStore,
  engineDir: string,
  treeVersion: string,
  env: Readonly<NodeJS.ProcessEnv> | undefined,
): CachedEngineWeGameTables {
  const treeOpts = env !== undefined ? { env } : undefined;
  const foundTree = findTreeLua(engineDir, treeVersion, treeOpts);
  const gameDir = resolveGameDir(engineDir);
  const questPath = path.join(gameDir, "Data", "QuestRewards.lua");
  const manifestPath = path.join(gameDir, "manifest.xml");
  const cacheKey = [
    engineDir,
    treeVersion,
    foundTree?.version ?? "",
    foundTree?.filePath ?? "",
    foundTree !== null ? fileFingerprint(foundTree.filePath) : "-",
    questPath,
    fileFingerprint(questPath),
    manifestPath,
    fileFingerprint(manifestPath),
  ].join("|");

  let storeCache = ENGINE_TABLES_STORE_CACHE.get(storeForEngine);
  const cached = storeCache?.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  let extraClassSpecs: ClassSpec[] | undefined;
  let jewelSlots: Record<number, number> | undefined;
  let treeVariantNodes: TreeVariantNodeSpec[] | undefined;
  if (foundTree !== null) {
    const treeText = fs.readFileSync(foundTree.filePath, "utf8");
    const dynClasses = parseClassSpecsFromLua(treeText);
    if (dynClasses.length > 0) {
      extraClassSpecs = dynClasses.map((c) => ({
        className: c.className,
        ascendancyName: c.ascendancyName,
        classId: c.classId,
        ascendId: c.ascendId,
        ascendancyInternalId: c.ascendancyInternalId,
      }));
    }
    const dynSlots = parseJewelSlotsFromLua(treeText);
    if (dynSlots.size > 0) {
      jewelSlots = {};
      for (const [k, v] of dynSlots.entries()) {
        jewelSlots[k] = v;
      }
    }
    const parsedNodes = readTreeLuaNodes(foundTree.filePath);
    const dynVariants: TreeVariantNodeSpec[] = [];
    for (const node of parsedNodes.values()) {
      if (node.isMultipleChoiceVariant !== true || node.isQuestReward === true) {
        continue;
      }
      const options = (node.options ?? []).flatMap((opt) =>
        opt.effectId !== undefined
          ? [{ effectId: opt.effectId, name: opt.name, stats: opt.stats }]
          : [],
      );
      if (options.length > 0) {
        dynVariants.push({
          nodeId: node.id,
          name: node.name,
          ascendancyName: node.ascendancyName ?? "",
          options,
        });
      }
    }
    if (dynVariants.length > 0) {
      treeVariantNodes = dynVariants;
    }
  }

  // Dual-ABI v0.27.0+ priority: native TreeData isQuestReward nodes or manifest.xml >= 0.27.0
  // always win over an orphaned Data/QuestRewards.lua left behind by an in-place upgrade.
  const dualQuests = loadQuestRewardsDualAbi(engineDir, {
    treeVersion,
    env,
    allowBundledFallback: false,
  });
  const isTreeNodesAbi = dualQuests?.mode === "tree_nodes";
  const rawQuestRewards = isTreeNodesAbi ? [] : storeForEngine.getQuestRewards();
  const luaQuestRewards = rawQuestRewards.filter((r) => r.sourceAbi !== "tree_nodes");
  const dynQuests = dualQuests?.mode === "quest_rewards_lua" ? (dualQuests.luaKeys ?? null) : null;
  const hasQuestRewardsLua = !isTreeNodesAbi && (dynQuests !== null || luaQuestRewards.length > 0);
  const questAbi: WeGameQuestAbi = hasQuestRewardsLua ? "quest_rewards_lua" : "tree_nodes";
  const nativeTreeQuestNodes =
    dualQuests?.mode === "tree_nodes" ? (dualQuests.treeNodes ?? []) : [];
  const treeQuestNodes: readonly WeGameTreeQuestNodeInput[] | undefined =
    !hasQuestRewardsLua && nativeTreeQuestNodes.length > 0
      ? nativeTreeQuestNodes.map((node) => ({
          nodeId: node.nodeId,
          name: node.name,
          stringId: node.stringId,
          isFreeAllocate: node.isFreeAllocate,
          isChoice: node.isChoice,
          stats: node.stats,
          options: node.options.flatMap((opt) =>
            opt.effectId !== undefined
              ? [{ effectId: opt.effectId, name: opt.name, stats: opt.stats }]
              : [],
          ),
        }))
      : undefined;
  const treeGrantedSkills = loadTreeGrantedSkillsFromTree(engineDir, treeVersion, treeOpts);
  let fixedUniqueTags: FixedUniqueTagMap | undefined;
  const uniquesDir = path.join(gameDir, "Data", "Uniques");
  if (fs.existsSync(uniquesDir)) {
    try {
      const luaTexts: string[] = [];
      for (const entry of fs.readdirSync(uniquesDir)) {
        if (!entry.endsWith(".lua")) continue;
        const full = path.join(uniquesDir, entry);
        if (fs.statSync(full).isFile()) {
          luaTexts.push(fs.readFileSync(full, "utf8"));
        }
      }
      if (luaTexts.length > 0) {
        const parsed = parseFixedUniqueTagsFromLuaTexts(luaTexts);
        if (parsed.size > 0) {
          fixedUniqueTags = parsed;
        }
      }
    } catch {
      // Fall back cleanly to built-in fixed unique tag table when Uniques/*.lua is unreadable.
    }
  }
  let baseProfiles: ReadonlyMap<string, WeGameBaseItemProfile> | undefined;
  const basesDir = path.join(gameDir, "Data", "Bases");
  if (fs.existsSync(basesDir)) {
    try {
      const luaTexts: string[] = [];
      for (const entry of fs.readdirSync(basesDir)) {
        if (!entry.endsWith(".lua")) continue;
        const full = path.join(basesDir, entry);
        if (fs.statSync(full).isFile()) {
          luaTexts.push(fs.readFileSync(full, "utf8"));
        }
      }
      if (luaTexts.length > 0) {
        const parsed = parseBaseItemProfilesFromLuaTexts(luaTexts);
        if (parsed.size > 0) {
          baseProfiles = parsed;
        }
      }
    } catch {
      // Fall back cleanly to built-in colliding base profiles when Bases/*.lua is unreadable.
    }
  }
  const tables: CachedEngineWeGameTables = {
    treeVersion,
    questAbi,
    ...(treeQuestNodes !== undefined ? { treeQuestNodes } : {}),
    ...(treeVariantNodes !== undefined ? { treeVariantNodes } : {}),
    ...(extraClassSpecs !== undefined ? { extraClassSpecs } : {}),
    ...(jewelSlots !== undefined ? { jewelSlots } : {}),
    ...(hasQuestRewardsLua && dynQuests !== null
      ? { questBooleanKeys: dynQuests.booleanKeys, questOptionKeys: dynQuests.optionKeys }
      : {}),
    ...(hasQuestRewardsLua && luaQuestRewards.length > 0 ? { questRewards: luaQuestRewards } : {}),
    ...(treeGrantedSkills !== null
      ? { treeGrantedSkills, treeGrantedSkillsVersion: treeVersion }
      : {}),
    ...(fixedUniqueTags !== undefined ? { fixedUniqueTags } : {}),
    ...(baseProfiles !== undefined ? { baseProfiles } : {}),
  };

  if (storeCache === undefined) {
    storeCache = new Map<string, CachedEngineWeGameTables>();
    ENGINE_TABLES_STORE_CACHE.set(storeForEngine, storeCache);
  }
  if (storeCache.size >= MAX_ENGINE_TABLES_CACHE_PER_STORE) {
    const oldest = storeCache.keys().next().value;
    if (oldest !== undefined) {
      storeCache.delete(oldest);
    }
  }
  storeCache.set(cacheKey, tables);
  return tables;
}

/**
 * Dynamically load TreeData class specs, jewelSlots, and QuestRewards keys from `engineDir`
 * so `1.0` changes automatically flow into WeGame conversion without hardcoded IDs.
 * Static engine tables are cached per `GameDataStore` (bounded, stat-fingerprinted, zero build data).
 */
export function buildWeGameConvertOptionsFromEngine(
  options: {
    readonly engineDir?: string | undefined;
    readonly store?: GameDataStore | undefined;
    readonly treeVersion?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  } = {},
): WeGameConvertOptions {
  if (options.engineDir === undefined || options.engineDir.trim().length === 0) {
    const translator = createWeGameTranslatorFromStore(
      options.store,
      options.engineDir,
      options.env,
    );
    return {
      translator,
      ...(options.treeVersion !== undefined ? { treeVersion: options.treeVersion } : {}),
      ...(options.treeVersion?.trim() === "1_0" ? { jewelSlots: PASSIVE_JEWEL_SLOTS_1_0 } : {}),
    };
  }
  const storeForEngine =
    options.store !== undefined && options.store.engineDir === options.engineDir
      ? options.store
      : getGameDataStore({ engineDir: options.engineDir });
  const translator = createWeGameTranslatorFromStore(
    storeForEngine,
    options.engineDir,
    options.env,
  );
  const treeOpts = options.env !== undefined ? { env: options.env } : undefined;
  const treeVersion =
    options.treeVersion ?? discoverLatestTreeVersion(options.engineDir, "1_0", treeOpts);
  const tables = loadCachedEngineWeGameTables(
    storeForEngine,
    options.engineDir,
    treeVersion,
    options.env,
  );
  return {
    translator,
    ...tables,
  };
}
