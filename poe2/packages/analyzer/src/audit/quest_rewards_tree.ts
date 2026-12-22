// SPDX-License-Identifier: GPL-3.0-only

import {
  matchQuestRewardsFromStats,
  type QuestRewardSpecInput,
} from "@pob4agents/build-import/pure";
import { inferQuestRewardActFromStringId, isExpeditionLogbookQuestReward } from "@pob4agents/core";
import type { TreeQuestRewardNode } from "@pob4agents/lua-bridge";
import type { MissedQuestReward } from "@pob4agents/schema";
import { extractActiveCustomModLines, isCustomModCommentLine } from "../custom_mods.js";
import { readRecord } from "../worker_adapter.js";
import { extractConfigValuesFromSections } from "../xml_utils.js";

export type TreeQuestMissedEntry = MissedQuestReward;

export interface TreeQuestAuditInput {
  readonly configPayload: Readonly<Record<string, unknown>>;
  readonly treeNodes: readonly TreeQuestRewardNode[];
  readonly allocatedNodeIds: readonly number[];
  readonly importedQuestStats?: readonly string[] | undefined;
  readonly expectedCampaignSkillPoints?: number | undefined;
  readonly reportedCampaignSkillPoints?: number | undefined;
}

export interface TreeQuestAuditCoreResult {
  readonly checkedCount: number;
  readonly missedRewards: readonly TreeQuestMissedEntry[];
  readonly missingSpiritTotal: number;
  readonly missingSkillPointsTotal: number;
  readonly missingResists: Readonly<Record<string, number>>;
  readonly missedLogbookBoons?: readonly TreeQuestMissedEntry[];
  readonly missingLogbookSpiritTotal?: number;
  readonly missingLogbookResists?: Readonly<Record<string, number>>;
}

export interface QuestConfigAttributionContext {
  readonly inputsMap: ReadonlyMap<string, unknown>;
  readonly importedQuestLines: readonly string[];
  readonly customModLines: readonly string[];
}

export interface LayeredQuestSpecCarrier {
  readonly key: string;
  readonly kind: "boolean" | "option";
  readonly stat?: string | undefined;
  readonly options?: readonly string[] | undefined;
}

export interface LayeredQuestAttributionResult {
  readonly matchedKeys: ReadonlySet<string>;
  readonly remainingLines: readonly string[];
}

const LINE_BREAK_CHAR_RE = /[\r\n\u2028\u2029]/;

function findLineEnd(text: string, start: number): number {
  let i = start;
  while (i < text.length && !LINE_BREAK_CHAR_RE.test(text.charAt(i))) {
    i += 1;
  }
  return i;
}

export function extractSkillPointBonus(statText: string): number | null {
  const skillRe = /skill\s+point/gi;
  const passiveSkillRe = /passive\s+skill\s+point/gi;
  let nextSkillIdx: number | null = null;
  let nextPassiveIdx: number | null = null;
  let cachedLineEnd = 0;

  const advanceToAtLeast = (re: RegExp, cached: number | null, minPos: number): number => {
    if (cached === -1) return -1;
    if (cached !== null && cached >= minPos) return cached;
    if (re.lastIndex < minPos) re.lastIndex = minPos;
    const m = re.exec(statText);
    return m !== null ? m.index : -1;
  };

  let pos = 0;
  const len = statText.length;
  while (pos < len) {
    const plus = statText.indexOf("+", pos);
    if (plus === -1) break;
    let digitEnd = plus + 1;
    while (digitEnd < len) {
      const code = statText.charCodeAt(digitEnd);
      if (code >= 48 && code <= 57) digitEnd += 1;
      else break;
    }
    if (digitEnd === plus + 1) {
      pos = plus + 1;
      continue;
    }
    let afterWs = digitEnd;
    while (afterWs < len && /\s/.test(statText.charAt(afterWs))) afterWs += 1;
    if (afterWs === digitEnd || afterWs >= len) {
      pos = digitEnd;
      continue;
    }
    if (afterWs >= cachedLineEnd) cachedLineEnd = findLineEnd(statText, afterWs);
    const lineEnd = cachedLineEnd;
    nextSkillIdx = advanceToAtLeast(skillRe, nextSkillIdx, afterWs);
    nextPassiveIdx = advanceToAtLeast(passiveSkillRe, nextPassiveIdx, afterWs);
    if (
      (nextSkillIdx >= 0 && nextSkillIdx < lineEnd) ||
      (nextPassiveIdx >= 0 && nextPassiveIdx < lineEnd)
    ) {
      return Number.parseInt(statText.slice(plus + 1, digitEnd), 10);
    }
    if (nextSkillIdx === -1 && nextPassiveIdx === -1) return null;
    pos = afterWs;
  }
  return null;
}

