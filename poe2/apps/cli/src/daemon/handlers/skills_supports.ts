// SPDX-License-Identifier: GPL-3.0-only
import {
  type RankSupportsMetric,
  rankBuildSupports,
  validateConfigOverridesRecord,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, nonBlankString } from "@pob4agents/core";
import type { AblateGatedRunner, AblateHandlerHost } from "./ablate.js";
import { slimSkillsSupportsRpcPayload } from "./audit_skills_slim.js";

function trimmedOptional(val: string | null | undefined): string | undefined {
  if (typeof val !== "string") {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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
    const lineage = params.lineage === true;
    const noLineage = params.no_lineage === true;
    if (lineage && noLineage) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--lineage' and '--no-lineage' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const part = trimmedOptional(params.part);
    const onlyPart = trimmedOptional(params.only_part);
    const excludePart = trimmedOptional(params.exclude_part);
    const requireType = trimmedOptional(params.require_type);
    const onlyRequire = trimmedOptional(params.only_require);
    const family = trimmedOptional(params.family);
    const allParts = params.all_parts === true;
    if (onlyPart !== undefined && allParts) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--only-part' and '--all-parts' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const rank: RankSupportsMetric = params.rank ?? "dps";
    const realm = params.realm ?? undefined;
    const ack = trimmedOptional(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const configOverrides = validateConfigOverridesRecord(params.config_overrides, "--config", {
      allowCustomMods: false,
    });
    const target = nonBlankString(params.target);
    const includeUnobtainable = params.include_unobtainable === true;
    const includeRage = params.include_rage === true;
    const full = params.full === true;
    const hasExplicitTop = params.top !== undefined && params.top !== null;

    const rawRes = await runGated(target, { ack, autonomous }, async (worker) =>
      Object.fromEntries(
        Object.entries(
          await rankBuildSupports(worker, {
            group: params.group ?? undefined,
            replace: params.replace ?? undefined,
            part,
            onlyPart,
            allParts,
            excludePart,
            requireType,
            onlyRequire,
            lineage: lineage ? true : noLineage ? false : undefined,
            tier: params.tier ?? undefined,
            family,
            includeUnobtainable,
            ...(includeRage ? { includeRage: true } : {}),
            rank,
            top: params.top ?? undefined,
            maxCandidates: params.max_candidates ?? undefined,
            gemLevel: params.gem_level ?? undefined,
            gemQuality: params.gem_quality ?? undefined,
            realm,
            ...(configOverrides !== undefined ? { configOverrides } : {}),
            engineDir: options.engineDir,
            assetsDir: options.assetsDir,
          }),
        ),
      ),
    );
    return slimSkillsSupportsRpcPayload(rawRes, { full, hasExplicitTop });
  });
}
