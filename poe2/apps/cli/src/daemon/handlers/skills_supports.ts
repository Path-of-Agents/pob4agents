// SPDX-License-Identifier: GPL-3.0-only
import {
  type RankSupportsMetric,
  rankBuildSupports,
  validateConfigOverridesRecord,
} from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
} from "@pob4agents/core";
import type { Trade2Realm } from "@pob4agents/schema";
import type { AblateGatedRunner, AblateHandlerHost } from "./ablate.js";

function parseRankMetric(raw: string | undefined): RankSupportsMetric {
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
    `skills supports --rank must be 'dps' or 'ehp' (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function parseRealm(raw: string | undefined): Trade2Realm | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "intl" || low === "tw" || low === "cn") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `skills supports --realm must be intl, tw, or cn (got '${echoArg(raw)}').`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function readOptionalNonBlankParam(
  params: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const val = params[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Parameter '${key}' must be a non-empty string.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return val.trim();
}

export function registerSkillsSupportsHandler(
  host: AblateHandlerHost,
  runGated: AblateGatedRunner,
  options: {
    readonly engineDir?: string | undefined;
    readonly assetsDir?: string | undefined;
  } = {},
): void {
  host.registerRpcHandler("skills_supports", async (params) => {
    const lineage = readOptionalBoolean(params, "lineage") === true;
    const noLineage = readOptionalBoolean(params, "no_lineage") === true;
    if (lineage && noLineage) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--lineage' and '--no-lineage' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const part = readOptionalNonBlankParam(params, "part");
    const onlyPart = readOptionalNonBlankParam(params, "only_part");
    const excludePart = readOptionalNonBlankParam(params, "exclude_part");
    const requireType = readOptionalNonBlankParam(params, "require_type");
    const onlyRequire = readOptionalNonBlankParam(params, "only_require");
    const family = readOptionalNonBlankParam(params, "family");
    const allParts = readOptionalBoolean(params, "all_parts") === true;
    if (onlyPart !== undefined && allParts) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--only-part' and '--all-parts' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const rank = parseRankMetric(readOptionalNonBlankParam(params, "rank"));
    const realm = parseRealm(readOptionalNonBlankParam(params, "realm"));
    const ack = readOptionalNonBlankParam(params, "red_text_ack");
    const autonomous = readOptionalBoolean(params, "autonomous") === true;
    const configOverrides = validateConfigOverridesRecord(params.config_overrides, "--config", {
      allowCustomMods: false,
    });
    const target = readNonBlankString(params, "target");
    const group = readOptionalNumber(params, "group");
    const replace = readOptionalNumber(params, "replace");
    const tier = readOptionalNumber(params, "tier");
    const top = readOptionalNumber(params, "top");
    const maxCandidates = readOptionalNumber(params, "max_candidates");
    const gemLevel = readOptionalNumber(params, "gem_level");
    const gemQuality = readOptionalNumber(params, "gem_quality");
    const includeUnobtainable = readOptionalBoolean(params, "include_unobtainable") === true;
    const includeRage = readOptionalBoolean(params, "include_rage") === true;

    return runGated(target, { ack, autonomous }, async (worker) =>
      Object.fromEntries(
        Object.entries(
          await rankBuildSupports(worker, {
            group,
            replace,
            part,
            onlyPart,
            allParts,
            excludePart,
            requireType,
            onlyRequire,
            lineage: lineage ? true : noLineage ? false : undefined,
            tier,
            family,
            includeUnobtainable,
            ...(includeRage ? { includeRage: true } : {}),
            rank,
            top,
            maxCandidates,
            gemLevel,
            gemQuality,
            realm,
            ...(configOverrides !== undefined ? { configOverrides } : {}),
            engineDir: options.engineDir,
            assetsDir: options.assetsDir,
          }),
        ),
      ),
    );
  });
}
