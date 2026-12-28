// SPDX-License-Identifier: GPL-3.0-only
import { readBooleanOr, readStringOr } from "@pob4agents/core";
import {
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";
import { buildSupportEmotionConflictInfo } from "./rank_supports_conflicts.js";
import { resolveSupportRowLocalization } from "./rank_supports_l10n.js";
import type { OfflineSupportCandidate } from "./rank_supports_pool.js";
import type {
  RankedSupportCandidateRow,
  RankSupportsBaselineSnapshot,
  RankSupportsMetric,
  SkippedSupportEval,
} from "./rank_supports_types.js";

const HARD_MAX_CANDIDATES = 400;

export function buildRankedSupportRows(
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

export function buildRankSupportWarnings(input: {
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
  readonly fullDpsGroupCount?: number | undefined;
  readonly fullDpsScope?: string | undefined;
  readonly baselineDpsKey?: string | undefined;
  readonly triggerSpeedCapWarning?: string | undefined;
}): readonly string[] {
  const warnings: string[] = [...input.offlineWarnings];
  if (input.triggerSpeedCapWarning !== undefined && input.triggerSpeedCapWarning.length > 0) {
    warnings.push(input.triggerSpeedCapWarning);
  }
  if (
    input.fullDpsGroupCount !== undefined &&
    input.fullDpsGroupCount >= 2 &&
    (input.fullDpsScope === "global_multi_group" || input.baselineDpsKey === "FullDPS")
  ) {
    warnings.push(
      `Global FullDPS scope: ${input.fullDpsGroupCount} skill groups have includeInFullDPS enabled; DPS deltas reflect combined FullDPS impact across all enabled FullDPS groups.`,
    );
  }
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

export function parseInlineShadowResults(params: {
  readonly luaRes: Readonly<Record<string, unknown>>;
  readonly candBySkillId: ReadonlyMap<string, OfflineSupportCandidate>;
  readonly candByName: ReadonlyMap<string, OfflineSupportCandidate>;
  readonly defaultGemLevel: number;
  readonly defaultGemQuality: number;
  readonly rank: RankSupportsMetric;
  readonly evalPoolSize: number;
  readonly darknessActive: boolean;
  readonly effectiveLocale: "cn" | "tw" | null;
  readonly realm: "cn" | "tw" | "intl" | undefined;
}): Record<
  string,
  {
    readonly baseline: RankSupportsBaselineSnapshot;
    readonly ranked: readonly RankedSupportCandidateRow[];
  }
> {
  const forbiddenShadowKeys = new Set(["__proto__", "constructor", "prototype"]);
  const out: Record<
    string,
    {
      readonly baseline: RankSupportsBaselineSnapshot;
      readonly ranked: readonly RankedSupportCandidateRow[];
    }
  > = {};
  for (const [shName, shVal] of Object.entries(readRecord(params.luaRes, "shadowResults"))) {
    if (shName.length === 0 || forbiddenShadowKeys.has(shName)) continue;
    const shObj = readRecord({ v: shVal }, "v");
    const shRows = readRecordArray(shObj, "results");
    if (shRows.length === 0) continue;
    const rawBase = readRecord(shObj, "baseline");
    const shBase: RankSupportsBaselineSnapshot = {
      dpsKey: readStringOr(rawBase, "dpsKey", "CombinedDPS"),
      dps: roundTo(readFiniteNumber(rawBase, "dps", 0), 2),
      ehp: roundTo(readFiniteNumber(rawBase, "ehp", 0), 2),
      spiritUnreserved: roundTo(readFiniteNumber(rawBase, "spiritUnreserved", 0), 2),
      manaCost: roundTo(readFiniteNumber(rawBase, "manaCost", 0), 2),
    };
    const shRanked = buildRankedSupportRows(
      shRows,
      params.candBySkillId,
      params.candByName,
      shBase,
      params.defaultGemLevel,
      params.defaultGemQuality,
      params.rank,
      params.evalPoolSize,
      params.darknessActive,
      params.effectiveLocale,
      params.realm,
    );
    Object.defineProperty(out, shName, {
      value: { baseline: shBase, ranked: shRanked.ranked },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
