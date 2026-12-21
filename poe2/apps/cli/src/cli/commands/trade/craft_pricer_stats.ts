// SPDX-License-Identifier: GPL-3.0-only
/**
 * Maps canonical PoE2 crafting target labels into real Trade2 explicit `stats` filter groups.
 * Strictly guards against bare-base (`stats: []`) price poisoning on finished-item quotes.
 */

import type { SecurableQuoteFlexGroup } from "@pob4agents/analyzer";
import type { Trade2StatFilter, Trade2StatGroup } from "@pob4agents/schema";

const TIER_SUFFIX_RE = /\s*\(\s*(?:<=\s*T\d+|T\d+\+)\s*\)\s*$/i;
const LOCAL_GLOBAL_SUFFIX_RE = /\s*\((?:local|global)\)\s*$/i;
const RANGE_OR_NUM_RE =
  /[+-]?\(\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)\s*\)|([+-]?\d+(?:\.\d+)?)/g;
const PLUS_HASH_RE = /\+#/g;
const WHITESPACE_RE = /\s+/g;

export interface Trade2ExplicitStatIndex {
  readonly byNormTemplate: ReadonlyMap<string, readonly string[]>;
}

export function normalizeTrade2StatTemplate(rawText: string): string {
  // Strip trailing tier and (local)/(global) qualifiers repeatedly so any order normalizes cleanly
  let stripped = rawText.trim();
  for (;;) {
    const next = stripped.replace(TIER_SUFFIX_RE, "").replace(LOCAL_GLOBAL_SUFFIX_RE, "").trim();
    if (next === stripped) break;
    stripped = next;
  }
  const templated = stripped
    .replace(RANGE_OR_NUM_RE, "#")
    .replace(PLUS_HASH_RE, "#")
    .replace(WHITESPACE_RE, " ")
    .toLowerCase();
  return templated;
}

export function buildExplicitStatIndex(
  intlStatTextById: ReadonlyMap<string, string>,
): Trade2ExplicitStatIndex {
  const map = new Map<string, string[]>();
  for (const [id, text] of intlStatTextById.entries()) {
    if (!id.startsWith("explicit.")) continue;
    const norm = normalizeTrade2StatTemplate(text);
    if (norm.length === 0) continue;
    const list = map.get(norm);
    if (list === undefined) {
      map.set(norm, [id]);
    } else if (!list.includes(id)) {
      list.push(id);
    }
  }
  return { byNormTemplate: map };
}

function extractTargetMinRoll(targetLabel: string): number | undefined {
  const firstLine =
    targetLabel
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? targetLabel;
  const stripped = firstLine.trim().replace(TIER_SUFFIX_RE, "");
  const bounds: number[] = [];
  RANGE_OR_NUM_RE.lastIndex = 0;
  let match = RANGE_OR_NUM_RE.exec(stripped);
  while (match !== null) {
    const rawLo = match[1];
    const rawHi = match[2];
    const rawSingle = match[3];
    if (rawLo !== undefined && rawHi !== undefined) {
      const lo = Number(rawLo);
      const hi = Number(rawHi);
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        // Preserve sign: for negative ranges like (-10--5), the weakest qualifying roll is `hi` (-5)
        // so callers emit `{ max: -5 }`; for positive ranges like (60-80), the floor is `lo` (60).
        bounds.push(lo < 0 && hi < 0 ? Math.max(lo, hi) : lo);
      }
    } else if (rawSingle !== undefined) {
      const parsed = Number(rawSingle);
      if (Number.isFinite(parsed)) {
        bounds.push(parsed);
      }
    }
    match = RANGE_OR_NUM_RE.exec(stripped);
  }
  if (bounds.length === 0) return undefined;
  if (bounds.length === 1) return bounds[0];
  if (bounds.length === 2 && /\badds\b.*\bto\b/i.test(stripped)) {
    const a = bounds[0] ?? 0;
    const b = bounds[1] ?? 0;
    return Math.floor((a + b) / 2);
  }
  return bounds[0];
}

function buildBoundValueObject(
  bound: number | undefined,
): { readonly min?: number; readonly max?: number } | undefined {
  if (bound === undefined || !Number.isFinite(bound) || bound === 0) {
    return undefined;
  }
  return bound > 0 ? { min: bound } : { max: bound };
}

