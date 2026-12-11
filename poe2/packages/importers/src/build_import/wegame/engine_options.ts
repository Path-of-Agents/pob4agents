// SPDX-License-Identifier: GPL-3.0-only
import {
  discoverLatestTreeVersion,
  loadClassSpecsFromTree,
  loadJewelSlotsFromTree,
  loadQuestKeysFromLua,
  loadTreeGrantedSkillsFromTree,
} from "@pob4agents/lua-bridge";
import { type GameDataStore, getGameDataStore } from "../../game_data/store.js";
import type { WeGameConvertOptions } from "./convert.js";
import { createWeGameTranslatorFromStore } from "./fetch.js";
import { PASSIVE_JEWEL_SLOTS_1_0 } from "./jewel_slots_1_0.js";
import type { ClassSpec } from "./tables.js";

/**
 * Dynamically load TreeData class specs, jewelSlots, and QuestRewards keys from `engineDir`
 * so `1.0` changes automatically flow into WeGame conversion without hardcoded IDs.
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
    options.treeVersion ?? discoverLatestTreeVersion(options.engineDir, "0_5", treeOpts);
  const dynClasses = loadClassSpecsFromTree(options.engineDir, treeVersion, treeOpts);
  const extraClassSpecs: ClassSpec[] | undefined = dynClasses
    ? dynClasses.map((c) => ({
        className: c.className,
        ascendancyName: c.ascendancyName,
        classId: c.classId,
        ascendId: c.ascendId,
        ascendancyInternalId: c.ascendancyInternalId,
      }))
    : undefined;

  const dynSlots = loadJewelSlotsFromTree(options.engineDir, treeVersion, treeOpts);
  let jewelSlots: Record<number, number> | undefined;
  if (dynSlots !== null) {
    jewelSlots = {};
    for (const [k, v] of dynSlots.entries()) {
      jewelSlots[k] = v;
    }
  }

  const dynQuests = loadQuestKeysFromLua(options.engineDir);
  const questRewards = storeForEngine.getQuestRewards();
  const treeGrantedSkills = loadTreeGrantedSkillsFromTree(options.engineDir, treeVersion, treeOpts);
  return {
    translator,
    treeVersion,
    ...(extraClassSpecs !== undefined ? { extraClassSpecs } : {}),
    ...(jewelSlots !== undefined ? { jewelSlots } : {}),
    ...(dynQuests !== null
      ? { questBooleanKeys: dynQuests.booleanKeys, questOptionKeys: dynQuests.optionKeys }
      : {}),
    ...(questRewards.length > 0 ? { questRewards } : {}),
    ...(treeGrantedSkills !== null
      ? { treeGrantedSkills, treeGrantedSkillsVersion: treeVersion }
      : {}),
  };
}
