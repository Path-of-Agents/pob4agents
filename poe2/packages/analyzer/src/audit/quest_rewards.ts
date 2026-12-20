// SPDX-License-Identifier: GPL-3.0-only
import { escapeRegExp } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/importers";
import { matchQuestRewardsFromStats, type QuestRewardSpecInput } from "@pob4agents/importers/pure";
import {
  loadQuestKeysFromLua,
  loadQuestRewardNodesFromTree,
  type QuestRewardKeys,
  type TreeQuestRewardNode,
} from "@pob4agents/lua-bridge";
import type { DiagnoseFinding } from "@pob4agents/schema";
import { extractActiveCustomModLines, isCustomModCommentLine } from "../custom_mods.js";
import { readRecord } from "../worker_adapter.js";
import { extractConfigValuesFromSections } from "../xml_utils.js";
import { auditTreeNodeQuestRewards, extractSkillPointBonus } from "./quest_rewards_tree.js";

export type PermanentQuestCategory = "spirit" | "resistance" | "skill_points" | "life" | "choice";

export interface StructuredQuestRewardMetadata extends Omit<QuestRewardSpecInput, "configKey"> {
  readonly key?: string | undefined;
  readonly configKey?: string | null | undefined;
  readonly act: string;
  readonly actNumber?: number | null | undefined;
  readonly description?: string | undefined;
  readonly area: string;
  readonly info?: string | undefined;
  readonly type?: string | undefined;
  readonly questPoints?: number | undefined;
}

export interface CampaignQuestRewardSpec {
  readonly key: string;
  readonly act: string;
  readonly area: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: PermanentQuestCategory;
  readonly stat?: string | undefined;
  readonly options?: readonly string[] | undefined;
  readonly spiritBonus?: number | undefined;
  readonly skillPointsBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
  readonly statHintPatterns: readonly RegExp[];
}

export interface MissedQuestReward {
  readonly key: string;
  readonly act: string;
  readonly label: string;
  readonly kind: "boolean" | "option";
  readonly category: PermanentQuestCategory;
  readonly spiritBonus?: number | undefined;
  readonly skillPointsBonus?: number | undefined;
  readonly resistBonus?: Readonly<Record<string, number>> | undefined;
}

export interface CampaignQuestRewardsAudit {
  readonly source: "QuestRewards.lua" | "tree_nodes" | "skipped";
  readonly skipped: boolean;
  readonly skipReason?: string | undefined;
  readonly checkedCount: number;
  readonly missedRewards: readonly MissedQuestReward[];
  readonly missingSpiritTotal: number;
  readonly missingSkillPointsTotal: number;
  readonly missingResists: Readonly<Record<string, number>>;
  readonly expectedQuestPointsFromLua?: number | undefined;
  readonly catalystJewelGuard: string;
}

export interface AuditQuestRewardsOptions {
  readonly engineDir?: string | undefined;
  readonly questMetadata?: readonly StructuredQuestRewardMetadata[] | undefined;
  readonly questKeysOverride?: QuestRewardKeys | undefined;
  readonly importedQuestStats?: readonly string[] | undefined;
  readonly expectedCampaignSkillPoints?: number | undefined;
  readonly reportedCampaignSkillPoints?: number | undefined;
  readonly configUnavailable?: boolean | undefined;
  readonly allocatedNodeIds?: readonly number[] | undefined;
  readonly treeVersion?: string | undefined;
  readonly treeQuestNodes?: readonly TreeQuestRewardNode[] | undefined;
}

export interface CampaignQuestFindingContext {
  readonly isWeGameImport?: boolean | undefined;
  readonly charLevel?: number | undefined;
  readonly target?: string | undefined;
  readonly configPayloadOk?: boolean | undefined;
}

const CATALYST_JEWEL_GUARD =
  "Breach Catalysts apply to jewellery (Rings/Amulets) only; never recommend Breach Catalysts on normal jewels.";

function exactLineRegex(text: string): RegExp {
  return new RegExp(`^\\s*${escapeRegExp(text.trim())}\\s*$`, "i");
}

