// SPDX-License-Identifier: GPL-3.0-only
import { parseKeyValueConfigOverrides } from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { MAX_GEM_LEVEL, MAX_GEM_QUALITY } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, requireNonBlankFlag, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput, escapeMdTableCell } from "../../output.js";
import { parseTrade2RealmFlag } from "../../realm_flag.js";
import type { CliCommandContext } from "../../types.js";
import { MAX_SUPPORTS_MD_CHARS } from "../data_display_slim.js";

function parseRankFlag(raw: string | undefined): "dps" | "ehp" {
  if (raw === undefined) {
    return "dps";
  }
  const low = raw.trim().toLowerCase();
  if (low === "dps" || low === "ehp") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Option '--rank' must be 'dps' or 'ehp' (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function fmtSigned(val: number, digits = 1): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(digits)}`;
}

export function formatSkillsSupportsMarkdown(
  res: Readonly<Record<string, unknown>>,
  options: { readonly full?: boolean | undefined } = {},
): string {
  const full = options.full === true;
  const skill = isRecord(res.skill) ? res.skill : {};
  const base = isRecord(res.baseline) ? res.baseline : {};
  const groupIdx = readNumberOr(res, "groupIndex", 1);
  const rank = readStringOr(res, "rank", "dps");
  const skillName = readStringOr(skill, "name", "Skill");
  const skillZh = readStringOr(skill, "zhCn");
  const skillLabel =
    skillZh.length > 0 && skillZh !== skillName ? `${skillName} / ${skillZh}` : skillName;
  const replaceIdx = typeof res.replaceGemIndex === "number" ? res.replaceGemIndex : undefined;
  const replacedName = readStringOr(res, "replacedGemName");
  const replaceNote =
    replaceIdx !== undefined
      ? ` | replace=#${replaceIdx}${replacedName.length > 0 ? ` (${replacedName})` : ""}`
      : "";
  const verified = res.verified === true;
  const dpsKey = readStringOr(base, "dpsKey", "CombinedDPS");
  const baseDps = readNumberOr(base, "dps", 0);
  const baseEhp = readNumberOr(base, "ehp", 0);
  const baseSpirit = readNumberOr(base, "spiritUnreserved", 0);
  const baseMana = readNumberOr(base, "manaCost", 0);
  const ranked = isUnknownArray(res.ranked)
    ? res.ranked.filter((r): r is Record<string, unknown> => isRecord(r))
    : [];
  const noTargetGain = res.metricHasPositiveDelta === false && ranked.length > 0;
  const rankBadge = noTargetGain ? `rank=${rank} (no ${rank.toUpperCase()} gain)` : `rank=${rank}`;
  const totalEligible = readNumberOr(
    res,
    "totalEligibleCandidateCount",
    readNumberOr(res, "eligibleCandidates", 0),
  );
  const evaluatedPool = readNumberOr(
    res,
    "evaluatedCandidateCount",
    readNumberOr(res, "evaluatedCount", 0),
  );
  const truncatedCount = readNumberOr(res, "truncatedCandidates", 0);
  const isTruncated = res.truncated === true || truncatedCount > 0;

  const lines: string[] = [
    `### PoE2 Live Support Ranking — **${skillLabel}** (Group #${groupIdx}${replaceNote} | ${rankBadge} | verified=${String(verified)})`,
    `- **Baseline**: ${dpsKey}=${baseDps.toFixed(1)} | TotalEHP=${baseEhp.toFixed(1)} | SpiritUnreserved=${baseSpirit.toFixed(0)} | ManaCost=${baseMana.toFixed(1)} | defaultGem=L${readNumberOr(res, "defaultGemLevel", 20)}/Q${readNumberOr(res, "defaultGemQuality", 0)}`,
    `- **Pool**: offline=${readNumberOr(res, "totalOfflineCandidates", 0)} | eligible=${totalEligible} | evaluated=${readNumberOr(res, "evaluatedCount", 0)} | truncated=${truncatedCount} | elapsed=${readNumberOr(res, "elapsedMs", 0)}ms`,
  ];
  if (isRecord(res.shadowConfig) && Object.keys(res.shadowConfig).length > 0) {
    const pairsStr = Object.entries(res.shadowConfig)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(", ");
    lines.push(`- **Shadow Config** (zero-residue): ${pairsStr}`);
  }

  if (isTruncated) {
    const suggestedCap = Math.min(totalEligible, 400);
    lines.push(
      `> Note: Evaluated ${evaluatedPool} of ${totalEligible} eligible supports (${truncatedCount} truncated); pass \`--max-candidates ${suggestedCap}\` for a full scan.`,
    );
  }
  if (noTargetGain) {
    const metricLabel = rank === "ehp" ? "EHP" : "DPS";
    const tieLabel = rank === "ehp" ? "DPS" : "EHP";
    const notice =
      res.allZeroTargetMetric === true
        ? `> Notice: No evaluated support improved ${metricLabel} (all ${metricLabel} deltas are 0); showing candidates ordered by tie-breaker ${tieLabel}.`
        : `> Notice: No evaluated support improved ${metricLabel} (all ${metricLabel} deltas <= 0); showing candidates ordered by ${metricLabel} delta then tie-breaker ${tieLabel}.`;
    lines.push(notice);
  }

  if (ranked.length === 0) {
    lines.push("- (no ranked support candidates)");
  } else {
    lines.push(
      "",
      "| # | Support | Tier | DPS Delta | EHP Delta | Spirit After | Mana Delta | Flags |",
      "|---|---|---|---|---|---|---|---|",
    );
    let renderedChars = lines.reduce((sum, ln) => sum + ln.length + 1, 0);
    let renderedRows = 0;
    for (const row of ranked) {
      const nm = readStringOr(row, "name");
      const zh = readStringOr(row, "zhCn");
      const label = zh.length > 0 && zh !== nm ? `${nm} / ${zh}` : nm;
      const tierStr =
        row.isLineage === true ? "Lineage" : typeof row.tier === "number" ? `T${row.tier}` : "T?";
      const dpsDelta = readNumberOr(row, "dpsDelta", 0);
      const dpsPct = readNumberOr(row, "dpsPct", 0);
      const ehpDelta = readNumberOr(row, "ehpDelta", 0);
      const ehpPct = readNumberOr(row, "ehpPct", 0);
      const spAfter = readNumberOr(row, "spiritUnreservedAfter", 0);
      const spDelta = readNumberOr(row, "spiritDelta", 0);
      const manaDelta = readNumberOr(row, "manaCostDelta", 0);
      const tags: string[] = [];
      if (row.spiritOverflow === true) {
        tags.push("[Spirit Overflow]");
      }
      if (row.effective === false) {
        tags.push("[Inactive]");
      }
      if (isRecord(row.emotionConflict)) {
        const ecKind = readStringOr(row.emotionConflict, "kind");
        if (ecKind === "darkness_to_rage_bridge") {
          tags.push("[Darkness->Rage]");
        } else if (ecKind === "darkness_rage_conflict") {
          tags.push("[Darkness Conflict]");
        }
      }
      if (isUnknownArray(row.unlockedBy) && row.unlockedBy.length > 0) {
        tags.push(`unlocked:${row.unlockedBy.map(String).join(",")}`);
      }
      const safeLabel = escapeMdTableCell(label);
      const safeTier = escapeMdTableCell(tierStr);
      const safeTags = escapeMdTableCell(tags.join(" ")) || "-";
      const line = `| ${readNumberOr(row, "rank", 0)} | ${safeLabel} | ${safeTier} | ${fmtSigned(dpsDelta)} (${fmtSigned(dpsPct)}%) | ${fmtSigned(ehpDelta)} (${fmtSigned(ehpPct)}%) | ${spAfter.toFixed(0)} (${fmtSigned(spDelta, 0)}) | ${fmtSigned(manaDelta)} | ${safeTags} |`;
      if (!full && renderedRows > 0 && renderedChars + line.length + 1 > MAX_SUPPORTS_MD_CHARS) {
        break;
      }
      lines.push(line);
      renderedChars += line.length + 1;
      renderedRows += 1;
    }
    if (!full && renderedRows < ranked.length) {
      lines.push(
        `- ... omitted ${ranked.length - renderedRows} ranked support row(s) from Markdown output; pass \`--full\` or \`--json\` to view all.`,
      );
    }
  }

  const conflicts = isUnknownArray(res.skippedConflicts)
    ? res.skippedConflicts.filter((c): c is Record<string, unknown> => isRecord(c))
    : [];
  if (conflicts.length > 0) {
    const shownConflicts = full ? conflicts : conflicts.slice(0, 10);
    lines.push("", `#### Skipped Conflicts (${conflicts.length})`);
    for (const c of shownConflicts) {
      const grpNum = readNumberOr(c, "conflictGroupIndex", 0);
      const grpSuffix = grpNum > 0 ? ` in Group #${grpNum}` : "";
      lines.push(
        `- **${readStringOr(c, "name")}**: ${readStringOr(c, "reason")} (conflicts with ${readStringOr(c, "conflictWith")}${grpSuffix})`,
      );
    }
    if (!full && conflicts.length > shownConflicts.length) {
      lines.push(
        `- ... ${conflicts.length - shownConflicts.length} more skipped conflict(s) omitted; pass \`--full\` to view all.`,
      );
    }
  }

  const warnings = isUnknownArray(res.warnings)
    ? res.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  if (warnings.length > 0) {
    lines.push("", "#### Warnings");
    for (const w of warnings) {
      lines.push(`- ${w}`);
    }
  }

  return lines.join("\n");
}

