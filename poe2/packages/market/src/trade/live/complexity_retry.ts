// SPDX-License-Identifier: GPL-3.0-only
import type { Trade2QueryBody, Trade2StatGroup } from "@pob4agents/schema";
import { lockSecurableQuery } from "../securable.js";

const AUTH_RETRY_FILTER_CAPS = [12, 6] as const;
const GUEST_SOFT_RETRY_FILTER_CAPS = [4, 2] as const;

export interface ComplexityRetryStep {
  readonly query: Trade2QueryBody;
  readonly warnings: readonly string[];
}

export interface HardAndAuditResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

function hardAndKey(id: string, option: string | number | undefined): string {
  return `${id}\0${option === undefined ? "" : `${typeof option}:${String(option)}`}`;
}

interface HardAndFloorSummary {
  count: number;
  maxMin: number | undefined;
  minMax: number | undefined;
}

function indexEnabledAndConstraints(
  query: Trade2QueryBody,
): ReadonlyMap<string, HardAndFloorSummary> {
  const byKey = new Map<string, HardAndFloorSummary>();
  for (const grp of query.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled === true) {
        continue;
      }
      const key = hardAndKey(f.id, f.value?.option);
      const cur = byKey.get(key) ?? { count: 0, maxMin: undefined, minMax: undefined };
      cur.count += 1;
      const minVal = f.value?.min;
      if (typeof minVal === "number" && Number.isFinite(minVal)) {
        cur.maxMin = cur.maxMin === undefined ? minVal : Math.max(cur.maxMin, minVal);
      }
      const maxVal = f.value?.max;
      if (typeof maxVal === "number" && Number.isFinite(maxVal)) {
        cur.minMax = cur.minMax === undefined ? maxVal : Math.min(cur.minMax, maxVal);
      }
      byKey.set(key, cur);
    }
  }
  return byKey;
}

/**
 * Audit a degraded/executed Trade2 query against the original query to guarantee that NO enabled
 * hard `and` constraint (resistance, attribute, Spirit, explicit floor) was dropped, lowered,
 * or collapsed to `max`-only.
 */
