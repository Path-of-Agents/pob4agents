// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  readBooleanOr,
  readStringOr,
} from "@pob4agents/core";
import {
  buildSupportMetaLookup,
  getGameDataStore,
  querySupportsForward,
  type SupportMetaLookupEntry,
} from "@pob4agents/game-store";
import { MAX_GEM_LEVEL, MAX_GEM_QUALITY } from "@pob4agents/schema";
import {
  detectKnownTriggerSkillFromText,
  hasTriggerSkillAssociation,
  resolveKnownMinUseTime,
} from "@pob4agents/solvers";
import { stripTrailingSupportSuffix } from "../audit/l2_quest_lineage.js";
import { attachVersionStamp } from "../version_stamp.js";
import {
  validateConfigOverridesRecord,
  withShadowConfigOverrides,
} from "../what_if/config_overrides.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  readStringArray,
  roundTo,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  buildSupportEmotionConflictInfo,
  checkCandidateConflict,
  collectEquippedSupports,
  detectDarknessForSupportRanking,
  findPrimaryActiveSkillQuery,
  resolveSupportMeta,
} from "./rank_supports_conflicts.js";
import { resolveEffectiveSupportLocale } from "./rank_supports_l10n.js";
import {
  type OfflineSupportCandidate,
  selectCandidateEvaluationPool,
} from "./rank_supports_pool.js";
import {
  buildRankedSupportRows,
  buildRankSupportWarnings,
  parseInlineShadowResults,
} from "./rank_supports_rows.js";
import type {
  RankBuildSupportsOptions,
  RankBuildSupportsResult,
  RankSupportsBaselineSnapshot,
  RankSupportsFullDpsScope,
  RankSupportsInlineShadowSpec,
  RankSupportsMetric,
  SkippedSupportConflict,
} from "./rank_supports_types.js";

const DEFAULT_MAX_CANDIDATES = 150;
const HARD_MAX_CANDIDATES = 400;
const DEFAULT_TOP = 15;
const HARD_MAX_TOP = 120;
const DEFAULT_RANK_RPC_TIMEOUT_MS = 120_000;
const MIN_RANK_RPC_TIMEOUT_MS = 1;
const MAX_RANK_RPC_TIMEOUT_MS = 300_000;

function buildTriggerSupportCeilingWarning(
  skillName: string,
  targetGroup: Readonly<Record<string, unknown>>,
  allGroups: readonly Readonly<Record<string, unknown>>[],
): string | undefined {
  const source = readStringOr(targetGroup, "source");
  const allText = allGroups
    .map((g) => {
      const gems = readRecordArray(g, "gems")
        .filter((gm) => gm.enabled !== false)
        .map((gm) => `${readStringOr(gm, "nameSpec")} ${readStringOr(gm, "name")}`)
        .join(" ");
      return `${readStringOr(g, "label")} ${readStringOr(g, "displayLabel")} ${readStringOr(g, "source")} ${gems}`;
    })
    .join("\n");
  const detectedTrigger = detectKnownTriggerSkillFromText(allText);
  const directMinUse = resolveKnownMinUseTime(skillName);
  const isAssociated =
    directMinUse.minUseTimeSec !== undefined ||
    (detectedTrigger !== undefined &&
      hasTriggerSkillAssociation({
        primarySkillName: skillName,
        primarySkillSource: source,
        candidateTriggerSkill: detectedTrigger,
        buildXmlText: allText,
      }));
  const isMjolnerOrThunderstep =
    /\bmj[öo]lner\b|\bthundergod'?s\s+wrath\b|\bthunderstep\b|\bthunderous\s+impact\b/i.test(
      `${skillName} ${source}`,
    );
  if (!isAssociated && !isMjolnerOrThunderstep) {
    return undefined;
  }
  const minUse =
    directMinUse.minUseTimeSec ??
    (detectedTrigger ? resolveKnownMinUseTime(detectedTrigger).minUseTimeSec : undefined);
  const capText =
    minUse !== undefined
      ? `fixed +${minUse}s attack-time floor (minUseTime=${minUse}s, asymptotic max ~${(1 / minUse).toFixed(2)} triggers/s; not a fixed cooldown)`
      : "trigger cooldown ceiling";
  return `Trigger speed ceiling (${skillName}): bounded by ${capText}; attack-speed supports that push APS past the trigger ceiling do not increase real trigger DPS.`;
}

function parseFullDpsScope(raw: string): RankSupportsFullDpsScope | undefined {
  if (raw === "global_multi_group" || raw === "single_group" || raw === "combined_single_group") {
    return raw;
  }
  return undefined;
}