function parseStructuredQuestSpec(meta: StructuredQuestRewardMetadata): CampaignQuestRewardSpec {
  const actLabel = (meta.description?.trim() || meta.act.trim() || "Campaign").trim();
  const area = meta.area.trim();
  const info = (meta.info?.trim() || meta.type?.trim() || "").trim();
  const statText = (meta.stat?.trim() || meta.reward?.trim() || "").trim();
  const options = meta.options ?? [];
  const kind: "boolean" | "option" =
    options.length > 0 || meta.hasOptions === true ? "option" : "boolean";
  const key = meta.key?.trim() || meta.configKey?.trim() || `quest${actLabel}${area}${info}`;

  let category: PermanentQuestCategory = kind === "option" ? "choice" : "life";
  let spiritBonus: number | undefined;
  let skillPointsBonus: number | undefined;
  let resistBonus: Record<string, number> | undefined;

  if (meta.questPoints !== undefined && meta.questPoints > 0) {
    category = "skill_points";
    skillPointsBonus = meta.questPoints;
  } else {
    const spBonus = extractSkillPointBonus(statText);
    const spiritMatch = /\+(\d+)\s+to\s+spirit/i.exec(statText);
    const allResMatch = /\+(\d+)%\s+to\s+all\s+elemental\s+resistances/i.exec(statText);
    const singleResMatch = /\+(\d+)%\s+to\s+(fire|cold|lightning|chaos)\s+resistance/i.exec(
      statText,
    );

    if (spBonus !== null) {
      category = "skill_points";
      skillPointsBonus = spBonus;
    } else if (spiritMatch?.[1] !== undefined) {
      category = "spirit";
      spiritBonus = Number.parseInt(spiritMatch[1], 10);
    } else if (allResMatch?.[1] !== undefined) {
      const amt = Number.parseInt(allResMatch[1], 10);
      category = "resistance";
      resistBonus = { Fire: amt, Cold: amt, Lightning: amt };
    } else if (singleResMatch?.[1] !== undefined && singleResMatch[2] !== undefined) {
      const amt = Number.parseInt(singleResMatch[1], 10);
      const el =
        singleResMatch[2].charAt(0).toUpperCase() + singleResMatch[2].slice(1).toLowerCase();
      category = "resistance";
      resistBonus = { [el]: amt };
    } else if (kind === "option") {
      category = "choice";
    } else if (/\blife\b/i.test(statText)) {
      category = "life";
    } else {
      category = "choice";
    }
  }

  // Anchored identity hints only: numeric stat/option lines are accounted for exclusively by
  // matchQuestRewardsFromStats() to avoid double-counting or substring collisions (e.g. 125% vs 25%).
  const statHintPatterns: RegExp[] = [];
  if (info.length > 0) {
    statHintPatterns.push(exactLineRegex(info));
  }
  statHintPatterns.push(exactLineRegex(key));

  const detailSuffix =
    statText.length > 0
      ? ` (${statText})`
      : options.length > 0
        ? ` (${options.length} choices)`
        : "";
  const label = `${actLabel} ${area}${info.length > 0 ? ` — ${info}` : ""}${detailSuffix}`.trim();

  return {
    key,
    act: actLabel,
    area,
    label,
    kind,
    category,
    ...(statText.length > 0 ? { stat: statText } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(spiritBonus !== undefined ? { spiritBonus } : {}),
    ...(skillPointsBonus !== undefined ? { skillPointsBonus } : {}),
    ...(resistBonus !== undefined ? { resistBonus } : {}),
    statHintPatterns,
  };
}

function classifyLegacyQuestKey(key: string, kind: "boolean" | "option"): CampaignQuestRewardSpec {
  const actMatch = /^quest(Act\s*\d+|Interlude\s*\d+|Epilog)/i.exec(key);
  const act = actMatch?.[1] ?? "Campaign";
  const category: PermanentQuestCategory = kind === "option" ? "choice" : "life";
  return {
    key,
    act,
    area: key,
    label: `${act}: ${key.replace(/^quest/, "")}`,
    kind,
    category,
    statHintPatterns: [exactLineRegex(key)],
  };
}

function resolveQuestSpecs(options: AuditQuestRewardsOptions): {
  readonly source: "QuestRewards.lua" | "skipped";
  readonly skipReason?: string | undefined;
  readonly specs: readonly CampaignQuestRewardSpec[];
  readonly expectedQuestPointsFromLua?: number | undefined;
} {
  let structured: readonly StructuredQuestRewardMetadata[] = [];
  if (options.questMetadata !== undefined && options.questMetadata.length > 0) {
    structured = options.questMetadata;
  } else if (options.engineDir !== undefined && options.engineDir.trim().length > 0) {
    try {
      const store = getGameDataStore({ engineDir: options.engineDir });
      const fromLua = store.getQuestRewards();
      if (fromLua.length > 0) {
        structured = fromLua;
      }
    } catch {
      structured = [];
    }
  }

  if (structured.length > 0) {
    const specs: CampaignQuestRewardSpec[] = [];
    let questPointsTotal = 0;

    for (const meta of structured) {
      if (meta.isPermanent === false) {
        continue;
      }
      const qp = meta.questPoints ?? 0;
      const tracksConfig =
        meta.useConfig !== false || (meta.key !== undefined && meta.key.trim().length > 0);
      if (meta.useConfig === false && qp > 0) {
        questPointsTotal += qp;
        continue;
      }
      if (!tracksConfig) {
        continue;
      }
      specs.push(parseStructuredQuestSpec(meta));
    }

    return {
      source: "QuestRewards.lua",
      specs,
      ...(questPointsTotal > 0 ? { expectedQuestPointsFromLua: questPointsTotal } : {}),
    };
  }

  const legacyKeys =
    options.questKeysOverride ??
    (options.engineDir !== undefined ? loadQuestKeysFromLua(options.engineDir) : null);
  if (
    legacyKeys !== null &&
    (legacyKeys.booleanKeys.length > 0 || legacyKeys.optionKeys.length > 0)
  ) {
    return {
      source: "QuestRewards.lua",
      specs: [
        ...legacyKeys.booleanKeys.map((k) => classifyLegacyQuestKey(k, "boolean")),
        ...legacyKeys.optionKeys.map((k) => classifyLegacyQuestKey(k, "option")),
      ],
    };
  }

  return {
    source: "skipped",
    skipReason:
      "Data/QuestRewards.lua is unavailable; skipped campaign quest reward audit to avoid stale hardcoded 0.x Interlude assumptions.",
    specs: [],
  };
}

function auditSkippedOrTreeNodeFallback(
  configPayload: Readonly<Record<string, unknown>>,
  options: AuditQuestRewardsOptions,
  skipReason: string | undefined,
): CampaignQuestRewardsAudit {
  const treeNodes =
    options.treeQuestNodes !== undefined && options.treeQuestNodes.length > 0
      ? options.treeQuestNodes
      : options.engineDir !== undefined || options.allocatedNodeIds !== undefined
        ? (loadQuestRewardNodesFromTree(options.engineDir, {
            treeVersion: options.treeVersion,
          })?.nodes ?? [])
        : [];
  if (treeNodes.length > 0) {
    const treeAudit = auditTreeNodeQuestRewards({
      configPayload,
      treeNodes,
      allocatedNodeIds: options.allocatedNodeIds,
      importedQuestStats: options.importedQuestStats,
      expectedCampaignSkillPoints: options.expectedCampaignSkillPoints,
      reportedCampaignSkillPoints: options.reportedCampaignSkillPoints,
    });
    return {
      source: "tree_nodes",
      skipped: false,
      ...treeAudit,
      catalystJewelGuard: CATALYST_JEWEL_GUARD,
    };
  }
  return {
    source: "skipped",
    skipped: true,
    ...(skipReason !== undefined ? { skipReason } : {}),
    checkedCount: 0,
    missedRewards: [],
    missingSpiritTotal: 0,
    missingSkillPointsTotal: 0,
    missingResists: {},
    catalystJewelGuard: CATALYST_JEWEL_GUARD,
  };
}

export function auditCampaignQuestRewards(
  configPayload: Readonly<Record<string, unknown>>,
  options: AuditQuestRewardsOptions = {},
): CampaignQuestRewardsAudit {
  if (options.configUnavailable === true) {
    return {
      source: "skipped",
      skipped: true,
      skipReason:
        "list_config failed; skipped campaign quest reward audit to avoid false missing Spirit claims.",
      checkedCount: 0,
      missedRewards: [],
      missingSpiritTotal: 0,
      missingSkillPointsTotal: 0,
      missingResists: {},
      catalystJewelGuard: CATALYST_JEWEL_GUARD,
    };
  }
  const resolved = resolveQuestSpecs(options);
  if (resolved.source === "skipped") {
    return auditSkippedOrTreeNodeFallback(configPayload, options, resolved.skipReason);
  }

  const inputsMap = extractConfigValuesFromSections(configPayload);
  for (const [k, v] of Object.entries(readRecord(configPayload, "vars"))) {
    inputsMap.set(k, v);
  }
  for (const [k, v] of Object.entries(readRecord(configPayload, "inputs"))) {
    inputsMap.set(k, v);
  }

  const importedQuestLines = (options.importedQuestStats ?? [])
    .flatMap((raw) => raw.split(/\r?\n/))
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !isCustomModCommentLine(ln));
  const customModLines = extractActiveCustomModLines(configPayload, { inputsMap });

  const unsatisfiedSpecs: CampaignQuestRewardSpec[] = [];
  for (const spec of resolved.specs) {
    const val = inputsMap.get(spec.key);
    const satisfiedInConfig =
      spec.kind === "boolean"
        ? val === true
        : typeof val === "string" && val.trim().length > 0 && val.trim().toLowerCase() !== "none";
    if (!satisfiedInConfig) {
      unsatisfiedSpecs.push(spec);
    }
  }

  const toSpecInput = (spec: CampaignQuestRewardSpec) => {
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
      stat: spec.stat,
      options: effectiveOptions,
      hasOptions: spec.kind === "option",
    };
  };
  const structuredSpecs = unsatisfiedSpecs.filter(
    (spec) => spec.stat !== undefined || (spec.options !== undefined && spec.options.length > 0),
  );

  // Layered attribution: solve importedQuestStats first so external customMods cannot cancel
  // negative tradeoffs (e.g. Qimah Option 7) to zero; then solve remaining quests via customMods.
  const aggregatedMatches = new Set<string>();
  const remainingLines: string[] = [];

  if (importedQuestLines.length > 0 && structuredSpecs.length > 0) {
    const pass1 = matchQuestRewardsFromStats(importedQuestLines, structuredSpecs.map(toSpecInput));
    for (const k of pass1.matchedKeys) aggregatedMatches.add(k);
    remainingLines.push(...pass1.remainingCustomMods);
  } else {
    remainingLines.push(...importedQuestLines);
  }

  const stillUnsatisfiedStructured = structuredSpecs.filter(
    (spec) => !aggregatedMatches.has(spec.key),
  );
  if (customModLines.length > 0 && stillUnsatisfiedStructured.length > 0) {
    const pass2 = matchQuestRewardsFromStats([], stillUnsatisfiedStructured.map(toSpecInput), {
      filteredCustomModLines: customModLines,
    });
    for (const k of pass2.matchedKeys) aggregatedMatches.add(k);
    remainingLines.push(...pass2.remainingCustomMods);
  } else {
    remainingLines.push(...customModLines);
  }
  const consumedRemaining = new Set<number>();

  const missedRewards: MissedQuestReward[] = [];
  let missingSpiritTotal = 0;
  let missingSkillPointsTotal = 0;
  const missingResists: Record<string, number> = {};

  for (const spec of unsatisfiedSpecs) {
    let satisfiedInImported = aggregatedMatches.has(spec.key);
    if (!satisfiedInImported && remainingLines.length > 0) {
      const hitIdx = remainingLines.findIndex(
        (ln, idx) =>
          !consumedRemaining.has(idx) && spec.statHintPatterns.some((pat) => pat.test(ln)),
      );
      if (hitIdx >= 0) {
        consumedRemaining.add(hitIdx);
        satisfiedInImported = true;
      }
    }

    if (!satisfiedInImported) {
      missedRewards.push({
        key: spec.key,
        act: spec.act,
        label: spec.label,
        kind: spec.kind,
        category: spec.category,
        ...(spec.spiritBonus !== undefined ? { spiritBonus: spec.spiritBonus } : {}),
        ...(spec.skillPointsBonus !== undefined ? { skillPointsBonus: spec.skillPointsBonus } : {}),
        ...(spec.resistBonus !== undefined ? { resistBonus: spec.resistBonus } : {}),
      });
      if (spec.spiritBonus !== undefined) missingSpiritTotal += spec.spiritBonus;
      if (spec.skillPointsBonus !== undefined) missingSkillPointsTotal += spec.skillPointsBonus;
      if (spec.resistBonus !== undefined) {
        for (const [el, amt] of Object.entries(spec.resistBonus)) {
          missingResists[el] = (missingResists[el] ?? 0) + amt;
        }
      }
    }
  }

  const expectedPoints = options.expectedCampaignSkillPoints ?? resolved.expectedQuestPointsFromLua;
  if (
    expectedPoints !== undefined &&
    options.reportedCampaignSkillPoints !== undefined &&
    options.reportedCampaignSkillPoints < expectedPoints
  ) {
    const deficit = expectedPoints - options.reportedCampaignSkillPoints;
    missingSkillPointsTotal += deficit;
    missedRewards.push({
      key: "campaign_passive_skill_points",
      act: "Campaign",
      label: `Campaign Permanent Skill Points (${options.reportedCampaignSkillPoints}/${expectedPoints}; missing ${deficit} point(s))`,
      kind: "boolean",
      category: "skill_points",
      skillPointsBonus: deficit,
    });
  }

  return {
    source: "QuestRewards.lua",
    skipped: false,
    checkedCount: resolved.specs.length,
    missedRewards,
    missingSpiritTotal,
    missingSkillPointsTotal,
    missingResists,
    ...(resolved.expectedQuestPointsFromLua !== undefined
      ? { expectedQuestPointsFromLua: resolved.expectedQuestPointsFromLua }
      : {}),
    catalystJewelGuard: CATALYST_JEWEL_GUARD,
  };
}

