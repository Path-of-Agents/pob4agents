// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { inferQuestRewardActFromStringId } from "@pob4agents/core";
import {
  type Pob2QuestReward,
  Pob2QuestRewardSchema,
  type Pob2Spectre,
  Pob2SpectreSchema,
  parseWithSchema,
} from "../schemas.js";
import {
  isLuaTable,
  type LuaTableValue,
  type LuaValue,
  luaBoolean,
  luaNumber,
  luaString,
  luaStringArray,
  orderedLuaTableValues,
  parseLuaIndexedTable,
  parseLuaReturnTable,
} from "./lua_reader.js";

function parseActNumber(raw: LuaValue | string | undefined): number {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    const match = /(\d+)/.exec(raw);
    if (match?.[1] !== undefined) {
      return Number.parseInt(match[1], 10);
    }
  }
  return 0;
}

function inferRewardType(rewardText: string, questPoints: number | undefined): string {
  if (questPoints !== undefined && questPoints > 0) {
    return "Passive";
  }
  const lower = rewardText.toLowerCase();
  if (lower.includes("spirit")) {
    return "Spirit";
  }
  if (lower.includes("passive") || lower.includes("skill point")) {
    return "Passive";
  }
  if (lower.includes("resistance")) {
    return "Resistance";
  }
  if (lower.includes("life") || lower.includes("mana")) {
    return "LifeMana";
  }
  if (lower.includes("charm")) {
    return "Charm";
  }
  return "Attribute";
}

function extractEntriesMap(source: string, indexedVar: string): Readonly<Record<string, LuaValue>> {
  const indexed = parseLuaIndexedTable(source, indexedVar);
  if (Object.keys(indexed).length > 0) {
    return indexed;
  }
  return parseLuaReturnTable(source).entries;
}

