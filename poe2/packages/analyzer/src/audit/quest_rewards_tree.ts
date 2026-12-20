// SPDX-License-Identifier: GPL-3.0-only
import { matchQuestRewardsFromStats, type QuestRewardSpecInput } from "@pob4agents/importers/pure";
import type { TreeQuestRewardNode } from "@pob4agents/lua-bridge";
import { extractActiveCustomModLines, isCustomModCommentLine } from "../custom_mods.js";
import { readRecord } from "../worker_adapter.js";
import { extractConfigValuesFromSections } from "../xml_utils.js";

export interface TreeQuestMissedEntry {
  readonly key: string;
  readonly act: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: "spirit" | "resistance" | "skill_points" | "life" | "choice";
  readonly spiritBonus?: number | undefined;
  readonly skillPointsBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
}

export interface TreeQuestAuditInput {
  readonly configPayload: Readonly<Record<string, unknown>>;
  readonly treeNodes: readonly TreeQuestRewardNode[];
  readonly allocatedNodeIds?: readonly number[] | undefined;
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
    if (cached === -1) {
      return -1;
    }
    if (cached !== null && cached >= minPos) {
      return cached;
    }
    if (re.lastIndex < minPos) {
      re.lastIndex = minPos;
    }
    const m = re.exec(statText);
    return m !== null ? m.index : -1;
  };

  let pos = 0;
  const len = statText.length;
  while (pos < len) {
    const plus = statText.indexOf("+", pos);
    if (plus === -1) {
      break;
    }
    let digitEnd = plus + 1;
    while (digitEnd < len) {
      const code = statText.charCodeAt(digitEnd);
      if (code >= 48 && code <= 57) {
        digitEnd += 1;
      } else {
        break;
      }
    }
    if (digitEnd === plus + 1) {
      pos = plus + 1;
      continue;
    }
    let afterWs = digitEnd;
    while (afterWs < len && /\s/.test(statText.charAt(afterWs))) {
      afterWs += 1;
    }
    if (afterWs === digitEnd || afterWs >= len) {
      pos = digitEnd;
      continue;
    }
    if (afterWs >= cachedLineEnd) {
      cachedLineEnd = findLineEnd(statText, afterWs);
    }
    const lineEnd = cachedLineEnd;
    nextSkillIdx = advanceToAtLeast(skillRe, nextSkillIdx, afterWs);
    nextPassiveIdx = advanceToAtLeast(passiveSkillRe, nextPassiveIdx, afterWs);
    if (
      (nextSkillIdx >= 0 && nextSkillIdx < lineEnd) ||
      (nextPassiveIdx >= 0 && nextPassiveIdx < lineEnd)
    ) {
      return Number.parseInt(statText.slice(plus + 1, digitEnd), 10);
    }
    if (nextSkillIdx === -1 && nextPassiveIdx === -1) {
      return null;
    }
    pos = afterWs;
  }
  return null;
}

