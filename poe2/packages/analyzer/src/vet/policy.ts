// SPDX-License-Identifier: GPL-3.0-only
import type {
  VetAblationProbe,
  VetAllowedAction,
  VetBlockedReason,
  VetBuildIdentity,
  VetCardMode,
  VetEvidenceEntry,
  VetMissingEvidenceItem,
  VetNextAction,
  VetPanel,
  VetPolicy,
  VetPricing,
  VetRedTextGate,
  VetStartupBarrier,
  VetStepDecision,
  VetVerifyInVideoItem,
} from "@pob4agents/schema";
import {
  buildSelfFixStepDecision,
  findUncappedPlayerResists,
  isPanelBaselineUnknown,
  isPlayerBodyFragileWithSquire,
} from "./step_decision.js";
import type { VetTradeContext, VetXmlSnapshot } from "./types.js";

function buildVerifyInVideoAndMissing(params: {
  readonly snapshot: VetXmlSnapshot;
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly pricing: VetPricing;
  readonly redTextGate: VetRedTextGate;
}): {
  readonly verifyInVideo: readonly VetVerifyInVideoItem[];
  readonly missingEvidence: readonly VetMissingEvidenceItem[];
} {
  const { snapshot, identity, panel, pricing, redTextGate } = params;
  const verifyInVideo: VetVerifyInVideoItem[] = [];
  const missingEvidence: VetMissingEvidenceItem[] = [];

  if (identity.sourceKind === "no_link_guide") {
    verifyInVideo.push({
      evidenceId: "VID-1",
      itemZh: "向作者索要或核对真实 PoB2 / pobb.in / WeGame / d2core 构筑链接",
      whyZh: "仅有口播/文字描述，缺失装备与天赋原盘，无法核验真实 DPS、EHP 与造价",
    });
    for (const claim of snapshot.claimedUnverifiedLines.slice(0, 2)) {
      verifyInVideo.push({
        evidenceId: `VID-${verifyInVideo.length + 1}`,
        itemZh: `视频口播宣称未核实：「${claim.slice(0, 48)}」`,
        whyZh: "需在原视频实机画面或真实 PoB2 导入后再核验",
      });
    }
    missingEvidence.push(
      { field: "buildXml", state: "missing_slot", noteZh: "缺少 PoB2 分享链接或 XML 原盘" },
      { field: "panel.dps_ehp", state: "unknown", noteZh: "无原盘不可算真实 DPS/EHP，禁止编造" },
      { field: "pricing.total", state: "unknown", noteZh: "无装备清单不可估整套造价" },
    );
    return { verifyInVideo, missingEvidence };
  }

  if (redTextGate.active) {
    verifyInVideo.push({
      evidenceId: "VID-RT",
      itemZh: `进游戏或看实机录像确认 ${redTextGate.coreCount} 条未模拟核心机制是否真实生效`,
      whyZh: "PoB2 未完整模拟红字机制，直接按面板换装/改天赋可能破坏触发或生存闭环",
    });
  }
  if (snapshot.timelessJewels.length > 0) {
    const names = snapshot.timelessJewels.map((j) => j.name).join(" / ");
    verifyInVideo.push({
      evidenceId: "VID-TJ",
      itemZh: `核对永恒珠宝（${names}）的具体种子号、征服者与插槽覆盖大点`,
      whyZh: "同名永恒珠宝种子不同效果完全不同，市集最低价同名款不可直接照买",
    });
  }
  if (identity.companionSeparation.hasSquire) {
    verifyInVideo.push({
      evidenceId: "VID-SQ",
      itemZh: "实机确认侍从输出节奏与玩家本体走位承伤（PoB2 未汇总侍从独立 DPS）",
      whyZh: "侍从副装备集 6 件神装不给玩家本体加抗性或血量",
    });
    missingEvidence.push({
      field: "companionSeparation.minionDps",
      state: "unknown",
      noteZh: "PoB2 未直接汇总侍从 DPS，不编造侍从秒伤",
    });
  }
  if (pricing.unpricedItems.length > 0) {
    missingEvidence.push({
      field: "pricing.unpricedItems",
      state: "omitted",
      noteZh: `含 ${pricing.unpricedItems.length} 件未定价装备（黄装/底材/种子件），不可用暗金底价冒充整套下界`,
    });
  }
  if (identity.skillTruncationDetected) {
    missingEvidence.push({
      field: "skills.secondaryGroups",
      state: "omitted",
      noteZh: `全盘共 ${snapshot.skillGroups.length} 个技能组（启用 ${snapshot.enabledSkillGroupCount} 组），首屏仅摘要主技能，未展开组不凭空臆测`,
    });
  }
  if (panel.resists.fire.final.state === "unknown") {
    missingEvidence.push({
      field: "panel.resists",
      state: "unknown",
      noteZh: "离线未跑 PoB2 引擎，实时抗性与 DPS 需启动引擎复核",
    });
  }

  return { verifyInVideo, missingEvidence };
}