function buildQuestRewardRow(
  entries: Readonly<Record<string, LuaValue>>,
  fallbackAct: number,
  fallbackType: string | undefined,
  fallbackArea: string | undefined,
  formatVersion: "legacy" | "act_type_area_1_0",
  indexHint: string,
): Pob2QuestReward {
  const act = parseActNumber(entries.Act ?? entries.act ?? fallbackAct);
  const description = luaString(entries.Description) ?? luaString(entries.description);
  const area = luaString(entries.Area) ?? luaString(entries.area) ?? fallbackArea ?? "";
  const info = luaString(entries.Info) ?? luaString(entries.info);
  const stat = luaString(entries.Stat) ?? luaString(entries.stat);
  const questPoints = luaNumber(entries.questPoints);
  const optionsRaw = luaStringArray(entries.Options ?? entries.options);
  const options = optionsRaw.length > 0 ? optionsRaw : undefined;
  const areaLevel = luaNumber(entries.AreaLevel) ?? luaNumber(entries.areaLevel);
  const useConfig = luaBoolean(entries.useConfig);

  const explicitReward = luaString(entries.Reward) ?? luaString(entries.reward);
  const reward =
    explicitReward ??
    stat ??
    (options !== undefined ? options.map((o) => o.replace(/\s+/g, " ").trim()).join(" | ") : "") ??
    "";
  const quest = luaString(entries.Quest) ?? luaString(entries.quest) ?? info ?? description ?? area;
  const rewardType =
    luaString(entries.Type) ??
    luaString(entries.type) ??
    fallbackType ??
    inferRewardType(reward, questPoints);
  const amount = luaNumber(entries.Amount) ?? luaNumber(entries.amount) ?? questPoints;
  const isPermanent = luaBoolean(entries.Permanent) ?? luaBoolean(entries.permanent) ?? true;
  const id =
    luaString(entries.id) ??
    `act${act}:${rewardType}:${area}:${quest}${description !== undefined ? `:${description}` : ""}`;

  return parseWithSchema(
    Pob2QuestRewardSchema,
    {
      id,
      act,
      rewardType,
      area,
      quest,
      reward,
      isPermanent,
      formatVersion,
      ...(description !== undefined ? { description } : {}),
      ...(info !== undefined ? { info } : {}),
      ...(stat !== undefined ? { stat } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(questPoints !== undefined ? { questPoints } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(areaLevel !== undefined ? { areaLevel } : {}),
      ...(useConfig !== undefined ? { useConfig } : {}),
    },
    `QuestRewards.lua[${indexHint}]`,
  );
}

export function parseQuestRewardsLua(source: string): Pob2QuestReward[] {
  const tbl = parseLuaReturnTable(source);
  const out: Pob2QuestReward[] = [];

  for (let i = 0; i < tbl.array.length; i += 1) {
    const row = tbl.array[i];
    if (!isLuaTable(row)) {
      throw new Error(`Invalid QuestRewards.lua array row at index ${i}`);
    }
    const has10Shape =
      row.entries.Act !== undefined ||
      row.entries.Type !== undefined ||
      row.entries.Area !== undefined;
    out.push(
      buildQuestRewardRow(
        row.entries,
        0,
        undefined,
        undefined,
        has10Shape ? "act_type_area_1_0" : "legacy",
        `row#${i}`,
      ),
    );
  }

  for (const [actKey, actVal] of Object.entries(tbl.entries)) {
    const actNum = parseActNumber(actKey);
    if (!isLuaTable(actVal)) {
      continue;
    }
    for (const [typeKey, typeVal] of Object.entries(actVal.entries)) {
      if (!isLuaTable(typeVal)) {
        continue;
      }
      for (const [areaKey, areaVal] of Object.entries(typeVal.entries)) {
        if (!isLuaTable(areaVal)) {
          continue;
        }
        if (areaVal.array.length > 0) {
          for (let j = 0; j < areaVal.array.length; j += 1) {
            const sub = areaVal.array[j];
            if (isLuaTable(sub)) {
              out.push(
                buildQuestRewardRow(
                  sub.entries,
                  actNum,
                  typeKey,
                  areaKey,
                  "act_type_area_1_0",
                  `${actKey}.${typeKey}.${areaKey}#${j}`,
                ),
              );
            }
          }
        } else {
          out.push(
            buildQuestRewardRow(
              areaVal.entries,
              actNum,
              typeKey,
              areaKey,
              "act_type_area_1_0",
              `${actKey}.${typeKey}.${areaKey}`,
            ),
          );
        }
      }
    }
  }

  out.sort((a, b) => a.act - b.act || a.id.localeCompare(b.id));
  return out;
}

function readOrderedLuaStrings(val: LuaValue | undefined): string[] {
  if (!isLuaTable(val)) return [];
  const out: string[] = [];
  for (const item of orderedLuaTableValues(val)) {
    if (typeof item === "string") {
      const cleaned = item.trim();
      if (cleaned.length > 0) out.push(cleaned);
    }
  }
  return out;
}

function parseTreeQuestRewardOptions(rawOptions: LuaValue | undefined): string[] {
  if (!isLuaTable(rawOptions)) return [];
  const out: string[] = [];
  for (const entry of orderedLuaTableValues(rawOptions)) {
    if (!isLuaTable(entry)) continue;
    const stats = readOrderedLuaStrings(entry.entries.stats);
    if (stats.length > 0) {
      out.push(stats.join(" / "));
    }
  }
  return out;
}

function buildTreeQuestRewardRow(nodeId: number, tbl: LuaTableValue): Pob2QuestReward {
  const e = tbl.entries;
  const name = (luaString(e.name) ?? "").trim();
  const stringId = (luaString(e.stringId) ?? "").trim();
  const stats = readOrderedLuaStrings(e.stats);
  const options = parseTreeQuestRewardOptions(e.options);
  const { act, label: area } = inferQuestRewardActFromStringId(stringId);
  const statText = stats.join("; ");
  const fallbackLabel = name.length > 0 ? name : `Node #${nodeId}`;
  const rewardText = statText.length > 0 ? statText : options.join(" | ") || fallbackLabel;
  const rewardType = inferRewardType(rewardText, undefined);
  const spMatch = /\+(\d+)\s+to\s+spirit\b/i.exec(statText);
  const amount = spMatch?.[1] !== undefined ? Number.parseInt(spMatch[1], 10) : undefined;
  return parseWithSchema(
    Pob2QuestRewardSchema,
    {
      id: stringId.length > 0 ? `tree:${nodeId}:${stringId}` : `tree:${nodeId}`,
      act,
      description: area,
      rewardType,
      area,
      info: fallbackLabel,
      quest: fallbackLabel,
      reward: rewardText,
      ...(statText.length > 0 ? { stat: statText } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(options.length > 0 ? { options } : {}),
      useConfig: false,
      isPermanent: true,
      formatVersion: "tree_nodes_1_0",
    },
    `TreeData/tree.lua[${nodeId}]`,
  );
}

/**
 * Extract `Pob2QuestReward` rows from PoB2 `v0.27.0+` `TreeData/1_0/tree.lua`
 * `isQuestReward = true` passive nodes when `Data/QuestRewards.lua` is absent.
 */
export function parseQuestRewardsFromTreeLua(source: string): Pob2QuestReward[] {
  const root = parseLuaReturnTable(source);
  const nodesTable = isLuaTable(root.entries.nodes) ? root.entries.nodes : null;
  if (nodesTable === null) {
    return [];
  }
  const out: Pob2QuestReward[] = [];
  for (const [rawId, val] of Object.entries(nodesTable.entries)) {
    if (!/^\d+$/.test(rawId) || !isLuaTable(val)) continue;
    if (luaBoolean(val.entries.isQuestReward) !== true) continue;
    out.push(buildTreeQuestRewardRow(Number.parseInt(rawId, 10), val));
  }
  out.sort((a, b) => a.act - b.act || a.id.localeCompare(b.id));
  return out;
}

export function loadQuestRewardsFromTreeDir(poe2RootDir: string): Pob2QuestReward[] {
  const treeDataDir = path.join(poe2RootDir, "TreeData");
  if (!fs.existsSync(treeDataDir)) {
    return [];
  }
  const tree10 = path.join(treeDataDir, "1_0", "tree.lua");
  if (fs.existsSync(tree10)) {
    const parsed = parseQuestRewardsFromTreeLua(fs.readFileSync(tree10, "utf8"));
    if (parsed.length > 0) {
      return parsed;
    }
  }
  const dirs = fs
    .readdirSync(treeDataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+_\d+/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
  for (const dir of dirs) {
    const cand = path.join(treeDataDir, dir, "tree.lua");
    if (fs.existsSync(cand)) {
      const parsed = parseQuestRewardsFromTreeLua(fs.readFileSync(cand, "utf8"));
      if (parsed.length > 0) {
        return parsed;
      }
    }
  }
  return [];
}

export function parseSpectresLua(source: string): Pob2Spectre[] {
  const rawMap = extractEntriesMap(source, "minions");
  const out: Pob2Spectre[] = [];

  for (const [monsterTypeId, rawVal] of Object.entries(rawMap)) {
    if (!isLuaTable(rawVal)) {
      throw new Error(`Invalid Spectres.lua entry '${monsterTypeId}': expected Lua table`);
    }
    const e = rawVal.entries;
    const spiritCost =
      luaNumber(e.spiritCost) ??
      luaNumber(e.spectreReservation) ??
      luaNumber(e.reservation) ??
      luaNumber(e.cost);
    if (spiritCost === undefined) {
      // Skip monster entries without numeric reservation rather than aborting the pipeline
      // or fabricating a synthetic 0 Spirit cost against Pob2SpectreSchema.
      continue;
    }

    const companionCost = luaNumber(e.companionReservation);
    const areas = [
      ...luaStringArray(e.areas),
      ...luaStringArray(e.spawnAreas),
      ...luaStringArray(e.spawnLocation),
      ...luaStringArray(e.areaList),
    ];
    const skills = [...luaStringArray(e.skillList), ...luaStringArray(e.skills)];
    const monsterTags = luaStringArray(e.monsterTags);
    const monsterCategory = luaString(e.monsterCategory);
    const categoryLower = (monsterCategory ?? "").toLowerCase();
    const tameable =
      luaBoolean(e.tameable) ??
      luaBoolean(e.isBeast) ??
      (categoryLower.includes("beast") || companionCost !== undefined);
    const bindable = luaBoolean(e.bindable) ?? true;

    out.push(
      parseWithSchema(
        Pob2SpectreSchema,
        {
          id: monsterTypeId,
          name: luaString(e.name) ?? "",
          monsterTypeId,
          spiritCost,
          ...(companionCost !== undefined ? { companionCost } : {}),
          ...(monsterCategory !== undefined ? { monsterCategory } : {}),
          ...(monsterTags.length > 0 ? { monsterTags } : {}),
          lifeMultiplier: luaNumber(e.life) ?? 1,
          damageMultiplier: luaNumber(e.damage) ?? 1,
          damageSpread: luaNumber(e.damageSpread) ?? 0.2,
          attackTime: luaNumber(e.attackTime) ?? 1,
          areas: [...new Set(areas)].sort(),
          skills: [...new Set(skills)],
          tameable,
          bindable,
        },
        `Spectres.lua[${monsterTypeId}]`,
      ),
    );
  }

  out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return out;
}