export async function handleSkillsSupportsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      booleans: [
        "--all-parts",
        "--lineage",
        "--no-lineage",
        "--include-unobtainable",
        "--include-rage",
        "--full",
      ],
      multiples: ["--config"],
      strings: [
        "--group",
        "--part",
        "--only-part",
        "--exclude-part",
        "--require-type",
        "--only-require",
        "--tier",
        "--family",
        "--replace",
        "--rank",
        "--top",
        "--max-candidates",
        "--gem-level",
        "--gem-quality",
        "--realm",
        "--target",
        "--slot",
      ],
      flagSuggestions: {
        "--limit": "Use '--top <n>' instead of '--limit'.",
      },
    },
    "skills supports",
  );

  const part = requireNonBlankFlag(parsed.strings.get("--part"), "--part");
  const onlyPart = requireNonBlankFlag(parsed.strings.get("--only-part"), "--only-part");
  const excludePart = requireNonBlankFlag(parsed.strings.get("--exclude-part"), "--exclude-part");
  const requireType = requireNonBlankFlag(parsed.strings.get("--require-type"), "--require-type");
  const onlyRequire = requireNonBlankFlag(parsed.strings.get("--only-require"), "--only-require");
  const family = requireNonBlankFlag(parsed.strings.get("--family"), "--family");
  const allParts = parsed.booleans.get("--all-parts") === true;
  const lineage = parsed.booleans.get("--lineage") === true;
  const noLineage = parsed.booleans.get("--no-lineage") === true;
  const includeUnobtainable = parsed.booleans.get("--include-unobtainable") === true;
  const includeRage = parsed.booleans.get("--include-rage") === true;
  const full = parsed.booleans.get("--full") === true;

  if (lineage && noLineage) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--lineage' and '--no-lineage' are mutually exclusive.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (onlyPart !== undefined && allParts) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--only-part' and '--all-parts' are mutually exclusive.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const group = parseIntFlag(parsed.strings.get("--group"), "--group", { min: 1 });
  const replace = parseIntFlag(parsed.strings.get("--replace"), "--replace", { min: 1 });
  const tier = parseIntFlag(parsed.strings.get("--tier"), "--tier", { min: 0, max: 10 });
  const top = parseIntFlag(parsed.strings.get("--top"), "--top", { min: 1, max: 120 });
  const maxCandidates = parseIntFlag(parsed.strings.get("--max-candidates"), "--max-candidates", {
    min: 1,
    max: 400,
  });
  const gemLevel = parseIntFlag(parsed.strings.get("--gem-level"), "--gem-level", {
    min: 1,
    max: MAX_GEM_LEVEL,
  });
  const gemQuality = parseIntFlag(parsed.strings.get("--gem-quality"), "--gem-quality", {
    min: 0,
    max: MAX_GEM_QUALITY,
  });
  const rank = parseRankFlag(requireNonBlankFlag(parsed.strings.get("--rank"), "--rank"));
  const realm =
    parsed.strings.get("--realm") !== undefined
      ? parseTrade2RealmFlag(parsed.strings.get("--realm"))
      : undefined;
  const target = resolveTargetSlot(
    parsed.strings.get("--target") ?? parsed.strings.get("--slot"),
    ctx.env,
  );
  const rawConfigs = parsed.multiples.get("--config") ?? [];
  const configOverrides =
    rawConfigs.length > 0
      ? parseKeyValueConfigOverrides(rawConfigs, "--config", { allowCustomMods: false })
      : undefined;

  const hasProjection =
    (ctx.flags.fields !== undefined && ctx.flags.fields.trim().length > 0) ||
    (ctx.flags.section !== undefined && ctx.flags.section.trim().length > 0);
  const rpcFull = full || (!ctx.flags.json && !hasProjection);

  const res = await callDaemon(
    "skills_supports",
    {
      target,
      ...(group !== undefined ? { group } : {}),
      ...(part !== undefined ? { part } : {}),
      ...(onlyPart !== undefined ? { only_part: onlyPart } : {}),
      ...(allParts ? { all_parts: true } : {}),
      ...(excludePart !== undefined ? { exclude_part: excludePart } : {}),
      ...(requireType !== undefined ? { require_type: requireType } : {}),
      ...(onlyRequire !== undefined ? { only_require: onlyRequire } : {}),
      ...(lineage ? { lineage: true } : {}),
      ...(noLineage ? { no_lineage: true } : {}),
      ...(tier !== undefined ? { tier } : {}),
      ...(family !== undefined ? { family } : {}),
      ...(includeUnobtainable ? { include_unobtainable: true } : {}),
      ...(includeRage ? { include_rage: true } : {}),
      ...(replace !== undefined ? { replace } : {}),
      rank,
      ...(top !== undefined ? { top } : {}),
      ...(maxCandidates !== undefined ? { max_candidates: maxCandidates } : {}),
      ...(gemLevel !== undefined ? { gem_level: gemLevel } : {}),
      ...(gemQuality !== undefined ? { gem_quality: gemQuality } : {}),
      ...(realm !== undefined ? { realm } : {}),
      ...(configOverrides !== undefined ? { config_overrides: configOverrides } : {}),
      ...(rpcFull ? { full: true } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
      timeoutMs: 300_000,
    },
  );
  return emitCommandOutput(ctx, res, formatSkillsSupportsMarkdown(res, { full }));
}