function readBaselineSnapshot(
  raw: Readonly<Record<string, unknown>>,
): RankSupportsBaselineSnapshot {
  return {
    dpsKey: readStringOr(raw, "dpsKey", "CombinedDPS"),
    dps: roundTo(readFiniteNumber(raw, "dps", 0), 2),
    ehp: roundTo(readFiniteNumber(raw, "ehp", 0), 2),
    spiritUnreserved: roundTo(readFiniteNumber(raw, "spiritUnreserved", 0), 2),
    manaCost: roundTo(readFiniteNumber(raw, "manaCost", 0), 2),
  };
}

function clampBoundedInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
  flagName: string,
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!Number.isInteger(raw) || raw < min || raw > max) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' must be an integer between ${min} and ${max} (got ${String(raw)}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return raw;
}

function resolveTargetGroupAndReplace(
  groups: readonly Readonly<Record<string, unknown>>[],
  groupIndex: number,
  replace: number | undefined,
  metaByKey: ReadonlyMap<string, SupportMetaLookupEntry>,
): {
  readonly targetGroup: Readonly<Record<string, unknown>>;
  readonly replacedGemName: string | undefined;
} {
  if (!Number.isInteger(groupIndex) || groupIndex < 1 || groupIndex > groups.length) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Skill group #${String(groupIndex)} is out of range (build has ${groups.length} skill group(s)).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const targetGroup = groups[groupIndex - 1];
  if (targetGroup === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Skill group #${groupIndex} not found.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (targetGroup.enabled === false) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Skill group #${groupIndex} is disabled. Enable it first or pass '--group <n>' targeting an enabled skill group.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (replace === undefined) {
    return { targetGroup, replacedGemName: undefined };
  }
  const targetGems =
    readRecordArray(targetGroup, "gems").length > 0
      ? readRecordArray(targetGroup, "gems")
      : readRecordArray(targetGroup, "gemList");
  if (!Number.isInteger(replace) || replace < 1 || replace > targetGems.length) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--replace ${String(replace)}' is out of range for skill group #${groupIndex} (has ${targetGems.length} gem(s)).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const targetGem = targetGems[replace - 1];
  const replacedGemName =
    targetGem !== undefined
      ? (readStringOr(targetGem, "name") || readStringOr(targetGem, "nameSpec")).trim() || undefined
      : undefined;
  const isTargetSupport =
    targetGem !== undefined &&
    (readBooleanOr(targetGem, "support", false) ||
      resolveSupportMeta(targetGem, metaByKey) !== undefined);
  if (!isTargetSupport) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--replace ${String(replace)}' targets active/non-support skill '${echoArg(replacedGemName ?? `#${replace}`)}' in skill group #${groupIndex}; '--replace' can only replace a support gem.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return { targetGroup, replacedGemName };
}

function parseRankNumericOptions(options: RankBuildSupportsOptions): {
  readonly rank: RankSupportsMetric;
  readonly top: number;
  readonly maxCandidates: number;
  readonly timeoutMs: number;
  readonly gemLevel: number | undefined;
  readonly gemQuality: number | undefined;
} {
  return {
    rank: options.rank ?? "dps",
    top: clampBoundedInt(options.top, DEFAULT_TOP, 1, HARD_MAX_TOP, "--top"),
    maxCandidates: clampBoundedInt(
      options.maxCandidates,
      DEFAULT_MAX_CANDIDATES,
      1,
      HARD_MAX_CANDIDATES,
      "--max-candidates",
    ),
    timeoutMs: clampBoundedInt(
      options.timeoutMs,
      DEFAULT_RANK_RPC_TIMEOUT_MS,
      MIN_RANK_RPC_TIMEOUT_MS,
      MAX_RANK_RPC_TIMEOUT_MS,
      "timeoutMs",
    ),
    gemLevel:
      options.gemLevel !== undefined
        ? clampBoundedInt(options.gemLevel, 20, 1, MAX_GEM_LEVEL, "--gem-level")
        : undefined,
    gemQuality:
      options.gemQuality !== undefined
        ? clampBoundedInt(options.gemQuality, 0, 0, MAX_GEM_QUALITY, "--gem-quality")
        : undefined,
  };
}

/**
 * Data-driven zero-extra-spirit predicate backed by PoB2 `Data/Skills/sup_*.lua` fields:
 * excludes any support adding flat Spirit reservation (`spiritReservationFlat > 0`) or a
 * positive reservation multiplier (`reservationMultiplier > 0`, i.e., `> 1.0x`), while keeping
 * neutral (`0` / omitted) and spirit-reducing (`reservationMultiplier < 0`) supports.
 */
