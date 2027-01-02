// SPDX-License-Identifier: GPL-3.0-only
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import type { FourStateNumber, VetFacts } from "@pob4agents/schema";
import type { VetCardProjection, VetRenderedCard, VetRenderOptions } from "./types.js";

export const VET_MD_CARD_MAX_BYTES = 3_072;
export const VET_QQ_CARD_MAX_BYTES = 1_800;

const URL_SCHEME_RE = /https?:\/\/[^\s)）\]】>]+/gi;
const BARE_DOMAIN_RE =
  /\b(?:www\.)?(?:pobb\.in|poe2db\.tw|d2core\.com|poe\.ninja|pathofexile\.com|pathofexile\.tw|poe\.game\.qq\.com|pob\.codes|solvedexile\.com|bilibili\.com|b23\.tv)(?:\/[^\s)）\]】>]*)?/gi;
const FORBIDDEN_INTERNAL_FLAG_RE =
  /(?:--(?:red-text-ack|autonomous|custom-mods)(?:[=\s]+\S+)?|\bgateKey\s*[:=]\s*[`'"A-Za-z0-9_-]+)/gi;
const JUDGMENTAL_WORDING_RE = /(?:造假率|水分率)/g;

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function truncateUtf8Codepoints(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const suffix = "…";
  const budget = Math.max(0, maxBytes - utf8Bytes(suffix));
  let used = 0;
  let cut = 0;
  for (const ch of text) {
    const cb = utf8Bytes(ch);
    if (used + cb > budget) break;
    used += cb;
    cut += ch.length;
  }
  return `${text.slice(0, cut)}${suffix}`;
}

/**
 * Hard user-facing sanitizer:
 * - Always strips internal `gateKey` and `--red-text-ack` / `--autonomous` / `--custom-mods`
 * - Always strips judgmental "造假率/水分率" wording
 * - In QQ projection, strips every `http(s)://` URL and bare external domain (QQ 40054010 guard)
 */
export function sanitizeVetCardText(
  raw: string,
  options: { readonly stripUrls: boolean; readonly internalGateKey?: string | undefined },
): string {
  let out = raw
    .replace(FORBIDDEN_INTERNAL_FLAG_RE, "")
    .replace(JUDGMENTAL_WORDING_RE, "条件/场景差");
  if (options.internalGateKey !== undefined && options.internalGateKey.length >= 6) {
    out = out.replaceAll(options.internalGateKey, "");
  }
  if (options.stripUrls) {
    out = out.replace(URL_SCHEME_RE, "[链接已省略]").replace(BARE_DOMAIN_RE, "[外部站点]");
  }
  return out
    .split("\n")
    .map((ln) => ln.replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function fmtNum(v: FourStateNumber, unit = ""): string {
  if (v.state === "known") return `${Math.round(v.value).toLocaleString("en-US")}${unit}`;
  if (v.state === "confirmed_zero") return `0${unit}(确认为零)`;
  if (v.state === "missing_slot") return "缺槽";
  if (v.state === "omitted") return "省略";
  return "未知";
}

function fmtRatio(v: FourStateNumber): string {
  if (v.state === "known") return `${v.value}x`;
  if (v.state === "confirmed_zero") return "0x";
  return "未知";
}

function fmtResist(
  label: string,
  entry: VetFacts["panel"]["resists"]["fire"],
  isChaos = false,
): string {
  if (isChaos && entry.isChaosImmune) return `${label} 100%(CI)`;
  if (entry.final.state === "known") {
    const oc =
      entry.overcap.state === "known" && entry.overcap.value > 0
        ? `(+${Math.round(entry.overcap.value)})`
        : "";
    return `${label} ${Math.round(entry.final.value)}/${entry.cap}${oc}`;
  }
  if (entry.final.state === "confirmed_zero") {
    return `${label} 0/${entry.cap}`;
  }
  if (entry.final.state === "missing_slot") return `${label} 缺槽`;
  return `${label} 未知`;
}

function formatHeadline(facts: VetFacts): string {
  const id = facts.buildIdentity;
  const cls =
    id.className.state === "known"
      ? (translatePoe2ClassOrAscendancy(id.className.value, "cn") ?? id.className.value)
      : id.className.state === "missing_slot"
        ? "缺原盘"
        : "未知职业";
  const asc =
    id.ascendClassName.state === "known"
      ? (translatePoe2ClassOrAscendancy(id.ascendClassName.value, "cn") ?? id.ascendClassName.value)
      : "";
  const lv = id.level.state === "known" ? `Lv${Math.round(id.level.value)}` : "等级未知";
  const skill = id.mainSkill.state === "known" ? id.mainSkill.value : "主技能未知";
  const roleLabel = asc.length > 0 ? `${cls}/${asc}` : cls;
  const tag = facts.mode === "vet" ? "验车首屏" : "单步决策首屏";
  return `【PoE2 ${tag}】${roleLabel} ${lv}｜主技能: ${skill}`;
}

interface CardBlock {
  readonly priority: number;
  readonly text: string;
}

function buildVetModeBlocks(facts: VetFacts, compact: boolean): CardBlock[] {
  const blocks: CardBlock[] = [];
  const d = facts.dehydration;
  const p = facts.panel;
  const id = facts.buildIdentity;

  blocks.push({ priority: 0, text: formatHeadline(facts) });

  // Panel & 3-stage dehydration (ZERO 造假率/水分率)
  if (id.sourceKind === "no_link_guide") {
    blocks.push({
      priority: 1,
      text: "状态: 缺原盘/无 PoB2 分享链接（DPS=未知｜EHP=未知｜造价=未知，严禁凭口播编造数值）",
    });
  } else {
    const resLine = [
      fmtResist("火", p.resists.fire),
      fmtResist("冰", p.resists.cold),
      fmtResist("电", p.resists.lightning),
      fmtResist("混", p.resists.chaos, true),
    ].join(" / ");
    const dehydLine = `三段切片: 原盘 DPS ${fmtNum(d.asLoadedDps)} -> 同敌持续 ${fmtNum(d.sameEnemySustainedDps)}（条件依赖 ${fmtRatio(d.conditionDependencyDpsRatio)}）-> 巅峰持续 ${fmtNum(d.pinnacleSustainedDps)}（场景差 ${fmtRatio(d.scenarioDeltaDpsRatio)}）`;
    const poolLine = `生存: EHP ${fmtNum(d.asLoadedEhp)}（巅峰 ${fmtNum(d.pinnacleSustainedEhp)}）｜血 ${fmtNum(p.life)} / 盾 ${fmtNum(p.energyShield)}｜精魂余量 ${fmtNum(p.spiritUnreserved)}/${fmtNum(p.spiritTotal)}｜抗性: ${resLine}`;
    blocks.push({ priority: 1, text: `${dehydLine}\n${poolLine}` });
  }

  // Companion / Squire strict separation
  if (id.companionSeparation.hasSquire) {
    const sq = id.companionSeparation;
    blocks.push({
      priority: 1,
      text: `侍从分离: 玩家本体仅穿 ${sq.playerEquippedCount} 件（缺 ${sq.playerMissingCoreSlots.length} 个核心槽）；[Squire] 副装备集 ${sq.squireEquippedCount} 件仅归侍从，不给玩家加血抗｜侍从 DPS: 未知（未汇总不编造）`,
    });
  }

  // Parallel sets warning
  if (id.parallelSets.requiresUserChoice) {
    const names = id.parallelSets.variants
      .map((v) => `${v.title}(${v.passiveCount}点)`)
      .join(" vs ");
    blocks.push({
      priority: 1,
      text: `平行方案: 检测到无等级提示多套配置（${names}），并非分等级过渡，请先挑定一套目标场景`,
    });
  }

  // Red-text gate (ZERO raw gateKey or CLI flags)
  if (facts.redTextGate.active) {
    const items = facts.redTextGate.coreSummariesZh
      .slice(0, compact ? 2 : 3)
      .map((s) => `· ${s}`)
      .join("\n");
    blocks.push({
      priority: 1,
      text: `红字停闸（${facts.redTextGate.coreCount} 条核心未模拟机制，确认前禁跑优化/换装/市集）:\n${items}`,
    });
  }

  // Startup barriers & ablation (mechanical vs numeric, assumption vs replay)
  const importantBarriers = facts.startupBarriers.filter((b) => b.kind !== "red_text_mechanic");
  if (importantBarriers.length > 0) {
    const cap = compact ? 3 : 5;
    const lines = importantBarriers.slice(0, cap).map((b) => {
      const dep =
        b.dependencyKind === "mechanical_break"
          ? "机械断链"
          : b.dependencyKind === "numeric_scaling"
            ? "数值依赖"
            : "待查";
      const tier = b.evidenceTier === "verified_replay" ? "实证回放" : "模拟替代(假设)";
      return `- [${dep}/${tier}] ${b.summaryZh}`;
    });
    blocks.push({ priority: 2, text: `启动门槛与关键依赖:\n${lines.join("\n")}` });
  }

  if (facts.ablationProbes.length > 0 && !compact) {
    const lines = facts.ablationProbes.slice(0, 3).map((pr) => {
      const tier = pr.evidenceTier === "verified_replay" ? "可买/实有回放(实证)" : "模拟替代(假设)";
      return `- [${pr.evidenceId}/${tier}] ${pr.targetName}: ${pr.noteZh}`;
    });
    blocks.push({ priority: 4, text: `定向消融(最多3项):\n${lines.join("\n")}` });
  }

  // Pricing boundary (priced range + unpriced checklist, NEVER fake low total)
  const pr = facts.pricing;
  const unpricedCount = pr.unpricedItems.length;
  const unpricedPreview = pr.unpricedItems
    .slice(0, compact ? 2 : 4)
    .map((u) => `${u.slot}:${u.name}(${u.reason === "omitted" ? "省略" : "未知"})`)
    .join("、");
  const pricingLine =
    unpricedCount > 0
      ? `造价边界: ${pr.pricedRange.noteZh}｜未定价清单(${unpricedCount}件): ${unpricedPreview}${unpricedCount > (compact ? 2 : 4) ? " 等" : ""}`
      : `造价边界: ${pr.pricedRange.noteZh}`;
  blocks.push({ priority: 2, text: pricingLine });

  // Skill truncation honesty
  if (id.skillTruncationDetected) {
    blocks.push({
      priority: 3,
      text: `技能范围: 共 ${fmtNum(id.totalSkillGroups)} 组（启用 ${fmtNum(id.enabledSkillGroups)} 组），首屏仅摘要主技能，未展开组标为省略不臆测`,
    });
  }

  // Video / in-game verification checklist
  if (facts.verifyInVideo.length > 0) {
    const cap = compact ? 2 : 3;
    const lines = facts.verifyInVideo.slice(0, cap).map((v) => `- [${v.evidenceId}] ${v.itemZh}`);
    blocks.push({ priority: 3, text: `需看录像/进游戏核验:\n${lines.join("\n")}` });
  }

  // Policy nextAction (primary + optional fallback)
  const primary = facts.policy.nextActions[0];
  const fallback = facts.policy.nextActions[1];
  if (primary !== undefined) {
    const nextText =
      fallback !== undefined && !compact
        ? `下一步: ${primary.titleZh} — ${primary.instructionZh}\n退路: ${fallback.titleZh} — ${fallback.instructionZh}`
        : `下一步: ${primary.titleZh} — ${primary.instructionZh}`;
    blocks.push({ priority: 1, text: nextText });
  }

  // Copy-paste follow-up prompt (md only) / QQ local-CLI hint (qq only)
  if (compact) {
    blocks.push({
      priority: 2,
      text: "提示: 群内不发外链；如需市集直购链接或深入试算，请用本地 pob2 CLI。",
    });
  } else {
    blocks.push({
      priority: 5,
      text: "追问模板(可整卡复制贴给任意免费网页AI): 「请严格按上方短卡事实回答，不要编造未列出的DPS/造价/保留率：这套的机制闭环和我的预算是否匹配？第一步先确认什么？」",
    });
  }

  return blocks;
}

function buildSelfFixModeBlocks(facts: VetFacts, compact: boolean): CardBlock[] {
  const blocks: CardBlock[] = [];
  const p = facts.panel;
  const id = facts.buildIdentity;
  const step = facts.stepDecision;

  blocks.push({ priority: 0, text: formatHeadline(facts) });

  if (id.sourceKind !== "no_link_guide") {
    const resLine = [
      fmtResist("火", p.resists.fire),
      fmtResist("冰", p.resists.cold),
      fmtResist("电", p.resists.lightning),
      fmtResist("混", p.resists.chaos, true),
    ].join(" / ");
    blocks.push({
      priority: 1,
      text: `当前硬约束: ${resLine}｜精魂余量 ${fmtNum(p.spiritUnreserved)}/${fmtNum(p.spiritTotal)}｜血 ${fmtNum(p.life)} / 盾 ${fmtNum(p.energyShield)}`,
    });
  }

  if (id.companionSeparation.hasSquire) {
    const sq = id.companionSeparation;
    blocks.push({
      priority: 1,
      text: `侍从分离: 玩家本体仅 ${sq.playerEquippedCount} 件装备，[Squire] 副装备集 ${sq.squireEquippedCount} 件不给玩家加血抗｜侍从 DPS 未知`,
    });
  }

  if (id.parallelSets.requiresUserChoice) {
    const names = id.parallelSets.variants.map((v) => v.title).join(" / ");
    blocks.push({
      priority: 1,
      text: `平行方案提示: ${names} 无等级提示，非分阶段过渡，先挑定 1 套场景`,
    });
  }

  if (step !== undefined) {
    blocks.push({
      priority: 1,
      text: [
        `- 现在做什么: ${step.doNow}`,
        `- 为什么轮到它: ${step.whyNow}`,
        `- 先别做什么: ${step.doNotDo}`,
        `- 做完看哪个数: ${step.checkMetricAfter}`,
        `- 失败怎么退: ${step.rollbackStep}`,
        `- 一句话算法: ${step.transferableRule}`,
      ].join("\n"),
    });
    blocks.push({ priority: 2, text: step.evidenceLine });
  }

  if (facts.redTextGate.active) {
    const core = facts.redTextGate.coreSummariesZh.slice(0, compact ? 1 : 2).join("；");
    blocks.push({
      priority: 1,
      text: `红字停闸(${facts.redTextGate.coreCount}条核心未模拟，先确认保护范围再改): ${core}`,
    });
  }

  // Important startup barriers (Timeless / Lineage / Chase uniques)
  const specialBarriers = facts.startupBarriers.filter(
    (b) =>
      b.kind === "timeless_jewel" || b.kind === "lineage_support" || b.kind === "expensive_unique",
  );
  if (specialBarriers.length > 0) {
    const lines = specialBarriers.slice(0, compact ? 2 : 3).map((b) => `- ${b.summaryZh}`);
    blocks.push({ priority: 3, text: `避坑提醒:\n${lines.join("\n")}` });
  }

  if (compact) {
    blocks.push({
      priority: 2,
      text: "提示: 群内不发外链；需市集直购链接请用本地 pob2 CLI。",
    });
  }

  return blocks;
}

function fitBlocksToByteBudget(
  blocks: readonly CardBlock[],
  maxBytes: number,
  sanitizeOpts: { readonly stripUrls: boolean; readonly internalGateKey?: string | undefined },
): string {
  const sanitized = blocks.map((b) => ({
    priority: b.priority,
    text: sanitizeVetCardText(b.text, sanitizeOpts),
  }));

  const joinBlocks = (items: readonly CardBlock[]): string =>
    items
      .map((i) => i.text)
      .filter((t) => t.length > 0)
      .join("\n\n");

  let active = [...sanitized];
  let rendered = joinBlocks(active);
  if (utf8Bytes(rendered) <= maxBytes) {
    return rendered;
  }

  // Drop lowest-priority blocks (highest priority number) first while keeping priority 0..1 intact.
  for (let dropPrio = 5; dropPrio >= 2; dropPrio -= 1) {
    active = active.filter((b) => b.priority < dropPrio);
    rendered = joinBlocks(active);
    if (utf8Bytes(rendered) <= maxBytes) {
      return rendered;
    }
  }

  // If still over budget (extreme long item/red-text names), cap each remaining block proportionally
  // and guarantee final hard UTF-8 byte cap.
  const perBlockCap = Math.max(120, Math.floor(maxBytes / Math.max(1, active.length)) - 4);
  const trimmed = joinBlocks(
    active.map((b, idx) => ({
      priority: b.priority,
      text: idx === 0 ? b.text : truncateUtf8Codepoints(b.text, perBlockCap),
    })),
  );
  return utf8Bytes(trimmed) <= maxBytes ? trimmed : truncateUtf8Codepoints(trimmed, maxBytes);
}

/**
 * Unified zero-model Chinese short card renderer shared by CLI Markdown and QQ compact projection.
 * Enforces strict UTF-8 byte budgets (`<= 3,072B` md, `<= 1,800B` qq), zero URLs in QQ mode,
 * zero raw `gateKey`/`--red-text-ack`, and zero judgmental wording.
 */
export function renderVetShortCard(
  facts: VetFacts,
  options: VetRenderOptions = {},
): VetRenderedCard {
  const projection: VetCardProjection = options.projection ?? "md";
  const defaultLimit = projection === "qq" ? VET_QQ_CARD_MAX_BYTES : VET_MD_CARD_MAX_BYTES;
  const maxBytes =
    options.maxBytes !== undefined
      ? Math.min(defaultLimit, Math.max(256, Math.trunc(options.maxBytes)))
      : defaultLimit;
  const compact = projection === "qq";

  const blocks =
    facts.mode === "self_fix"
      ? buildSelfFixModeBlocks(facts, compact)
      : buildVetModeBlocks(facts, compact);

  const text = fitBlocksToByteBudget(blocks, maxBytes, {
    stripUrls: projection === "qq",
    internalGateKey: facts.redTextGate.internalGateKey,
  });

  return {
    mode: facts.mode,
    projection,
    text,
    utf8Bytes: utf8Bytes(text),
    maxBytes,
    facts,
  };
}
