// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";
import type {
  Trade2AuthTier,
  Trade2QueryBody,
  Trade2Realm,
  Trade2StatFilter,
  Trade2StatGroup,
} from "@pob4agents/schema";
import {
  buildTrade2Shortlink,
  lockSecurableQuery,
  withDefaultTrade2Sort,
  withoutRejectedTrade2Sort,
} from "./securable.js";
import {
  extractWeightGroupSpecs,
  resolveWeightSortTarget,
  type WeightGroupSpec,
} from "./weight_group_bounds.js";

export const COMPLEXITY_BUDGET_AUTH = 160;
export const COMPLEXITY_BUDGET_GUEST = 45;
export const MAX_FILTERS_PER_COUNT_GROUP = 30;
export const MAX_SHARDS_PER_COMMAND = 4;

export const PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID =
  "pseudo.pseudo_total_elemental_resistance" as const;
export const PSEUDO_TOTAL_ATTRIBUTES_ID = "pseudo.pseudo_total_attributes" as const;

const INDIVIDUAL_ELE_RESIST_IDS: ReadonlySet<string> = new Set([
  "pseudo.pseudo_total_fire_resistance",
  "pseudo.pseudo_total_cold_resistance",
  "pseudo.pseudo_total_lightning_resistance",
]);

const INDIVIDUAL_ATTR_IDS: ReadonlySet<string> = new Set([
  "pseudo.pseudo_total_strength",
  "pseudo.pseudo_total_dexterity",
  "pseudo.pseudo_total_intelligence",
]);

export interface ConsolidatedQueryResult {
  readonly queryPayload: Trade2QueryBody;
  readonly consolidatedStats: readonly string[];
  readonly filtersRemoved: number;
}

export interface ComplexityEstimate {
  readonly estimated: number;
  readonly hasWeightGroup: boolean;
  readonly breakdown: Readonly<Record<string, number>>;
}

function countScalarFilters(filters: unknown): {
  readonly scalarCost: number;
  readonly collapseCost: number;
} {
  if (!isRecord(filters)) {
    return { scalarCost: 0, collapseCost: 0 };
  }
  let scalarCost = 0;
  let collapseCost = 0;
  for (const [groupKey, groupVal] of Object.entries(filters)) {
    if (!isRecord(groupVal) || !isRecord(groupVal.filters)) {
      continue;
    }
    for (const [k, v] of Object.entries(groupVal.filters)) {
      if (v === undefined || v === null) {
        continue;
      }
      if (groupKey === "trade_filters" && k === "collapse") {
        collapseCost += 1;
      } else {
        scalarCost += 3;
      }
    }
  }
  return { scalarCost, collapseCost };
}

/**
 * Conservative static Trade2 query complexity estimator calibrated against live GGG responses.
 */
export function estimateQueryComplexity(body: Trade2QueryBody): ComplexityEstimate {
  const breakdown: Record<string, number> = { base: 2 };
  let total = 2;

  if (body.query.name !== undefined && body.query.name.length > 0) {
    breakdown.name = 3;
    total += 3;
  }
  if (body.query.type !== undefined && body.query.type.length > 0) {
    breakdown.type = 3;
    total += 3;
  }
  if (body.query.term !== undefined && body.query.term.length > 0) {
    breakdown.term = 3;
    total += 3;
  }

  const { scalarCost, collapseCost } = countScalarFilters(body.query.filters);
  if (scalarCost > 0) {
    breakdown.filters = scalarCost;
    total += scalarCost;
  }
  if (collapseCost > 0) {
    breakdown.collapse = collapseCost;
    total += collapseCost;
  }

  let hasWeightGroup = false;
  let statsTotal = 0;
  for (const grp of body.query.stats ?? []) {
    if (grp.disabled === true || grp.filters.length === 0) {
      continue;
    }
    const isWeight = grp.type === "weight";
    if (isWeight) {
      hasWeightGroup = true;
    }
    let grpCost = isWeight ? 54 : 2;
    for (const f of grp.filters) {
      if (f.disabled === true) {
        continue;
      }
      const isPseudo = f.id.startsWith("pseudo.");
      grpCost += isWeight ? (isPseudo ? 6 : 4) : isPseudo ? 5 : 4;
    }
    statsTotal += grpCost;
  }
  if (statsTotal > 0) {
    breakdown.stats = statsTotal;
    total += statsTotal;
  }

  return { estimated: total, hasWeightGroup, breakdown };
}

