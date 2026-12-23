// SPDX-License-Identifier: GPL-3.0-only

import type { QuestRewardSpecInput } from "@pob4agents/build-import/pure";
import { escapeRegExp } from "@pob4agents/core";
import { parseTreeVersionTuple } from "@pob4agents/game-data";
import { getGameDataStore } from "@pob4agents/game-store";
import {
  loadQuestKeysFromLua,
  loadQuestRewardNodesFromTree,
  loadQuestRewardsDualAbi,
  type QuestRewardKeys,
  type TreeQuestRewardNode,
} from "@pob4agents/lua-bridge";
import type {
  CampaignQuestRewardsAudit,
  DiagnoseFinding,
  MissedQuestReward,
  PermanentQuestCategory,
} from "@pob4agents/schema";
import {
  appendCampaignSkillPointDeficit,
  auditTreeNodeQuestRewards,
  collectQuestConfigAttributionContext,
  extractSkillPointBonus,
  runLayeredQuestStatAttribution,
} from "./quest_rewards_tree.js";

export type { CampaignQuestRewardsAudit, MissedQuestReward, PermanentQuestCategory };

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
  readonly source: "QuestRewards.lua" | "tree_nodes" | "skipped";
  readonly skipReason?: string | undefined;
  readonly specs: readonly CampaignQuestRewardSpec[];
  readonly treeNodes?: readonly TreeQuestRewardNode[] | undefined;
  readonly expectedQuestPointsFromLua?: number | undefined;
} {
  if (options.treeQuestNodes !== undefined && options.treeQuestNodes.length > 0) {
    return {
      source: "tree_nodes",
      specs: [],
      treeNodes: options.treeQuestNodes,
    };
  }

  let structured: readonly StructuredQuestRewardMetadata[] = [];
  const hasExplicitQuestOverride =
    (options.questMetadata !== undefined && options.questMetadata.length > 0) ||
    options.questKeysOverride !== undefined;

  if (options.questMetadata !== undefined && options.questMetadata.length > 0) {
    structured = options.questMetadata;
  } else if (
    !hasExplicitQuestOverride &&
    options.engineDir !== undefined &&
    options.engineDir.trim().length > 0
  ) {
    // Dual-ABI v0.27.0+ priority: native TreeData isQuestReward nodes or manifest.xml >= 0.27.0
    // always take precedence over an orphaned Data/QuestRewards.lua left by an in-place upgrade.
    const dual = loadQuestRewardsDualAbi(options.engineDir, {
      treeVersion: options.treeVersion,
      allowBundledFallback: false,
    });
    if (dual?.mode === "tree_nodes") {
      const resolvedNodes =
        dual.treeNodes !== undefined && dual.treeNodes.length > 0
          ? dual.treeNodes
          : (loadQuestRewardNodesFromTree(options.engineDir, {
              treeVersion: options.treeVersion,
              allowBundledFallback: !isExplicitLegacyZeroXTree(options.treeVersion),
            })?.nodes ?? []);
      return {
        source: "tree_nodes",
        specs: [],
        treeNodes: resolvedNodes,
      };
    }

    try {
      const store = getGameDataStore({ engineDir: options.engineDir });
      const fromLua = store.getQuestRewards().filter((record) => record.sourceAbi !== "tree_nodes");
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

function isTreeVersionAtLeast10(treeVersion: string | undefined): boolean {
  const trimmed = treeVersion?.trim() ?? "";
  if (trimmed.length === 0) return false;
  const tuple = parseTreeVersionTuple(trimmed);
  return tuple !== null && tuple[0] >= 1;
}

function isExplicitLegacyZeroXTree(treeVersion: string | undefined): boolean {
  const trimmed = treeVersion?.trim() ?? "";
  if (trimmed.length === 0) return false;
  const tuple = parseTreeVersionTuple(trimmed);
  return tuple !== null && tuple[0] === 0;
}

function auditTreeNodesResult(
  configPayload: Readonly<Record<string, unknown>>,
  options: AuditQuestRewardsOptions,
  treeNodes: readonly TreeQuestRewardNode[],
): CampaignQuestRewardsAudit {
  if (options.allocatedNodeIds === undefined) {
    return {
      source: "skipped",
      skipped: true,
      skipReason:
        "Passive tree state unavailable; cannot verify tree-node quest rewards without allocatedNodeIds.",
      checkedCount: 0,
      missedRewards: [],
      missingSpiritTotal: 0,
      missingSkillPointsTotal: 0,
      missingResists: {},
      catalystJewelGuard: CATALYST_JEWEL_GUARD,
    };
  }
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

function auditSkippedOrTreeNodeFallback(
  configPayload: Readonly<Record<string, unknown>>,
  options: AuditQuestRewardsOptions,
  skipReason: string | undefined,
): CampaignQuestRewardsAudit {
  const hasEngineDir = options.engineDir !== undefined && options.engineDir.trim().length > 0;
  const allowTreeFallback =
    !isExplicitLegacyZeroXTree(options.treeVersion) &&
    (hasEngineDir ||
      (options.allocatedNodeIds !== undefined && isTreeVersionAtLeast10(options.treeVersion)));
  const treeNodes =
    options.treeQuestNodes !== undefined && options.treeQuestNodes.length > 0
      ? options.treeQuestNodes
      : allowTreeFallback
        ? (loadQuestRewardNodesFromTree(options.engineDir, {
            treeVersion: options.treeVersion,
            allowBundledFallback: !isExplicitLegacyZeroXTree(options.treeVersion),
          })?.nodes ?? [])
        : [];
  if (treeNodes.length > 0) {
    return auditTreeNodesResult(configPayload, options, treeNodes);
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
  if (resolved.source === "tree_nodes") {
    const nodes = resolved.treeNodes ?? [];
    if (nodes.length > 0) {
      return auditTreeNodesResult(configPayload, options, nodes);
    }
    return {
      source: "skipped",
      skipped: true,
      skipReason:
        "Engine uses tree_nodes quest reward ABI (v0.27.0+), but no tree quest reward nodes were available.",
      checkedCount: 0,
      missedRewards: [],
      missingSpiritTotal: 0,
      missingSkillPointsTotal: 0,
      missingResists: {},
      catalystJewelGuard: CATALYST_JEWEL_GUARD,
    };
  }
  if (resolved.source === "skipped") {
    return auditSkippedOrTreeNodeFallback(configPayload, options, resolved.skipReason);
  }

  const ctx = collectQuestConfigAttributionContext(configPayload, options.importedQuestStats);

  const unsatisfiedSpecs: CampaignQuestRewardSpec[] = [];
  for (const spec of resolved.specs) {
    const val = ctx.inputsMap.get(spec.key);
    const satisfiedInConfig =
      spec.kind === "boolean"
        ? val === true
        : typeof val === "string" && val.trim().length > 0 && val.trim().toLowerCase() !== "none";
    if (!satisfiedInConfig) {
      unsatisfiedSpecs.push(spec);
    }
  }

  const { matchedKeys: aggregatedMatches, remainingLines } = runLayeredQuestStatAttribution(
    unsatisfiedSpecs,
    ctx,
  );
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
  missingSkillPointsTotal += appendCampaignSkillPointDeficit(
    missedRewards,
    expectedPoints,
    options.reportedCampaignSkillPoints,
  );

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

/**
 * Separate optional endgame advisory/info finding for unallocated Expedition Logbook boons
 * (`LogbookQuestRune*`, 10-Rune Verisium Remnant drops) kept outside campaign warnings.
 */
export function buildExpeditionLogbookBoonsFinding(
  questRewards: CampaignQuestRewardsAudit,
): DiagnoseFinding | null {
  const boons = questRewards.missedLogbookBoons;
  if (boons === undefined || boons.length === 0) {
    return null;
  }
  const labels = boons.map((b) => b.label).join("; ");
  const logbookSpirit = questRewards.missingLogbookSpiritTotal ?? 0;
  const logbookResists = questRewards.missingLogbookResists;
  return {
    category: "expedition_logbook_boons",
    severity: "info",
    code: "optional_logbook_boons",
    message: `Optional endgame Expedition Logbook boon(s) not allocated (${boons.length}: ${labels}; 10-Rune Verisium Remnant drops — excluded from regular campaign warnings).`,
    details: {
      source: questRewards.source,
      missedLogbookKeys: boons.map((b) => b.key),
      ...(logbookSpirit > 0 ? { missingLogbookSpiritTotal: logbookSpirit } : {}),
      ...(logbookResists !== undefined && Object.keys(logbookResists).length > 0
        ? { missingLogbookResists: logbookResists }
        : {}),
    },
  };
}