export function verifyQueryPreservesHardAndFloors(
  originalQuery: Trade2QueryBody,
  candidateQuery: Trade2QueryBody,
): HardAndAuditResult {
  const expected = indexEnabledAndConstraints(originalQuery);
  if (expected.size === 0) {
    return { ok: true, violations: [] };
  }
  const actual = indexEnabledAndConstraints(candidateQuery);
  const violations: string[] = [];
  for (const [key, req] of expected.entries()) {
    const id = key.split("\0")[0] ?? key;
    const got = actual.get(key);
    if (got === undefined || got.count === 0) {
      violations.push(`dropped mandatory 'and' constraint '${id}'`);
      continue;
    }
    if (req.maxMin !== undefined) {
      if (got.maxMin === undefined) {
        violations.push(`collapsed '${id}' (min>=${req.maxMin}) to max-only / no lower bound`);
      } else if (got.maxMin < req.maxMin) {
        violations.push(`weakened '${id}' lower bound (${req.maxMin}->${got.maxMin})`);
      }
    }
    if (req.minMax !== undefined) {
      if (got.minMax === undefined) {
        violations.push(`dropped '${id}' upper bound (max<=${req.minMax})`);
      } else if (got.minMax > req.minMax) {
        violations.push(`loosened '${id}' upper bound (${req.minMax}->${got.minMax})`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

function trimStatGroup(
  group: Trade2StatGroup,
  cap: number,
  modeLabel: "auth" | "guest",
): { readonly group: Trade2StatGroup; readonly warning: string } {
  const origFilters = group.filters;
  const trimmedFilters = origFilters.slice(0, cap);
  const droppedIds = origFilters.slice(cap).map((f) => f.id);
  const droppedSummary = droppedIds.length > 0 ? ` (dropped: ${droppedIds.join(", ")})` : "";
  let minChangeNote = "";
  let nextGroup: Trade2StatGroup = { ...group, filters: trimmedFilters };

  if (
    group.type === "count" &&
    group.value?.min !== undefined &&
    group.value.min > trimmedFilters.length
  ) {
    const nextMin = Math.max(1, trimmedFilters.length);
    minChangeNote = `; count.min lowered ${group.value.min}->${nextMin}`;
    nextGroup = {
      ...group,
      value: { ...group.value, min: nextMin },
      filters: trimmedFilters,
    };
  }

  const warning = `Trade2 query complexity limit exceeded (${modeLabel}); '${group.type}' group trimmed ${origFilters.length}->${trimmedFilters.length}${droppedSummary}${minChangeNote}.`;
  return { group: nextGroup, warning };
}

/**
 * Build deterministic complexity-reduction retry steps:
 * - ONLY reduces or drops soft `weight` / `count` groups.
 * - NEVER truncates, drops, or weakens mandatory `and` groups (e.g. 3rd resistance or split-bound
 *   `min` floors). If soft reduction still cannot satisfy complexity limits, callers fail closed
 *   to the strict L0 shortlink rather than executing a broken search.
 */
export function buildComplexityRetrySteps(
  query: Trade2QueryBody,
  isAuthWeight: boolean,
): readonly ComplexityRetryStep[] {
  const baseStats = query.query.stats ?? [];
  if (baseStats.length === 0) {
    return [];
  }

  const steps: ComplexityRetryStep[] = [];
  const modeLabel: "auth" | "guest" = isAuthWeight ? "auth" : "guest";
  let workingStats: Trade2StatGroup[] = [...baseStats];

  if (isAuthWeight) {
    const weightIdx = baseStats.findIndex((g) => g.disabled !== true && g.type === "weight");
    const weightGroup = weightIdx >= 0 ? baseStats[weightIdx] : undefined;
    if (weightGroup !== undefined) {
      const caps = AUTH_RETRY_FILTER_CAPS.filter((c) => c < weightGroup.filters.length);
      for (const cap of caps) {
        const trimmed = trimStatGroup(weightGroup, cap, modeLabel);
        const nextStats = baseStats.map((g, idx) => (idx === weightIdx ? trimmed.group : g));
        const nextQuery = lockSecurableQuery({
          ...query,
          query: { ...query.query, stats: nextStats },
        });
        if (verifyQueryPreservesHardAndFloors(query, nextQuery).ok) {
          steps.push({ query: nextQuery, warnings: [trimmed.warning] });
        }
      }
    }
    return steps;
  }

  const hasHardAnd = baseStats.some(
    (g) => g.disabled !== true && g.type === "and" && g.filters.length > 0,
  );

  // Reduce ONLY soft `weight` / `count` groups; mandatory `and` groups are strictly immutable.
  const softIndices: number[] = [];
  for (let i = 0; i < baseStats.length; i += 1) {
    const g = baseStats[i];
    if (g !== undefined && g.disabled !== true && (g.type === "count" || g.type === "weight")) {
      softIndices.push(i);
    }
  }

  const softCaps: readonly number[] = hasHardAnd
    ? [...GUEST_SOFT_RETRY_FILTER_CAPS, 1, 0]
    : GUEST_SOFT_RETRY_FILTER_CAPS;

  for (const cap of softCaps) {
    let changed = false;
    const stepWarnings: string[] = [];
    const nextStats: Trade2StatGroup[] = [];
    for (let idx = 0; idx < workingStats.length; idx += 1) {
      const g = workingStats[idx];
      if (g === undefined) {
        continue;
      }
      if (!softIndices.includes(idx)) {
        nextStats.push(g);
        continue;
      }
      const origGroup = baseStats[idx];
      if (origGroup === undefined || g.filters.length <= cap) {
        nextStats.push(g);
        continue;
      }
      changed = true;
      if (cap === 0) {
        const droppedIds = origGroup.filters.map((f) => f.id);
        stepWarnings.push(
          `Trade2 query complexity limit exceeded (${modeLabel}); dropped soft '${origGroup.type}' group (${origGroup.filters.length} filter(s): ${droppedIds.join(", ")}) to preserve mandatory 'and' constraints.`,
        );
        continue;
      }
      const trimmed = trimStatGroup(origGroup, cap, modeLabel);
      stepWarnings.push(trimmed.warning);
      nextStats.push(trimmed.group);
    }
    if (changed) {
      if (cap === 0) {
        workingStats = nextStats;
        softIndices.length = 0;
      } else {
        workingStats = nextStats;
      }
      const nextQuery = lockSecurableQuery({
        ...query,
        query: { ...query.query, stats: workingStats },
      });
      if (verifyQueryPreservesHardAndFloors(query, nextQuery).ok) {
        steps.push({ query: nextQuery, warnings: [...stepWarnings] });
      }
    }
  }

  return steps;
}