function hasHardRangeBound(filter: Trade2StatFilter): boolean {
  return (
    filter.value?.min !== undefined ||
    filter.value?.max !== undefined ||
    filter.value?.option !== undefined
  );
}

function consolidateBucketInGroup(
  filters: readonly Trade2StatFilter[],
  groupType: Trade2StatGroup["type"],
  sourceIds: ReadonlySet<string>,
  targetId: string,
  blockedIds: ReadonlySet<string>,
): {
  readonly filters: readonly Trade2StatFilter[];
  readonly consolidated: boolean;
  readonly removed: number;
} {
  // Never consolidate `and` / `not` / `if` groups where individual hard minimums apply.
  if (groupType !== "weight" && groupType !== "count") {
    return { filters, consolidated: false, removed: 0 };
  }
  const eligible: Trade2StatFilter[] = [];
  for (const f of filters) {
    if (
      f.disabled !== true &&
      sourceIds.has(f.id) &&
      !blockedIds.has(f.id) &&
      !hasHardRangeBound(f)
    ) {
      eligible.push(f);
    }
  }
  if (eligible.length < 2) {
    return { filters, consolidated: false, removed: 0 };
  }

  const eligibleSet = new Set(eligible);
  const existingTarget = filters.find((f) => f.id === targetId && f.disabled !== true);
  const weightSum = eligible.reduce((acc, f) => acc + (f.value?.weight ?? 0), 0);
  const avgWeight = Math.round((weightSum / eligible.length) * 100) / 100;
  const mergedWeight =
    existingTarget?.value?.weight !== undefined
      ? Math.max(existingTarget.value.weight, avgWeight)
      : avgWeight;

  const next: Trade2StatFilter[] = [];
  let inserted = false;
  for (const f of filters) {
    if (eligibleSet.has(f)) {
      if (!inserted && existingTarget === undefined) {
        next.push(
          groupType === "weight" && mergedWeight > 0
            ? { id: targetId, value: { weight: mergedWeight } }
            : { id: targetId },
        );
        inserted = true;
      }
      continue;
    }
    if (f === existingTarget) {
      next.push(
        groupType === "weight" && mergedWeight > 0
          ? { ...f, value: { ...(f.value ?? {}), weight: mergedWeight } }
          : f,
      );
      inserted = true;
      continue;
    }
    next.push(f);
  }
  return {
    filters: next,
    consolidated: true,
    removed: filters.length - next.length,
  };
}

/**
 * Stage 1 Complexity Preflight (Zero-Loss Pseudo-Stat Consolidation):
 * - Consolidates >=2 unbounded elemental resistances into `pseudo.pseudo_total_elemental_resistance`
 *   (skipping any resistance locked by a hard single-element floor in an `and` group).
 * - Consolidates >=2 unbounded individual attributes (Str/Dex/Int) into `pseudo.pseudo_total_attributes`
 *   (skipping any attribute locked by a hard single-attribute floor in an `and` group).
 * Keeps `query.status.option = "securable"` hard-locked.
 */