export function isZeroExtraSpiritSupportCandidate(cand: {
  readonly spiritReservation?: number | undefined;
  readonly reservationMultiplier?: number | undefined;
}): boolean {
  return (cand.spiritReservation ?? 0) <= 0 && (cand.reservationMultiplier ?? 0) <= 0;
}

function buildEligibleSupportPool(
  offlineRes: ReturnType<typeof querySupportsForward>,
  equipped: ReturnType<typeof collectEquippedSupports>,
  spiritSupportNamesLow: ReadonlySet<string>,
  maxCandidates: number,
  filterDarknessRage: boolean,
  zeroExtraSpiritOnly: boolean,
  excludeSupportNames: ReadonlySet<string> | undefined,
): {
  readonly eligible: readonly OfflineSupportCandidate[];
  readonly evalPool: readonly OfflineSupportCandidate[];
  readonly skippedConflicts: readonly SkippedSupportConflict[];
  readonly excludedRageNames: readonly string[];
  readonly truncated: boolean;
  readonly truncatedCandidates: number;
} {
  const skippedConflicts: SkippedSupportConflict[] = [];
  const excludedRageNames: string[] = [];
  const eligible = offlineRes.items.filter((cand) => {
    if (zeroExtraSpiritOnly && !isZeroExtraSpiritSupportCandidate(cand)) {
      return false;
    }
    if (excludeSupportNames !== undefined && excludeSupportNames.size > 0) {
      const nameLow = cand.name.trim().toLowerCase();
      const strippedLow = stripTrailingSupportSuffix(nameLow);
      if (excludeSupportNames.has(nameLow) || excludeSupportNames.has(strippedLow)) {
        return false;
      }
    }
    const conflict = checkCandidateConflict(
      cand,
      equipped.sameGroup,
      equipped.buildUnique,
      spiritSupportNamesLow,
    );
    if (conflict !== null) {
      skippedConflicts.push(conflict);
      return false;
    }
    if (filterDarknessRage) {
      const emotion = buildSupportEmotionConflictInfo(cand);
      if (emotion?.kind === "darkness_rage_conflict") {
        excludedRageNames.push(cand.name);
        skippedConflicts.push({
          name: cand.name,
          skillId: cand.skillId,
          ...(cand.gemFamily !== undefined ? { gemFamily: cand.gemFamily } : {}),
          reason: "emotion_resource_conflict",
          conflictWith: "Darkness",
          conflictGroupIndex: 0,
        });
        return false;
      }
    }
    return true;
  });

  const relevantPartIndices = new Set<number>();
  for (const cand of eligible) {
    for (const partIdx of cand.supportedPartIndices) {
      relevantPartIndices.add(partIdx);
    }
  }
  const relevantParts =
    relevantPartIndices.size > 0
      ? offlineRes.skill.parts.filter((part) => relevantPartIndices.has(part.partIndex))
      : offlineRes.skill.parts;
  const evalPool = selectCandidateEvaluationPool(
    eligible,
    maxCandidates,
    relevantParts.length > 0 ? relevantParts : offlineRes.skill.parts,
  );
  const truncatedCandidates = Math.max(0, eligible.length - evalPool.length);
  return {
    eligible,
    evalPool,
    skippedConflicts,
    excludedRageNames,
    truncated: truncatedCandidates > 0,
    truncatedCandidates,
  };
}

async function runRankSupportsRpc(params: {
  readonly worker: AnalyzerWorker;
  readonly options: RankBuildSupportsOptions;
  readonly groupIndex: number;
  readonly rank: RankSupportsMetric;
  readonly gemLevel: number | undefined;
  readonly gemQuality: number | undefined;
  readonly timeoutMs: number;
  readonly evalPool: readonly OfflineSupportCandidate[];
}): Promise<{
  readonly shadowConfig: ReturnType<typeof validateConfigOverridesRecord>;
  readonly luaRes: Readonly<Record<string, unknown>>;
  readonly verified: boolean;
  readonly drift: readonly string[];
}> {
  const shadowConfig = validateConfigOverridesRecord(params.options.configOverrides, "--config", {
    allowCustomMods: false,
  });
  const validatedShadows: RankSupportsInlineShadowSpec[] = [];
  for (const sh of params.options.shadowConfigs ?? []) {
    const ov = validateConfigOverridesRecord(sh.configOverrides, sh.name, {
      allowCustomMods: false,
    });
    if (ov !== undefined) validatedShadows.push({ name: sh.name, configOverrides: ov });
  }
  const shadowRun = await withShadowConfigOverrides(params.worker, shadowConfig, async (w) =>
    w.call(
      "rank_supports",
      {
        groupIndex: params.groupIndex,
        ...(params.options.replace !== undefined
          ? { replaceGemIndex: params.options.replace }
          : {}),
        ...(params.options.keepMainSocketGroup === true ? { keepMainSocketGroup: true } : {}),
        metric: params.rank,
        ...(params.gemLevel !== undefined ? { gemLevel: params.gemLevel } : {}),
        ...(params.gemQuality !== undefined ? { gemQuality: params.gemQuality } : {}),
        candidates: params.evalPool.map((c) => ({
          name: c.name,
          gemId: c.gemId,
          grantedEffectId: c.skillId,
        })),
        ...(validatedShadows.length > 0 ? { shadowConfigs: validatedShadows } : {}),
      },
      params.timeoutMs,
    ),
  );
  const luaRes = shadowRun.result;
  const verified = readBooleanOr(luaRes, "verified", false) && shadowRun.shadowVerified;
  const drift = [
    ...readStringArray(luaRes, "drift"),
    ...(shadowRun.shadowRestoreFallback !== undefined ? [shadowRun.shadowRestoreFallback] : []),
  ];
  return { shadowConfig, luaRes, verified, drift };
}

