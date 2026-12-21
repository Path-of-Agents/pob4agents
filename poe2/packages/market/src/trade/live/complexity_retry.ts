// SPDX-License-Identifier: GPL-3.0-only
import type { Trade2QueryBody, Trade2StatGroup } from "@pob4agents/schema";
import { lockSecurableQuery } from "../securable.js";

const AUTH_RETRY_FILTER_CAPS = [12, 6] as const;
const GUEST_SOFT_RETRY_FILTER_CAPS = [4, 2] as const;
const GUEST_HARD_RETRY_FILTER_CAPS = [4, 2] as const;

export interface ComplexityRetryStep {
  readonly query: Trade2QueryBody;
  readonly warnings: readonly string[];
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

  const warning =
    group.type === "and"
      ? `Trade2 query complexity limit exceeded (${modeLabel}); hard 'and' group truncated ${origFilters.length}->${trimmedFilters.length}${droppedSummary} — mandatory constraints could not all be preserved.`
      : `Trade2 query complexity limit exceeded (${modeLabel}); '${group.type}' group trimmed ${origFilters.length}->${trimmedFilters.length}${droppedSummary}${minChangeNote}.`;
  return { group: nextGroup, warning };
}

/**
 * Build deterministic complexity-reduction retry steps:
 * - Stage 1 ALWAYS reduces soft `weight` / `count` groups first, keeping mandatory `and` groups intact.
 * - Stage 2 truncates hard `and` groups ONLY after all reducible soft groups are already minimized.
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
  let cumulativeWarnings: string[] = [];

  if (isAuthWeight) {
    const weightIdx = baseStats.findIndex((g) => g.disabled !== true && g.type === "weight");
    const weightGroup = weightIdx >= 0 ? baseStats[weightIdx] : undefined;
    if (weightGroup !== undefined) {
      const caps = AUTH_RETRY_FILTER_CAPS.filter((c) => c < weightGroup.filters.length);
      for (const cap of caps) {
        const trimmed = trimStatGroup(weightGroup, cap, modeLabel);
        const nextStats = baseStats.map((g, idx) => (idx === weightIdx ? trimmed.group : g));
        steps.push({
          query: lockSecurableQuery({ ...query, query: { ...query.query, stats: nextStats } }),
          warnings: [trimmed.warning],
        });
      }
    }
    return steps;
  }

  const hasHardAnd = baseStats.some(
    (g) => g.disabled !== true && g.type === "and" && g.filters.length > 0,
  );

  // Stage 1: reduce soft `weight` / `count` groups first (never touch hard `and` while soft groups can shrink).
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
        // Keep a disabled placeholder? No: omit the dropped soft group from POST while preserving index alignment in next loop.
        continue;
      }
      const trimmed = trimStatGroup(origGroup, cap, modeLabel);
      stepWarnings.push(trimmed.warning);
      nextStats.push(trimmed.group);
    }
    if (changed) {
      if (cap === 0) {
        // After dropping soft groups, rebuild workingStats without them and clear softIndices.
        workingStats = nextStats;
        softIndices.length = 0;
      } else {
        workingStats = nextStats;
      }
      cumulativeWarnings = stepWarnings;
      steps.push({
        query: lockSecurableQuery({ ...query, query: { ...query.query, stats: workingStats } }),
        warnings: [...cumulativeWarnings],
      });
    }
  }

  // Stage 2: last-resort truncation of hard `and` groups (>2 filters) after soft groups are minimized.
  const hardIndices: number[] = [];
  for (let i = 0; i < workingStats.length; i += 1) {
    const g = workingStats[i];
    if (g !== undefined && g.disabled !== true && g.type === "and" && g.filters.length > 2) {
      hardIndices.push(i);
    }
  }

  const origHardByIdx = new Map<number, Trade2StatGroup>();
  for (const idx of hardIndices) {
    const g = workingStats[idx];
    if (g !== undefined) {
      origHardByIdx.set(idx, g);
    }
  }

  const softStageWarnings = [...cumulativeWarnings];
  for (const cap of GUEST_HARD_RETRY_FILTER_CAPS) {
    let changed = false;
    const hardWarnings: string[] = [];
    const nextStats = workingStats.map((g, idx) => {
      if (!hardIndices.includes(idx)) {
        return g;
      }
      const origGroup = origHardByIdx.get(idx);
      if (origGroup === undefined || origGroup.filters.length <= cap || g.filters.length <= cap) {
        return g;
      }
      changed = true;
      const trimmed = trimStatGroup(origGroup, cap, modeLabel);
      hardWarnings.push(trimmed.warning);
      return trimmed.group;
    });
    if (changed) {
      workingStats = nextStats;
      steps.push({
        query: lockSecurableQuery({ ...query, query: { ...query.query, stats: workingStats } }),
        warnings: [...softStageWarnings, ...hardWarnings],
      });
    }
  }

  return steps;
}
