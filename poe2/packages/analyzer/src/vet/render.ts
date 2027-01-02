// SPDX-License-Identifier: GPL-3.0-only
import { translatePoe2ClassOrAscendancy } from "@pob4agents/game-data";
import type { FourStateNumber, VetFacts } from "@pob4agents/schema";
import type { VetCardProjection, VetRenderedCard, VetRenderOptions } from "./types.js";

export const VET_MD_CARD_MAX_BYTES = 3_072;
export const VET_QQ_CARD_MAX_BYTES = 1_800;

const FORBIDDEN_INTERNAL_FLAG_RE =
  /(?:--(?:red-text-ack|autonomous|custom-mods)(?:[=\s]+\S+)?|\bgateKey\s*[:=]\s*[`'"A-Za-z0-9_-]+)/gi;
const JUDGMENTAL_WORDING_RE = /(?:造假率|水分率)/g;

const COMMON_BARE_TLDS: ReadonlySet<string> = new Set([
  "com",
  "cn",
  "net",
  "org",
  "io",
  "gg",
  "tv",
  "tw",
  "jp",
  "kr",
  "uk",
  "de",
  "fr",
  "me",
  "in",
  "cc",
  "co",
  "win",
  "app",
  "dev",
  "xyz",
  "top",
  "site",
  "live",
  "info",
  "biz",
  "edu",
  "gov",
  "codes",
  "ai",
  "pro",
  "vip",
  "club",
  "shop",
  "online",
  "link",
  "page",
  "moe",
  "fun",
  "icu",
  "tech",
]);

const ASCII_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALPHA_TLD_RE = /^[a-z]{2,24}$/;
const PORT_DIGITS_RE = /^\d{1,5}$/;

function isTokenBoundaryChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code <= 32) return true;
  // CJK punctuation & common Chinese/brackets delimiters so adjacent Chinese prose stays intact.
  return (
    code >= 0x3000 ||
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === "<" ||
    ch === ">" ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === "," ||
    ch === ";" ||
    ch === "|"
  );
}

function isBareDomainLikeToken(core: string): boolean {
  const lower = core.toLowerCase();
  if (lower.startsWith("www.")) {
    return lower.indexOf(".", 4) > 4;
  }
  const slashIdx = lower.indexOf("/");
  const hashIdx = lower.indexOf("#");
  const queryIdx = lower.indexOf("?");
  let hostEnd = lower.length;
  for (const idx of [slashIdx, hashIdx, queryIdx]) {
    if (idx >= 0 && idx < hostEnd) hostEnd = idx;
  }
  const hasPath = hostEnd < lower.length;
  let host = lower.slice(0, hostEnd);
  const colonIdx = host.lastIndexOf(":");
  if (colonIdx > 0) {
    const port = host.slice(colonIdx + 1);
    if (!PORT_DIGITS_RE.test(port)) return false;
    host = host.slice(0, colonIdx);
  }
  const labels = host.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!ASCII_LABEL_RE.test(label)) return false;
  }
  const tld = labels[labels.length - 1] ?? "";
  if (!ALPHA_TLD_RE.test(tld)) return false;
  if (hasPath) return true;
  // Multi-label country-code domains (e.g. wegame.com.cn, poe.game.qq.com) or known TLDs.
  return COMMON_BARE_TLDS.has(tld) || labels.length >= 3;
}

/**
 * Linear O(n), non-backtracking (CodeQL ReDoS-safe) URL & bare-domain scrubber for QQ 40054010.
 * Preserves numeric versions/decimals (`1.0`, `v0.3.2`, `1.25x`) and Chinese punctuation.
 */
function scrubUrlsLinear(input: string): string {
  const out: string[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i] ?? "";
    if (isTokenBoundaryChar(ch)) {
      out.push(ch);
      i += 1;
      continue;
    }
    let j = i;
    while (j < n && !isTokenBoundaryChar(input[j] ?? "")) {
      j += 1;
    }
    const rawToken = input.slice(i, j);
    let end = rawToken.length;
    while (end > 0 && ".!?:".includes(rawToken[end - 1] ?? "")) {
      end -= 1;
    }
    const core = rawToken.slice(0, end);
    const trailing = rawToken.slice(end);
    const coreLower = core.toLowerCase();

    if (coreLower.startsWith("http://") || coreLower.startsWith("https://")) {
      out.push("[链接已省略]", trailing);
    } else if (isBareDomainLikeToken(core)) {
      out.push("[外部站点]", trailing);
    } else {
      out.push(rawToken);
    }
    i = j;
  }
  return out.join("");
}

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
 * - In QQ projection, scrubs every `http(s)://`, `www.*`, and bare domain linearly (QQ 40054010)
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
    out = scrubUrlsLinear(out);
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

function formatHeadline(facts: VetFacts, maxHeadlineBytes: number): string {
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
  return truncateUtf8Codepoints(
    `【PoE2 ${tag}】${roleLabel} ${lv}｜主技能: ${skill}`,
    maxHeadlineBytes,
  );
}

interface CardBlock {
  /**
   * 0 = capped headline
   * 1 = CRITICAL SAFETY (red-text gate, load-bearing/guest-degrade, Squire, parallel sets,
   *     unpriced floor notice, primary nextAction) — NEVER dropped before body/copy-prompt!
   * 2 = core panel / step-decision body
   * 3 = startup barriers / skill scope
   * 4 = video checklist / ablation details
   * 5 = copy-paste follow-up prompt
   */
  readonly priority: number;
  readonly text: string;
}

function buildVetModeBlocks(
  facts: VetFacts,
  compact: boolean,
  maxHeadlineBytes: number,
): CardBlock[] {
  const blocks: CardBlock[] = [];
  const d = facts.dehydration;
  const p = facts.panel;
  const id = facts.buildIdentity;

  blocks.push({ priority: 0, text: formatHeadline(facts, maxHeadlineBytes) });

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
    blocks.push({ priority: 2, text: `${dehydLine}\n${poolLine}` });
  }

  if (id.companionSeparation.hasSquire) {
    const sq = id.companionSeparation;
    blocks.push({
      priority: 1,
      text: `侍从分离: 玩家本体仅穿 ${sq.playerEquippedCount} 件（缺 ${sq.playerMissingCoreSlots.length} 个核心槽）；[Squire] 副装备集 ${sq.squireEquippedCount} 件仅归侍从，不给玩家加血抗｜侍从 DPS: 未知（未汇总不编造）`,
    });
  }

  if (id.parallelSets.requiresUserChoice) {
    const names = id.parallelSets.variants
      .map((v) => `${v.title}(${v.passiveCount}点)`)
      .join(" vs ");
    blocks.push({
      priority: 1,
      text: `平行方案: 检测到无等级提示多套配置（${names}），并非分等级过渡，请先挑定一套目标场景`,
    });
  }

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

  const loadBearingBarriers = facts.startupBarriers.filter((b) => b.kind === "load_bearing_slot");
  if (loadBearingBarriers.length > 0) {
    blocks.push({
      priority: 1,
      text: `承重拦截: ${loadBearingBarriers.map((b) => b.summaryZh).join("；")}`,
    });
  }

  const importantBarriers = facts.startupBarriers.filter(
    (b) => b.kind !== "red_text_mechanic" && b.kind !== "load_bearing_slot",
  );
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
    blocks.push({ priority: 3, text: `启动门槛与关键依赖:\n${lines.join("\n")}` });
  }

  if (facts.ablationProbes.length > 0 && !compact) {
    const lines = facts.ablationProbes.slice(0, 3).map((pr) => {
      const tier = pr.evidenceTier === "verified_replay" ? "可买/实有回放(实证)" : "模拟替代(假设)";
      return `- [${pr.evidenceId}/${tier}] ${pr.targetName}: ${pr.noteZh}`;
    });
    blocks.push({ priority: 4, text: `定向消融(最多3项):\n${lines.join("\n")}` });
  }

  // Pricing safety boundary kept at priority 1 when unpriced items or tight budget exist.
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
  blocks.push({
    priority: unpricedCount > 0 || pr.budgetTooLowForTarget ? 1 : 3,
    text: pricingLine,
  });

  if (id.skillTruncationDetected) {
    blocks.push({
      priority: 3,
      text: `技能范围: 共 ${fmtNum(id.totalSkillGroups)} 组（启用 ${fmtNum(id.enabledSkillGroups)} 组），首屏仅摘要主技能，未展开组标为省略不臆测`,
    });
  }

  if (facts.verifyInVideo.length > 0) {
    const cap = compact ? 2 : 3;
    const lines = facts.verifyInVideo.slice(0, cap).map((v) => `- [${v.evidenceId}] ${v.itemZh}`);
    blocks.push({ priority: 4, text: `需看录像/进游戏核验:\n${lines.join("\n")}` });
  }

  const primary = facts.policy.nextActions[0];
  const fallback = facts.policy.nextActions[1];
  if (primary !== undefined) {
    const nextText =
      fallback !== undefined && !compact
        ? `下一步: ${primary.titleZh} — ${primary.instructionZh}\n退路: ${fallback.titleZh} — ${fallback.instructionZh}`
        : `下一步: ${primary.titleZh} — ${primary.instructionZh}`;
    blocks.push({ priority: 1, text: nextText });
  }

  if (compact) {
    blocks.push({
      priority: 3,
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

function buildSelfFixModeBlocks(
  facts: VetFacts,
  compact: boolean,
  maxHeadlineBytes: number,
): CardBlock[] {
  const blocks: CardBlock[] = [];
  const p = facts.panel;
  const id = facts.buildIdentity;
  const step = facts.stepDecision;

  blocks.push({ priority: 0, text: formatHeadline(facts, maxHeadlineBytes) });

  if (facts.redTextGate.active) {
    const core = facts.redTextGate.coreSummariesZh.slice(0, compact ? 1 : 2).join("；");
    blocks.push({
      priority: 1,
      text: `红字停闸(${facts.redTextGate.coreCount}条核心未模拟，先确认保护范围再改): ${core}`,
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

  if (id.sourceKind !== "no_link_guide") {
    const resLine = [
      fmtResist("火", p.resists.fire),
      fmtResist("冰", p.resists.cold),
      fmtResist("电", p.resists.lightning),
      fmtResist("混", p.resists.chaos, true),
    ].join(" / ");
    blocks.push({
      priority: 2,
      text: `当前硬约束: ${resLine}｜精魂余量 ${fmtNum(p.spiritUnreserved)}/${fmtNum(p.spiritTotal)}｜血 ${fmtNum(p.life)} / 盾 ${fmtNum(p.energyShield)}`,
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
    blocks.push({ priority: 3, text: step.evidenceLine });
  }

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
      priority: 3,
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
  const sanitized = blocks
    .map((b) => ({
      priority: b.priority,
      text: sanitizeVetCardText(b.text, sanitizeOpts),
    }))
    .filter((b) => b.text.length > 0);

  const joinBlocks = (items: readonly CardBlock[]): string => items.map((i) => i.text).join("\n\n");

  let active = [...sanitized];
  let rendered = joinBlocks(active);
  if (utf8Bytes(rendered) <= maxBytes) {
    return rendered;
  }

  // Drop lower-priority blocks (5 -> 4 -> 3 -> 2) first so priority 0 (capped headline) and
  // priority 1 (red-text gate + critical safety blocks) ALWAYS survive!
  for (let dropPrio = 5; dropPrio >= 2; dropPrio -= 1) {
    active = active.filter((b) => b.priority < dropPrio);
    rendered = joinBlocks(active);
    if (utf8Bytes(rendered) <= maxBytes) {
      return rendered;
    }
  }

  // Even if priority 0..1 alone exceed maxBytes, keep headline capped tightly and allocate
  // balanced UTF-8 budgets across every priority-1 safety block so none gets sliced away.
  const sepBytes = Math.max(0, active.length - 1) * 2;
  const usable = Math.max(120, maxBytes - sepBytes);
  const headlineCap = Math.min(180, Math.floor(usable * 0.16));
  const safetyCount = Math.max(1, active.filter((b) => b.priority > 0).length);
  const perSafetyCap = Math.max(80, Math.floor((usable - headlineCap) / safetyCount));

  const trimmed = joinBlocks(
    active.map((b) => ({
      priority: b.priority,
      text: truncateUtf8Codepoints(b.text, b.priority === 0 ? headlineCap : perSafetyCap),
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
  const maxHeadlineBytes = Math.min(220, Math.floor(maxBytes * 0.14));

  const blocks =
    facts.mode === "self_fix"
      ? buildSelfFixModeBlocks(facts, compact, maxHeadlineBytes)
      : buildVetModeBlocks(facts, compact, maxHeadlineBytes);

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
