// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  ownValue,
  readBooleanOr,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { formatAffinityIgnoreResMutualExclusionNote } from "@pob4agents/game-data";
import { isZhDisplayLang, pickLocalizedField } from "../../display_lang.js";
import { escapeMdTableCell } from "../../output.js";
import { DEFAULT_COOKBOOK_BASE_URL } from "../cookbook.js";
import { formatSquireAuditSectionMarkdown } from "./squire_format.js";

export interface FormatRedTextBannerOptions {
  readonly redactGateKey?: boolean | undefined;
}

export function formatRedTextBanner(
  rawGate: unknown,
  options: FormatRedTextBannerOptions = {},
): string | null {
  if (!isRecord(rawGate) || readBooleanOr(rawGate, "required", false) !== true) {
    return null;
  }
  const coreCount = readNumberOr(rawGate, "coreCount", 0);
  const gateKey = readStringOr(rawGate, "gateKey", "");
  if (coreCount <= 0 || gateKey.length === 0) {
    return null;
  }
  const redactGateKey = options.redactGateKey === true;
  const state = readStringOr(rawGate, "state", "").toUpperCase();
  const acknowledged = state === "ACKNOWLEDGED" || readBooleanOr(rawGate, "acknowledged", false);
  if (acknowledged) {
    return redactGateKey
      ? `> **[RED-TEXT-GATE: ACKNOWLEDGED]** 已确认 ${coreCount} 条核心红字/未模拟机制；下游寻优已放行，但 PoB2 面板仍不含以下未模拟机制，相关改动请以游戏内实测为准。`
      : `> **[RED-TEXT-GATE: ACKNOWLEDGED]** 已确认 ${coreCount} 条核心红字/未模拟机制（gateKey=\`${gateKey}\`）；下游寻优已放行，但 PoB2 面板仍不含以下未模拟机制，相关改动请以游戏内实测为准。`;
  }
  const autonomous = state === "AUTONOMOUS" || readBooleanOr(rawGate, "autonomous", false);
  if (autonomous) {
    return redactGateKey
      ? `> **[RED-TEXT-GATE: AUTONOMOUS]** 无人值守模式已显式授权放行 ${coreCount} 条核心红字/未模拟机制；严禁静默注入 \`--custom-mods\`，所有受影响结论均附 \`NEEDS-IN-GAME-CHECK\` 边界提示。`
      : `> **[RED-TEXT-GATE: AUTONOMOUS]** 无人值守模式已显式授权放行 ${coreCount} 条核心红字/未模拟机制（gateKey=\`${gateKey}\`）；严禁静默注入 \`--custom-mods\`，所有受影响结论均附 \`NEEDS-IN-GAME-CHECK\` 边界提示。`;
  }
  if (readBooleanOr(rawGate, "bannerFolded", false)) {
    return redactGateKey
      ? `> **[RED-TEXT-GATE]** ${coreCount} 条核心红字未确认（已折叠；请先向用户展示红字清单并等待明确确认保护范围，未获回复前严禁推进下游优化）。`
      : `> **[RED-TEXT-GATE]** ${coreCount} 条核心红字未确认（gateKey=\`${gateKey}\`，已折叠；详见 \`pob2 diagnose\`，用户确认后传 \`--red-text-ack ${gateKey}\`）。`;
  }
  return redactGateKey
    ? `> **[RED-TEXT-GATE]** 检测到 ${coreCount} 条核心红字/未模拟机制未计入 PoB2 面板；优化/换装/改天赋/市集推荐前请先向用户展示下方红字清单并等待明确确认保护范围，未获用户明确回复前严禁推进下游优化。`
    : `> **[RED-TEXT-GATE]** 检测到 ${coreCount} 条核心红字/未模拟机制未计入 PoB2 面板（gateKey=\`${gateKey}\`）；优化/换装/改天赋/市集推荐前请先向用户确认保护范围（详见下方红字清单）；未获用户明确回复前严禁跑下游优化或自填 \`--red-text-ack\`。`;
}

const GENERIC_RED_TEXT_SUMMARY_RE = /^PoB2 未解析该词条，/;