function collectBlockedReasonsForBuild(params: {
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly pricing: VetPricing;
  readonly redTextGate: VetRedTextGate;
  readonly breakingProbe: VetAblationProbe | undefined;
  readonly tradeContext?: VetTradeContext | undefined;
}): VetBlockedReason[] {
  const { identity, panel, pricing, redTextGate, breakingProbe, tradeContext } = params;
  const blockedReasons: VetBlockedReason[] = [];
  if (redTextGate.active) {
    blockedReasons.push({
      code: "RED_TEXT_GATE",
      messageZh: `存在 ${redTextGate.coreCount} 条未模拟核心机制（红字停闸），确认保护范围前禁止优化、换装或市集推荐`,
      evidenceIds: ["VID-RT"],
    });
  }
  if (identity.parallelSets.requiresUserChoice) {
    blockedReasons.push({
      code: "PARALLEL_SET_CHOICE_REQUIRED",
      messageZh: `检测到 ${identity.parallelSets.variants.length} 套无等级提示平行变体，未选目标场景前禁止捏造转型顺序`,
      evidenceIds: ["BAR-SET"],
    });
  }
  if (breakingProbe !== undefined) {
    blockedReasons.push({
      code: "LOAD_BEARING_RESIST_BREAK",
      messageZh: breakingProbe.noteZh,
      evidenceIds: [breakingProbe.evidenceId],
    });
  }
  if (tradeContext?.guestModeDegraded === true) {
    blockedReasons.push({
      code: "UNSIMULATED_GUEST_DEGRADE",
      messageZh: "游客模式放宽链接丢掉了硬抗性/属性下限且未经引擎实算，禁止当作安全升级推荐",
      evidenceIds: ["TRD-GUEST"],
    });
  }
  if (pricing.budgetTooLowForTarget) {
    blockedReasons.push({
      code: "UNVERIFIED_BUDGET_SUB",
      messageZh:
        "目标含高门槛核心暗金与未定价黄装，当前预算下无已实算平替，禁止虚构低价总造价与保留率",
      evidenceIds: ["PRC-1"],
    });
  }
  if (isPlayerBodyFragileWithSquire(identity, panel)) {
    blockedReasons.push({
      code: "PLAYER_BODY_FRAGILE",
      messageZh: "玩家本体严重缺装/负抗，侍从 6 件神装不给玩家本体加血抗，必须先修玩家本体抗性",
      evidenceIds: ["VID-SQ"],
    });
  }
  return blockedReasons;
}