function formatWhatIfTargetSlot(rawTarget: string | undefined): string {
  const trimmed = rawTarget?.trim() ?? "";
  return trimmed.length > 0 && /^[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : "main";
}

function buildCampaignSpiritQuestGuidance(
  questRewards: CampaignQuestRewardsAudit,
  context: CampaignQuestFindingContext,
): { readonly note: string; readonly command: string; readonly keys: readonly string[] } | null {
  if (context.configPayloadOk === false || questRewards.missingSpiritTotal <= 0) {
    return null;
  }
  const isWeGame = context.isWeGameImport === true;
  const charLevel = context.charLevel;
  const isEndgame = charLevel !== undefined && charLevel >= 65;
  if (!isWeGame && !isEndgame) {
    return null;
  }
  const spiritKeys = questRewards.missedRewards
    .filter((r) => r.category === "spirit" && r.kind === "boolean")
    .map((r) => r.key);
  if (spiritKeys.length === 0) {
    return null;
  }
  const sourceLead = isWeGame
    ? "WeGame 导入未导出主线任务奖励"
    : `终局角色（Lv${charLevel}）未勾选主线精魂奖励`;
  if (questRewards.source === "tree_nodes") {
    const labels = questRewards.missedRewards
      .filter((r) => r.category === "spirit" && r.kind === "boolean")
      .map((r) => r.label)
      .join("、");
    const note = ` （${sourceLead}：当前引擎以天赋树任务节点建模精魂奖励，缺失 +${questRewards.missingSpiritTotal} 精魂：${labels}，请在天赋树上分配对应免费任务节点。）`;
    return { note, command: "", keys: spiritKeys };
  }
  const configVars = Object.fromEntries(spiritKeys.map((key) => [key, true] as const));
  const targetSlot = formatWhatIfTargetSlot(context.target);
  const command = `pob2 what-if apply --target ${targetSlot} --spec '${JSON.stringify({ configVars })}' --apply`;
  const note = ` （${sourceLead}：上述 +${questRewards.missingSpiritTotal} 精魂均为无分支必得项，其余含分支选择的任务奖励不会静默代填。可一键补齐精魂任务：\`${command}\`）`;
  return { note, command, keys: spiritKeys };
}

export function buildCampaignQuestRewardsFinding(
  questRewards: CampaignQuestRewardsAudit,
  context: CampaignQuestFindingContext = {},
): DiagnoseFinding | null {
  if (context.configPayloadOk === false) {
    return {
      category: "missing_campaign_quest_rewards",
      severity: "info",
      code: "config_unavailable",
      message: "配置读取失败，无法核对主线精魂奖励，未生成补齐命令。",
      details: {
        source: "skipped",
        configPayloadOk: false,
        missingSpiritTotal: 0,
        ...(context.isWeGameImport === true ? { isWeGameImport: true } : {}),
        ...(context.charLevel !== undefined ? { charLevel: context.charLevel } : {}),
      },
    };
  }
  if (questRewards.missedRewards.length === 0) {
    return null;
  }
  const spiritGuidance = buildCampaignSpiritQuestGuidance(questRewards, context);
  return {
    category: "missing_campaign_quest_rewards",
    severity: questRewards.missingSpiritTotal > 0 ? "warning" : "advisory",
    message: `Missed ${questRewards.missedRewards.length} permanent campaign quest reward(s) (${questRewards.missingSpiritTotal} Spirit, ${questRewards.missingSkillPointsTotal} skill pts).${spiritGuidance?.note ?? ""}`,
    details: {
      source: questRewards.source,
      missedKeys: questRewards.missedRewards.map((r) => r.key),
      missingSpiritTotal: questRewards.missingSpiritTotal,
      missingResists: questRewards.missingResists,
      ...(spiritGuidance !== null
        ? {
            missingSpiritKeys: spiritGuidance.keys,
            ...(spiritGuidance.command.length > 0
              ? { spiritQuestCommand: spiritGuidance.command }
              : {}),
          }
        : {}),
      ...(context.isWeGameImport === true ? { isWeGameImport: true } : {}),
      ...(context.charLevel !== undefined ? { charLevel: context.charLevel } : {}),
    },
  };
}