/** Shared config-inputs + customMods + importedQuestStats extraction for both quest reward ABIs. */
export function collectQuestConfigAttributionContext(
  configPayload: Readonly<Record<string, unknown>>,
  importedQuestStats?: readonly string[] | undefined,
): QuestConfigAttributionContext {
  const inputsMap = extractConfigValuesFromSections(configPayload);
  for (const [k, v] of Object.entries(readRecord(configPayload, "vars"))) {
    inputsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(readRecord(configPayload, "inputs"))) {
    inputsMap.set(k, v);
  }
  const importedQuestLines = (importedQuestStats ?? [])
    .flatMap((raw) => raw.split(/\r?\n/))
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !isCustomModCommentLine(ln));
  const customModLines = extractActiveCustomModLines(configPayload, { inputsMap });
  return { inputsMap, importedQuestLines, customModLines };
}

/**
 * Shared 2-pass layered quest stat attribution: solve `importedQuestStats` first so external
 * `customMods` cannot cancel negative tradeoffs to zero, then solve remaining quests via `customMods`.
 */
export function runLayeredQuestStatAttribution(
  specs: readonly LayeredQuestSpecCarrier[],
  ctx: Pick<QuestConfigAttributionContext, "importedQuestLines" | "customModLines">,
): LayeredQuestAttributionResult {
  const toSpecInput = (spec: LayeredQuestSpecCarrier): QuestRewardSpecInput => {
    const fallbackStat = spec.stat?.trim() ?? "";
    const effectiveOptions =
      spec.options !== undefined && spec.options.length > 0
        ? spec.options
        : spec.kind === "option" && fallbackStat.length > 0
          ? [fallbackStat]
          : spec.options;
    return {
      configKey: spec.key,
      useConfig: true,
      isPermanent: true,
      ...(spec.stat !== undefined ? { stat: spec.stat } : {}),
      ...(effectiveOptions !== undefined ? { options: effectiveOptions } : {}),
      hasOptions: spec.kind === "option",
    };
  };
  const structuredSpecs = specs.filter(
    (spec) => spec.stat !== undefined || (spec.options !== undefined && spec.options.length > 0),
  );
  const matchedKeys = new Set<string>();
  const remainingLines: string[] = [];

  if (ctx.importedQuestLines.length > 0 && structuredSpecs.length > 0) {
    const pass1 = matchQuestRewardsFromStats(
      ctx.importedQuestLines,
      structuredSpecs.map(toSpecInput),
    );
    for (const k of pass1.matchedKeys) matchedKeys.add(k);
    remainingLines.push(...pass1.remainingCustomMods);
  } else {
    remainingLines.push(...ctx.importedQuestLines);
  }

  const stillUnsatisfied = structuredSpecs.filter((spec) => !matchedKeys.has(spec.key));
  if (ctx.customModLines.length > 0 && stillUnsatisfied.length > 0) {
    const pass2 = matchQuestRewardsFromStats([], stillUnsatisfied.map(toSpecInput), {
      filteredCustomModLines: ctx.customModLines,
    });
    for (const k of pass2.matchedKeys) matchedKeys.add(k);
    remainingLines.push(...pass2.remainingCustomMods);
  } else {
    remainingLines.push(...ctx.customModLines);
  }
  return { matchedKeys, remainingLines };
}

/** Shared campaign permanent skill point deficit check across both quest reward ABIs. */
export function appendCampaignSkillPointDeficit(
  missedRewards: TreeQuestMissedEntry[],
  expectedPoints: number | undefined,
  reportedPoints: number | undefined,
): number {
  if (
    expectedPoints === undefined ||
    reportedPoints === undefined ||
    reportedPoints >= expectedPoints
  ) {
    return 0;
  }
  const deficit = expectedPoints - reportedPoints;
  missedRewards.push({
    key: "campaign_passive_skill_points",
    act: "Campaign",
    label: `Campaign Permanent Skill Points (${reportedPoints}/${expectedPoints}; missing ${deficit} point(s))`,
    kind: "boolean",
    category: "skill_points",
    skillPointsBonus: deficit,
  });
  return deficit;
}