function queryOfflineSupportCandidates(
  activeSkillQuery: string,
  store: ReturnType<typeof getGameDataStore>,
  engineDir: string | undefined,
  options: RankBuildSupportsOptions,
  withSupportQueries: readonly string[],
): ReturnType<typeof querySupportsForward> {
  return querySupportsForward(activeSkillQuery, {
    store,
    engineDir,
    assetsDir: options.assetsDir,
    runtimeDir: options.runtimeDir,
    env: options.env,
    part: options.part,
    onlyPart: options.onlyPart,
    allParts: options.allParts,
    excludePart: options.excludePart,
    requireType: options.requireType,
    onlyRequire: options.onlyRequire,
    lineage: options.lineage,
    tier: options.tier,
    family: options.family,
    withSupports: withSupportQueries.length > 0 ? withSupportQueries : undefined,
    includeUnobtainable: options.includeUnobtainable,
    realm: options.realm,
    limit: 500,
  });
}

export async function rankBuildSupports(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RankBuildSupportsOptions = {},
): Promise<RankBuildSupportsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const { rank, top, maxCandidates, timeoutMs, gemLevel, gemQuality } =
    parseRankNumericOptions(options);

  if (worker.getCaps().supportRankKernel !== true) {
    throw new AppError(
      "POE2-BRIDGE-ERROR",
      "BridgeError",
      "Live support ranking requires Lua bridge capability 'supportRankKernel' (support_rank_kernel.lua).",
      {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        hint: "Restart the PoB2 daemon ('pob2 stop') or update PoB2 assets so the latest Lua bridge is loaded.",
      },
    );
  }

  const listRes = await worker.call("list_skills", {});
  const info = await fetchBuildInfoOrEmpty(worker);
  const groups = readRecordArray(listRes, "groups");
  const mainSocketGroup = readInteger(listRes, "mainSocketGroup", 1);
  const groupIndex = options.group ?? mainSocketGroup;

  const engineDir = options.engineDir ?? worker.engineDir;
  const store = options.store ?? getGameDataStore({ assetsDir: options.assetsDir, engineDir });
  const metaByKey = buildSupportMetaLookup(store);
  const { targetGroup, replacedGemName } = resolveTargetGroupAndReplace(
    groups,
    groupIndex,
    options.replace,
    metaByKey,
  );
  const spiritSupportNamesLow = new Set<string>(
    store
      .getRuneInstillData()
      .spiritSupports.map((s) => stripTrailingSupportSuffix(s.name.trim().toLowerCase())),
  );

  const activeSkillQuery = findPrimaryActiveSkillQuery(targetGroup, metaByKey);
  if (activeSkillQuery === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Skill group #${groupIndex} has no enabled active skill to match supports against.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const equipped = collectEquippedSupports(
    groups,
    groupIndex,
    options.replace,
    metaByKey,
    spiritSupportNamesLow,
  );

  const offlineRes = queryOfflineSupportCandidates(
    activeSkillQuery,
    store,
    engineDir,
    options,
    equipped.targetWithSupportQueries,
  );

  const darknessActive = await detectDarknessForSupportRanking(worker, groups, offlineRes.items);
  const pool = buildEligibleSupportPool(
    offlineRes,
    equipped,
    spiritSupportNamesLow,
    maxCandidates,
    darknessActive && options.includeRage !== true,
    options.zeroExtraSpiritOnly === true,
    options.excludeSupportNames,
  );
  const candBySkillId = new Map(pool.evalPool.map((c) => [c.skillId.toLowerCase(), c]));
  const candByName = new Map(pool.evalPool.map((c) => [c.name.toLowerCase(), c]));

  const { shadowConfig, luaRes, verified, drift } = await runRankSupportsRpc({
    worker,
    options,
    groupIndex,
    rank,
    gemLevel,
    gemQuality,
    timeoutMs,
    evalPool: pool.evalPool,
  });

  const baseline = readBaselineSnapshot(readRecord(luaRes, "baseline"));
  const postBaseline = readBaselineSnapshot(readRecord(luaRes, "postBaseline"));
  const fullDpsGroupCount =
    luaRes.fullDpsGroupCount !== undefined
      ? readInteger(luaRes, "fullDpsGroupCount", 0)
      : undefined;
  const fullDpsScope = parseFullDpsScope(readStringOr(luaRes, "fullDpsScope"));
  const defaultGemLevel = readInteger(luaRes, "defaultGemLevel", gemLevel ?? 20);
  const defaultGemQuality = readInteger(luaRes, "defaultGemQuality", gemQuality ?? 0);
  const elapsedMs = readInteger(luaRes, "elapsedMs", 0);

  const effectiveLocale = resolveEffectiveSupportLocale(luaRes, worker.getLocale?.());
  const rankedOut = buildRankedSupportRows(
    readRecordArray(luaRes, "results"),
    candBySkillId,
    candByName,
    baseline,
    defaultGemLevel,
    defaultGemQuality,
    rank,
    top,
    darknessActive,
    effectiveLocale,
    options.realm,
  );

  const triggerSpeedCapWarning = buildTriggerSupportCeilingWarning(
    offlineRes.skill.name,
    targetGroup,
    groups,
  );
  const warnings = buildRankSupportWarnings({
    offlineWarnings: offlineRes.warnings,
    evalPoolCount: pool.evalPool.length,
    eligibleCount: pool.eligible.length,
    truncatedCandidates: pool.truncatedCandidates,
    evaluatedCount: rankedOut.evaluatedCount,
    rank,
    metricHasPositiveDelta: rankedOut.metricHasPositiveDelta,
    allZeroTargetMetric: rankedOut.allZeroTargetMetric,
    verified,
    drift,
    excludedRageNames: pool.excludedRageNames,
    fullDpsGroupCount,
    fullDpsScope,
    baselineDpsKey: baseline.dpsKey,
    triggerSpeedCapWarning,
  });

  const shadowResults = parseInlineShadowResults({
    luaRes,
    candBySkillId,
    candByName,
    defaultGemLevel,
    defaultGemQuality,
    rank,
    evalPoolSize: pool.evalPool.length,
    darknessActive,
    effectiveLocale,
    realm: options.realm,
  });

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      groupIndex,
      mainSocketGroup,
      ...(options.replace !== undefined ? { replaceGemIndex: options.replace } : {}),
      ...(replacedGemName !== undefined ? { replacedGemName } : {}),
      skill: {
        name: offlineRes.skill.name,
        zhCn: offlineRes.skill.zhCn,
        zhTw: offlineRes.skill.zhTw,
        localizedName: offlineRes.skill.localizedName,
        partCount: offlineRes.skill.partCount,
      },
      existingSupports: equipped.targetSupportDisplayNames,
      rank,
      defaultGemLevel,
      defaultGemQuality,
      baseline,
      postBaseline,
      ...(fullDpsGroupCount !== undefined ? { fullDpsGroupCount } : {}),
      ...(fullDpsScope !== undefined ? { fullDpsScope } : {}),
      verified,
      drift,
      totalOfflineCandidates: offlineRes.totalCount,
      eligibleCandidates: pool.eligible.length,
      totalEligibleCandidateCount: pool.eligible.length,
      evaluatedCount: rankedOut.evaluatedCount,
      evaluatedCandidateCount: pool.evalPool.length,
      truncated: pool.truncated,
      truncatedCandidates: pool.truncatedCandidates,
      maxCandidates,
      metricHasPositiveDelta: rankedOut.metricHasPositiveDelta,
      allZeroTargetMetric: rankedOut.allZeroTargetMetric,
      top,
      ranked: rankedOut.ranked,
      skippedConflicts: pool.skippedConflicts,
      skippedEval: rankedOut.skippedEval,
      ...(shadowConfig !== undefined ? { shadowConfig } : {}),
      ...(Object.keys(shadowResults).length > 0 ? { shadowResults } : {}),
      warnings,
      elapsedMs,
    },
    workerStampOptions(worker, info),
  );
}
