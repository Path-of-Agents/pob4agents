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
import { resolvePoe2ClassLocale } from "@pob4agents/game-data";
import {
  buildSupportMetaLookup,
  getGameDataStore,
  querySupportsForward,
  type SupportMetaLookupEntry,
} from "@pob4agents/importers";
import { MAX_GEM_LEVEL, MAX_GEM_QUALITY } from "@pob4agents/schema";
import { stripTrailingSupportSuffix } from "../audit/l2_quest_lineage.js";
import { attachVersionStamp } from "../version_stamp.js";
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
import { resolveSupportRowLocalization } from "./rank_supports_l10n.js";
import {
  type OfflineSupportCandidate,
  selectCandidateEvaluationPool,
} from "./rank_supports_pool.js";
import type {
  RankBuildSupportsOptions,
  RankBuildSupportsResult,
  RankedSupportCandidateRow,
  RankSupportsBaselineSnapshot,
  RankSupportsMetric,
  SkippedSupportConflict,
  SkippedSupportEval,
} from "./rank_supports_types.js";

const DEFAULT_MAX_CANDIDATES = 150;
const HARD_MAX_CANDIDATES = 400;
const DEFAULT_TOP = 15;
const HARD_MAX_TOP = 120;
const DEFAULT_RANK_RPC_TIMEOUT_MS = 120_000;
const MIN_RANK_RPC_TIMEOUT_MS = 1;
const MAX_RANK_RPC_TIMEOUT_MS = 300_000;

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

function buildRankedRows(
  luaRows: readonly Readonly<Record<string, unknown>>[],
  candBySkillId: ReadonlyMap<string, OfflineSupportCandidate>,
  candByName: ReadonlyMap<string, OfflineSupportCandidate>,
  baseline: RankSupportsBaselineSnapshot,
  defaultGemLevel: number,
  defaultGemQuality: number,
  rank: RankSupportsMetric,
  top: number,
  darknessActive: boolean,
  workerLocale: "cn" | "tw" | null,
  realm: "cn" | "tw" | "intl" | undefined,
): {
  readonly ranked: readonly RankedSupportCandidateRow[];
  readonly evaluatedCount: number;
  readonly metricHasPositiveDelta: boolean;
  readonly allZeroTargetMetric: boolean;
  readonly skippedEval: readonly SkippedSupportEval[];
} {
  const skippedEval: SkippedSupportEval[] = [];
  const evaluatedRows: Array<Omit<RankedSupportCandidateRow, "rank">> = [];

  for (const row of luaRows) {
    const rowName = readStringOr(row, "name");
    const rowSkillId = readStringOr(row, "grantedEffectId");
    const skippedReason = readStringOr(row, "skippedReason").trim();
    if (skippedReason.length > 0) {
      skippedEval.push({ name: rowName, skillId: rowSkillId, reason: skippedReason });
      continue;
    }
    const meta =
      candBySkillId.get(rowSkillId.toLowerCase()) ?? candByName.get(rowName.toLowerCase());
    const spiritUnreservedAfter = roundTo(
      readFiniteNumber(row, "spiritUnreservedAfter", baseline.spiritUnreserved),
      2,
    );
    const resolvedName = meta?.name ?? rowName;
    const rowL10n = resolveSupportRowLocalization(row, resolvedName, meta, workerLocale, realm);
    const resolvedGemId = meta?.gemId ?? readStringOr(row, "gemId");
    const resolvedSkillId = meta?.skillId ?? rowSkillId;
    const emotionConflict = darknessActive
      ? buildSupportEmotionConflictInfo({
          name: resolvedName,
          gemId: resolvedGemId,
          skillId: resolvedSkillId,
        })
      : undefined;
    evaluatedRows.push({
      name: resolvedName,
      ...(rowL10n.nameZh !== undefined ? { nameZh: rowL10n.nameZh } : {}),
      zhCn: rowL10n.zhCn,
      zhTw: rowL10n.zhTw,
      localizedName: rowL10n.localizedName,
      gemId: resolvedGemId,
      skillId: resolvedSkillId,
      ...(meta?.tier !== undefined ? { tier: meta.tier } : {}),
      isLineage: meta?.isLineage === true,
      ...(meta?.gemFamily !== undefined ? { gemFamily: meta.gemFamily } : {}),
      level: readInteger(row, "level", defaultGemLevel),
      quality: readInteger(row, "quality", defaultGemQuality),
      effective: readBooleanOr(row, "effective", false),
      dps: roundTo(readFiniteNumber(row, "dps", baseline.dps), 2),
      dpsDelta: roundTo(readFiniteNumber(row, "dpsDelta", 0), 2),
      dpsPct: roundTo(readFiniteNumber(row, "dpsPct", 0), 1),
      ehp: roundTo(readFiniteNumber(row, "ehp", baseline.ehp), 2),
      ehpDelta: roundTo(readFiniteNumber(row, "ehpDelta", 0), 2),
      ehpPct: roundTo(readFiniteNumber(row, "ehpPct", 0), 1),
      spiritDelta: roundTo(readFiniteNumber(row, "spiritDelta", 0), 2),
      spiritUnreservedAfter,
      spiritOverflow: spiritUnreservedAfter < 0,
      manaCostAfter: roundTo(readFiniteNumber(row, "manaCostAfter", baseline.manaCost), 2),
      manaCostDelta: roundTo(readFiniteNumber(row, "manaCostDelta", 0), 2),
      supportedPartIndices: meta?.supportedPartIndices ?? [1],
      supportsAllParts: meta?.supportsAllParts ?? true,
      ...(meta?.unlockedBy !== undefined ? { unlockedBy: meta.unlockedBy } : {}),
      obtainable: meta?.obtainable ?? true,
      ...(emotionConflict !== undefined ? { emotionConflict } : {}),
    });
  }

  evaluatedRows.sort((a, b) => {
    const conflictA = a.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
    const conflictB = b.emotionConflict?.kind === "darkness_rage_conflict" ? 1 : 0;
    if (conflictA !== conflictB) {
      return conflictA - conflictB;
    }
    const primaryA = rank === "ehp" ? a.ehpDelta : a.dpsDelta;
    const primaryB = rank === "ehp" ? b.ehpDelta : b.dpsDelta;
    if (primaryB !== primaryA) {
      return primaryB - primaryA;
    }
    const secondaryA = rank === "ehp" ? a.dpsDelta : a.ehpDelta;
    const secondaryB = rank === "ehp" ? b.dpsDelta : b.ehpDelta;
    if (secondaryB !== secondaryA) {
      return secondaryB - secondaryA;
    }
    if (a.effective !== b.effective) {
      return Number(b.effective) - Number(a.effective);
    }
    return a.name.localeCompare(b.name);
  });

  const targetDelta = (row: Omit<RankedSupportCandidateRow, "rank">): number =>
    rank === "ehp" ? row.ehpDelta : row.dpsDelta;
  const metricHasPositiveDelta = evaluatedRows.some((row) => targetDelta(row) > 0);
  const allZeroTargetMetric =
    evaluatedRows.length > 0 && evaluatedRows.every((row) => targetDelta(row) === 0);

  return {
    ranked: evaluatedRows.slice(0, top).map((row, idx) => ({ rank: idx + 1, ...row })),
    evaluatedCount: evaluatedRows.length,
    metricHasPositiveDelta,
    allZeroTargetMetric,
    skippedEval,
  };
}