function inferActLabelFromQuestNode(node: TreeQuestRewardNode): string {
  const sid = node.stringId.toLowerCase();
  if (sid.includes("logbookquestrune")) {
    return "Expedition Logbook";
  }
  if (
    sid.includes("spiritdraught1") ||
    sid.includes("manorgargoyle") ||
    sid.includes("cronedrop")
  ) {
    return "Act 1";
  }
  if (sid.includes("medallion") || sid.includes("kinarhashrine")) {
    return "Act 2";
  }
  if (
    sid.includes("spiritdraught2") ||
    sid.includes("soulcoreconsumable") ||
    sid.includes("snakeladypotion")
  ) {
    return "Act 3";
  }
  if (
    sid.includes("tattoo") ||
    sid.includes("navalicorpse") ||
    sid.includes("act4totem") ||
    sid.includes("justicescale")
  ) {
    return "Act 4";
  }
  if (sid.includes("gemcrustskull") || sid.includes("waterwheelvial")) {
    return "Act 5";
  }
  return "Campaign";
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
  const act = inferActLabelFromQuestNode(node);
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
  for (const rawId of input.allocatedNodeIds ?? []) {
    if (Number.isInteger(rawId) && rawId > 0) {
      allocatedSet.add(rawId);
    }
  }

  const inputsMap = extractConfigValuesFromSections(input.configPayload);
  for (const [k, v] of Object.entries(readRecord(input.configPayload, "vars"))) {
    inputsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(readRecord(input.configPayload, "inputs"))) {
    inputsMap.set(k, v);
  }

  const importedQuestLines = (input.importedQuestStats ?? [])
    .flatMap((raw) => raw.split(/\r?\n/))
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !isCustomModCommentLine(ln));
  const customModLines = extractActiveCustomModLines(input.configPayload, { inputsMap });

  const unsatisfied = input.treeNodes
    .filter((node) => !allocatedSet.has(node.nodeId))
    .map((node) => classifyTreeQuestNode(node));

  const toSpecInput = (spec: ReturnType<typeof classifyTreeQuestNode>): QuestRewardSpecInput => ({
    configKey: spec.key,
    useConfig: true,
    isPermanent: true,
    ...(spec.stat !== undefined ? { stat: spec.stat } : {}),
    ...(spec.options !== undefined ? { options: spec.options } : {}),
    hasOptions: spec.kind === "option",
  });

  const structuredSpecs = unsatisfied.filter(
    (spec) => spec.stat !== undefined || (spec.options !== undefined && spec.options.length > 0),
  );
  const aggregatedMatches = new Set<string>();
  if (importedQuestLines.length > 0 && structuredSpecs.length > 0) {
    const pass1 = matchQuestRewardsFromStats(importedQuestLines, structuredSpecs.map(toSpecInput));
    for (const k of pass1.matchedKeys) aggregatedMatches.add(k);
  }
  const stillUnsatisfied = structuredSpecs.filter((spec) => !aggregatedMatches.has(spec.key));
  if (customModLines.length > 0 && stillUnsatisfied.length > 0) {
    const pass2 = matchQuestRewardsFromStats([], stillUnsatisfied.map(toSpecInput), {
      filteredCustomModLines: customModLines,
    });
    for (const k of pass2.matchedKeys) aggregatedMatches.add(k);
  }

  const missedRewards: TreeQuestMissedEntry[] = [];
  let missingSpiritTotal = 0;
  let missingSkillPointsTotal = 0;
  const missingResistsMap = new Map<string, number>();

  for (const spec of unsatisfied) {
    if (aggregatedMatches.has(spec.key)) {
      continue;
    }
    missedRewards.push({
      key: spec.key,
      act: spec.act,
      label: spec.label,
      kind: spec.kind,
      category: spec.category,
      ...(spec.spiritBonus !== undefined ? { spiritBonus: spec.spiritBonus } : {}),
      ...(spec.resistBonus !== undefined ? { resistBonus: spec.resistBonus } : {}),
    });
    if (spec.spiritBonus !== undefined) {
      missingSpiritTotal += spec.spiritBonus;
    }
    if (spec.resistBonus !== undefined) {
      for (const [el, amt] of Object.entries(spec.resistBonus)) {
        missingResistsMap.set(el, (missingResistsMap.get(el) ?? 0) + amt);
      }
    }
  }

  if (
    input.expectedCampaignSkillPoints !== undefined &&
    input.reportedCampaignSkillPoints !== undefined &&
    input.reportedCampaignSkillPoints < input.expectedCampaignSkillPoints
  ) {
    const deficit = input.expectedCampaignSkillPoints - input.reportedCampaignSkillPoints;
    missingSkillPointsTotal += deficit;
    missedRewards.push({
      key: "campaign_passive_skill_points",
      act: "Campaign",
      label: `Campaign Permanent Skill Points (${input.reportedCampaignSkillPoints}/${input.expectedCampaignSkillPoints}; missing ${deficit} point(s))`,
      kind: "boolean",
      category: "skill_points",
      skillPointsBonus: deficit,
    });
  }

  const missingResists: Record<string, number> = {};
  for (const [el, amt] of missingResistsMap.entries()) {
    missingResists[el] = amt;
  }

  return {
    checkedCount: input.treeNodes.length,
    missedRewards,
    missingSpiritTotal,
    missingSkillPointsTotal,
    missingResists,
  };
}
