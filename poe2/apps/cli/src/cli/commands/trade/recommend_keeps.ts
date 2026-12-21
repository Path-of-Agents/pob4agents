// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, readOptionalNumber, readStringOr } from "@pob4agents/core";
import { type LoadedTrade2MetaBundle, validateTrade2QueryStatIds } from "@pob4agents/market";
import { lockSecurableQuery } from "@pob4agents/market/pure";
import type { Trade2QueryBody, Trade2StatFilter, Trade2StatGroup } from "@pob4agents/schema";

export interface WeightedPlanSummary {
  readonly branch: string;
  readonly branchReason: string;
  readonly minWeight: number | null;
  readonly keeps: readonly Record<string, unknown>[];
  readonly keepWarnings?: readonly string[] | undefined;
  readonly otherBases: readonly Record<string, unknown>[];
}

export function parseWeightedPlanSummary(raw: unknown): WeightedPlanSummary | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const branch = readStringOr(raw, "branch").trim();
  if (branch.length === 0) {
    return undefined;
  }
  const keeps = isUnknownArray(raw.keeps) ? raw.keeps.filter(isRecord) : [];
  const keepWarnings = isUnknownArray(raw.keepWarnings)
    ? raw.keepWarnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  const otherBases = isUnknownArray(raw.otherBases) ? raw.otherBases.filter(isRecord) : [];
  return {
    branch,
    branchReason: readStringOr(raw, "branchReason").trim(),
    minWeight: readOptionalNumber(raw, "minWeight") ?? null,
    keeps,
    ...(keepWarnings.length > 0 ? { keepWarnings } : {}),
    otherBases,
  };
}

export type RecommendMetaBundleSubset = Pick<
  LoadedTrade2MetaBundle,
  "source" | "statCatalog" | "statTextById" | "intlStatTextById"
>;

const KEEP_STAT_FALLBACK_IDS: Readonly<Record<string, readonly string[]>> = {
  "pseudo.pseudo_total_fire_resistance": ["explicit.stat_3372524247"],
  "pseudo.pseudo_total_cold_resistance": ["explicit.stat_4220027924"],
  "pseudo.pseudo_total_lightning_resistance": ["explicit.stat_1671376347"],
  "pseudo.pseudo_total_strength": ["explicit.stat_4080418644"],
  "pseudo.pseudo_total_dexterity": ["explicit.stat_3261801346"],
  "pseudo.pseudo_total_intelligence": ["explicit.stat_328541901"],
  "explicit.stat_3981240776": ["explicit.stat_2704225257"],
};

function isStatIdInBundle(id: string, bundle: RecommendMetaBundleSubset): boolean {
  const trimmed = id.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (
    bundle.statCatalog.byId.has(trimmed) ||
    bundle.statTextById.has(trimmed) ||
    bundle.intlStatTextById.has(trimmed)
  ) {
    return true;
  }
  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx > 0) {
    const baseId = trimmed.slice(0, pipeIdx);
    return (
      bundle.statCatalog.byId.has(baseId) ||
      bundle.statTextById.has(baseId) ||
      bundle.intlStatTextById.has(baseId)
    );
  }
  return false;
}

function isEnabledCompatibleFilter(
  candidate: Trade2StatFilter,
  targetId: string,
  targetOption: string | number | undefined,
): boolean {
  if (candidate.disabled === true || candidate.id !== targetId) {
    return false;
  }
  return (candidate.value?.option ?? undefined) === targetOption;
}

function findTightestUpperBound(
  filters: readonly Trade2StatFilter[],
  targetId: string,
  targetOption: string | number | undefined,
): number | undefined {
  let tightest: number | undefined;
  for (const f of filters) {
    if (!isEnabledCompatibleFilter(f, targetId, targetOption)) {
      continue;
    }
    const maxVal = f.value?.max;
    if (typeof maxVal === "number" && Number.isFinite(maxVal)) {
      tightest = tightest === undefined ? maxVal : Math.min(tightest, maxVal);
    }
  }
  return tightest;
}

/**
 * Strict validation for user-supplied `--query <json|@file>` on `trade recommend`:
 * - Active ONLY when `bundle.source === "live" || bundle.source === "cache"`.
 * - Rejects any unknown enabled stat ID with `AppError("POE2-INVALID-ARGS")` (`"fail"` mode).
 * - Preserves ALL valid filters verbatim (same-ID dual bounds, distinct options, disabled entries).
 */
