// SPDX-License-Identifier: GPL-3.0-only
import type {
  VetAblationProbe,
  VetBlockedReason,
  VetBuildIdentity,
  VetPanel,
  VetRedTextGate,
  VetStepDecision,
} from "@pob4agents/schema";
import { readKnownFourStateNumber } from "./ablation.js";
import type { VetTradeContext } from "./types.js";

export function findUncappedPlayerResists(panel: VetPanel): string[] {
  const gaps: string[] = [];
  const check = (label: string, entry: VetPanel["resists"]["fire"], isChaos = false): void => {
    if (isChaos && entry.isChaosImmune) return;
    const val = readKnownFourStateNumber(entry.final);
    if (val === null) return;
    if (!isChaos && val < entry.cap) {
      gaps.push(`${label} ${val}%/${entry.cap}%（缺 ${entry.cap - val}%）`);
    }
  };
  check("火抗", panel.resists.fire);
  check("冰抗", panel.resists.cold);
  check("电抗", panel.resists.lightning);
  return gaps;
}

export function isPlayerBodyFragileWithSquire(
  identity: VetBuildIdentity,
  panel: VetPanel,
): boolean {
  if (!identity.companionSeparation.hasSquire) return false;
  const uncapped = findUncappedPlayerResists(panel);
  return (
    identity.companionSeparation.playerEquippedCount <= 2 ||
    identity.companionSeparation.playerMissingCoreSlots.length >= 5 ||
    uncapped.length >= 2
  );
}

function isUnknownOrMissingField(field: { readonly state: string }): boolean {
  return field.state === "unknown" || field.state === "missing_slot";
}

export function isPanelBaselineUnknown(panel: VetPanel): boolean {
  return (
    isUnknownOrMissingField(panel.life) ||
    isUnknownOrMissingField(panel.resists.fire.final) ||
    isUnknownOrMissingField(panel.resists.cold.final) ||
    isUnknownOrMissingField(panel.resists.lightning.final) ||
    isUnknownOrMissingField(panel.spiritUnreserved)
  );
}

/**
 * Constraint-first single reversible step decision for `self_fix` mode:
 * (0) hard gates (missing link / red-text / parallel sets / guest degrade / load-bearing swap)
 * (1) FREE fixes first (unclaimed campaign Spirit/quest rewards, Spirit overload / duplicate groups)
 *     while surfacing any player-body resist gap warning alongside
 * (2) hard load-bearing gaps (player body resists respecting strict CI & Squire separation, attributes)
 * (3) unknown/offline panel guard (`VERIFY_BASELINE_FIRST` — NEVER `SAFE_NEXT`!)
 * (4) safe single-slot trial swap.
 */
