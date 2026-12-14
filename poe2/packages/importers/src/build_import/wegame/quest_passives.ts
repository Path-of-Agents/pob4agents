// SPDX-License-Identifier: GPL-3.0-only
import { ownValue, readOptionalNumber } from "@pob4agents/core";
import { isRecord } from "../../shared/guards.js";
import { matchQuestRewardsFromStats, type QuestRewardSpecInput } from "./quest_config.js";
import { isProgressCounterStat, type WeGameTranslator } from "./translate.js";

export interface WeGameFixedQuestPassive {
  readonly kind: "fixed";
  readonly hash: number;
  readonly passiveId: string;
  readonly name: string;
  readonly configKey: string;
  readonly statText: string;
}

export interface WeGameChoiceQuestPassive {
  readonly kind: "choice";
  readonly hash: number;
  readonly passiveId: string;
  readonly name: string;
  readonly configKey: string;
  readonly optionsHint: string;
}

export type WeGameQuestPassiveSpec = WeGameFixedQuestPassive | WeGameChoiceQuestPassive;

/**
 * PoE2 1.0 permanent campaign quest rewards moved from `quest_stats[]` into hidden
 * `QuestFlagRewardPassive*` passive hashes inside `GetTalentTree.hashes` (with choice
 * rewards keyed in `skill_overrides`, which WeGame CN currently serializes as `null`).
 * Verified against PoE2 1.0 `PassiveSkillsHash` and PoB2 `Data/QuestRewards.lua`.
 */
const WEGAME_QUEST_PASSIVE_ENTRIES: readonly WeGameQuestPassiveSpec[] = [
  {
    kind: "fixed",
    hash: 34570,
    passiveId: "QuestFlagRewardPassiveCroneDropUsed",
    name: "Head of the Winter Wolf",
    configKey: "questAct 1ClearfellBeira",
    statText: "+10% to Cold Resistance",
  },
  {
    kind: "fixed",
    hash: 46213,
    passiveId: "QuestFlagRewardPassiveSpiritDraught1Used",
    name: "Gembloom Skull",
    configKey: "questAct 1FreythornKing In The Mists",
    statText: "+30 to Spirit",
  },
  {
    kind: "fixed",
    hash: 17386,
    passiveId: "QuestFlagRewardPassiveManorGargoyleUsed",
    name: "Candlemass' Essence",
    configKey: "questAct 1Ogham ManorCandlemass",
    statText: "+20 to maximum Life",
  },
  {
    kind: "fixed",
    hash: 49308,
    passiveId: "QuestFlagRewardPassiveKinarhaShrineActivated",
    name: "Sisters of Garukhan",
    configKey: "questAct 2Spires of DesharSisters of Garukhan Shrine",
    statText: "+10% to Lightning Resistance",
  },
  {
    kind: "fixed",
    hash: 14354,
    passiveId: "QuestFlagRewardPassiveSpiritDraught2Used",
    name: "Gemrot Skull",
    configKey: "questAct 3Azak BogIgnagduk",
    statText: "+30 to Spirit",
  },
  {
    kind: "fixed",
    hash: 49123,
    passiveId: "QuestFlagRewardPassiveSoulCoreConsumableUsed",
    name: "The Flame Core",
    configKey: "questAct 3Jiquani's MachinariumBlackjaw",
    statText: "+10% to Fire Resistance",
  },
  {
    kind: "fixed",
    hash: 9654,
    passiveId: "QuestFlagRewardPassiveNavaliCorpseActivated",
    name: "Eye of Hinekora",
    configKey: "questAct 4Eye of HinekoraSilent Hall",
    statText: "5% increased Maximum Mana",
  },
  {
    kind: "fixed",
    hash: 48343,
    passiveId: "QuestFlagRewardPassiveWaterWheelVial-TitansHeadUsed",
    name: "Mysterious Vial",
    configKey: "questInterlude 2Khari CrossingMolten Shrine",
    statText: "5% increased maximum Life",
  },
  {
    kind: "fixed",
    hash: 55625,
    passiveId: "QuestFlagRewardPassiveGemcrustSkullUsed",
    name: "Gemcrust Skull",
    configKey: "questInterlude 3Kriar VillageLythara",
    statText: "+40 to Spirit",
  },
  {
    kind: "choice",
    hash: 22820,
    passiveId: "QuestFlagRewardPassiveMedallion",
    name: "Clan Relics",
    configKey: "questAct 2Valley of the TitansMedallion",
    optionsHint: "+1 Charm Slot + 30% Charm Charges / Duration",
  },
  {
    kind: "choice",
    hash: 52660,
    passiveId: "QuestFlagRewardPassiveSnakeLadyPotion_",
    name: "Venom Draught",
    configKey: "questAct 3Venom CryptsVenom Draught",
    optionsHint: "25% Stun Threshold / 30% Ailment Threshold / 25% Mana Regen",
  },
  {
    kind: "choice",
    hash: 61963,
    passiveId: "QuestFlagRewardPassiveAct4Totem",
    name: "Karui Lesson",
    configKey: "questAct 4Eye of HinekoraTribal Medicine",
    optionsHint: "30% Global Defences / Armour-to-Ele + Deflection + ES Recharge",
  },
  {
    kind: "choice",
    hash: 30762,
    passiveId: "QuestFlagRewardPassiveTattoo1_",
    name: "Tattoo of Tawhoa",
    configKey: "questAct 4Halls Of The DeadTawhoa's Test",
    optionsHint: "+5 Dex / +5% Lightning Res",
  },
  {
    kind: "choice",
    hash: 61559,
    passiveId: "QuestFlagRewardPassiveTattoo2",
    name: "Tattoo of Tasalio",
    configKey: "questAct 4Halls Of The DeadTasalio's Test",
    optionsHint: "+5 Int / +5% Cold Res",
  },
  {
    kind: "choice",
    hash: 7855,
    passiveId: "QuestFlagRewardPassiveTattoo3",
    name: "Tattoo of Ngamahu",
    configKey: "questAct 4Halls Of The DeadNgamahu's Test",
    optionsHint: "+5 Str / +5% Fire Res",
  },
  {
    kind: "choice",
    hash: 64768,
    passiveId: "QuestFlagRewardPassiveJusticeScaleActive",
    name: "Goddess of Justice",
    configKey: "questAct 4Abandoned PrisonGoddess of Justice",
    optionsHint: "30% Life / Mana Flask Recovery",
  },
];