export function validateRecommendUserQuery(
  queryBody: Trade2QueryBody,
  bundle: RecommendMetaBundleSubset | null,
): Trade2QueryBody {
  const locked = lockSecurableQuery(queryBody);
  if (bundle === null || (bundle.source !== "live" && bundle.source !== "cache")) {
    return locked;
  }
  validateTrade2QueryStatIds(locked, bundle, "fail");
  return locked;
}

interface MappedKeepResolution {
  readonly id: string;
  readonly min?: number | undefined;
}

interface MutableStatGroup {
  readonly orig: Trade2StatGroup;
  readonly enabledAnd: boolean;
  readonly keptFilters: Trade2StatFilter[];
  readonly pendingRemaps: Trade2StatFilter[];
}

function collectEnabledAndFilters(mutableGroups: readonly MutableStatGroup[]): Trade2StatFilter[] {
  const out: Trade2StatFilter[] = [];
  for (const mg of mutableGroups) {
    if (mg.enabledAnd) {
      out.push(...mg.keptFilters);
    }
  }
  return out;
}

function resolveSinglePendingKeep(
  f: Trade2StatFilter,
  ownerGroup: MutableStatGroup,
  mutableGroups: readonly MutableStatGroup[],
  bundle: RecommendMetaBundleSubset,
  mappedResolutions: Map<string, MappedKeepResolution>,
  droppedIds: Set<string>,
  warnings: string[],
): void {
  const candidates = KEEP_STAT_FALLBACK_IDS[f.id] ?? [];
  const fallbackId = candidates.find((cid) => isStatIdInBundle(cid, bundle));
  if (fallbackId === undefined) {
    droppedIds.add(f.id);
    warnings.push(
      `[keeps-guard] Skipped unknown keep stat '${f.id}' absent from ${bundle.source} Trade2 stat catalog.`,
    );
    return;
  }

  const targetOpt = f.value?.option ?? undefined;
  const keepMin = f.value?.min;
  const keepMax = f.value?.max;
  const tightestMax = findTightestUpperBound(
    collectEnabledAndFilters(mutableGroups),
    fallbackId,
    targetOpt,
  );
  if (
    tightestMax !== undefined &&
    keepMin !== undefined &&
    Number.isFinite(keepMin) &&
    tightestMax < keepMin
  ) {
    droppedIds.add(f.id);
    warnings.push(
      `[keeps-conflict] Mapped keep stat '${f.id}' -> '${fallbackId}' (min>=${keepMin}) conflicts with existing upper bound max<=${tightestMax}; omitted keep to avoid empty range.`,
    );
    return;
  }

  for (const candidateGrp of mutableGroups) {
    if (!candidateGrp.enabledAnd) {
      continue;
    }
    const idx = candidateGrp.keptFilters.findIndex((cand) =>
      isEnabledCompatibleFilter(cand, fallbackId, targetOpt),
    );
    if (idx < 0) {
      continue;
    }
    const existing = candidateGrp.keptFilters[idx];
    if (existing === undefined) {
      continue;
    }
    const existingMin = existing.value?.min;
    const mergedMin =
      keepMin !== undefined && existingMin !== undefined
        ? Math.max(existingMin, keepMin)
        : (keepMin ?? existingMin);
    const existingMax = existing.value?.max;
    const mergedMax =
      keepMax !== undefined && existingMax !== undefined
        ? Math.min(existingMax, keepMax)
        : (existingMax ?? keepMax);

    if (
      mergedMin !== undefined &&
      mergedMax !== undefined &&
      Number.isFinite(mergedMin) &&
      Number.isFinite(mergedMax) &&
      mergedMax < mergedMin
    ) {
      droppedIds.add(f.id);
      warnings.push(
        `[keeps-conflict] Mapped keep stat '${f.id}' -> '${fallbackId}' (min>=${mergedMin}) conflicts with upper bound max<=${mergedMax}; omitted keep to avoid empty range.`,
      );
      return;
    }

    candidateGrp.keptFilters[idx] = {
      ...existing,
      value: {
        ...(existing.value ?? {}),
        ...(mergedMin !== undefined ? { min: mergedMin } : {}),
        ...(mergedMax !== undefined ? { max: mergedMax } : {}),
      },
    };
    mappedResolutions.set(f.id, { id: fallbackId, min: mergedMin });
    warnings.push(
      `[keeps-guard] Mapped missing keep stat '${f.id}' to active ${bundle.source} catalog stat '${fallbackId}' (merged min=${mergedMin ?? "none"}).`,
    );
    return;
  }

  ownerGroup.keptFilters.push({ ...f, id: fallbackId });
  mappedResolutions.set(f.id, { id: fallbackId, min: keepMin });
  warnings.push(
    `[keeps-guard] Mapped missing keep stat '${f.id}' to active ${bundle.source} catalog stat '${fallbackId}'.`,
  );
}