function buildRankWarnings(input: {
  readonly offlineWarnings: readonly string[];
  readonly evalPoolCount: number;
  readonly eligibleCount: number;
  readonly truncatedCandidates: number;
  readonly evaluatedCount: number;
  readonly rank: RankSupportsMetric;
  readonly metricHasPositiveDelta: boolean;
  readonly allZeroTargetMetric: boolean;
  readonly verified: boolean;
  readonly drift: readonly string[];
  readonly excludedRageNames: readonly string[];
}): readonly string[] {
  const warnings: string[] = [...input.offlineWarnings];
  if (input.excludedRageNames.length > 0) {
    warnings.push(
      `Darkness build guardrail: excluded ${input.excludedRageNames.length} Rage-gaining support(s) (${input.excludedRageNames.join(", ")}) due to PoE2 1.0 Darkness/Rage mutual exclusion; pass --include-rage to evaluate them with conflict tags.`,
    );
  }
  if (input.truncatedCandidates > 0) {
    warnings.push(
      `Evaluated ${input.evalPoolCount} of ${input.eligibleCount} eligible supports (${input.truncatedCandidates} truncated; pass --max-candidates ${Math.min(input.eligibleCount, HARD_MAX_CANDIDATES)} for a full scan or narrow with --part/--only-part/--only-require/--lineage/--tier).`,
    );
  }
  if (input.evaluatedCount > 0 && !input.metricHasPositiveDelta) {
    const metricLabel = input.rank === "ehp" ? "EHP" : "DPS";
    const tieLabel = input.rank === "ehp" ? "DPS" : "EHP";
    warnings.push(
      input.allZeroTargetMetric
        ? `No evaluated support improved ${metricLabel} (all ${metricLabel} deltas are 0); candidates are ordered by tie-breaker ${tieLabel}.`
        : `No evaluated support improved ${metricLabel} (all ${metricLabel} deltas <= 0); candidates are ordered by ${metricLabel} delta then tie-breaker ${tieLabel}.`,
    );
  }
  if (!input.verified) {
    warnings.push(
      `CoW baseline verification reported post-restore drift: ${input.drift.join("; ") || "unknown drift"}.`,
    );
  }
  return warnings;
}

