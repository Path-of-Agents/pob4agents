// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey } from "@pob4agents/core";
import type { Trade2QueryBody } from "@pob4agents/schema";

const WEIGHT_BOUND_EPSILON = 1e-9;
const STATGROUP_SORT_RE = /^statgroup\.(\d+)$/;
const EXPLICIT_VARIANT_PREFIX_RE = /^(fractured|crafted|desecrated)\./;

export interface WeightGroupFilterSpec {
  readonly id: string;
  readonly weight: number;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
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

function readFiniteBound(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Extract active `weight` stat groups with their independent per-group filters, weights
 * (including negative/zero weights), and `min`/`max` bounds for local Guest L1 validation.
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
      filters.push({
        id,
        weight,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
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
 */
export function scoreWeightGroup(
  statValuesById: Readonly<Record<string, number>>,
  group: WeightGroupSpec,
): number {
  const exactIds = new Set<string>();
  for (const filter of group.filters) {
    exactIds.add(filter.id);
  }

  const effectiveValues = new Map<string, number>();
  for (const [statId, val] of Object.entries(statValuesById)) {
    if (!Number.isFinite(val)) {
      continue;
    }
    let targetId: string | undefined;
    if (exactIds.has(statId)) {
      targetId = statId;
    } else if (EXPLICIT_VARIANT_PREFIX_RE.test(statId)) {
      const explicitId = statId.replace(EXPLICIT_VARIANT_PREFIX_RE, "explicit.");
      if (exactIds.has(explicitId)) {
        targetId = explicitId;
      }
    }
    if (targetId !== undefined) {
      effectiveValues.set(targetId, (effectiveValues.get(targetId) ?? 0) + val);
    }
  }

  let score = 0;
  for (const filter of group.filters) {
    const val = effectiveValues.get(filter.id);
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
