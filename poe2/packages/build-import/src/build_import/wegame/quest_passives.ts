// SPDX-License-Identifier: GPL-3.0-only
import {
  foldHan,
  isRecord,
  ownValue,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { matchQuestRewardsFromStats, type QuestRewardSpecInput } from "./quest_config.js";
import {
  matchChoiceQuestEffectId,
  WEGAME_QUEST_PASSIVE_MAP,
  type WeGameChoiceQuestPassive,
  type WeGameFixedQuestPassive,
  type WeGameQuestChoiceOption,
  type WeGameQuestPassiveSpec,
  type WeGameTreeQuestNodeInput,
} from "./quest_passive_table.js";
import { isProgressCounterStat, type WeGameTranslator } from "./translate.js";
import {
  buildVariantNodeMap,
  resolveWeGameVariantOverrideEffectId,
  type TreeVariantNodeSpec,
} from "./variant_nodes.js";

export type {
  WeGameChoiceQuestPassive,
  WeGameFixedQuestPassive,
  WeGameQuestChoiceOption,
  WeGameQuestPassiveSpec,
  WeGameTreeQuestNodeInput,
};
export { WEGAME_QUEST_PASSIVE_MAP };

export type WeGameQuestAbi = "quest_rewards_lua" | "tree_nodes";

export interface WeGameVariantOverride {
  readonly nodeId: number;
  readonly effectId: number;
}

export function isWeGameQuestPassiveHash(
  nodeId: number,
  extraTreeQuestNodes?: ReadonlyMap<number, WeGameTreeQuestNodeInput>,
): boolean {
  return WEGAME_QUEST_PASSIVE_MAP.has(nodeId) || extraTreeQuestNodes?.has(nodeId) === true;
}

export interface ExtractedWeGameQuestPassives {
  readonly treeHashes: readonly number[];
  readonly confirmedBooleanKeys: ReadonlySet<string>;
  readonly overrideQuestMods: readonly string[];
  readonly variantOverrides: readonly WeGameVariantOverride[];
  readonly allocatedTreeQuestSpecs: readonly QuestRewardSpecInput[];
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

function readExplicitOverrideEffectId(
  overrideObj: Readonly<Record<string, unknown>>,
  validOptions: readonly WeGameQuestChoiceOption[],
): number | null {
  for (const field of ["effectId", "variantEffectId", "selectedEffectId", "effect_id"] as const) {
    const val = readOptionalNumber(overrideObj, field);
    if (val !== undefined && Number.isInteger(val) && val > 0) {
      if (validOptions.length === 0 || validOptions.some((o) => o.effectId === val)) {
        return val;
      }
    }
  }
  return null;
}

function buildTreeQuestMap(
  nodes?: readonly WeGameTreeQuestNodeInput[],
): ReadonlyMap<number, WeGameTreeQuestNodeInput> | undefined {
  if (nodes === undefined || nodes.length === 0) {
    return undefined;
  }
  return new Map(nodes.map((n) => [n.nodeId, n] as const));
}

export interface ExtractWeGameQuestPassivesOptions {
  readonly questAbi?: WeGameQuestAbi | undefined;
  readonly treeQuestNodes?: readonly WeGameTreeQuestNodeInput[] | undefined;
  readonly treeVariantNodes?: readonly TreeVariantNodeSpec[] | undefined;
}

export function extractWeGameQuestPassives(
  rawHashes: unknown,
  rawOverrides: unknown,
  translator: WeGameTranslator,
  warnings: Set<string>,
  options: ExtractWeGameQuestPassivesOptions = {},
): ExtractedWeGameQuestPassives {
  const questAbi: WeGameQuestAbi = options.questAbi ?? "quest_rewards_lua";
  const treeQuestMap = buildTreeQuestMap(options.treeQuestNodes);
  const treeHashes: number[] = [];
  const confirmedBooleanKeys = new Set<string>();
  const overrideQuestMods: string[] = [];
  const variantOverrides: WeGameVariantOverride[] = [];
  const allocatedTreeQuestSpecs: QuestRewardSpecInput[] = [];
  const unresolvedChoiceQuests: WeGameChoiceQuestPassive[] = [];
  const seenQuestHashes = new Set<number>();
  const overridesRec = isRecord(rawOverrides) ? rawOverrides : null;

  if (Array.isArray(rawHashes)) {
    for (const n of rawHashes) {
      if (typeof n !== "number" || !Number.isInteger(n)) {
        continue;
      }
      const staticSpec = WEGAME_QUEST_PASSIVE_MAP.get(n);
      const dynTreeNode = treeQuestMap?.get(n);
      if (staticSpec === undefined && dynTreeNode === undefined) {
        treeHashes.push(n);
        continue;
      }
      if (seenQuestHashes.has(n)) {
        continue;
      }
      seenQuestHashes.add(n);

      const isChoice =
        dynTreeNode !== undefined ? dynTreeNode.isChoice : staticSpec?.kind === "choice";
      const questName = dynTreeNode?.name ?? staticSpec?.name ?? `Quest Node #${n}`;

      if (questAbi === "tree_nodes") {
        // PoB2 v0.27.0+ models all 19 quest/logbook rewards directly as isQuestReward tree nodes.
        treeHashes.push(n);
        if (!isChoice) {
          const statLines =
            dynTreeNode !== undefined && dynTreeNode.stats.length > 0
              ? dynTreeNode.stats
              : staticSpec?.kind === "fixed"
                ? staticSpec.statText.split(/\r?\n/)
                : [];
          if (statLines.length > 0) {
            allocatedTreeQuestSpecs.push({
              configKey: `tree_quest_${n}`,
              useConfig: true,
              isPermanent: true,
              stat: statLines.join("\n"),
            });
          }
          continue;
        }
        const effectiveOptions: readonly WeGameQuestChoiceOption[] =
          dynTreeNode !== undefined && dynTreeNode.options.length > 0
            ? dynTreeNode.options
            : staticSpec?.kind === "choice"
              ? staticSpec.options
              : [];
        const ovVal = overridesRec !== null ? ownValue(overridesRec, String(n)) : undefined;
        let resolvedEffectId: number | null = null;
        if (isRecord(ovVal)) {
          resolvedEffectId = readExplicitOverrideEffectId(ovVal, effectiveOptions);
          const extracted = extractOverrideStatLines(ovVal, translator, questName, warnings);
          if (resolvedEffectId === null && extracted.length > 0) {
            resolvedEffectId = matchChoiceQuestEffectId(extracted, effectiveOptions);
          }
          if (resolvedEffectId === null && extracted.length > 0) {
            overrideQuestMods.push(...extracted);
          }
        }
        if (resolvedEffectId !== null) {
          variantOverrides.push({ nodeId: n, effectId: resolvedEffectId });
          const matchedOpt = effectiveOptions.find((o) => o.effectId === resolvedEffectId);
          if (matchedOpt !== undefined && matchedOpt.stats.length > 0) {
            allocatedTreeQuestSpecs.push({
              configKey: `tree_quest_${n}`,
              useConfig: true,
              isPermanent: true,
              stat: matchedOpt.stats.join("\n"),
            });
          }
        } else if (staticSpec?.kind === "choice") {
          unresolvedChoiceQuests.push(staticSpec);
        } else {
          unresolvedChoiceQuests.push({
            kind: "choice",
            hash: n,
            passiveId: dynTreeNode?.stringId ?? `QuestNode_${n}`,
            name: questName,
            configKey: `tree_quest_${n}`,
            optionsHint: effectiveOptions.map((o) => o.name).join(" / "),
            options: effectiveOptions,
          });
        }
        continue;
      }

      // Legacy v0.26.0 (quest_rewards_lua) ABI: strip quest passive hashes into Config inputs.
      if (staticSpec === undefined) {
        continue;
      }
      if (staticSpec.kind === "fixed") {
        if (staticSpec.configKey !== null) {
          confirmedBooleanKeys.add(staticSpec.configKey);
        } else {
          for (const part of staticSpec.statText.split(/\r?\n/)) {
            const trimmed = part.trim();
            if (trimmed.length > 0) {
              overrideQuestMods.push(trimmed);
            }
          }
        }
        continue;
      }
      const ovVal = overridesRec !== null ? ownValue(overridesRec, String(n)) : undefined;
      const extracted = isRecord(ovVal)
        ? extractOverrideStatLines(ovVal, translator, staticSpec.name, warnings)
        : [];
      if (extracted.length > 0) {
        overrideQuestMods.push(...extracted);
      } else {
        unresolvedChoiceQuests.push(staticSpec);
      }
    }
  }

  if (unresolvedChoiceQuests.length > 0) {
    const labels = unresolvedChoiceQuests.map((q) => `${q.name} (${q.optionsHint})`).join("; ");
    const targetHint =
      questAbi === "tree_nodes" ? "Passive Tree (<VariantOverride>)" : "Config tab";
    warnings.add(
      `WeGame GetTalentTree returned null skill_overrides for ${unresolvedChoiceQuests.length} campaign choice quest reward(s); verify choices on the ${targetHint}: ${labels}.`,
    );
  }

  variantOverrides.sort((a, b) => a.nodeId - b.nodeId || a.effectId - b.effectId);

  return {
    treeHashes,
    confirmedBooleanKeys,
    overrideQuestMods,
    variantOverrides,
    allocatedTreeQuestSpecs,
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
  readonly variantOverrides: readonly WeGameVariantOverride[];
  readonly allocatedTreeQuestSpecs: readonly QuestRewardSpecInput[];
  readonly questMods: string[];
  readonly confirmedQuestBooleanKeys: ReadonlySet<string>;
  readonly questPassiveCount: number;
}

function matchAttrKindByLabel(raw: string): "str" | "dex" | "int" | null {
  const norm = foldHan(raw).trim().toLowerCase();
  if (norm.length === 0) return null;
  const isStr = norm === "strength" || norm === "力量";
  const isDex = norm === "dexterity" || norm === "敏捷";
  const isInt = norm === "intelligence" || norm === "智慧" || norm === "智力";
  if (isStr) return "str";
  if (isDex) return "dex";
  if (isInt) return "int";
  return null;
}

function matchSingleAttrKindFromStats(stats: unknown): "str" | "dex" | "int" | null {
  if (!Array.isArray(stats)) return null;
  let found: "str" | "dex" | "int" | null = null;
  for (const raw of stats) {
    if (typeof raw !== "string") continue;
    for (const part of raw.split(/\r?\n/)) {
      const norm = foldHan(part).trim().toLowerCase();
      if (norm.includes("all attributes") || norm.includes("全属性") || norm.includes("所有属性")) {
        continue;
      }
      let kind: "str" | "dex" | "int" | null = null;
      if (/\bto strength\b/.test(norm) || /(?:^|\s|\d)力量$/.test(norm)) kind = "str";
      else if (/\bto dexterity\b/.test(norm) || /(?:^|\s|\d)敏捷$/.test(norm)) kind = "dex";
      else if (/\bto intelligence\b/.test(norm) || /(?:^|\s|\d)(?:智慧|智力)$/.test(norm)) {
        kind = "int";
      }
      if (kind !== null) {
        if (found !== null && found !== kind) return null;
        found = kind;
      }
    }
  }
  return found;
}

function classifyAttributeOverrideNode(
  v: Readonly<Record<string, unknown>>,
): "str" | "dex" | "int" | null {
  const str = readOptionalNumber(v, "grantedStrength") ?? 0;
  const dex = readOptionalNumber(v, "grantedDexterity") ?? 0;
  const intVal = readOptionalNumber(v, "grantedIntelligence") ?? 0;
  const posCount = (str > 0 ? 1 : 0) + (dex > 0 ? 1 : 0) + (intVal > 0 ? 1 : 0);
  if (posCount === 0) return null;
  if (posCount === 1) {
    if (str > 0) return "str";
    if (dex > 0) return "dex";
    return "int";
  }
  // Multiple granted attributes > 0 (e.g. conquered attribute node with "+X to all Attributes"
  // or a bonus attribute mod): prefer explicit node name, then unique strict maximum, then single-attr stat line.
  const byName = matchAttrKindByLabel(readOptionalString(v, "name") ?? "");
  if (
    byName !== null &&
    ((byName === "str" && str > 0) ||
      (byName === "dex" && dex > 0) ||
      (byName === "int" && intVal > 0))
  ) {
    return byName;
  }
  if (str > dex && str > intVal) return "str";
  if (dex > str && dex > intVal) return "dex";
  if (intVal > str && intVal > dex) return "int";
  const byStat = matchSingleAttrKindFromStats(v.stats);
  if (
    byStat !== null &&
    ((byStat === "str" && str > 0) ||
      (byStat === "dex" && dex > 0) ||
      (byStat === "int" && intVal > 0))
  ) {
    return byStat;
  }
  return null;
}

export function parseWeGameTreeSection(
  tree: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
  options: ExtractWeGameQuestPassivesOptions = {},
): ParsedWeGameTree {
  const treeQuestMap = buildTreeQuestMap(options.treeQuestNodes);
  const questPassives = extractWeGameQuestPassives(
    tree.hashes,
    tree.skill_overrides,
    translator,
    warnings,
    options,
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
              typeof n === "number" &&
              Number.isInteger(n) &&
              !isWeGameQuestPassiveHash(n, treeQuestMap),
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
  const variantNodeMap = buildVariantNodeMap(options.treeVariantNodes);
  const mergedVariantOverrides = new Map<number, number>();
  for (const ov of questPassives.variantOverrides) {
    mergedVariantOverrides.set(ov.nodeId, ov.effectId);
  }
  if (isRecord(tree.skill_overrides)) {
    for (const [k, v] of Object.entries(tree.skill_overrides)) {
      if (!isRecord(v) || !/^\d+$/.test(k)) continue;
      const nid = Number.parseInt(k, 10);
      if (isWeGameQuestPassiveHash(nid, treeQuestMap)) continue;
      const variantSpec = variantNodeMap.get(nid);
      if (variantSpec !== undefined) {
        const effectId = resolveWeGameVariantOverrideEffectId(v, variantSpec, translator);
        if (effectId !== null) {
          mergedVariantOverrides.set(nid, effectId);
        } else {
          warnings.add(
            `WeGame skill_overrides for ascendancy variant node '${variantSpec.name}' (#${nid}) could not be matched to a PoB2 option; verify choice on the Passive Tree.`,
          );
        }
        continue;
      }
      const attrKind = classifyAttributeOverrideNode(v);
      if (attrKind === "str") strSet.add(nid);
      else if (attrKind === "dex") dexSet.add(nid);
      else if (attrKind === "int") intSet.add(nid);
    }
  }
  const variantOverrides: WeGameVariantOverride[] = [...mergedVariantOverrides.entries()]
    .map(([nodeId, effectId]) => ({ nodeId, effectId }))
    .sort((a, b) => a.nodeId - b.nodeId || a.effectId - b.effectId);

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
    variantOverrides,
    allocatedTreeQuestSpecs: questPassives.allocatedTreeQuestSpecs,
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
    readonly questAbi?: WeGameQuestAbi | undefined;
    readonly allocatedTreeQuestSpecs?: readonly QuestRewardSpecInput[] | undefined;
    readonly questRewards?: readonly QuestRewardSpecInput[] | undefined;
    readonly fallbackBoolKeys: readonly string[];
    readonly fallbackOptKeys: readonly string[];
    readonly confirmedBooleanKeys?: ReadonlySet<string> | undefined;
  },
): ResolvedWeGameQuestConfig {
  if (options.questAbi === "tree_nodes") {
    // PoB2 v0.27.0+ tree_nodes ABI: do NOT emit deprecated Config quest keys.
    // Deduct stats already granted by allocated tree quest nodes so hybrid payloads never double-count.
    const allocatedSpecs = options.allocatedTreeQuestSpecs ?? [];
    if (questMods.length > 0 && allocatedSpecs.length > 0) {
      const confirmedTreeKeys = new Set(
        allocatedSpecs
          .map((s) => s.configKey)
          .filter((k): k is string => k !== null && k.length > 0),
      );
      const matched = matchQuestRewardsFromStats(questMods, allocatedSpecs, {
        confirmedBooleanKeys: confirmedTreeKeys,
      });
      return {
        questBoolEntries: [],
        questOptEntries: [],
        customMods: matched.remainingCustomMods,
      };
    }
    return {
      questBoolEntries: [],
      questOptEntries: [],
      customMods: questMods,
    };
  }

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