function formatRedTextEntryLine(
  entry: unknown,
  tag: string,
  lang: string,
  compact = false,
): string | null {
  if (!isRecord(entry)) {
    return null;
  }
  const slot = readStringOr(entry, "slot");
  const sourceName = pickLocalizedField(entry, ["sourceNameZh"], ["sourceName"], lang, "Unknown");
  const label = slot.length > 0 ? `${slot} / ${sourceName}` : sourceName;
  const line = readStringOr(entry, "line");
  const rawSummary = readStringOr(entry, "impactSummary");
  const summary =
    compact && tag === "IMPACT" && GENERIC_RED_TEXT_SUMMARY_RE.test(rawSummary) ? "" : rawSummary;
  const extraFlags: string[] = [];
  if (readBooleanOr(entry, "demotedFromCore", false)) {
    extraFlags.push("溢出降级");
  }
  const untranslatedCount = readNumberOr(entry, "untranslatedLineCount", 0);
  if (untranslatedCount > 0) {
    extraFlags.push(`${untranslatedCount}条未译`);
  }
  const configHints = isUnknownArray(entry.nativeConfigHints)
    ? entry.nativeConfigHints
        .filter((h): h is Record<string, unknown> => isRecord(h))
        .map((h) => readStringOr(h, "var").trim())
        .filter((v) => v.length > 0)
    : [];
  if (configHints.length > 0) {
    extraFlags.push(`PoB2原生开关: ${configHints.join(", ")}`);
  }
  const gateQuestion = pickLocalizedField(entry, ["gateQuestionZh"], ["gateQuestion"], lang, "");
  const questionSuffix = gateQuestion.length > 0 ? ` | 待确认: ${gateQuestion}` : "";
  const flagSuffix = extraFlags.length > 0 ? ` [${extraFlags.join(" / ")}]` : "";
  return `- [${tag}] ${label}${flagSuffix}: ${line}${summary.length > 0 && summary !== line ? ` — ${summary}` : ""}${questionSuffix}`;
}