export const WEGAME_QUEST_PASSIVE_MAP: ReadonlyMap<number, WeGameQuestPassiveSpec> = new Map(
  WEGAME_QUEST_PASSIVE_ENTRIES.map((entry) => [entry.hash, entry] as const),
);

export function isWeGameQuestPassiveHash(nodeId: number): boolean {
  return WEGAME_QUEST_PASSIVE_MAP.has(nodeId);
}

export interface ExtractedWeGameQuestPassives {
  readonly treeHashes: readonly number[];
  readonly confirmedBooleanKeys: ReadonlySet<string>;
  readonly overrideQuestMods: readonly string[];
  readonly questPassiveCount: number;
  readonly unresolvedChoiceQuests: readonly WeGameChoiceQuestPassive[];
}

function extractOverrideStatLines(
  overrideObj: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  questName: string,
  warnings: Set<string>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  if (Array.isArray(overrideObj.stats)) {
    for (const rawStat of overrideObj.stats) {
      if (typeof rawStat !== "string") {
        continue;
      }
      for (const part of rawStat.split(/\r?\n/)) {
        const trimmed = part.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const res = translator.translateStatLine(trimmed);
        if (!res.matched) {
          warnings.add(
            `WeGame choice quest reward '${questName}' contained untranslated skill_overrides stat line: ${trimmed}.`,
          );
          continue;
        }
        pushUnique(res.translated);
      }
    }
  }
  const str = readOptionalNumber(overrideObj, "grantedStrength") ?? 0;
  const dex = readOptionalNumber(overrideObj, "grantedDexterity") ?? 0;
  const intVal = readOptionalNumber(overrideObj, "grantedIntelligence") ?? 0;
  if (str > 0) pushUnique(`+${Math.trunc(str)} to Strength`);
  if (dex > 0) pushUnique(`+${Math.trunc(dex)} to Dexterity`);
  if (intVal > 0) pushUnique(`+${Math.trunc(intVal)} to Intelligence`);
  return out;
}