function selectPolicyActionsForBuild(params: {
  readonly mode: VetCardMode;
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly redTextGate: VetRedTextGate;
  readonly breakingProbe: VetAblationProbe | undefined;
  readonly tradeContext?: VetTradeContext | undefined;
}): {
  readonly allowedActions: readonly VetAllowedAction[];
  readonly nextActions: readonly VetNextAction[];
} {
  const { mode, identity, panel, redTextGate, breakingProbe, tradeContext } = params;

  if (redTextGate.active) {
    return {
      allowedActions: ["confirm_red_text", "verify_in_game", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "confirm_red_text",
          titleZh: "先确认红字核心机制保护范围",
          instructionZh:
            "请先确认上述未模拟核心机制是否必须保留、以及你的真实触发条件，再继续后续优化",
          evidenceIds: ["VID-RT"],
        },
        {
          role: "fallback",
          actionId: "verify_in_game",
          titleZh: "先看实机录像或游戏内实测",
          instructionZh: "若拿不准这些红字是否生效，先看原视频实机画面或进游戏打桩核对",
          evidenceIds: ["VID-RT"],
        },
      ],
    };
  }
  if (identity.parallelSets.requiresUserChoice) {
    const variantTitles = identity.parallelSets.variants.map((v) => v.title).join(" / ");
    return {
      allowedActions: ["choose_parallel_set", "verify_in_game", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "choose_parallel_set",
          titleZh: "先选择目标场景变体",
          instructionZh: `请先选定要照抄的一套方案（${variantTitles}），不要把平行方案当成升级顺序`,
          evidenceIds: ["BAR-SET"],
        },
        {
          role: "fallback",
          actionId: "verify_in_game",
          titleZh: "核对各方案适用场景",
          instructionZh: "先确认你当前主刷清图还是攻坚打王，再只针对该套配装",
          evidenceIds: ["BAR-SET"],
        },
      ],
    };
  }
  if (tradeContext?.guestModeDegraded === true) {
    return {
      allowedActions: ["keep_current_gear", "verify_in_game", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "keep_current_gear",
          titleZh: "拒绝丢抗放宽链，保留当前装备",
          instructionZh: "当前游客放宽链接丢掉了硬下限且未实算，先留旧装或补足预算后按严格条件重搜",
          evidenceIds: ["TRD-GUEST"],
        },
        {
          role: "fallback",
          actionId: "fix_resist_or_attr_gap",
          titleZh: "先补齐抗性余量再搜装",
          instructionZh: "先从符文/其他槽位补出抗性余量，降低该槽硬门槛后再查市集",
          evidenceIds: ["TRD-GUEST"],
        },
      ],
    };
  }
  if (breakingProbe !== undefined) {
    return {
      allowedActions: ["keep_current_gear", "fix_resist_or_attr_gap", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "keep_current_gear",
          titleZh: "拦截破抗换装，先保抗性底线",
          instructionZh: `先保留 ${breakingProbe.targetName}，新件必须先把摘下后的抗性缺口写进必选下限`,
          evidenceIds: [breakingProbe.evidenceId],
        },
        {
          role: "fallback",
          actionId: "fix_resist_or_attr_gap",
          titleZh: "从其他槽位先腾出抗性余量",
          instructionZh: "先在天赋/符文或其他防具补满抗性，再把该槽位换成进攻件",
          evidenceIds: [breakingProbe.evidenceId],
        },
      ],
    };
  }
  if (isPlayerBodyFragileWithSquire(identity, panel)) {
    return {
      allowedActions: ["fix_resist_or_attr_gap", "verify_in_game", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "fix_resist_or_attr_gap",
          titleZh: "先补齐玩家本体防具与三抗",
          instructionZh: "别被侍从 6 件神装误导，优先给玩家本体补齐头/衣/手/鞋/首饰并拉满元素抗性",
          evidenceIds: ["VID-SQ"],
        },
        {
          role: "fallback",
          actionId: "verify_in_game",
          titleZh: "实机核对侍从承伤与输出",
          instructionZh: "PoB2 未汇总侍从独立 DPS，本体满抗后再进图验证实际清图与生存",
          evidenceIds: ["VID-SQ"],
        },
      ],
    };
  }
  if (isPanelBaselineUnknown(panel)) {
    return {
      allowedActions: ["verify_in_game", "ask_followup_ai"],
      nextActions: [
        {
          role: "primary",
          actionId: "verify_in_game",
          titleZh: "先核实实算面板基线",
          instructionZh: "当前离线面板未知，先启动本地 PoB2 引擎或进游戏核对三抗与精魂余量再动装备",
          evidenceIds: ["VERIFY-BASE"],
        },
        {
          role: "fallback",
          actionId: "ask_followup_ai",
          titleZh: "复制本短卡核对机制边界",
          instructionZh: "可先复制短卡问机制与门槛，勿在无基线数据前盲目买装",
          evidenceIds: ["VERIFY-BASE"],
        },
      ],
    };
  }
  return {
    allowedActions: [
      "free_spirit_or_quest_fix",
      "fix_resist_or_attr_gap",
      "safe_gear_swap",
      "verify_in_game",
      "ask_followup_ai",
    ],
    nextActions: [
      {
        role: "primary",
        actionId: mode === "self_fix" ? "fix_resist_or_attr_gap" : "verify_in_game",
        titleZh: mode === "self_fix" ? "按约束优先执行当前单步" : "先核实实机条件与造价边界",
        instructionZh:
          mode === "self_fix"
            ? "先完成免费精魂/主线奖励与抗性属性硬缺口，再单槽小步换装"
            : "先对照上方三段面板与未定价清单确认预算与手感，再决定是否抄车",
        evidenceIds: ["PNL-1"],
      },
      {
        role: "fallback",
        actionId: "ask_followup_ai",
        titleZh: "复制本短卡贴给任意免费 AI 追问",
        instructionZh: "想问机制原理或预算取舍时，直接复制整张短卡追问，避免重复喂原盘",
        evidenceIds: ["PNL-1"],
      },
    ],
  };
}