function syncWeightedPlanKeeps(
  weightedPlan: WeightedPlanSummary | undefined,
  sanitizedQuery: Trade2QueryBody,
  mappedResolutions: ReadonlyMap<string, MappedKeepResolution>,
  droppedIds: ReadonlySet<string>,
  unknownIds: readonly string[],
): WeightedPlanSummary | undefined {
  if (weightedPlan === undefined) {
    return undefined;
  }
  const effectiveAndMinById = new Map<string, number>();
  for (const grp of sanitizedQuery.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled === true || f.value?.option !== undefined) {
        continue;
      }
      const m = f.value?.min;
      if (typeof m === "number" && Number.isFinite(m)) {
        const prev = effectiveAndMinById.get(f.id);
        effectiveAndMinById.set(f.id, prev === undefined ? m : Math.max(prev, m));
      }
    }
  }
  const unknownSet = new Set(unknownIds);
  const nextKeeps: Record<string, unknown>[] = [];
  const seenKeepIdx = new Map<string, number>();
  for (const k of weightedPlan.keeps) {
    const origId = readStringOr(k, "id").trim();
    if (droppedIds.has(origId) || unknownSet.has(origId)) {
      continue;
    }
    const resolved = mappedResolutions.get(origId);
    const finalId = resolved?.id ?? origId;
    const origMin = readOptionalNumber(k, "min");
    const finalMin = effectiveAndMinById.get(finalId) ?? resolved?.min ?? origMin;
    const entry: Record<string, unknown> = {
      ...k,
      id: finalId,
      ...(finalMin !== undefined ? { min: finalMin } : {}),
    };
    const prevIdx = seenKeepIdx.get(finalId);
    if (prevIdx !== undefined) {
      const prevEntry = nextKeeps[prevIdx];
      const prevMin = prevEntry !== undefined ? readOptionalNumber(prevEntry, "min") : undefined;
      if (
        finalMin !== undefined &&
        (prevMin === undefined || finalMin > prevMin) &&
        prevEntry !== undefined
      ) {
        nextKeeps[prevIdx] = { ...prevEntry, min: finalMin };
      }
    } else {
      seenKeepIdx.set(finalId, nextKeeps.length);
      nextKeeps.push(entry);
    }
  }
  return { ...weightedPlan, keeps: nextKeeps };
}

/**
 * Validate and map engine-generated `keeps` (`and` constraints) against the active live/cache
 * Trade2 stat catalog. Never submits unknown IDs online, never lets disabled filters swallow
 * enabled filters, merges remapped keeps onto enabled semantically-equivalent filters using the
 * stronger lower bound while preserving upper bounds, and keeps `weightedPlan.keeps` 100% in sync
 * with the final POST query (reporting conflicts explicitly instead of silently dropping).
 */
export function sanitizeRecommendQueryKeeps(
  queryBody: Trade2QueryBody,
  weightedPlan: WeightedPlanSummary | undefined,
  bundle: RecommendMetaBundleSubset | null,
): {
  readonly query: Trade2QueryBody;
  readonly weightedPlan: WeightedPlanSummary | undefined;
  readonly warnings: readonly string[];
} {
  const locked = lockSecurableQuery(queryBody);
  if (bundle === null || (bundle.source !== "live" && bundle.source !== "cache")) {
    return { query: locked, weightedPlan, warnings: [] };
  }

  const warnings: string[] = [];
  const mappedResolutions = new Map<string, MappedKeepResolution>();
  const droppedIds = new Set<string>();
  const mutableGroups: MutableStatGroup[] = [];

  for (const grp of locked.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      mutableGroups.push({
        orig: grp,
        enabledAnd: false,
        keptFilters: [...grp.filters],
        pendingRemaps: [],
      });
      continue;
    }
    const keptFilters: Trade2StatFilter[] = [];
    const pendingRemaps: Trade2StatFilter[] = [];
    for (const f of grp.filters) {
      if (f.disabled === true || isStatIdInBundle(f.id, bundle)) {
        keptFilters.push(f);
      } else {
        pendingRemaps.push(f);
      }
    }
    mutableGroups.push({ orig: grp, enabledAnd: true, keptFilters, pendingRemaps });
  }

  for (const mg of mutableGroups) {
    if (!mg.enabledAnd || mg.pendingRemaps.length === 0) {
      continue;
    }
    for (const f of mg.pendingRemaps) {
      resolveSinglePendingKeep(
        f,
        mg,
        mutableGroups,
        bundle,
        mappedResolutions,
        droppedIds,
        warnings,
      );
    }
  }

  const nextStats: Trade2StatGroup[] = [];
  for (const mg of mutableGroups) {
    if (!mg.enabledAnd) {
      nextStats.push(mg.orig);
    } else if (mg.keptFilters.length > 0) {
      nextStats.push({ ...mg.orig, filters: mg.keptFilters });
    }
  }

  const mappedQuery = lockSecurableQuery({
    ...locked,
    query: { ...locked.query, stats: nextStats },
  });
  const validated = validateTrade2QueryStatIds(mappedQuery, bundle, "skip");
  warnings.push(...validated.warnings);

  const nextPlan = syncWeightedPlanKeeps(
    weightedPlan,
    validated.sanitizedQuery,
    mappedResolutions,
    droppedIds,
    validated.unknownIds,
  );
  return { query: validated.sanitizedQuery, weightedPlan: nextPlan, warnings };
}