export function consolidatePseudoStats(
  body: Trade2QueryBody,
  realm?: Trade2Realm,
): ConsolidatedQueryResult {
  const locked = withDefaultTrade2Sort(lockSecurableQuery(body), realm);
  const groups = locked.query.stats ?? [];
  if (groups.length === 0) {
    return { queryPayload: locked, consolidatedStats: [], filtersRemoved: 0 };
  }

  // Collect single-element / single-attribute IDs that have hard floors in any `and` group.
  const hardBoundedIds = new Set<string>();
  for (const grp of groups) {
    if (grp.disabled === true || grp.type !== "and") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled !== true && hasHardRangeBound(f)) {
        hardBoundedIds.add(f.id);
      }
    }
  }

  const consolidatedSet = new Set<string>();
  let totalRemoved = 0;
  const nextGroups: Trade2StatGroup[] = groups.map((grp) => {
    if (grp.disabled === true) {
      return grp;
    }
    let currentFilters: readonly Trade2StatFilter[] = grp.filters;
    const eleRes = consolidateBucketInGroup(
      currentFilters,
      grp.type,
      INDIVIDUAL_ELE_RESIST_IDS,
      PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID,
      hardBoundedIds,
    );
    if (eleRes.consolidated) {
      currentFilters = eleRes.filters;
      totalRemoved += eleRes.removed;
      consolidatedSet.add(PSEUDO_TOTAL_ELEMENTAL_RESISTANCE_ID);
    }

    const attrRes = consolidateBucketInGroup(
      currentFilters,
      grp.type,
      INDIVIDUAL_ATTR_IDS,
      PSEUDO_TOTAL_ATTRIBUTES_ID,
      hardBoundedIds,
    );
    if (attrRes.consolidated) {
      currentFilters = attrRes.filters;
      totalRemoved += attrRes.removed;
      consolidatedSet.add(PSEUDO_TOTAL_ATTRIBUTES_ID);
    }

    return currentFilters === grp.filters ? grp : { ...grp, filters: [...currentFilters] };
  });

  if (totalRemoved === 0) {
    return { queryPayload: locked, consolidatedStats: [], filtersRemoved: 0 };
  }
  return {
    queryPayload: lockSecurableQuery({
      ...locked,
      query: { ...locked.query, stats: nextGroups },
    }),
    consolidatedStats: [...consolidatedSet],
    filtersRemoved: totalRemoved,
  };
}

function trimWeightGroupToBudget(body: Trade2QueryBody, budget: number): Trade2QueryBody {
  let current = lockSecurableQuery(body);
  while (estimateQueryComplexity(current).estimated > budget) {
    const groups = current.query.stats ?? [];
    const wIdx = groups.findIndex((g) => g.type === "weight" && g.filters.length > 1);
    if (wIdx < 0) {
      break;
    }
    const target = groups[wIdx];
    if (target === undefined) {
      break;
    }
    const sorted = [...target.filters].sort(
      (a, b) => (b.value?.weight ?? 0) - (a.value?.weight ?? 0),
    );
    const trimmed = sorted.slice(0, sorted.length - 1);
    const nextGroups: Trade2StatGroup[] = groups.map((g, i) =>
      i === wIdx ? { ...g, filters: trimmed } : g,
    );
    current = lockSecurableQuery({
      ...current,
      query: { ...current.query, stats: nextGroups },
    });
  }
  return current;
}

export interface DualModePreparedQuery {
  readonly mode: "auth_l1" | "guest_l1" | "l0_only";
  readonly liveQuery: Trade2QueryBody | null;
  readonly l0Query: Trade2QueryBody;
  readonly l0Shortlink: string;
  readonly complexity: ComplexityEstimate;
  readonly localWeights: Readonly<Record<string, number>>;
  readonly weightGroups: readonly WeightGroupSpec[];
  readonly weightSortGroupIndex: number | null;
  readonly weightSortDirection: "asc" | "desc";
  readonly consolidatedStats: readonly string[];
}