/**
 * Live build support-gem ranking (`pob2 skills supports`):
 * 1. Reuses Slice 1 `querySupportsForward` with the target group's active skill and
 *    existing supports (bounded `addSkillTypes` fixed point + Pass 2 re-check).
 * 2. Enforces PoE2 1.0 uniqueness constraints (same-group `gemFamily`, build-wide
 *    `isLineage` & global spirit reservation; allows standard supports across groups).
 * 3. Runs a single zero-residue CoW `rank_supports` Lua RPC over up to `maxCandidates`
 *    (stratified normal-first pool selection when truncated) and ranks results by
 *    `--rank dps|ehp` with `[Spirit Overflow]` tagging, zero-signal disclosure, and
 *    baseline zero-drift verification (`verified`).
 */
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

function buildEligibleSupportPool(
  offlineRes: ReturnType<typeof querySupportsForward>,
  equipped: ReturnType<typeof collectEquippedSupports>,
  spiritSupportNamesLow: ReadonlySet<string>,
  maxCandidates: number,
  filterDarknessRage: boolean,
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

  const offlineRes = querySupportsForward(activeSkillQuery, {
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
    withSupports:
      equipped.targetWithSupportQueries.length > 0 ? equipped.targetWithSupportQueries : undefined,
    includeUnobtainable: options.includeUnobtainable,
    realm: options.realm,
    limit: 500,
  });

  const darknessActive = await detectDarknessForSupportRanking(worker, groups, offlineRes.items);
  const {
    eligible,
    evalPool,
    skippedConflicts,
    excludedRageNames,
    truncated,
    truncatedCandidates,
  } = buildEligibleSupportPool(
    offlineRes,
    equipped,
    spiritSupportNamesLow,
    maxCandidates,
    darknessActive && options.includeRage !== true,
  );
  const candBySkillId = new Map(evalPool.map((c) => [c.skillId.toLowerCase(), c]));
  const candByName = new Map(evalPool.map((c) => [c.name.toLowerCase(), c]));

  const luaRes = await worker.call(
    "rank_supports",
    {
      groupIndex,
      ...(options.replace !== undefined ? { replaceGemIndex: options.replace } : {}),
      metric: rank,
      ...(gemLevel !== undefined ? { gemLevel } : {}),
      ...(gemQuality !== undefined ? { gemQuality } : {}),
      candidates: evalPool.map((c) => ({
        name: c.name,
        gemId: c.gemId,
        grantedEffectId: c.skillId,
      })),
    },
    timeoutMs,
  );

  const baseline = readBaselineSnapshot(readRecord(luaRes, "baseline"));
  const postBaseline = readBaselineSnapshot(readRecord(luaRes, "postBaseline"));
  const verified = readBooleanOr(luaRes, "verified", false);
  const drift = readStringArray(luaRes, "drift");
  const defaultGemLevel = readInteger(luaRes, "defaultGemLevel", gemLevel ?? 20);
  const defaultGemQuality = readInteger(luaRes, "defaultGemQuality", gemQuality ?? 0);
  const elapsedMs = readInteger(luaRes, "elapsedMs", 0);

  const workerLocale = resolvePoe2ClassLocale(worker.getLocale?.());
  const { ranked, evaluatedCount, metricHasPositiveDelta, allZeroTargetMetric, skippedEval } =
    buildRankedRows(
      readRecordArray(luaRes, "results"),
      candBySkillId,
      candByName,
      baseline,
      defaultGemLevel,
      defaultGemQuality,
      rank,
      top,
      darknessActive,
      workerLocale,
      options.realm,
    );

  const warnings = buildRankWarnings({
    offlineWarnings: offlineRes.warnings,
    evalPoolCount: evalPool.length,
    eligibleCount: eligible.length,
    truncatedCandidates,
    evaluatedCount,
    rank,
    metricHasPositiveDelta,
    allZeroTargetMetric,
    verified,
    drift,
    excludedRageNames,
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
      verified,
      drift,
      totalOfflineCandidates: offlineRes.totalCount,
      eligibleCandidates: eligible.length,
      totalEligibleCandidateCount: eligible.length,
      evaluatedCount,
      evaluatedCandidateCount: evalPool.length,
      truncated,
      truncatedCandidates,
      maxCandidates,
      metricHasPositiveDelta,
      allZeroTargetMetric,
      top,
      ranked,
      skippedConflicts,
      skippedEval,
      warnings,
      elapsedMs,
    },
    workerStampOptions(worker, info),
  );
}