/**
 * Reconcile `weightedPlan.keeps` against the actual executed Trade2 query payload returned by
 * `recommendForSlot` (`searchRes.queryPayload`). If Guest complexity retries had to truncate any
 * mandatory `and` keep, removes it from `weightedPlan.keeps` and emits an explicit warning so the
 * final POST payload and CLI JSON/Markdown summary remain 100% consistent.
 */
export function reconcileWeightedPlanWithExecutedQuery(
  weightedPlan: WeightedPlanSummary | undefined,
  executedQuery: Trade2QueryBody,
  tier: "L0" | "L1",
): {
  readonly weightedPlan: WeightedPlanSummary | undefined;
  readonly warnings: readonly string[];
} {
  if (weightedPlan === undefined || tier !== "L1" || weightedPlan.keeps.length === 0) {
    return { weightedPlan, warnings: [] };
  }

  const activeAndFilters = new Map<string, number | undefined>();
  for (const grp of executedQuery.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled === true || f.value?.option !== undefined) {
        continue;
      }
      const m = f.value?.min;
      const prev = activeAndFilters.get(f.id);
      if (typeof m === "number" && Number.isFinite(m)) {
        activeAndFilters.set(f.id, prev === undefined ? m : Math.max(prev, m));
      } else if (!activeAndFilters.has(f.id)) {
        activeAndFilters.set(f.id, undefined);
      }
    }
  }

  const keptKeeps: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  for (const k of weightedPlan.keeps) {
    const id = readStringOr(k, "id").trim();
    if (id.length === 0) {
      continue;
    }
    const needMin = readOptionalNumber(k, "min");
    const hasNumericFloor = needMin !== undefined && Number.isFinite(needMin);
    if (!activeAndFilters.has(id)) {
      const floorText = hasNumericFloor ? ` (min>=${needMin})` : "";
      warnings.push(
        `[keeps-downgrade] Mandatory keep '${id}'${floorText} was omitted from the executed Trade2 query due to complexity limits; returned listings are not constrained by it.`,
      );
      continue;
    }
    const executedMin = activeAndFilters.get(id);
    if (hasNumericFloor) {
      if (executedMin === undefined) {
        warnings.push(
          `[keeps-downgrade] Mandatory keep '${id}' (min>=${needMin}) lost its lower bound in the executed Trade2 query due to complexity limits; returned listings are not constrained by min>=${needMin}.`,
        );
        continue;
      }
      if (executedMin < needMin) {
        warnings.push(
          `[keeps-downgrade] Mandatory keep '${id}' lower bound was weakened from min>=${needMin} to min>=${executedMin} in the executed Trade2 query due to complexity limits.`,
        );
        keptKeeps.push({ ...k, min: executedMin });
        continue;
      }
    }
    keptKeeps.push(executedMin !== undefined ? { ...k, min: executedMin } : k);
  }

  if (warnings.length === 0 && keptKeeps.length === weightedPlan.keeps.length) {
    return { weightedPlan: { ...weightedPlan, keeps: keptKeeps }, warnings: [] };
  }
  return {
    weightedPlan: { ...weightedPlan, keeps: keptKeeps },
    warnings,
  };
}