function consolidateSmallGuestCountGroups(
  groups: readonly Trade2StatGroup[],
): readonly Trade2StatGroup[] {
  const mergedAndFilters: Trade2StatFilter[] = [];
  let existingAndIdx = -1;
  const out: Trade2StatGroup[] = [];

  for (const grp of groups) {
    if (grp.disabled === true) {
      out.push(grp);
      continue;
    }
    // Guest complexity optimization: a small `count` group (< 3 filters) where `min >= filters.length`
    // (or `filters.length === 1`) is semantically identical to `and` and can merge cleanly without
    // paying extra `count` group overhead.
    if (
      grp.type === "count" &&
      grp.filters.length > 0 &&
      grp.filters.length < 3 &&
      (grp.value?.min === undefined || grp.value.min >= grp.filters.length) &&
      grp.value?.max === undefined
    ) {
      mergedAndFilters.push(...grp.filters);
      continue;
    }
    if (grp.type === "and" && existingAndIdx < 0) {
      existingAndIdx = out.length;
    }
    out.push(grp);
  }

  if (mergedAndFilters.length === 0) {
    return groups;
  }
  if (existingAndIdx >= 0) {
    const target = out[existingAndIdx];
    if (target !== undefined) {
      out[existingAndIdx] = { ...target, filters: [...target.filters, ...mergedAndFilters] };
      return out;
    }
  }
  out.push({ type: "and", filters: mergedAndFilters });
  return out;
}

/**
 * Dual-mode L1/L0 preflight:
 * - Stage 1: Consolidates >=2 unbounded elemental resistances -> `pseudo_total_elemental_resistance`
 *   and >=2 unbounded Str/Dex/Int -> `pseudo_total_attributes` ahead of Auth/Guest sharding.
 * - Auth L1 (`authTier === "auth"`): preserves `weight` group trimmed to `<= 160` complexity.
 * - Guest L1 (`authTier === "guest"`): NEVER sends `weight` group; converts top-K weighted stats
 *   (`K <= 6`) into `type: "count"` within `<= 45` complexity, consolidates small (`< 3`) `count`
 *   groups, preserves `loadBearingGear` `and` group, extracts `localWeights` for local 24-dim
 *   reranking, AND builds full L0 `weight` shortlink.
 * - L0 only (`authTier === "none"`): zero live query, returns full L0 `securable` shortlink.
 */
