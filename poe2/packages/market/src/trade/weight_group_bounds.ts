// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey } from "@pob4agents/core";
import type { Trade2QueryBody, Trade2StatFilter, Trade2StatGroup } from "@pob4agents/schema";

const WEIGHT_BOUND_EPSILON = 1e-9;
const STATGROUP_SORT_RE = /^statgroup\.(\d+)$/;
const EXPLICIT_VARIANT_PREFIX_RE = /^(fractured|crafted|desecrated)\./;

export interface WeightGroupFilterSpec {
  readonly id: string;
  readonly weight: number;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly option?: string | number | undefined;
}

export interface WeightGroupSpec {
  readonly groupIndex: number;
  readonly filters: readonly WeightGroupFilterSpec[];
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export interface WeightSortTarget {
  readonly sortGroupIndex: number | null;
  readonly sortDirection: "asc" | "desc";
}

export type GuestWeightGroupRole =
  "positive_min" | "unbounded" | "negative_weight_lower_bound" | "upper_bound_only";

function readFiniteBound(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readFilterOption(value: string | number | undefined): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0 && !isPrototypePollutionKey(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * Canonical roll lookup key for a weight filter: joins `id` and `value.option` as
 * `<id>|<option>` when `option` is set so distinct options on the same stat ID never collide.
 */
export function weightFilterStatKey(filter: Pick<WeightGroupFilterSpec, "id" | "option">): string {
  if (filter.option === undefined || filter.id.includes("|")) {
    return filter.id;
  }
  return `${filter.id}|${String(filter.option)}`;
}

/**
 * Classify an active `weight` group for Guest L1 server pre-filter synthesis:
 * - `positive_min`: `min > 0` requires a positive weighted sum -> high-priority pre-filter group.
 * - `unbounded`: neither `min` nor `max` -> ranking pre-filter group.
 * - `negative_weight_lower_bound`: `min <= 0` with negative-weight filters is an active lower
 *   bound (NOT upper-bound-only), yet score `0` still passes so it must not require positive stats
 *   server-side.
 * - `upper_bound_only`: cap-only or vacuous `min <= 0` without negative weights -> enforced locally.
 */
export function classifyWeightGroupForGuest(group: Trade2StatGroup): GuestWeightGroupRole {
  const min = readFiniteBound(group.value?.min);
  const max = readFiniteBound(group.value?.max);
  if (min !== undefined && min > 0) {
    return "positive_min";
  }
  if (min === undefined && max === undefined) {
    return "unbounded";
  }
  const hasNegativeWeight = group.filters.some(
    (f) => f.disabled !== true && (readFiniteBound(f.value?.weight) ?? 0) < 0,
  );
  if (min !== undefined && min <= 0 && hasNegativeWeight) {
    return "negative_weight_lower_bound";
  }
  return "upper_bound_only";
}

interface GuestWeightCandidate {
  readonly mapKey: string;
  readonly weight: number;
  readonly filter: Trade2StatFilter;
}

function collectPositiveCandidates(group: Trade2StatGroup): GuestWeightCandidate[] {
  const byKey = new Map<string, GuestWeightCandidate>();
  for (const f of group.filters) {
    if (f.disabled === true) {
      continue;
    }
    const w = readFiniteBound(f.value?.weight) ?? 0;
    if (w <= 0) {
      continue;
    }
    const optVal = f.value?.option;
    const mapKey = optVal === undefined ? f.id : `${f.id}\u0000${typeof optVal}:${String(optVal)}`;
    const filter: Trade2StatFilter =
      optVal !== undefined ? { id: f.id, value: { option: optVal } } : { id: f.id };
    const prev = byKey.get(mapKey);
    if (prev === undefined || w > prev.weight) {
      byKey.set(mapKey, { mapKey, weight: w, filter });
    }
  }
  return [...byKey.values()].sort((a, b) => b.weight - a.weight);
}

/**
 * Select ordered Guest L1 `count` pre-filter candidates from active `weight` groups:
 * - Excludes `upper_bound_only` and `negative_weight_lower_bound` groups so zero-positive-stat
 *   valid listings are never dropped server-side.
 * - Round-robins across `positive_min` groups first so a high-weight group cannot starve a
 *   smaller positive-`min` group out of the top-K Guest L1 budget.
 * - Fills remaining slots with `unbounded` ranking filters sorted by descending weight.
 */
export function selectGuestWeightCountFilters(
  stats: readonly Trade2StatGroup[],
): readonly Trade2StatFilter[] {
  const positiveMinLists: GuestWeightCandidate[][] = [];
  const unboundedByKey = new Map<string, GuestWeightCandidate>();

  for (const grp of stats) {
    if (grp.disabled === true || grp.type !== "weight") {
      continue;
    }
    const role = classifyWeightGroupForGuest(grp);
    if (role === "positive_min") {
      const list = collectPositiveCandidates(grp);
      if (list.length > 0) {
        positiveMinLists.push(list);
      }
      continue;
    }
    if (role === "unbounded") {
      for (const cand of collectPositiveCandidates(grp)) {
        const prev = unboundedByKey.get(cand.mapKey);
        if (prev === undefined || cand.weight > prev.weight) {
          unboundedByKey.set(cand.mapKey, cand);
        }
      }
    }
  }

  const ordered: Trade2StatFilter[] = [];
  const seenKeys = new Set<string>();
  const cursors = positiveMinLists.map(() => 0);

  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let gIdx = 0; gIdx < positiveMinLists.length; gIdx += 1) {
      const list = positiveMinLists[gIdx];
      if (list === undefined) {
        continue;
      }
      let cursor = cursors[gIdx] ?? 0;
      while (cursor < list.length) {
        const cand = list[cursor];
        cursor += 1;
        if (cand !== undefined && !seenKeys.has(cand.mapKey)) {
          seenKeys.add(cand.mapKey);
          ordered.push(cand.filter);
          progressed = true;
          break;
        }
      }
      cursors[gIdx] = cursor;
    }
  }

  const unboundedRanked = [...unboundedByKey.values()].sort((a, b) => b.weight - a.weight);
  for (const cand of unboundedRanked) {
    if (!seenKeys.has(cand.mapKey)) {
      seenKeys.add(cand.mapKey);
      ordered.push(cand.filter);
    }
  }

  return ordered;
}

/**
 * Extract active `weight` stat groups with their independent per-group filters, weights
 * (including negative/zero weights), `value.option`, and `min`/`max` bounds for local validation.
 */
export function extractWeightGroupSpecs(body: Trade2QueryBody): readonly WeightGroupSpec[] {
  const stats = body.query.stats ?? [];
  const groups: WeightGroupSpec[] = [];

  for (let groupIndex = 0; groupIndex < stats.length; groupIndex += 1) {
    const grp = stats[groupIndex];
    if (grp === undefined || grp.disabled === true || grp.type !== "weight") {
      continue;
    }

    const filters: WeightGroupFilterSpec[] = [];
    for (const f of grp.filters) {
      if (f.disabled === true) {
        continue;
      }
      const id = f.id.trim();
      if (id.length === 0 || isPrototypePollutionKey(id)) {
        continue;
      }
      const weight = readFiniteBound(f.value?.weight);
      if (weight === undefined) {
        continue;
      }
      const min = readFiniteBound(f.value?.min);
      const max = readFiniteBound(f.value?.max);
      const option = readFilterOption(f.value?.option);
      filters.push({
        id,
        weight,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(option !== undefined ? { option } : {}),
      });
    }

    if (filters.length === 0) {
      continue;
    }

    const min = readFiniteBound(grp.value?.min);
    const max = readFiniteBound(grp.value?.max);
    groups.push({
      groupIndex,
      filters,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    });
  }

  return groups;
}

/**
 * Resolve an explicit `statgroup.<index>` sort key against the extracted active `weight` groups.
 */
export function resolveWeightSortTarget(
  sort: Trade2QueryBody["sort"],
  weightGroups: readonly WeightGroupSpec[],
): WeightSortTarget {
  if (sort !== undefined) {
    for (const [key, direction] of Object.entries(sort)) {
      const match = STATGROUP_SORT_RE.exec(key);
      if (match === null) {
        continue;
      }
      const idx = Number.parseInt(match[1] ?? "", 10);
      if (weightGroups.some((g) => g.groupIndex === idx)) {
        return {
          sortGroupIndex: idx,
          sortDirection: direction === "asc" ? "asc" : "desc",
        };
      }
    }
  }
  return { sortGroupIndex: null, sortDirection: "desc" };
}

/**
 * Score one `weight` group against a listing's rolled stat values.
 * A generic `explicit.*` weight also receives `fractured.*`, `crafted.*`, and `desecrated.*`
 * rolls unless that specific domain has its own filter in the same group.
 * Optioned filters (`filter.option !== undefined`) match ONLY option-qualified keys
 * (`<id>|<option>`) and never credit bare un-optioned rolls.
 */
export function scoreWeightGroup(
  statValuesById: Readonly<Record<string, number>>,
  group: WeightGroupSpec,
): number {
  const exactKeys = new Set<string>();
  for (const filter of group.filters) {
    exactKeys.add(weightFilterStatKey(filter));
  }

  const effectiveValues = new Map<string, number>();
  for (const [statId, val] of Object.entries(statValuesById)) {
    if (!Number.isFinite(val)) {
      continue;
    }
    let targetKey: string | undefined;
    if (exactKeys.has(statId)) {
      targetKey = statId;
    } else if (EXPLICIT_VARIANT_PREFIX_RE.test(statId)) {
      const explicitKey = statId.replace(EXPLICIT_VARIANT_PREFIX_RE, "explicit.");
      if (exactKeys.has(explicitKey)) {
        targetKey = explicitKey;
      }
    }
    if (targetKey !== undefined) {
      effectiveValues.set(targetKey, (effectiveValues.get(targetKey) ?? 0) + val);
    }
  }

  let score = 0;
  for (const filter of group.filters) {
    const val = effectiveValues.get(weightFilterStatKey(filter));
    if (val === undefined) {
      continue;
    }
    if (filter.min !== undefined && val + WEIGHT_BOUND_EPSILON < filter.min) {
      continue;
    }
    if (filter.max !== undefined && val - WEIGHT_BOUND_EPSILON > filter.max) {
      continue;
    }
    score += val * filter.weight;
  }
  return score;
}

/**
 * Detect stat IDs where a weight group uses `value.option` while the listing only provides a
 * bare (un-optioned) roll for that stat ID (or its explicit variant).
 */
export function findUnverifiedOptionStatIds(
  statValuesById: Readonly<Record<string, number>>,
  groups: readonly WeightGroupSpec[],
): readonly string[] {
  const optionedBaseIds = new Set<string>();
  for (const group of groups) {
    for (const filter of group.filters) {
      if (filter.option !== undefined && !filter.id.includes("|")) {
        optionedBaseIds.add(filter.id);
      }
    }
  }
  if (optionedBaseIds.size === 0) {
    return [];
  }

  const unverified = new Set<string>();
  for (const [statId, val] of Object.entries(statValuesById)) {
    if (!Number.isFinite(val) || statId.includes("|")) {
      continue;
    }
    if (optionedBaseIds.has(statId)) {
      unverified.add(statId);
    } else if (EXPLICIT_VARIANT_PREFIX_RE.test(statId)) {
      const explicitId = statId.replace(EXPLICIT_VARIANT_PREFIX_RE, "explicit.");
      if (optionedBaseIds.has(explicitId)) {
        unverified.add(explicitId);
      }
    }
  }
  return [...unverified];
}

export function matchesWeightGroupBounds(
  statValuesById: Readonly<Record<string, number>>,
  group: WeightGroupSpec,
): boolean {
  if (group.min === undefined && group.max === undefined) {
    return true;
  }
  const score = scoreWeightGroup(statValuesById, group);
  if (group.min !== undefined && score + WEIGHT_BOUND_EPSILON < group.min) {
    return false;
  }
  if (group.max !== undefined && score - WEIGHT_BOUND_EPSILON > group.max) {
    return false;
  }
  return true;
}

export function matchesAllWeightGroupBounds(
  statValuesById: Readonly<Record<string, number>>,
  groups: readonly WeightGroupSpec[],
): boolean {
  return groups.every((group) => matchesWeightGroupBounds(statValuesById, group));
}

export function computeCombinedWeightScore(
  statValuesById: Readonly<Record<string, number>>,
  groups: readonly WeightGroupSpec[],
  sortGroupIndex: number | null,
): number {
  if (sortGroupIndex !== null) {
    const target = groups.find((g) => g.groupIndex === sortGroupIndex);
    if (target !== undefined) {
      return scoreWeightGroup(statValuesById, target);
    }
  }
  let total = 0;
  for (const group of groups) {
    total += scoreWeightGroup(statValuesById, group);
  }
  return total;
}
