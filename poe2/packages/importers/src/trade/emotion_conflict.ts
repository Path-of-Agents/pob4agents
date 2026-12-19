// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readStringOr } from "@pob4agents/core";
import {
  classifyKnownRageUnique,
  isRageGainTradeFilter,
  matchPlayerRageGainMod,
  normalizeWrappedModLines,
} from "@pob4agents/game-data";
import type { Trade2QueryBody, TradeListingEmotionConflictKind } from "@pob4agents/schema";
import { lockSecurableQuery } from "./securable.js";

export interface TradeListingEmotionConflict {
  readonly kind: TradeListingEmotionConflictKind;
  readonly line: string;
  readonly requiredStr?: number | undefined;
}

export interface FilteredDarknessTradeQueryResult {
  readonly query: Trade2QueryBody;
  readonly filters: readonly unknown[];
  readonly strippedStatIds: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Strip Rage-gaining stat filters from a Trade2 query for Darkness-active builds
 * unless `includeRage === true`. Always preserves `query.status.option = "securable"`.
 */
export function filterDarknessConflictingTradeQuery(
  queryBody: Trade2QueryBody,
  weightFilters: readonly unknown[] = [],
  options: { readonly includeRage?: boolean | undefined } = {},
): FilteredDarknessTradeQueryResult {
  const locked = lockSecurableQuery(queryBody);
  if (options.includeRage === true) {
    return {
      query: locked,
      filters: weightFilters,
      strippedStatIds: [],
      warnings: [],
    };
  }

  const labelById = new Map<string, string>();
  for (const wf of weightFilters) {
    if (!isRecord(wf)) {
      continue;
    }
    const id = readStringOr(wf, "id").trim();
    const label = readStringOr(wf, "label").trim();
    if (id.length > 0 && label.length > 0) {
      labelById.set(id, label);
    }
  }

  const strippedIds: string[] = [];
  const strippedSeen = new Set<string>();
  const recordStripped = (id: string, label?: string): void => {
    if (!strippedSeen.has(id)) {
      strippedSeen.add(id);
      strippedIds.push(label !== undefined && label.length > 0 ? `${id} (${label})` : id);
    }
  };

  const innerQuery = locked.query;
  const rawStats = Array.isArray(innerQuery.stats) ? innerQuery.stats : [];
  const nextStats: unknown[] = [];
  for (const group of rawStats) {
    if (!isRecord(group) || !Array.isArray(group.filters)) {
      nextStats.push(group);
      continue;
    }
    const kept = group.filters.filter((f) => {
      if (!isRecord(f)) {
        return true;
      }
      const id = readStringOr(f, "id").trim();
      const label = labelById.get(id);
      if (id.length > 0 && isRageGainTradeFilter(id, label)) {
        recordStripped(id, label);
        return false;
      }
      return true;
    });
    if (kept.length > 0) {
      nextStats.push({ ...group, filters: kept });
    }
  }

  const nextWeightFilters = weightFilters.filter((wf) => {
    if (!isRecord(wf)) {
      return true;
    }
    const id = readStringOr(wf, "id").trim();
    const label = readStringOr(wf, "label").trim();
    if (id.length > 0 && isRageGainTradeFilter(id, label)) {
      recordStripped(id, label);
      return false;
    }
    return true;
  });

  const firstStat = nextStats[0];
  const hasLeadingWeightGroup = isRecord(firstStat) && firstStat.type === "weight";
  let nextSort = locked.sort;
  if (!hasLeadingWeightGroup && isRecord(locked.sort) && "statgroup.0" in locked.sort) {
    const cleanedSort: Record<string, "asc" | "desc"> = {};
    for (const [k, v] of Object.entries(locked.sort)) {
      if (k !== "statgroup.0" && (v === "asc" || v === "desc")) {
        cleanedSort[k] = v;
      }
    }
    nextSort = Object.keys(cleanedSort).length > 0 ? cleanedSort : { price: "asc" };
  }

  const nextQuery = lockSecurableQuery({
    ...locked,
    query: {
      ...innerQuery,
      ...(nextStats.length > 0 ? { stats: nextStats } : { stats: [] }),
    },
    ...(nextSort !== undefined ? { sort: nextSort } : {}),
  });

  const warnings =
    strippedIds.length > 0
      ? [
          `Darkness build guardrail: stripped ${strippedIds.length} Rage-gaining Trade2 stat filter(s) (${strippedIds.join(", ")}) due to PoE2 1.0 Darkness/Rage mutual exclusion; pass --include-rage to keep them.`,
        ]
      : [];

  return {
    query: nextQuery,
    filters: nextWeightFilters,
    strippedStatIds: strippedIds,
    warnings,
  };
}

/**
 * Inspect a Trade2 listing's PoB2 item text for Rage-gaining modifiers (including Str-gated
 * mods like Meginord's Girdle) relative to a Darkness-active build.
 */
export function classifyTradeListingEmotionConflict(
  itemText: string,
  currentStr?: number | null | undefined,
): TradeListingEmotionConflict | null {
  let dormantCandidate: TradeListingEmotionConflict | null = null;
  const lines = normalizeWrappedModLines(itemText);

  for (const line of lines) {
    const match = matchPlayerRageGainMod(line);
    if (match === null) {
      continue;
    }
    if (match.requiredStr !== undefined) {
      if (currentStr !== undefined && currentStr !== null && currentStr >= match.requiredStr) {
        return {
          kind: "darkness_rage_conflict",
          line: match.line,
          requiredStr: match.requiredStr,
        };
      }
      dormantCandidate = {
        kind: "darkness_rage_dormant_str_gate",
        line: match.line,
        requiredStr: match.requiredStr,
      };
      continue;
    }
    return {
      kind: "darkness_rage_conflict",
      line: match.line,
    };
  }

  if (dormantCandidate !== null) {
    return dormantCandidate;
  }

  // Fallback for stale/header-only unique text (e.g. Meginord's Girdle without 1.0 Rage line)
  const headerSlice = lines.slice(0, 3).join(" ");
  const known = classifyKnownRageUnique(headerSlice);
  if (known !== null) {
    if (known.defaultRequiredStr !== undefined) {
      const active =
        currentStr !== undefined && currentStr !== null && currentStr >= known.defaultRequiredStr;
      return {
        kind: active ? "darkness_rage_conflict" : "darkness_rage_dormant_str_gate",
        line: `${known.name} (Rage trigger at Str >= ${known.defaultRequiredStr})`,
        requiredStr: known.defaultRequiredStr,
      };
    }
    return {
      kind: "darkness_rage_conflict",
      line: `${known.name} (known Rage-gaining unique)`,
    };
  }

  return null;
}

/** Emit a Darkness conflict/dormant advisory when querying a known Rage-gaining unique name. */
export function buildKnownRageUniqueTradeWarning(
  uniqueName: string | null | undefined,
  currentStr?: number | null | undefined,
): string | null {
  if (uniqueName === undefined || uniqueName === null || uniqueName.trim().length === 0) {
    return null;
  }
  const known = classifyKnownRageUnique(uniqueName);
  if (known === null) {
    return null;
  }
  if (known.defaultRequiredStr !== undefined) {
    if (currentStr !== undefined && currentStr !== null && currentStr >= known.defaultRequiredStr) {
      return `Darkness build guardrail: target unique \`${known.name}\` grants Rage at Str >= ${known.defaultRequiredStr} (current Str=${currentStr} meets gate), which strips Darkness in PoE2 1.0.`;
    }
    const strNote =
      currentStr !== undefined && currentStr !== null
        ? `current Str=${currentStr} < ${known.defaultRequiredStr} (currently dormant)`
        : `verify Str < ${known.defaultRequiredStr}`;
    return `Darkness build guardrail: target unique \`${known.name}\` grants Rage when Life Flask ends at Str >= ${known.defaultRequiredStr} (${strNote}); avoid stacking Str >= ${known.defaultRequiredStr}.`;
  }
  return `Darkness build guardrail: target unique \`${known.name}\` grants Rage, which strips Darkness in PoE2 1.0 (unmodeled in PoB2).`;
}