function lookupStatIdsByLine(
  index: Trade2ExplicitStatIndex,
  targetLabel: string,
): { readonly mappedLines: ReadonlyArray<readonly string[]>; readonly allLinesMapped: boolean } {
  const lines = targetLabel
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (lines.length === 0) {
    return { mappedLines: [], allLinesMapped: false };
  }
  const mappedLines: Array<readonly string[]> = [];
  for (const line of lines) {
    const ids = index.byNormTemplate.get(normalizeTrade2StatTemplate(line)) ?? [];
    if (ids.length === 0) {
      return { mappedLines: [], allLinesMapped: false };
    }
    mappedLines.push(ids);
  }
  return { mappedLines, allLinesMapped: true };
}

export interface CompiledCraftStatGroups {
  readonly statGroups: readonly Trade2StatGroup[];
  readonly allTargetsMapped: boolean;
  readonly unmappedTargets: readonly string[];
}

export function buildCraftTargetStatGroups(
  index: Trade2ExplicitStatIndex,
  mustHaveTargets: readonly string[],
  flexibleGroups: readonly SecurableQuoteFlexGroup[] | undefined,
  mustHaveMinThresholds?: readonly (number | undefined)[] | undefined,
): CompiledCraftStatGroups {
  const statGroups: Trade2StatGroup[] = [];
  const andFilters: Trade2StatFilter[] = [];
  const unmappedTargets: string[] = [];

  for (let i = 0; i < mustHaveTargets.length; i += 1) {
    const label = mustHaveTargets[i];
    if (label === undefined) continue;
    const { mappedLines, allLinesMapped } = lookupStatIdsByLine(index, label);
    // Multi-line hybrid mods cannot be distinguished from separate independent affixes via
    // Trade2 AND stat filters; skip automatic finished-item pricing rather than poisoning buyPriceEx.
    if (!allLinesMapped || mappedLines.length !== 1) {
      unmappedTargets.push(label);
      continue;
    }
    const ids = mappedLines[0];
    if (ids === undefined || ids.length === 0) {
      unmappedTargets.push(label);
      continue;
    }
    const explicitMin = mustHaveMinThresholds?.[i];
    const primaryMinVal = explicitMin !== undefined ? explicitMin : extractTargetMinRoll(label);
    const valObj = buildBoundValueObject(primaryMinVal);
    if (ids.length === 1) {
      const id = ids[0];
      if (id !== undefined) {
        andFilters.push(valObj !== undefined ? { id, value: valObj } : { id });
      }
    } else {
      statGroups.push({
        type: "count",
        value: { min: 1 },
        filters: ids.map((id) => (valObj !== undefined ? { id, value: valObj } : { id })),
      });
    }
  }

  if (andFilters.length > 0) {
    statGroups.unshift({ type: "and", filters: andFilters });
  }

  for (const grp of flexibleGroups ?? []) {
    const seenIds = new Set<string>();
    const grpFilters: Trade2StatFilter[] = [];
    for (let ci = 0; ci < grp.targets.length; ci += 1) {
      const cand = grp.targets[ci];
      if (cand === undefined) continue;
      const { mappedLines, allLinesMapped } = lookupStatIdsByLine(index, cand);
      // Multi-line or multi-stat candidates cannot be represented as a single Trade2 count-group
      // entry without risking one candidate double-counting toward minCount; require 1:1 mapping.
      const singleLineIds = mappedLines[0];
      if (!allLinesMapped || mappedLines.length !== 1 || singleLineIds?.length !== 1) {
        unmappedTargets.push(cand);
        continue;
      }
      const id = singleLineIds[0];
      if (id === undefined || seenIds.has(id)) continue;
      seenIds.add(id);
      const explicitMin = grp.minThresholds?.[ci];
      const minVal = explicitMin !== undefined ? explicitMin : extractTargetMinRoll(cand);
      const valObj = buildBoundValueObject(minVal);
      grpFilters.push(valObj !== undefined ? { id, value: valObj } : { id });
    }
    if (grpFilters.length < grp.minCount) {
      unmappedTargets.push(
        `flex(min=${grp.minCount}, uniqueMappedStats=${grpFilters.length}): ${grp.targets.join(" | ")}`,
      );
      continue;
    }
    statGroups.push({
      type: "count",
      value: { min: grp.minCount },
      filters: grpFilters,
    });
  }

  const totalRequested = mustHaveTargets.length + (flexibleGroups?.length ?? 0);
  const allTargetsMapped =
    totalRequested > 0 && unmappedTargets.length === 0 && statGroups.length > 0;
  return { statGroups, allTargetsMapped, unmappedTargets };
}
