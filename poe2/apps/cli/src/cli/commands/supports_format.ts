// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import { formatSkillTypeExpression, UNOBTAINABLE_1_0_LABEL } from "@pob4agents/game-data";
import {
  querySupportsForward,
  querySupportsReverse,
  type SupportsForwardQueryResult,
  type SupportsReverseQueryResult,
} from "@pob4agents/game-store";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { parseIntFlag, parseSubFlags, requireNonBlankFlag } from "../args.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext } from "../types.js";
import {
  MAX_SUPPORTS_MD_CHARS,
  resolveSupportsSingleQueryLimit,
  slimSupportsForwardPayload,
  slimSupportsReversePayload,
} from "./data_display_slim.js";
import { parseTrade2RealmFlag } from "./trade/helpers.js";

function formatDualName(name: string, localizedName: string, zhCn: string): string {
  if (localizedName !== name && localizedName.length > 0) {
    return `${localizedName} (${name})`;
  }
  if (zhCn.length > 0 && zhCn !== name) {
    return `${name} / ${zhCn}`;
  }
  return name;
}

function formatTierBadge(tier: number | undefined, isLineage: boolean): string {
  if (isLineage) {
    return "Lineage";
  }
  return tier !== undefined ? `T${tier}` : "T?";
}

export function renderSupportsForwardMarkdown(
  res: SupportsForwardQueryResult,
  options: { readonly full?: boolean | undefined } = {},
): string {
  const full = options.full === true;
  const skillLabel = formatDualName(res.skill.name, res.skill.localizedName, res.skill.zhCn);
  const lines: string[] = [
    `### PoE2 Offline Supports — **${skillLabel}** (parts=${res.skill.partCount}, matched=${res.totalCount}/${res.totalMatchedBeforeFilters}, allParts=${res.allPartsCount}, realm=${res.realm})`,
  ];

  lines.push("\n#### Sub-Skill Parts");
  for (const part of res.skill.parts) {
    const partLabel = formatDualName(part.name, part.localizedName, part.zhCn);
    const primaryTag = part.isPrimary ? "Primary" : "Sub";
    const addedNote =
      part.addedSkillTypes.length > 0 ? ` | +added: ${part.addedSkillTypes.join(", ")}` : "";
    const minionNote =
      part.minionSkillTypes.length > 0 ? ` | minion: ${part.minionSkillTypes.join(", ")}` : "";
    lines.push(
      `- **#${part.partIndex} ${partLabel}** (\`${part.skillId}\` · ${primaryTag}) — supports=${part.supportCount}, onlyThisPart=${part.onlyThisPartCount}${addedNote}${minionNote}`,
    );
  }

  if (res.withSupports !== undefined) {
    lines.push(
      `\n#### Fixed-Point \`--with-supports\` (${res.withSupports.resolvedNames.join(", ")})`,
    );
    for (const ps of res.withSupports.partStates) {
      const added = ps.addedSkillTypes.length > 0 ? ps.addedSkillTypes.join(", ") : "(none)";
      const applied = ps.appliedSupports.length > 0 ? ps.appliedSupports.join(", ") : "(none)";
      lines.push(
        `- Part #${ps.partIndex} (\`${ps.skillId}\`): applied=[${applied}] | addedSkillTypes=[${added}] | passes=${ps.passes}`,
      );
    }
  }

  lines.push(`\n#### Matching Supports (showing ${res.count} of ${res.totalCount})`);
  if (res.items.length === 0) {
    lines.push("- (no matching supports)");
  }
  let renderedChars = lines.reduce((sum, ln) => sum + ln.length + 1, 0);
  let renderedItems = 0;
  for (const item of res.items) {
    const label = formatDualName(item.name, item.localizedName, item.zhCn);
    const badge = formatTierBadge(item.tier, item.isLineage);
    const fam = item.gemFamily !== undefined ? ` · family=${item.gemFamily}` : "";
    const partsTag = item.supportsAllParts
      ? "ALL"
      : item.onlyPartIndex !== undefined
        ? `only #${item.onlyPartIndex}`
        : `#${item.supportedPartIndices.join(",")}`;
    const req = formatSkillTypeExpression(item.requireSkillTypes);
    const unlockTag =
      item.unlockedBy !== undefined && item.unlockedBy.length > 0
        ? ` | **unlockedBy**: ${item.unlockedBy.join(", ")}${
            item.unlockedAddedSkillTypes !== undefined && item.unlockedAddedSkillTypes.length > 0
              ? ` (+${item.unlockedAddedSkillTypes.join(",")})`
              : ""
          }`
        : "";
    const isPatch10Removed =
      item.unobtainableReasons.includes("patch_1_0_unobtainable") ||
      item.unobtainableReasons.includes("patch_1_0_removed_guard");
    const unobtTag = !item.obtainable
      ? isPatch10Removed
        ? ` | ${UNOBTAINABLE_1_0_LABEL} (${item.unobtainableReasons.join(",")})`
        : ` | [UNOBTAINABLE: ${item.unobtainableReasons.join(",")}]`
      : "";
    const line = `- **${label}** [${badge}${fam}] — parts: ${partsTag} | req: \`${req}\`${unlockTag}${unobtTag}`;
    if (!full && renderedItems > 0 && renderedChars + line.length + 1 > MAX_SUPPORTS_MD_CHARS) {
      break;
    }
    lines.push(line);
    renderedChars += line.length + 1;
    renderedItems += 1;
  }
  const omittedCount = Math.max(0, res.totalCount - renderedItems);
  if (!full && omittedCount > 0) {
    lines.push(
      `- ... omitted ${omittedCount} additional support(s) (showing ${renderedItems} of ${res.totalCount}; pass \`--full\` or \`--limit <N>\` to see all).`,
    );
  }

  if (res.warnings.length > 0) {
    lines.push("\n#### Warnings");
    for (const w of res.warnings) {
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

export function renderSupportsReverseMarkdown(
  res: SupportsReverseQueryResult,
  options: { readonly full?: boolean | undefined } = {},
): string {
  const full = options.full === true;
  const supLabel = formatDualName(res.support.name, res.support.localizedName, res.support.zhCn);
  const badge = formatTierBadge(res.support.tier, res.support.isLineage);
  const fam = res.support.gemFamily !== undefined ? ` · family=${res.support.gemFamily}` : "";
  const req = formatSkillTypeExpression(res.support.requireSkillTypes);
  const excl =
    res.support.excludeSkillTypes.length > 0
      ? formatSkillTypeExpression(res.support.excludeSkillTypes)
      : "(none)";
  const add =
    res.support.addSkillTypes.length > 0 ? res.support.addSkillTypes.join(", ") : "(none)";

  const reverseUnobtBadge = !res.support.obtainable
    ? res.support.unobtainableReasons.includes("patch_1_0_unobtainable") ||
      res.support.unobtainableReasons.includes("patch_1_0_removed_guard")
      ? ` ${UNOBTAINABLE_1_0_LABEL}`
      : ` [UNOBTAINABLE]`
    : "";

  const lines: string[] = [
    `### PoE2 Offline Support Reverse Lookup — **${supLabel}** [${badge}${fam}]${reverseUnobtBadge} (realm=${res.realm})`,
    `- **requireSkillTypes**: \`${req}\` | **excludeSkillTypes**: \`${excl}\` | **addSkillTypes**: \`${add}\``,
  ];

  if (res.targetSkill !== undefined) {
    const skillLabel = formatDualName(
      res.targetSkill.name,
      res.targetSkill.localizedName,
      res.targetSkill.zhCn,
    );
    const verdict = res.targetSkill.supportsAllParts
      ? "ALL PARTS SUPPORTED"
      : res.targetSkill.overallSupported
        ? `PARTIAL (${res.targetSkill.supportedPartCount}/${res.targetSkill.totalPartCount})`
        : "NOT SUPPORTED";
    lines.push(`\n#### Target Skill: **${skillLabel}** — ${verdict}`);
    for (const part of res.targetSkill.parts) {
      const partLabel = formatDualName(part.name, part.localizedName, part.zhCn);
      const status = part.supported ? "SUPPORTED" : `REJECTED (${part.reason ?? "unknown"})`;
      const detail = part.detail !== undefined ? ` — ${part.detail}` : "";
      lines.push(`- **#${part.partIndex} ${partLabel}** (\`${part.skillId}\`): ${status}${detail}`);
    }
  } else {
    lines.push(`\n#### Supported Active Skills (showing ${res.count} of ${res.totalCount})`);
    if (res.items.length === 0) {
      lines.push("- (no supported active skills)");
    }
    let renderedChars = lines.reduce((sum, ln) => sum + ln.length + 1, 0);
    let renderedItems = 0;
    for (const item of res.items) {
      const label = formatDualName(item.name, item.localizedName, item.zhCn);
      const cov = item.supportsAllParts
        ? `ALL (${item.totalParts}/${item.totalParts})`
        : `#${item.supportedPartIndices.join(",")} (${item.supportedPartIndices.length}/${item.totalParts})`;
      const line = `- **${label}** — ${cov}: ${item.supportedPartNames.join(", ")}`;
      if (!full && renderedItems > 0 && renderedChars + line.length + 1 > MAX_SUPPORTS_MD_CHARS) {
        break;
      }
      lines.push(line);
      renderedChars += line.length + 1;
      renderedItems += 1;
    }
    const omittedCount = Math.max(0, res.totalCount - renderedItems);
    if (!full && omittedCount > 0) {
      lines.push(
        `- ... omitted ${omittedCount} additional skill(s) (showing ${renderedItems} of ${res.totalCount}; pass \`--full\` or \`--limit <N>\` to see all).`,
      );
    }
  }

  if (res.warnings.length > 0) {
    lines.push("\n#### Warnings");
    for (const w of res.warnings) {
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

function splitCommaList(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const items = raw
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (items.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--with-supports' requires at least one non-empty support name.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return items;
}

function executeSupportsReverseMode(
  ctx: CliCommandContext,
  options: {
    readonly byRaw: string;
    readonly positionalQuery: string;
    readonly hasForwardFilters: boolean;
    readonly effectiveAssetsDir: string | undefined;
    readonly engineDir: string;
    readonly skillFlagRaw: string | undefined;
    readonly includeUnobtainable: boolean;
    readonly realm: ReturnType<typeof parseTrade2RealmFlag>;
    readonly limit: number;
    readonly full: boolean;
    readonly explicitLimit: number | undefined;
  },
): number {
  if (options.byRaw.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--by' requires a non-empty support gem name.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.positionalQuery.length > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unexpected positional argument '${echoArg(options.positionalQuery)}' with '--by'. Use '--skill "<name>"' to diagnose a target skill.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.hasForwardFilters) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Forward-mode filter flags (--part/--only-part/--all-parts/--exclude-part/--require-type/--only-require/--lineage/--no-lineage/--tier/--family/--with-supports) cannot be combined with '--by'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const res = querySupportsReverse(options.byRaw.trim(), {
    assetsDir: options.effectiveAssetsDir,
    engineDir: options.engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    skill: options.skillFlagRaw,
    includeUnobtainable: options.includeUnobtainable,
    realm: options.realm,
    limit: options.limit,
  });
  const payload = slimSupportsReversePayload(res, {
    full: options.full,
    explicitLimit: options.explicitLimit,
  });
  return emitCommandOutput(
    ctx,
    payload,
    renderSupportsReverseMarkdown(res, { full: options.full }),
  );
}

export async function handleDataSupports(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--all-parts", "--lineage", "--no-lineage", "--include-unobtainable", "--full"],
      strings: [
        "--by",
        "--skill",
        "--part",
        "--only-part",
        "--exclude-part",
        "--require-type",
        "--only-require",
        "--tier",
        "--family",
        "--with-supports",
        "--realm",
        "--limit",
        "--engine-dir",
      ],
      multiples: ["--query"],
      aliases: { "-q": "--query" },
    },
    "data supports",
  );
  const batchQueries = parsed.multiples.get("--query") ?? [];
  const hasBatchQueries = batchQueries.length > 0;
  const full = parsed.booleans.get("--full") === true;

  const byRaw = requireNonBlankFlag(parsed.strings.get("--by"), "--by");
  const skillFlagRaw = requireNonBlankFlag(parsed.strings.get("--skill"), "--skill");
  const partRaw = requireNonBlankFlag(parsed.strings.get("--part"), "--part");
  const onlyPartRaw = requireNonBlankFlag(parsed.strings.get("--only-part"), "--only-part");
  const excludePartRaw = requireNonBlankFlag(
    parsed.strings.get("--exclude-part"),
    "--exclude-part",
  );
  const allParts = parsed.booleans.get("--all-parts") === true;
  const lineageFlag = parsed.booleans.get("--lineage") === true;
  const noLineageFlag = parsed.booleans.get("--no-lineage") === true;
  const includeUnobtainable = parsed.booleans.get("--include-unobtainable") === true;
  const requireTypeRaw = requireNonBlankFlag(
    parsed.strings.get("--require-type"),
    "--require-type",
  );
  const onlyRequireRaw = requireNonBlankFlag(
    parsed.strings.get("--only-require"),
    "--only-require",
  );
  const familyRaw = requireNonBlankFlag(parsed.strings.get("--family"), "--family");
  const withSupportsRaw = requireNonBlankFlag(
    parsed.strings.get("--with-supports"),
    "--with-supports",
  );
  const tier = parseIntFlag(parsed.strings.get("--tier"), "--tier", { min: 0, max: 10 });
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const explicitLimit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 500,
  });
  const limit = resolveSupportsSingleQueryLimit({ full, explicitLimit });
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const engineDir =
    engineDirRaw !== undefined
      ? path.resolve(ctx.cwd, engineDirRaw)
      : resolveEngineRoot(ctx.runtimeDir, { env: ctx.env, platform: ctx.options.platform });
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  if (lineageFlag && noLineageFlag) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--lineage' and '--no-lineage' are mutually exclusive.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (onlyPartRaw !== undefined && allParts) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--only-part' and '--all-parts' are mutually exclusive.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const positionalQuery = parsed.positionals.join(" ").trim();

  if (hasBatchQueries) {
    if (positionalQuery.length > 0 || byRaw !== undefined || skillFlagRaw !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot mix '-q'/'--query' on 'data supports' with positional skill names, '--by', or '--skill'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const { handleDataSupportsBatch } = await import("./data_batch.js");
    return handleDataSupportsBatch(ctx, {
      rawQueries: batchQueries,
      effectiveAssetsDir,
      engineDir,
      realm,
      explicitLimit,
      full,
      part: partRaw,
      onlyPart: onlyPartRaw,
      allParts,
      excludePart: excludePartRaw,
      requireType: requireTypeRaw,
      onlyRequire: onlyRequireRaw,
      lineage: lineageFlag ? true : noLineageFlag ? false : undefined,
      tier,
      family: familyRaw,
      withSupports: splitCommaList(withSupportsRaw),
      includeUnobtainable,
    });
  }

  if (byRaw !== undefined) {
    return executeSupportsReverseMode(ctx, {
      byRaw,
      positionalQuery,
      hasForwardFilters:
        partRaw !== undefined ||
        onlyPartRaw !== undefined ||
        excludePartRaw !== undefined ||
        allParts ||
        lineageFlag ||
        noLineageFlag ||
        requireTypeRaw !== undefined ||
        onlyRequireRaw !== undefined ||
        tier !== undefined ||
        familyRaw !== undefined ||
        withSupportsRaw !== undefined,
      effectiveAssetsDir,
      engineDir,
      skillFlagRaw,
      includeUnobtainable,
      realm,
      limit,
      full,
      explicitLimit,
    });
  }

  if (skillFlagRaw !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--skill' is only valid with '--by <support>'. Pass the active skill as a positional argument for forward queries.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (positionalQuery.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      'Missing active skill name. Use `pob2 data supports "<skill>"` or `pob2 data supports --by "<support>"`.',
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const res = querySupportsForward(positionalQuery, {
    assetsDir: effectiveAssetsDir,
    engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    part: partRaw,
    onlyPart: onlyPartRaw,
    allParts,
    excludePart: excludePartRaw,
    requireType: requireTypeRaw,
    onlyRequire: onlyRequireRaw,
    lineage: lineageFlag ? true : noLineageFlag ? false : undefined,
    tier,
    family: familyRaw,
    withSupports: splitCommaList(withSupportsRaw),
    includeUnobtainable,
    realm,
    limit,
  });
  const payload = slimSupportsForwardPayload(res, { full, explicitLimit });
  return emitCommandOutput(ctx, payload, renderSupportsForwardMarkdown(res, { full }));
}