export function buildSelfFixStepDecision(params: {
  readonly identity: VetBuildIdentity;
  readonly panel: VetPanel;
  readonly redTextGate: VetRedTextGate;
  readonly probes: readonly VetAblationProbe[];
  readonly tradeContext?: VetTradeContext | undefined;
  readonly blockedReasons: readonly VetBlockedReason[];
}): VetStepDecision {
  const { identity, panel, redTextGate, probes, tradeContext, blockedReasons } = params;

  if (identity.sourceKind === "no_link_guide") {
    return {
      doNow: "先拿到该构筑的 PoB2 / pobb.in / WeGame / d2core 分享链接或 XML 再导入",
      whyNow: "当前只有文字记录，缺失角色原盘与装备槽位，任何数值或买装清单都会失真",
      doNotDo: "先别照视频口播的低价宣称去市集扫货，也别凭感觉买核心暗金",
      checkMetricAfter: "成功导入后先看首屏三段面板、红字闸门与缺口清单",
      rollbackStep: "未产生任何游戏内改动，无需回退",
      transferableRule: "没看到真实原盘和装备槽位前，先核链接再掏钱。",
      evidenceLine: "证据: [VID-1] 无原盘/缺槽",
      evidenceIds: ["VID-1"],
    };
  }

  if (redTextGate.active) {
    return {
      doNow: `先逐条核对 ${redTextGate.coreCount} 条未模拟核心机制并确认保护范围，再进入优化`,
      whyNow: "当前触发红字停闸，未确认前直接换装或改天赋容易误拆核心机制件",
      doNotDo: "先别直接跑自动换装、改天赋或市集扫货，也不要跳过机制确认",
      checkMetricAfter: "确认完受保护的核心件后，再看单步改动前后的面板与抗性余量",
      rollbackStep: "未改动任何装备或天赋；若已试穿，直接换回原槽位装备即可",
      transferableRule: "凡是有未模拟红字的核心件，先锁保护范围再动其他槽位。",
      evidenceLine: `证据: [VID-RT] core=${redTextGate.coreCount}, impactful=${redTextGate.impactfulCount}`,
      evidenceIds: ["VID-RT"],
    };
  }

  if (identity.parallelSets.requiresUserChoice) {
    const titles = identity.parallelSets.variants.map((v) => `「${v.title}」`).join(" / ");
    return {
      doNow: `先从平行方案 ${titles} 中挑定 1 套当前目标场景，再按单步照抄`,
      whyNow: "这几套方案没有等级提示且不是递增过渡，属于平行场景变体而非升级顺序",
      doNotDo: "先别把刷图套和攻坚套硬拼成前后期过渡，更不要同时按两套买装",
      checkMetricAfter: "选定目标 Set 后复核对应场景下的抗性、精魂与主技能面板",
      rollbackStep: "切错方案时直接在 PoB2 切回原 Set 即可零损耗恢复",
      transferableRule: "多套配置先分清是「分等级过渡」还是「分场景平行」，选定一套再配装。",
      evidenceLine: `证据: [BAR-SET] variants=${identity.parallelSets.variants.length}`,
      evidenceIds: ["BAR-SET"],
    };
  }

  if (tradeContext?.guestModeDegraded === true) {
    const dropped = tradeContext.relaxedDroppedConstraints?.join("、") || "抗性/属性下限";
    return {
      doNow: "暂时保留当前装备，或补足预算/登录后按严格抗性底线重搜",
      whyNow: `游客模式严格搜装无合格结果，放宽链接丢掉了硬下限（${dropped}）且未经引擎实算`,
      doNotDo: "先别直接照放宽后的游客链接下单，避免买回破抗/破属性的废件",
      checkMetricAfter: "保留旧装时确认当前三抗与属性维持达标；新搜候选必看实算后三抗",
      rollbackStep: "未购买新件，保留原装备即零损失",
      transferableRule: "搜不到合格件宁可保留旧装，绝不拿放松掉硬底线的未实算链接凑合买。",
      evidenceLine: "证据: [TRD-GUEST] 游客放宽丢硬下限",
      evidenceIds: ["TRD-GUEST"],
    };
  }

  const requestedSlot = tradeContext?.targetSlot?.trim().toLowerCase();
  const breakingProbe =
    requestedSlot !== undefined && requestedSlot.length > 0
      ? probes.find(
          (p) => p.breaksHardConstraint && p.targetName.toLowerCase().includes(requestedSlot),
        )
      : undefined;
  if (breakingProbe !== undefined) {
    const brokenDesc = breakingProbe.brokenConstraints.join("、");
    return {
      doNow: `先保住 ${breakingProbe.targetName} 的抗性承重，只搜「补齐缺口后仍满抗」的替换件`,
      whyNow: `摘下当前槽位会立刻破抗（${brokenDesc}），硬约束未保住前不能先追输出`,
      doNotDo: "先别买纯输出/纯暴击的破抗戒指或鞋子，也别只看 DPS 涨幅下单",
      checkMetricAfter: "换上后先看游戏内火/冰/电三抗是否全部 >= 75%（留溢抗缓冲）",
      rollbackStep: "若抗性掉到 75% 以下，立刻换回原装备，先补足抗性再换槽",
      transferableRule: "换任何防具/首饰前，先看摘下旧件后缺多少抗性，再把缺口写进新件硬底线。",
      evidenceLine: `证据: [${breakingProbe.evidenceId}] ${breakingProbe.evidenceTier === "verified_replay" ? "实证回放" : "模拟假设"}`,
      evidenceIds: [breakingProbe.evidenceId],
    };
  }

  const uncappedRes = findUncappedPlayerResists(panel);
  const playerFragile = isPlayerBodyFragileWithSquire(identity, panel);
  const spiritUnreserved = readKnownFourStateNumber(panel.spiritUnreserved);
  const missingQuestSpirit = readKnownFourStateNumber(panel.missingCampaignSpirit);
  const hasFreeSpiritFix =
    (spiritUnreserved !== null && spiritUnreserved < 0) ||
    (missingQuestSpirit !== null && missingQuestSpirit > 0) ||
    panel.duplicateFreeSpiritGroups > 0;

  // Constraint-first ordering (P2-3): free Spirit/quest/support fixes FIRST (unless Squire player
  // body is critically naked/negative resist with no free fix). Always surface resist warnings!
  if (hasFreeSpiritFix && !playerFragile) {
    const resistNotice =
      uncappedRes.length > 0 ? `（完成后下一步立即补齐抗性缺口：${uncappedRes.join("、")}）` : "";
    const doNow =
      missingQuestSpirit !== null && missingQuestSpirit > 0
        ? `先做免费排查：核对未领主线精魂（+${missingQuestSpirit}）及重复精魂技能组，再调光环开关${resistNotice}`
        : `先做免费调整：关掉非核心保留或排查重复精魂技能组，把未保留精魂（当前 ${spiritUnreserved ?? "超支"}）拉回 >= 0${resistNotice}`;
    return {
      doNow,
      whyNow: "零成本解决精魂超支或未领主线奖励，比先花钱买装回报更高且零风险",
      doNotDo:
        uncappedRes.length > 0
          ? "免费精魂与抗性硬缺口未处理前，先别花钱买进攻装或高价精魂底材"
          : "精魂未理顺前先别花钱硬买高价精魂底材",
      checkMetricAfter:
        uncappedRes.length > 0
          ? "确认未保留精魂 >= 0 且核心光环全亮后，紧接着核对火/冰/电三抗是否满 75%"
          : "游戏内技能面板确认未保留精魂 >= 0 且核心光环全部亮起",
      rollbackStep: "重新勾回原光环技能即可秒退",
      transferableRule: "任何改车先走免费步（主线奖励/精魂开关/辅助宝石），再补抗性属性硬缺口。",
      evidenceLine: `证据: [FREE-SPIRIT] unreserved=${spiritUnreserved ?? "unknown"}, missingQuest=${missingQuestSpirit ?? "unknown"}`,
      evidenceIds: uncappedRes.length > 0 ? ["FREE-SPIRIT", "RES-GAP"] : ["FREE-SPIRIT"],
    };
  }

  if (playerFragile || uncappedRes.length > 0) {
    const squirePrefix = playerFragile ? "侍从 6 件神装不给玩家本体加抗性，必须先修玩家本体：" : "";
    const targetDesc =
      uncappedRes.length > 0
        ? `${squirePrefix}优先补齐玩家本体元素抗性（${uncappedRes.join("、")}）`
        : `${squirePrefix}先补齐玩家本体缺失的核心防具与抗性槽位`;
    const evId = playerFragile ? "VID-SQ" : "RES-GAP";
    return {
      doNow: targetDesc,
      whyNow: "元素抗性未满是最致命的硬生存缺口（护甲先于抗性，缺抗直接放大吃伤）",
      doNotDo: playerFragile
        ? "先别把侍从装备的抗性误当成玩家本体防御，也别先堆伤害"
        : "元素抗性拉满前，先别买纯进攻暗金或花钱追边际伤害",
      checkMetricAfter: "装备后在角色面板确认火/冰/电三抗全部达到 75% 且非负数",
      rollbackStep: "新补抗件若导致属性不足，拆回旧件或先用免费天赋/符文过渡",
      transferableRule:
        "配装按「免费调整 → 玩家本体满抗/属性/精魂 → 再换输出」排序，侍从装永远单独算。",
      evidenceLine: `证据: [${evId}] 玩家已穿=${identity.companionSeparation.playerEquippedCount}`,
      evidenceIds: [evId],
    };
  }

  if (panel.attrDeficits.length > 0) {
    const defText = panel.attrDeficits.map((d) => `${d.attr} 缺 ${d.deficit}`).join("、");
    return {
      doNow: `先用免费天赋 +5 属性点或符文补齐属性缺口（${defText}）`,
      whyNow: "属性不达标会导致装备或高等级宝石失效，属于先于输出的硬门槛",
      doNotDo: "属性未达标前先别继续升宝石等级或换高需求底材",
      checkMetricAfter: "游戏内人物面板确认力/敏/智全部满足当前装备与宝石需求",
      rollbackStep: "改回原天赋属性节点即可低成本回退",
      transferableRule: "先保抗性、精魂、属性三条硬底线，再看伤害提升。",
      evidenceLine: `证据: [ATTR-GAP] ${defText}`,
      evidenceIds: ["ATTR-GAP"],
    };
  }

  // P1-3: NEVER emit SAFE_NEXT when panel survivability/resists are unknown (offline XML)!
  if (isPanelBaselineUnknown(panel)) {
    return {
      doNow: "先用本地 PoB2 引擎实算或在游戏内打开人物面板核对当前抗性、精魂与血盾基线",
      whyNow: "当前为离线静态解析，真实抗性/精魂/DPS 均处于未知状态，无法确认换装是否会破底线",
      doNotDo: "在核实基线面板前，先别直接按攻略买装或替换防具/首饰",
      checkMetricAfter: "启动引擎实算或游戏内确认火/冰/电三抗、精魂余量与属性后再进入单步换装",
      rollbackStep: "未执行任何购买或装备变更，无需回退",
      transferableRule: "未知面板不等于安全，动手买装前必须先拿到真实抗性与精魂基线。",
      evidenceLine: "证据: [VERIFY-BASE] 离线/未知面板，禁止跳过基线核验",
      evidenceIds: ["VERIFY-BASE"],
    };
  }

  const blockCodes = blockedReasons.map((b) => b.code).join(",") || "NONE";
  return {
    doNow: "硬约束已基本满足，可针对最低效单槽做 1 次小步试穿对比后再决定是否购买",
    whyNow: "抗性、精魂与属性未见明显硬断档，可以安全进入单槽增益评估",
    doNotDo: "一次别同时换多件装，避免难以定位哪一件破坏了抗性或精魂",
    checkMetricAfter: "单槽替换后同时核对有效 DPS 与三抗/精魂余量",
    rollbackStep: "保留原槽位旧装，对比不达预期直接换回",
    transferableRule: "一次只动一个槽位，每次动完先验硬底线再看伤害。",
    evidenceLine: `证据: [PNL-1] blocks=${blockCodes}`,
    evidenceIds: ["PNL-1"],
  };
}