function buildEvidenceLedger(params: {
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly pricing: VetPricing;
  readonly redTextGate: VetRedTextGate;
  readonly probes: readonly VetAblationProbe[];
  readonly barriers: readonly VetStartupBarrier[];
  readonly verifyInVideo: readonly VetVerifyInVideoItem[];
  readonly tradeContext?: VetTradeContext | undefined;
}): readonly VetEvidenceEntry[] {
  const { identity, panel, pricing, redTextGate, probes, barriers, verifyInVideo, tradeContext } =
    params;
  const entries = new Map<string, VetEvidenceEntry>();
  const add = (id: string, kind: VetEvidenceEntry["kind"], labelZh: string): void => {
    if (!entries.has(id)) {
      entries.set(id, { id, kind, labelZh });
    }
  };

  add("PNL-1", "panel", "角色面板与三段切片快照");
  if (isPanelBaselineUnknown(panel)) {
    add("VERIFY-BASE", "panel", "离线/未知面板基线（未启动 PoB2 引擎计算）");
  }
  if (findUncappedPlayerResists(panel).length > 0) {
    add("RES-GAP", "panel", "玩家本体元素抗性缺口");
  }
  if (panel.attrDeficits.length > 0) {
    add("ATTR-GAP", "panel", "角色力/敏/智属性需求缺口");
  }
  add("FREE-SPIRIT", "panel", "免费主线精魂奖励或精魂超支/重复保留组检查");
  if (identity.parallelSets.requiresUserChoice) {
    add("BAR-SET", "barrier", "多套无等级提示平行配置方案检测");
  }
  if (tradeContext?.guestModeDegraded === true) {
    add("TRD-GUEST", "trade", "游客模式市集搜索放宽条件丢失硬下限");
  }
  add("PRC-1", "pricing", pricing.pricedRange.noteZh);
  if (redTextGate.active) {
    add("VID-RT", "red_text", `红字停闸（${redTextGate.coreCount} 条核心未模拟机制）`);
  }
  for (const v of verifyInVideo) {
    add(v.evidenceId, "video", v.itemZh);
  }
  for (const p of probes) {
    add(p.evidenceId, "ablation", `${p.targetName}: ${p.noteZh}`);
  }
  for (const b of barriers) {
    add(b.id, "barrier", b.summaryZh);
  }
  return [...entries.values()];
}