export function formatCookbookNotesMarkdown(rawNotes: unknown, lang: string, maxItems = 5): string {
  if (!isUnknownArray(rawNotes) || rawNotes.length === 0) {
    return "";
  }
  const heading = isZhDisplayLang(lang)
    ? `#### PoE2 实测机制备注 (Cookbook) · ${DEFAULT_COOKBOOK_BASE_URL}`
    : `#### PoE2 Mechanics Notes (Cookbook) · ${DEFAULT_COOKBOOK_BASE_URL}`;
  const lines = [heading];
  for (const item of rawNotes.slice(0, maxItems)) {
    if (!isRecord(item)) {
      continue;
    }
    const slug = readStringOr(item, "slug");
    const cat = readStringOr(item, "category", "mechanic");
    const title = pickLocalizedField(item, ["titleZh"], ["title"], lang, slug || "Cookbook");
    const summary = pickLocalizedField(item, ["summaryZh"], ["summary"], lang, "");
    const patch = readStringOr(item, "patchVerified");
    const stale = readBooleanOr(item, "stale", false);
    const staleNotice = stale
      ? pickLocalizedField(item, ["staleNoticeZh"], ["staleNotice"], lang, "[stale]")
      : "";
    const downgraded = readBooleanOr(item, "downgradedFromGate", false);
    const badges = [cat, patch.length > 0 ? `v${patch}` : "", downgraded ? "gate->advisory" : ""]
      .filter((b) => b.length > 0)
      .join(" · ");
    const stalePart = staleNotice.length > 0 ? ` ${staleNotice}` : "";
    lines.push(`- [${badges}] **${title}** (\`${slug}\`)${stalePart}: ${summary}`);
  }
  if (rawNotes.length > maxItems) {
    const omitted = rawNotes.length - maxItems;
    lines.push(
      isZhDisplayLang(lang)
        ? `- ... 其余 ${omitted} 条 Cookbook 备注已折叠（传 \`--full\` 或 \`--json\` 查看）`
        : `- ... ${omitted} more Cookbook note(s) omitted; use \`--full\` or \`--json\``,
    );
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

function formatUnsupportedModsMarkdown(
  raw: unknown,
  lang: string,
  verbose = false,
  acknowledged = false,
): string {
  if (!isRecord(raw)) {
    return "";
  }
  const core = isUnknownArray(raw.coreSuspects) ? raw.coreSuspects : [];
  const impactful = isUnknownArray(raw.impactful) ? raw.impactful : [];
  const lowRel = isUnknownArray(raw.lowRelevance) ? raw.lowRelevance : null;
  const lowCount = readNumberOr(raw, "lowRelevanceCount", 0);
  const filteredCount = readNumberOr(raw, "filteredLowNoiseCount", 0);

  if (core.length === 0 && impactful.length === 0 && lowCount === 0) {
    return "";
  }

  const impactLimit = verbose ? 15 : 5;
  const lines = [
    "#### PoB2 红字 / 未模拟影响清单",
    `- 核心待确认: **${core.length}** | 中度影响: **${impactful.length}** | 低相关（非激活武器组）: **${lowCount}** | 已过滤低噪: ${filteredCount}`,
  ];
  for (const item of core) {
    const formatted = formatRedTextEntryLine(item, "CORE", lang, false);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  for (const item of impactful.slice(0, impactLimit)) {
    const formatted = formatRedTextEntryLine(item, "IMPACT", lang, !verbose);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  if (impactful.length > impactLimit) {
    const hint = verbose ? "`--json`" : "`--all-red` 或 `--json`";
    lines.push(`- ... 其余 ${impactful.length - impactLimit} 条中度红字请用 ${hint} 查看`);
  }
  if (lowRel !== null && lowRel.length > 0) {
    for (const item of lowRel.slice(0, 15)) {
      const formatted = formatRedTextEntryLine(item, "LOW", lang, false);
      if (formatted !== null) {
        lines.push(formatted);
      }
    }
  } else if (lowCount > 0) {
    lines.push(`- 另有 ${lowCount} 条非激活武器组低相关词条已折叠（传 \`--all-red\` 展开）。`);
  }
  if (!acknowledged) {
    const prompts = isUnknownArray(raw.confirmPrompts) ? raw.confirmPrompts : [];
    for (const p of prompts) {
      if (typeof p === "string" && p.length > 0) {
        lines.push(`- [待确认] ${p}`);
      }
    }
  }
  const guardrail = readStringOr(raw, "guardrailNotice");
  if (guardrail.length > 0) {
    lines.push(`- [红线] ${guardrail}`);
  }
  return lines.join("\n");
}

function formatEnemyEleResistsMarkdown(raw: unknown): string {
  if (!isRecord(raw) || !isRecord(raw.elements)) {
    return "";
  }
  const enemyIsBoss = readStringOr(raw, "enemyIsBoss", "None");
  const invertChance = readNumberOr(raw, "hitsInvertEleResChance", 0);
  const expEff = readNumberOr(raw, "exposureEffectOnSelf", 1);
  const elePen = readNumberOr(raw, "elementalPenetration", 0);
  const expSrcs = isUnknownArray(raw.activeExposureSources)
    ? raw.activeExposureSources.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  const curseSrcs = isUnknownArray(raw.activeCurseSources)
    ? raw.activeCurseSources.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];
  const elemNames = ["Fire", "Cold", "Lightning"] as const;
  const rows: Array<{
    readonly name: string;
    readonly base: number;
    readonly expo: number;
    readonly curse: number;
    readonly pre: number;
    readonly pen: number;
    readonly eff: number;
  }> = [];
  for (const name of elemNames) {
    const el = ownValue(raw.elements, name);
    if (!isRecord(el)) continue;
    rows.push({
      name,
      base: readNumberOr(el, "baseResist", 0),
      expo: readNumberOr(el, "exposureMagnitude", 0),
      curse: readNumberOr(el, "curseReduction", 0),
      pre: readNumberOr(el, "preInversionResist", 0),
      pen: readNumberOr(el, "penetration", 0),
      eff: readNumberOr(el, "effectiveResist", 0),
    });
  }
  if (rows.length === 0) {
    return "";
  }
  const hasInterestingSignal =
    invertChance > 0 ||
    elePen > 0 ||
    expSrcs.length > 0 ||
    curseSrcs.length > 0 ||
    rows.some((r) => r.expo > 0 || r.curse > 0 || r.pen > 0);
  if (!hasInterestingSignal) {
    return "";
  }

  const metaParts = [`tier=${enemyIsBoss}`, `ExposureEffectOnSelf=×${expEff}`];
  if (invertChance > 0) {
    metaParts.push(`Invert=${Math.round(invertChance * 100)}%`);
  }
  if (elePen > 0) {
    metaParts.push(`ElePen=${elePen}%`);
  }
  const perElemPenParts = rows
    .filter((r) => r.pen > 0 && r.pen !== elePen)
    .map((r) => `${r.name}Pen=${r.pen}%`);
  if (perElemPenParts.length > 0) {
    metaParts.push(...perElemPenParts);
  }
  if (expSrcs.length > 0) {
    metaParts.push(`Exposure=${expSrcs.join(",")}`);
  }
  if (curseSrcs.length > 0) {
    metaParts.push(`Curse=${curseSrcs.join(",")}`);
  }

  const fmtRow = (label: string, r: (typeof rows)[number]): string => {
    const mods: string[] = [];
    if (r.expo > 0) mods.push(`-${r.expo}% Expo`);
    if (r.curse > 0) mods.push(`-${r.curse}% Curse`);
    const modStr = mods.length > 0 ? ` ${mods.join(" ")}` : "";
    return `${label} ${r.base}%${modStr} -> ${r.pre}% pre -> ${r.eff}% eff`;
  };
  const first = rows[0];
  const allSame =
    rows.length === 3 &&
    first !== undefined &&
    rows.every(
      (r) =>
        r.base === first.base &&
        r.expo === first.expo &&
        r.curse === first.curse &&
        r.pre === first.pre &&
        r.eff === first.eff,
    );
  const body =
    allSame && first !== undefined
      ? fmtRow("All Ele", first)
      : rows.map((r) => fmtRow(r.name, r)).join(" | ");
  return `- Enemy Ele Resists (${metaParts.join(", ")}): ${body}`;
}

export function formatAffinityAuditMarkdown(
  raw: unknown,
  lang = "en",
  options: { readonly compact?: boolean | undefined } = {},
): string {
  if (!isRecord(raw) || raw.hasPaleSovereign !== true) {
    return "";
  }
  const compact = options.compact === true;
  const affinities = isUnknownArray(raw.affinities) ? raw.affinities : [];
  const conflicts = isUnknownArray(raw.conflicts) ? raw.conflicts : [];
  const eligibleCount = readNumberOr(raw, "eligibleSlotCount", 0);
  const preferZh = isZhDisplayLang(lang);
  const lines = [
    compact
      ? "#### Pale Sovereign's Demand / 苍白王谕 Affinity"
      : `#### Pale Sovereign's Demand / 苍白王谕 Affinity Audit (eligible gear slots: ${eligibleCount})`,
  ];
  for (const entry of affinities) {
    if (!isRecord(entry)) continue;
    const nameEn = readStringOr(entry, "nameEn", "Affinity");
    const nameCn = readStringOr(entry, "nameCn", "");
    const title =
      nameCn.length > 0 && nameCn !== nameEn
        ? compact
          ? `${nameEn}/${nameCn}`
          : `${nameEn} / ${nameCn}`
        : nameEn;
    const count = readNumberOr(entry, "matchedSlotCount", 0);
    const unlocked = readNumberOr(entry, "unlockedThreshold", 0);
    const maxThr = readNumberOr(entry, "maxThreshold", 0);
    const nextThr = typeof entry.nextThreshold === "number" ? entry.nextThreshold : null;
    const missing = readNumberOr(entry, "missingForNext", 0);
    if (compact) {
      const nextPart = nextThr !== null ? ` | next=${nextThr} (-${missing})` : " | MAX";
      lines.push(`- ${title}: ${count} items -> tier ${unlocked}/${maxThr}${nextPart}`);
      continue;
    }
    const statId = readStringOr(entry, "statId");
    const tags = isUnknownArray(entry.requiredTags)
      ? entry.requiredTags.filter((t): t is string => typeof t === "string").join("/")
      : "";
    const matchedSlots = isUnknownArray(entry.matchedSlots)
      ? entry.matchedSlots
          .filter((s): s is Record<string, unknown> => isRecord(s))
          .map((s) => readStringOr(s, "slotName"))
          .filter((s) => s.length > 0)
      : [];
    const nextPart = nextThr !== null ? ` | next=${nextThr} (missing ${missing})` : " | MAX";
    const slotPart = matchedSlots.length > 0 ? ` [${matchedSlots.join(", ")}]` : "";
    lines.push(
      `- ${title} (\`${statId}\`, Tag: ${tags}): ${count} items -> tier ${unlocked}/${maxThr}${nextPart}${slotPart}`,
    );
    const unlockedEffects = isUnknownArray(entry.unlockedEffects)
      ? entry.unlockedEffects.filter((t): t is Record<string, unknown> => isRecord(t))
      : [];
    if (unlocked >= 1 && unlockedEffects.length > 0) {
      const settlement = isRecord(entry.engineSettlement) ? entry.engineSettlement : null;
      const settledSet = new Set<number>(
        settlement !== null && isUnknownArray(settlement.settledThresholds)
          ? settlement.settledThresholds.filter((n): n is number => typeof n === "number")
          : [],
      );
      const unsettledSet = new Set<number>(
        settlement !== null && isUnknownArray(settlement.unsettledThresholds)
          ? settlement.unsettledThresholds.filter((n): n is number => typeof n === "number")
          : [],
      );
      lines.push(
        preferZh
          ? `  - 已解锁生效词条 (${unlocked}/${maxThr}):`
          : `  - Unlocked Effects (${unlocked}/${maxThr}):`,
      );
      for (const eff of unlockedEffects) {
        const minItems = readNumberOr(eff, "minItems", 0);
        const effEn = readStringOr(eff, "effectEn");
        const effCn = readStringOr(eff, "effectCn");
        const effText =
          preferZh && effCn.length > 0 && effCn !== effEn
            ? `${effCn} (\`${effEn}\`)`
            : effCn.length > 0 && effCn !== effEn
              ? `${effEn} (${effCn})`
              : effEn || effCn;
        const statusBadge = settledSet.has(minItems)
          ? " [引擎已结算]"
          : unsettledSet.has(minItems)
            ? " [未结算 · NEEDS-IN-GAME-CHECK]"
            : "";
        const rawMutex = formatAffinityIgnoreResMutualExclusionNote(effEn, "compact");
        const mutexNote = rawMutex !== null ? ` *(${rawMutex})*` : "";
        lines.push(`    - [${minItems}] ${effText}${statusBadge}${mutexNote}`);
      }
    }
  }
  for (const c of conflicts) {
    if (!isRecord(c)) continue;
    const sev = readStringOr(c, "severity", "warning").toUpperCase();
    const msg = readStringOr(c, "message");
    if (msg.length > 0) {
      lines.push(compact ? `- [${sev}] ${msg}` : `- [${sev} CONFLICT] ${msg}`);
    }
  }
  return lines.join("\n");
}

function formatDarknessRageAuditMarkdown(raw: unknown): string {
  if (!isRecord(raw) || raw.active !== true) {
    return "";
  }
  const signals = isUnknownArray(raw.signals)
    ? raw.signals
        .filter((s): s is Record<string, unknown> => isRecord(s))
        .map((s) => escapeMdTableCell(readStringOr(s, "source")))
        .filter((s) => s.length > 0)
    : [];
  const conflicts = isUnknownArray(raw.conflicts)
    ? raw.conflicts.filter((c): c is Record<string, unknown> => isRecord(c))
    : [];
  const bridges = isUnknownArray(raw.bridges)
    ? raw.bridges.filter((b): b is Record<string, unknown> => isRecord(b))
    : [];
  if (conflicts.length === 0 && bridges.length === 0) {
    return "";
  }
  const strPart = typeof raw.currentStr === "number" ? ` | Str=${raw.currentStr}` : "";
  const lines = [
    `#### Darkness vs Rage 情绪池冲突审计 (signals: ${signals.slice(0, 6).join(", ")}${strPart})`,
  ];
  for (const entry of [...conflicts, ...bridges]) {
    const sev = readStringOr(entry, "severity", "warning").toUpperCase();
    const msg = escapeMdTableCell(readStringOr(entry, "message"));
    if (msg.length > 0) {
      lines.push(`- [${sev}] ${msg}`);
    }
  }
  return lines.join("\n");
}

const FINDING_SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  warning: 1,
  advisory: 2,
  info: 3,
};

function sortFindingsBySeverity(
  findings: readonly unknown[],
): readonly Readonly<Record<string, unknown>>[] {
  const indexed: Array<{
    readonly item: Readonly<Record<string, unknown>>;
    readonly rank: number;
    readonly index: number;
  }> = [];
  for (let i = 0; i < findings.length; i += 1) {
    const item = findings[i];
    if (!isRecord(item)) {
      continue;
    }
    const sev = readStringOr(item, "severity", "info").toLowerCase();
    const rank = ownValue(FINDING_SEVERITY_RANK, sev) ?? 3;
    indexed.push({ item, rank, index: i });
  }
  indexed.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return indexed.map((entry) => entry.item);
}

export function formatAuditMarkdown(
  res: Readonly<Record<string, unknown>>,
  options: {
    readonly includeBanner?: boolean;
    readonly lang?: string | undefined;
    readonly verbose?: boolean | undefined;
    readonly full?: boolean | undefined;
  } = {},
): string {
  const lang = options.lang ?? "en";
  const verbose = options.verbose === true;
  const full = options.full === true;
  const expanded = verbose || full;
  const resAudit = isRecord(res.resistances) ? res.resistances : {};
  const policy = readStringOr(resAudit, "policy", "cap_plus_overcap_buffer_no_equalization");
  const rawFindings: readonly unknown[] = isUnknownArray(res.findings) ? res.findings : [];
  const findings = sortFindingsBySeverity(rawFindings);
  const blocks: string[] = [];
  if (options.includeBanner !== false) {
    const banner = formatRedTextBanner(res.redTextGate);
    if (banner !== null) {
      blocks.push(banner);
    }
  }

  const headerLines = [
    `### PoE2 Deep Audit | Resistance Policy: \`${policy}\` | Findings: ${rawFindings.length}`,
  ];
  const enemyResLine = formatEnemyEleResistsMarkdown(res.enemyEleResists);
  if (enemyResLine.length > 0) {
    headerLines.push(enemyResLine);
  }
  blocks.push(headerLines.join("\n"));

  const affinitySection = formatAffinityAuditMarkdown(res.affinityAudit, lang, {
    compact: !verbose && !full,
  });
  if (affinitySection.length > 0) {
    blocks.push(affinitySection);
  }
  const darknessSection = formatDarknessRageAuditMarkdown(res.darknessRageAudit);
  if (darknessSection.length > 0) {
    blocks.push(darknessSection);
  }
  const squireSection = formatSquireAuditSectionMarkdown(res.squire, lang);
  if (squireSection.length > 0) {
    blocks.push(squireSection);
  }
  const gateAcknowledged =
    isRecord(res.redTextGate) &&
    (res.redTextGate.state === "ACKNOWLEDGED" || res.redTextGate.acknowledged === true);
  const redTextSection = formatUnsupportedModsMarkdown(
    res.unsupportedMods,
    lang,
    expanded,
    gateAcknowledged,
  );
  if (redTextSection.length > 0) {
    blocks.push(redTextSection);
  }
  const cookbookSection = formatCookbookNotesMarkdown(res.cookbookNotes, lang, expanded ? 5 : 3);
  if (cookbookSection.length > 0) {
    blocks.push(cookbookSection);
  }

  const findingLimit = full ? findings.length : verbose ? 25 : 12;
  const findingLines: string[] = [];
  const renderedCategories = new Set<string>();
  for (const item of findings.slice(0, findingLimit)) {
    const sev = readStringOr(item, "severity", "info").toUpperCase();
    const cat = readStringOr(item, "category", "audit");
    const msg = readStringOr(item, "message", "");
    renderedCategories.add(cat);
    findingLines.push(`- [${sev} ${cat}] ${msg}`);
  }
  if (findings.length > findingLimit) {
    const omitted = findings.length - findingLimit;
    findingLines.push(
      isZhDisplayLang(lang)
        ? `- ... 其余 ${omitted} 条发现已折叠（传 \`--full\` 或 \`--json\` 查看）`
        : `- ... ${omitted} more finding(s) omitted; use \`--full\` or \`--json\``,
    );
  }
  const quest = isRecord(res.questRewards) ? res.questRewards : null;
  if (
    quest !== null &&
    isUnknownArray(quest.missedRewards) &&
    quest.missedRewards.length > 0 &&
    !renderedCategories.has("campaign_quest_rewards")
  ) {
    findingLines.push(`- Missed campaign quest rewards: ${quest.missedRewards.length}`);
  }
  const mana = isRecord(res.manaSustainability) ? res.manaSustainability : null;
  if (
    mana !== null &&
    typeof mana.firstOomLevelDelta === "number" &&
    !renderedCategories.has("mana_oom_level_redline")
  ) {
    findingLines.push(`- Mana OOM curve: first OOM at +${mana.firstOomLevelDelta} gem level(s)`);
  }
  if (findingLines.length > 0) {
    blocks.push(findingLines.join("\n"));
  }
  return blocks.join("\n\n");
}