export function prepareDualModeQuery(
  body: Trade2QueryBody,
  options: {
    readonly realm: Trade2Realm;
    readonly league: string;
    readonly authTier: Trade2AuthTier;
    readonly guestTopK?: number | undefined;
  },
): DualModePreparedQuery {
  const locked = withDefaultTrade2Sort(lockSecurableQuery(body), options.realm);
  // Extract pre-consolidation per-group weight specs & bounds so Guest L1 enforces every
  // active weight group's min/max locally even across multi-weight queries and trims.
  const weightGroups = extractWeightGroupSpecs(locked);
  const { sortGroupIndex: weightSortGroupIndex, sortDirection: weightSortDirection } =
    resolveWeightSortTarget(locked.sort, weightGroups);
  // Extract pre-consolidation weights so Guest L1 local 24-dim rerank retains full per-stat resolution.
  const localWeights: Record<string, number> = {};
  for (const grp of locked.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "weight") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled !== true && (f.value?.weight ?? 0) > 0 && !isPrototypePollutionKey(f.id)) {
        const w = f.value?.weight ?? 0;
        localWeights[f.id] = Math.max(localWeights[f.id] ?? 0, w);
      }
    }
  }

  // Stage 1: Pseudo-stat consolidation ahead of Auth L1 (`<=160`) and Guest L1 (`<=45`) sharding.
  const stage1 = consolidatePseudoStats(locked, options.realm);
  const consolidated = stage1.queryPayload;
  const authTrimmed = trimWeightGroupToBudget(consolidated, COMPLEXITY_BUDGET_AUTH);
  const l0Built = buildTrade2Shortlink(options.realm, options.league, authTrimmed);

  // Merge consolidated weighted filters for Guest L1 top-K selection (preserving `value.option`).
  // Upper-bound-only cap groups (`max` set with no positive `min`) are enforced post-fetch rather
  // than added to the positive Guest L1 `count` pre-filter.
  const consolidatedWeightMap = new Map<
    string,
    { readonly weight: number; readonly filter: Trade2StatFilter }
  >();
  for (const grp of authTrimmed.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "weight") {
      continue;
    }
    const isUpperBoundOnlyCap =
      grp.value?.max !== undefined && (grp.value.min === undefined || grp.value.min <= 0);
    if (isUpperBoundOnlyCap) {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled === true) {
        continue;
      }
      const w = f.value?.weight ?? 0;
      if (w > 0) {
        const optVal = f.value?.option;
        const mapKey =
          optVal === undefined ? f.id : `${f.id}\u0000${typeof optVal}:${String(optVal)}`;
        const countFilter: Trade2StatFilter =
          optVal !== undefined ? { id: f.id, value: { option: optVal } } : { id: f.id };
        const prev = consolidatedWeightMap.get(mapKey);
        if (prev === undefined || w > prev.weight) {
          consolidatedWeightMap.set(mapKey, { weight: w, filter: countFilter });
        }
        if (!isPrototypePollutionKey(f.id) && localWeights[f.id] === undefined) {
          localWeights[f.id] = w;
        }
      }
    }
  }

  if (options.authTier === "none") {
    return {
      mode: "l0_only",
      liveQuery: null,
      l0Query: l0Built.queryPayload,
      l0Shortlink: l0Built.url,
      complexity: estimateQueryComplexity(authTrimmed),
      localWeights,
      weightGroups,
      weightSortGroupIndex,
      weightSortDirection,
      consolidatedStats: stage1.consolidatedStats,
    };
  }

  if (options.authTier === "auth") {
    return {
      mode: "auth_l1",
      liveQuery: withoutRejectedTrade2Sort(authTrimmed, options.realm),
      l0Query: l0Built.queryPayload,
      l0Shortlink: l0Built.url,
      complexity: estimateQueryComplexity(authTrimmed),
      localWeights,
      weightGroups,
      weightSortGroupIndex,
      weightSortDirection,
      consolidatedStats: stage1.consolidatedStats,
    };
  }

  // Guest L1: strictly ZERO weight groups and complexity <= 45!
  const rawNonWeightGroups = (consolidated.query.stats ?? []).filter((g) => g.type !== "weight");
  const nonWeightGroups = consolidateSmallGuestCountGroups(rawNonWeightGroups);
  const strippedWeightGroup = (consolidated.query.stats ?? []).length !== rawNonWeightGroups.length;
  const hasStatGroupSort =
    consolidated.sort !== undefined &&
    Object.keys(consolidated.sort).some((key) => key.startsWith("statgroup."));
  const guestSort =
    consolidated.sort !== undefined && !(strippedWeightGroup && hasStatGroupSort)
      ? consolidated.sort
      : ({ price: "asc" } as const);
  const rankedWeights = [...consolidatedWeightMap.values()].sort((a, b) => b.weight - a.weight);
  let k = Math.min(options.guestTopK ?? 6, rankedWeights.length);

  const buildGuestCandidate = (
    takeK: number,
    keepAnd: readonly Trade2StatGroup[],
  ): Trade2QueryBody => {
    const groups: Trade2StatGroup[] = [...keepAnd];
    if (takeK > 0) {
      const picked = rankedWeights.slice(0, takeK).map((entry): Trade2StatFilter => entry.filter);
      groups.push({
        type: "count",
        value: { min: Math.min(2, picked.length) },
        filters: picked,
      });
    }
    return withoutRejectedTrade2Sort(
      lockSecurableQuery({
        query: {
          ...consolidated.query,
          stats: groups,
        },
        sort: guestSort,
      }),
      options.realm,
    );
  };

  let guestQuery = buildGuestCandidate(k, nonWeightGroups);
  while (k > 1 && estimateQueryComplexity(guestQuery).estimated > COMPLEXITY_BUDGET_GUEST) {
    k -= 1;
    guestQuery = buildGuestCandidate(k, nonWeightGroups);
  }
  if (estimateQueryComplexity(guestQuery).estimated > COMPLEXITY_BUDGET_GUEST && k === 1) {
    guestQuery = buildGuestCandidate(0, nonWeightGroups);
  }

  return {
    mode: "guest_l1",
    liveQuery: withoutRejectedTrade2Sort(guestQuery, options.realm),
    l0Query: l0Built.queryPayload,
    l0Shortlink: l0Built.url,
    complexity: estimateQueryComplexity(guestQuery),
    localWeights,
    weightGroups,
    weightSortGroupIndex,
    weightSortDirection,
    consolidatedStats: stage1.consolidatedStats,
  };
}