/**
 * Policy-layer convergence: deterministically compute allowed actions, hard blockers,
 * and strictly bounded nextActions (1 primary + at most 1 fallback), with a complete
 * `evidence` ledger so zero `evidenceIds` ever dangle.
 */
export function deriveVetPolicy(params: {
  readonly mode: VetCardMode;
  readonly snapshot: VetXmlSnapshot;
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly pricing: VetPricing;
  readonly redTextGate: VetRedTextGate;
  readonly probes: readonly VetAblationProbe[];
  readonly barriers: readonly VetStartupBarrier[];
  readonly tradeContext?: VetTradeContext | undefined;
}): {
  readonly policy: VetPolicy;
  readonly evidence: readonly VetEvidenceEntry[];
  readonly verifyInVideo: readonly VetVerifyInVideoItem[];
  readonly missingEvidence: readonly VetMissingEvidenceItem[];
  readonly stepDecision?: VetStepDecision | undefined;
} {
  const { mode, snapshot, identity, panel, pricing, redTextGate, probes, barriers, tradeContext } =
    params;
  let blockedReasons: VetBlockedReason[];
  let allowedActions: readonly VetAllowedAction[];
  let nextActions: readonly VetNextAction[];

  if (identity.sourceKind === "no_link_guide") {
    blockedReasons = [
      {
        code: "MISSING_BUILD_LINK",
        messageZh: "缺少 PoB2 分享链接或 XML 原盘，禁止编造 DPS、EHP 或整套造价",
        evidenceIds: ["VID-1"],
      },
    ];
    allowedActions = ["supply_build_link", "verify_in_game", "ask_followup_ai"];
    nextActions = [
      {
        role: "primary",
        actionId: "supply_build_link",
        titleZh: "先补齐构筑链接再验车",
        instructionZh: "请提供 pobb.in / WeGame / d2core 链接或 PoB2 分享码后再算真实面板与清单",
        evidenceIds: ["VID-1"],
      },
      {
        role: "fallback",
        actionId: "verify_in_game",
        titleZh: "无链接时仅核实实机画面",
        instructionZh: "在原视频里核对装备词条、抗性与打王实机耗时，切勿照口播低价直接买装",
        evidenceIds: ["VID-1"],
      },
    ];
  } else {
    const requestedSlot = tradeContext?.targetSlot?.trim().toLowerCase();
    const breakingProbe =
      requestedSlot !== undefined && requestedSlot.length > 0
        ? probes.find(
            (p) => p.breaksHardConstraint && p.targetName.toLowerCase().includes(requestedSlot),
          )
        : undefined;
    blockedReasons = collectBlockedReasonsForBuild({
      identity,
      panel,
      pricing,
      redTextGate,
      breakingProbe,
      tradeContext,
    });
    const selected = selectPolicyActionsForBuild({
      mode,
      identity,
      panel,
      redTextGate,
      breakingProbe,
      tradeContext,
    });
    allowedActions = selected.allowedActions;
    nextActions = selected.nextActions;
  }

  const { verifyInVideo, missingEvidence } = buildVerifyInVideoAndMissing({
    snapshot,
    identity,
    panel,
    pricing,
    redTextGate,
  });

  const stepDecision =
    mode === "self_fix"
      ? buildSelfFixStepDecision({
          identity,
          panel,
          redTextGate,
          probes,
          tradeContext,
          blockedReasons,
        })
      : undefined;

  const evidence = buildEvidenceLedger({
    identity,
    panel,
    pricing,
    redTextGate,
    probes,
    barriers,
    verifyInVideo,
    tradeContext,
  });

  return {
    policy: {
      allowedActions,
      blockedReasons,
      nextActions: nextActions.slice(0, 2),
    },
    evidence,
    verifyInVideo,
    missingEvidence,
    ...(stepDecision !== undefined ? { stepDecision } : {}),
  };
}