export function extractWeGameQuestPassives(
  rawHashes: unknown,
  rawOverrides: unknown,
  translator: WeGameTranslator,
  warnings: Set<string>,
): ExtractedWeGameQuestPassives {
  const treeHashes: number[] = [];
  const confirmedBooleanKeys = new Set<string>();
  const overrideQuestMods: string[] = [];
  const unresolvedChoiceQuests: WeGameChoiceQuestPassive[] = [];
  const seenQuestHashes = new Set<number>();
  const overridesRec = isRecord(rawOverrides) ? rawOverrides : null;

  if (Array.isArray(rawHashes)) {
    for (const n of rawHashes) {
      if (typeof n !== "number" || !Number.isInteger(n)) {
        continue;
      }
      const spec = WEGAME_QUEST_PASSIVE_MAP.get(n);
      if (spec === undefined) {
        treeHashes.push(n);
        continue;
      }
      if (seenQuestHashes.has(n)) {
        continue;
      }
      seenQuestHashes.add(n);
      if (spec.kind === "fixed") {
        confirmedBooleanKeys.add(spec.configKey);
        continue;
      }
      const ovVal = overridesRec !== null ? ownValue(overridesRec, String(n)) : undefined;
      const extracted = isRecord(ovVal)
        ? extractOverrideStatLines(ovVal, translator, spec.name, warnings)
        : [];
      if (extracted.length > 0) {
        overrideQuestMods.push(...extracted);
      } else {
        unresolvedChoiceQuests.push(spec);
      }
    }
  }

  if (unresolvedChoiceQuests.length > 0) {
    const labels = unresolvedChoiceQuests.map((q) => `${q.name} (${q.optionsHint})`).join("; ");
    warnings.add(
      `WeGame GetTalentTree returned null skill_overrides for ${unresolvedChoiceQuests.length} campaign choice quest reward(s); verify choices on the Config tab: ${labels}.`,
    );
  }

  return {
    treeHashes,
    confirmedBooleanKeys,
    overrideQuestMods,
    questPassiveCount: seenQuestHashes.size,
    unresolvedChoiceQuests,
  };
}

export interface ParsedWeGameTree {
  readonly nodes: number[];
  readonly ws1: number[];
  readonly ws2: number[];
  readonly ws3: number[];
  readonly attrNodes: { readonly str: number[]; readonly dex: number[]; readonly int: number[] };
  readonly questMods: string[];
  readonly confirmedQuestBooleanKeys: ReadonlySet<string>;
  readonly questPassiveCount: number;
}