export interface ShardedCandidatePlan {
  readonly liveShards: readonly Trade2QueryBody[];
  readonly overflowL0Shortlinks: readonly string[];
  readonly totalShardsNeeded: number;
  readonly cappedAtMaxShards: boolean;
}

/**
 * Stage 3 deterministic OR/`count` sharder (e.g. `#14` special jewels with > 30 candidates).
 * Hard-caps live L1 shards at `MAX_SHARDS_PER_COMMAND = 4` (E-02) and returns overflow shards as L0 links.
 */
export function shardCountCandidates(options: {
  readonly baseQuery: Trade2QueryBody;
  readonly candidates: readonly Trade2StatFilter[];
  readonly minMatch: number;
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly authTier: Trade2AuthTier;
  readonly maxShards?: number | undefined;
}): ShardedCandidatePlan {
  const budget = options.authTier === "auth" ? COMPLEXITY_BUDGET_AUTH : COMPLEXITY_BUDGET_GUEST;
  const maxShards = Math.max(
    1,
    Math.min(MAX_SHARDS_PER_COMMAND, options.maxShards ?? MAX_SHARDS_PER_COMMAND),
  );
  const lockedBase = lockSecurableQuery(options.baseQuery);
  const baseCost = estimateQueryComplexity(lockedBase).estimated;
  const perFilterCost = options.candidates.some((c) => c.id.startsWith("pseudo.")) ? 5 : 4;
  const rawCap = Math.floor((budget - baseCost - 2) / perFilterCost);
  const shardCap = Math.max(1, Math.min(MAX_FILTERS_PER_COUNT_GROUP, rawCap));

  const allQueries: Trade2QueryBody[] = [];
  for (let i = 0; i < options.candidates.length; i += shardCap) {
    const chunk = options.candidates.slice(i, i + shardCap);
    const existingStats = lockedBase.query.stats ?? [];
    allQueries.push(
      withoutRejectedTrade2Sort(
        lockSecurableQuery({
          ...lockedBase,
          query: {
            ...lockedBase.query,
            stats: [
              ...existingStats,
              {
                type: "count",
                value: { min: Math.max(1, Math.min(options.minMatch, chunk.length)) },
                filters: chunk,
              },
            ],
          },
          sort: lockedBase.sort ?? { price: "asc" },
        }),
        options.realm,
      ),
    );
  }

  const liveShards = options.authTier === "none" ? [] : allQueries.slice(0, maxShards);
  const overflowQueries = options.authTier === "none" ? allQueries : allQueries.slice(maxShards);
  const overflowL0Shortlinks = overflowQueries.map(
    (q) => buildTrade2Shortlink(options.realm, options.league, q, { format: "gzip_path" }).url,
  );

  return {
    liveShards,
    overflowL0Shortlinks,
    totalShardsNeeded: allQueries.length,
    cappedAtMaxShards: allQueries.length > maxShards,
  };
}
