// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readBooleanOr,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { isZhDisplayLang, pickLocalizedField } from "../../display_lang.js";

export function formatRedTextBanner(rawGate: unknown): string | null {
  if (!isRecord(rawGate) || readBooleanOr(rawGate, "required", false) !== true) {
    return null;
  }
  const coreCount = readNumberOr(rawGate, "coreCount", 0);
  const gateKey = readStringOr(rawGate, "gateKey", "");
  if (coreCount <= 0 || gateKey.length === 0) {
    return null;
  }
  return `> **[RED-TEXT-GATE]** 检测到 ${coreCount} 条核心红字/未模拟机制未计入 PoB2 面板（gateKey=\`${gateKey}\`）；优化/换装/改天赋/市集推荐前请先向用户确认保护范围（详见下方红字清单）；未获用户明确回复前严禁跑下游优化或自填 \`--red-text-ack\`。`;
}

function formatRedTextEntryLine(entry: unknown, tag: string, lang: string): string | null {
  if (!isRecord(entry)) {
    return null;
  }
  const slot = readStringOr(entry, "slot");
  const sourceName = pickLocalizedField(entry, ["sourceNameZh"], ["sourceName"], lang, "Unknown");
  const label = slot.length > 0 ? `${slot} / ${sourceName}` : sourceName;
  const line = readStringOr(entry, "line");
  const summary = readStringOr(entry, "impactSummary");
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

export function formatCookbookNotesMarkdown(rawNotes: unknown, lang: string): string {
  if (!isUnknownArray(rawNotes) || rawNotes.length === 0) {
    return "";
  }
  const heading = isZhDisplayLang(lang)
    ? "#### PoE2 实测机制备注 (Cookbook)"
    : "#### PoE2 Mechanics Notes (Cookbook)";
  const lines = [heading];
  for (const item of rawNotes.slice(0, 5)) {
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
  return lines.length > 1 ? lines.join("\n") : "";
}

function formatUnsupportedModsMarkdown(raw: unknown, lang: string): string {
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

  const lines = [
    "#### PoB2 红字 / 未模拟影响清单",
    `- 核心待确认: **${core.length}** | 中度影响: **${impactful.length}** | 低相关（非激活武器组）: **${lowCount}** | 已过滤低噪: ${filteredCount}`,
  ];
  for (const item of core) {
    const formatted = formatRedTextEntryLine(item, "CORE", lang);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  for (const item of impactful.slice(0, 15)) {
    const formatted = formatRedTextEntryLine(item, "IMPACT", lang);
    if (formatted !== null) {
      lines.push(formatted);
    }
  }
  if (impactful.length > 15) {
    lines.push(`- ... 其余 ${impactful.length - 15} 条中度红字请用 \`--json\` 查看`);
  }
  if (lowRel !== null && lowRel.length > 0) {
    for (const item of lowRel.slice(0, 15)) {
      const formatted = formatRedTextEntryLine(item, "LOW", lang);
      if (formatted !== null) {
        lines.push(formatted);
      }
    }
  } else if (lowCount > 0) {
    lines.push(`- 另有 ${lowCount} 条非激活武器组低相关词条已折叠（传 \`--all-red\` 展开）。`);
  }
  const prompts = isUnknownArray(raw.confirmPrompts) ? raw.confirmPrompts : [];
  for (const p of prompts) {
    if (typeof p === "string" && p.length > 0) {
      lines.push(`- [待确认] ${p}`);
    }
  }
  const guardrail = readStringOr(raw, "guardrailNotice");
  if (guardrail.length > 0) {
    lines.push(`- [红线] ${guardrail}`);
  }
  return lines.join("\n");
}

export function formatAuditMarkdown(
  res: Readonly<Record<string, unknown>>,
  options: { readonly includeBanner?: boolean; readonly lang?: string | undefined } = {},
): string {
  const lang = options.lang ?? "en";
  const resAudit = isRecord(res.resistances) ? res.resistances : {};
  const policy = readStringOr(resAudit, "policy", "cap_plus_overcap_buffer_no_equalization");
  const findings: readonly unknown[] = isUnknownArray(res.findings) ? res.findings : [];
  const sections: string[] = [];
  if (options.includeBanner !== false) {
    const banner = formatRedTextBanner(res.redTextGate);
    if (banner !== null) {
      sections.push(banner);
    }
  }
  const lines = [
    `### PoE2 Deep Audit | Resistance Policy: \`${policy}\` | Findings: ${findings.length}`,
  ];
  const redTextSection = formatUnsupportedModsMarkdown(res.unsupportedMods, lang);
  if (redTextSection.length > 0) {
    lines.push("", redTextSection, "");
  }
  const cookbookSection = formatCookbookNotesMarkdown(res.cookbookNotes, lang);
  if (cookbookSection.length > 0) {
    lines.push("", cookbookSection, "");
  }
  for (const item of findings.slice(0, 25)) {
    if (!isRecord(item)) continue;
    const sev = readStringOr(item, "severity", "info").toUpperCase();
    const cat = readStringOr(item, "category", "audit");
    const msg = readStringOr(item, "message", "");
    lines.push(`- [${sev} ${cat}] ${msg}`);
  }
  const quest = isRecord(res.questRewards) ? res.questRewards : null;
  if (quest !== null && isUnknownArray(quest.missedRewards) && quest.missedRewards.length > 0) {
    lines.push(`- Missed campaign quest rewards: ${quest.missedRewards.length}`);
  }
  const mana = isRecord(res.manaSustainability) ? res.manaSustainability : null;
  if (mana !== null && typeof mana.firstOomLevelDelta === "number") {
    lines.push(`- Mana OOM curve: first OOM at +${mana.firstOomLevelDelta} gem level(s)`);
  }
  sections.push(lines.join("\n"));
  return sections.join("\n\n");
}
