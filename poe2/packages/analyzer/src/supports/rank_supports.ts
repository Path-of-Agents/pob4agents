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
} from "@pob4agents/importers";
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
  checkCandidateConflict,
  collectEquippedSupports,
  findPrimaryActiveSkillQuery,
  resolveSupportMeta,
} from "./rank_supports_conflicts.js";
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
const NORMAL_SUPPORT_QUOTA_RATIO = 0.75;
const DEFAULT_TOP = 15;
const HARD_MAX_TOP = 120;

type OfflineSupportCandidate = ReturnType<typeof querySupportsForward>["items"][number];

function comparePoolPriority(a: OfflineSupportCandidate, b: OfflineSupportCandidate): number {
  const unlockedDiff =
    Number((b.unlockedBy?.length ?? 0) > 0) - Number((a.unlockedBy?.length ?? 0) > 0);
  if (unlockedDiff !== 0) {
    return unlockedDiff;
  }
  const allPartsDiff = Number(b.supportsAllParts) - Number(a.supportsAllParts);
  if (allPartsDiff !== 0) {
    return allPartsDiff;
  }
  const partCountDiff = b.supportedPartIndices.length - a.supportedPartIndices.length;
  if (partCountDiff !== 0) {
    return partCountDiff;
  }
  return a.name.localeCompare(b.name);
}

function orderNormalsByDescendingTierRoundRobin(
  normals: readonly OfflineSupportCandidate[],
): readonly OfflineSupportCandidate[] {
  const byTier = new Map<number, OfflineSupportCandidate[]>();
  for (const cand of normals) {
    const tierKey = cand.tier ?? 0;
    const bucket = byTier.get(tierKey);
    if (bucket !== undefined) {
      bucket.push(cand);
    } else {
      byTier.set(tierKey, [cand]);
    }
  }
  const tierBuckets = [...byTier.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, list]) => list.sort(comparePoolPriority));

  const ordered: OfflineSupportCandidate[] = [];
  let offset = 0;
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const bucket of tierBuckets) {
      const item = bucket[offset];
      if (item !== undefined) {
        ordered.push(item);
        if (offset + 1 < bucket.length) {
          remaining = true;
        }
      }
    }
    offset += 1;
  }
  return ordered;
}

/**
 * Select up to `maxCandidates` supports for CoW evaluation without letting Lineage supports
 * crowd out core normal supports when truncation occurs:
 * - Full pool when `eligible.length <= maxCandidates`.
 * - Otherwise reserves at least 75% of slots for normal supports interleaved across tiers
 *   (descending Tier round-robin: T5 -> T4 -> T3 -> T2 -> T1 so high tiers lead without
 *   starving Tier 1/2 staples like Concentrated Area or Elemental Penetration), allocates
 *   remaining slots to Lineage supports, and backfills any unused slots with remaining normals.
 */
function selectCandidateEvaluationPool(
  eligible: readonly OfflineSupportCandidate[],
  maxCandidates: number,
): readonly OfflineSupportCandidate[] {
  if (eligible.length <= maxCandidates) {
    return eligible;
  }
  const normals = orderNormalsByDescendingTierRoundRobin(eligible.filter((c) => !c.isLineage));
  const lineages = eligible.filter((c) => c.isLineage).sort(comparePoolPriority);

  const normalQuota = Math.min(
    normals.length,
    Math.ceil(maxCandidates * NORMAL_SUPPORT_QUOTA_RATIO),
  );
  const pickedNormals = normals.slice(0, normalQuota);
  const remainingAfterNormalQuota = maxCandidates - pickedNormals.length;
  const pickedLineages = lineages.slice(0, remainingAfterNormalQuota);
  const leftoverSlots = maxCandidates - pickedNormals.length - pickedLineages.length;
  const extraNormals =
    leftoverSlots > 0 ? normals.slice(normalQuota, normalQuota + leftoverSlots) : [];

  return [...pickedNormals, ...extraNormals, ...pickedLineages];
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

function buildRankedRows(
  luaRows: readonly Readonly<Record<string, unknown>>[],
  candBySkillId: ReadonlyMap<string, OfflineSupportCandidate>,
  candByName: ReadonlyMap<string, OfflineSupportCandidate>,
  baseline: RankSupportsBaselineSnapshot,
  defaultGemLevel: number,
  defaultGemQuality: number,
  rank: RankSupportsMetric,
  top: number,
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
    evaluatedRows.push({
      name: meta?.name ?? rowName,
      zhCn: meta?.zhCn ?? "",
      zhTw: meta?.zhTw ?? "",
      localizedName: meta?.localizedName ?? rowName,
      gemId: meta?.gemId ?? readStringOr(row, "gemId"),
      skillId: meta?.skillId ?? rowSkillId,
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
    });
  }

  evaluatedRows.sort((a, b) => {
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
}): readonly string[] {
  const warnings: string[] = [...input.offlineWarnings];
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
    gemLevel:
      options.gemLevel !== undefined
        ? clampBoundedInt(options.gemLevel, 20, 1, 40, "--gem-level")
        : undefined,
    gemQuality:
      options.gemQuality !== undefined
        ? clampBoundedInt(options.gemQuality, 0, 0, 50, "--gem-quality")
        : undefined,
  };
}

export async function rankBuildSupports(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: RankBuildSupportsOptions = {},
): Promise<RankBuildSupportsResult> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const { rank, top, maxCandidates, gemLevel, gemQuality } = parseRankNumericOptions(options);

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

  const skippedConflicts: SkippedSupportConflict[] = [];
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
    return true;
  });

  const evalPool = selectCandidateEvaluationPool(eligible, maxCandidates);
  const truncatedCandidates = Math.max(0, eligible.length - evalPool.length);
  const truncated = truncatedCandidates > 0;
  const candBySkillId = new Map(evalPool.map((c) => [c.skillId.toLowerCase(), c]));
  const candByName = new Map(evalPool.map((c) => [c.name.toLowerCase(), c]));

  const luaRes = await worker.call("rank_supports", {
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
  });

  const baseline = readBaselineSnapshot(readRecord(luaRes, "baseline"));
  const postBaseline = readBaselineSnapshot(readRecord(luaRes, "postBaseline"));
  const verified = readBooleanOr(luaRes, "verified", false);
  const drift = readStringArray(luaRes, "drift");
  const defaultGemLevel = readInteger(luaRes, "defaultGemLevel", gemLevel ?? 20);
  const defaultGemQuality = readInteger(luaRes, "defaultGemQuality", gemQuality ?? 0);
  const elapsedMs = readInteger(luaRes, "elapsedMs", 0);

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