export function parseWeGameTreeSection(
  tree: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
): ParsedWeGameTree {
  const questPassives = extractWeGameQuestPassives(
    tree.hashes,
    tree.skill_overrides,
    translator,
    warnings,
  );
  const baseNodes = new Set<number>(questPassives.treeHashes);
  let ws1: number[] = [];
  let ws2: number[] = [];
  let ws3: number[] = [];
  if (isRecord(tree.specialisations)) {
    for (const [setName, ids] of Object.entries(tree.specialisations)) {
      const nums = Array.isArray(ids)
        ? ids.filter(
            (n): n is number =>
              typeof n === "number" && Number.isInteger(n) && !isWeGameQuestPassiveHash(n),
          )
        : [];
      if (setName === "set1") {
        ws1 = [...new Set(nums)].sort((a, b) => a - b);
        for (const n of ws1) baseNodes.add(n);
      } else if (setName === "set2") {
        ws2 = [...new Set(nums)].sort((a, b) => a - b);
        for (const n of ws2) baseNodes.add(n);
      } else if (setName === "set3") {
        ws3 = [...new Set(nums)].sort((a, b) => a - b);
        for (const n of ws3) baseNodes.add(n);
      } else if (nums.length > 0) {
        warnings.add(`Inactive passive specialisation omitted: ${setName}`);
      }
    }
  }

  const strSet = new Set<number>();
  const dexSet = new Set<number>();
  const intSet = new Set<number>();
  if (isRecord(tree.skill_overrides)) {
    for (const [k, v] of Object.entries(tree.skill_overrides)) {
      if (!isRecord(v) || !/^\d+$/.test(k)) continue;
      const nid = Number.parseInt(k, 10);
      if (isWeGameQuestPassiveHash(nid)) continue;
      if ((readOptionalNumber(v, "grantedStrength") ?? 0) > 0) strSet.add(nid);
      else if ((readOptionalNumber(v, "grantedDexterity") ?? 0) > 0) dexSet.add(nid);
      else if ((readOptionalNumber(v, "grantedIntelligence") ?? 0) > 0) intSet.add(nid);
    }
  }

  const questMods: string[] = [...questPassives.overrideQuestMods];
  if (Array.isArray(tree.quest_stats)) {
    for (const rawQ of tree.quest_stats) {
      if (typeof rawQ !== "string") continue;
      for (const part of rawQ.split(/\r?\n/)) {
        const trimmed = part.trim();
        if (trimmed.length === 0 || isProgressCounterStat(trimmed)) continue;
        const res = translator.translateStatLine(trimmed);
        if (!res.matched) {
          warnings.add(`Untranslated quest_stat preserved: ${res.translated}`);
        }
        if (res.translated.length > 0) questMods.push(res.translated);
      }
    }
  }

  return {
    nodes: [...baseNodes].sort((a, b) => a - b),
    ws1,
    ws2,
    ws3,
    attrNodes: {
      str: [...strSet].sort((a, b) => a - b),
      dex: [...dexSet].sort((a, b) => a - b),
      int: [...intSet].sort((a, b) => a - b),
    },
    questMods,
    confirmedQuestBooleanKeys: questPassives.confirmedBooleanKeys,
    questPassiveCount: questPassives.questPassiveCount,
  };
}

export interface ResolvedWeGameQuestConfig {
  readonly questBoolEntries: ReadonlyArray<readonly [string, boolean]>;
  readonly questOptEntries: ReadonlyArray<readonly [string, string]>;
  readonly customMods: readonly string[];
}

function mergeConfirmedBooleanQuestKeys(
  entries: ReadonlyArray<readonly [string, boolean]>,
  confirmedKeys?: ReadonlySet<string>,
): ReadonlyArray<readonly [string, boolean]> {
  if (confirmedKeys === undefined || confirmedKeys.size === 0) {
    return entries;
  }
  const seen = new Set<string>();
  const out: Array<readonly [string, boolean]> = entries.map(([k, v]) => {
    seen.add(k);
    return [k, v || confirmedKeys.has(k)] as const;
  });
  for (const key of confirmedKeys) {
    if (!seen.has(key)) {
      out.push([key, true]);
    }
  }
  return out;
}

export function resolveWeGameQuestConfig(
  questMods: readonly string[],
  options: {
    readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
    readonly fallbackBoolKeys: readonly string[];
    readonly fallbackOptKeys: readonly string[];
    readonly confirmedBooleanKeys?: ReadonlySet<string> | undefined;
  },
): ResolvedWeGameQuestConfig {
  const rewards = options.questRewards;
  const hasMetadata =
    rewards?.some(
      (q) =>
        q.useConfig !== false &&
        q.isPermanent !== false &&
        q.configKey !== null &&
        q.configKey.trim().length > 0,
    ) === true;
  if (hasMetadata && rewards !== undefined) {
    const matched = matchQuestRewardsFromStats(questMods, rewards, {
      confirmedBooleanKeys: options.confirmedBooleanKeys,
    });
    return {
      questBoolEntries: mergeConfirmedBooleanQuestKeys(
        matched.booleanEntries,
        options.confirmedBooleanKeys,
      ),
      questOptEntries: matched.optionEntries,
      customMods: matched.remainingCustomMods,
    };
  }
  const fallbackBoolEntries = options.fallbackBoolKeys.map((k): readonly [string, boolean] => [
    k,
    false,
  ]);
  return {
    questBoolEntries: mergeConfirmedBooleanQuestKeys(
      fallbackBoolEntries,
      options.confirmedBooleanKeys,
    ),
    questOptEntries: options.fallbackOptKeys.map((k): readonly [string, string] => [k, ""]),
    customMods: questMods,
  };
}