function classifyTreeQuestNode(node: TreeQuestRewardNode): {
  readonly key: string;
  readonly act: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: "spirit" | "resistance" | "skill_points" | "life" | "choice";
  readonly stat?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly spiritBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
} {
  const act = inferQuestRewardActFromStringId(node.stringId).label;
  const key = node.stringId.length > 0 ? node.stringId : `tree_quest_node_${node.nodeId}`;
  const kind: "boolean" | "option" = node.isChoice ? "option" : "boolean";
  const hasResist = Object.keys(node.resistBonus).length > 0;
  const statJoined = node.stats.join("\n").trim();
  const optionStats = node.options
    .map((opt) => opt.stats.join("\n").trim())
    .filter((s) => s.length > 0);

  let category: "spirit" | "resistance" | "skill_points" | "life" | "choice" = "choice";
  if (node.spiritBonus > 0) {
    category = "spirit";
  } else if (hasResist) {
    category = "resistance";
  } else if (kind === "option") {
    category = "choice";
  } else if (/\b(life|mana)\b/i.test(statJoined)) {
    category = "life";
  }

  const detailSuffix =
    statJoined.length > 0
      ? ` (${statJoined.replaceAll("\n", "; ")})`
      : optionStats.length > 0
        ? ` (${optionStats.length} choices)`
        : "";
  const label = `${act} ${node.name} (#${node.nodeId})${detailSuffix}`.trim();

  return {
    key,
    act,
    label,
    kind,
    category,
    ...(statJoined.length > 0 ? { stat: statJoined } : {}),
    ...(optionStats.length > 0 ? { options: optionStats } : {}),
    ...(node.spiritBonus > 0 ? { spiritBonus: node.spiritBonus } : {}),
    ...(hasResist ? { resistBonus: node.resistBonus } : {}),
  };
}

/**
 * Audit PoE2 `1.0` (`v0.27.0+`) permanent campaign & Expedition Logbook quest rewards
 * modeled as `isQuestReward = true` passive tree nodes when `Data/QuestRewards.lua` is absent.
 */
export function auditTreeNodeQuestRewards(input: TreeQuestAuditInput): TreeQuestAuditCoreResult {
  const allocatedSet = new Set<number>();
  for (const rawId of input.allocatedNodeIds) {
    if (Number.isInteger(rawId) && rawId > 0) {
      allocatedSet.add(rawId);
    }
  }

  const ctx = collectQuestConfigAttributionContext(input.configPayload, input.importedQuestStats);
  const unsatisfied = input.treeNodes
    .filter((node) => !allocatedSet.has(node.nodeId))
    .map((node) => classifyTreeQuestNode(node));
  const { matchedKeys } = runLayeredQuestStatAttribution(unsatisfied, ctx);

  const missedRewards: TreeQuestMissedEntry[] = [];
  let missingSpiritTotal = 0;
  let missingSkillPointsTotal = 0;
  const missingResistsMap = new Map<string, number>();
  const missedLogbookBoons: TreeQuestMissedEntry[] = [];
  let missingLogbookSpiritTotal = 0;
  const missingLogbookResistsMap = new Map<string, number>();

  for (const spec of unsatisfied) {
    if (matchedKeys.has(spec.key)) {
      continue;
    }
    const entry: TreeQuestMissedEntry = {
      key: spec.key,
      act: spec.act,
      label: spec.label,
      kind: spec.kind,
      category: spec.category,
      ...(spec.spiritBonus !== undefined ? { spiritBonus: spec.spiritBonus } : {}),
      ...(spec.resistBonus !== undefined ? { resistBonus: spec.resistBonus } : {}),
    };
    if (isExpeditionLogbookQuestReward(spec.key)) {
      missedLogbookBoons.push(entry);
      if (spec.spiritBonus !== undefined) missingLogbookSpiritTotal += spec.spiritBonus;
      if (spec.resistBonus !== undefined) {
        for (const [el, amt] of Object.entries(spec.resistBonus)) {
          missingLogbookResistsMap.set(el, (missingLogbookResistsMap.get(el) ?? 0) + amt);
        }
      }
      continue;
    }
    missedRewards.push(entry);
    if (spec.spiritBonus !== undefined) missingSpiritTotal += spec.spiritBonus;
    if (spec.resistBonus !== undefined) {
      for (const [el, amt] of Object.entries(spec.resistBonus)) {
        missingResistsMap.set(el, (missingResistsMap.get(el) ?? 0) + amt);
      }
    }
  }

  missingSkillPointsTotal += appendCampaignSkillPointDeficit(
    missedRewards,
    input.expectedCampaignSkillPoints,
    input.reportedCampaignSkillPoints,
  );

  const missingResists: Record<string, number> = {};
  for (const [el, amt] of missingResistsMap.entries()) {
    missingResists[el] = amt;
  }
  const missingLogbookResists: Record<string, number> = {};
  for (const [el, amt] of missingLogbookResistsMap.entries()) {
    missingLogbookResists[el] = amt;
  }

  return {
    checkedCount: input.treeNodes.length,
    missedRewards,
    missingSpiritTotal,
    missingSkillPointsTotal,
    missingResists,
    ...(missedLogbookBoons.length > 0 ? { missedLogbookBoons } : {}),
    ...(missingLogbookSpiritTotal > 0 ? { missingLogbookSpiritTotal } : {}),
    ...(Object.keys(missingLogbookResists).length > 0 ? { missingLogbookResists } : {}),
  };
}
