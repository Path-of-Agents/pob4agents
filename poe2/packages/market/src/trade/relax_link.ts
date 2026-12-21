// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, roundDecimals } from "@pob4agents/core";
import type {
  Trade2QueryBody,
  Trade2Realm,
  Trade2StatFilter,
  Trade2StatGroup,
} from "@pob4agents/schema";
import { buildTrade2Shortlink, lockSecurableQuery } from "./securable.js";

export interface RelaxLinkOptions {
  /** Multiplier applied to numeric `min` floors (default `0.85`). */
  readonly relaxRatio?: number | undefined;
  /** Maximum weighted stat filters to keep on the relaxed query (default `8`). */
  readonly maxRelaxedWeightedFilters?: number | undefined;
  /** Number of matches to reduce in `count` groups with `min > 1` (default `1`). */
  readonly relaxCountMinBy?: number | undefined;
}

export interface StrictAndRelaxedLinksResult {
  readonly strictUrl: string;
  readonly relaxedUrl: string;
  readonly format: "gzip_path";
  readonly strictQuery: Trade2QueryBody;
  readonly relaxedQuery: Trade2QueryBody;
  readonly relaxedSummary: readonly string[];
}

function scaleFloor(value: number, ratio: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return value;
  }
  if (value >= 1) {
    return Math.min(value, Math.max(1, Math.floor(value * ratio)));
  }
  return Math.min(value, roundDecimals(value * ratio, 4));
}

function relaxStatFilter(
  filter: Trade2StatFilter,
  ratio: number,
  notes: string[],
): Trade2StatFilter {
  if (filter.value?.min === undefined || filter.value.min <= 0) {
    return filter;
  }
  const nextMin = scaleFloor(filter.value.min, ratio);
  if (nextMin === filter.value.min) {
    return filter;
  }
  notes.push(`${filter.id}.min ${filter.value.min}->${nextMin}`);
  return {
    ...filter,
    value: {
      ...filter.value,
      min: nextMin,
    },
  };
}

function relaxStatGroup(
  group: Trade2StatGroup,
  ratio: number,
  maxWeighted: number,
  relaxCountBy: number,
  notes: string[],
): Trade2StatGroup {
  if (group.disabled === true) {
    return group;
  }
  if (group.type === "weight") {
    let filters = group.filters;
    if (filters.length > maxWeighted) {
      const sorted = [...filters].sort((a, b) => (b.value?.weight ?? 0) - (a.value?.weight ?? 0));
      filters = sorted.slice(0, maxWeighted);
      notes.push(`weight.filters ${group.filters.length}->${filters.length}`);
    }
    const origMin = group.value?.min;
    const nextMin =
      origMin !== undefined && origMin > 0 ? roundDecimals(origMin * ratio, 2) : origMin;
    if (origMin !== undefined && nextMin !== undefined && nextMin !== origMin) {
      notes.push(`weight.min ${origMin}->${nextMin}`);
    }
    return {
      ...group,
      filters,
      ...(group.value !== undefined
        ? { value: { ...group.value, ...(nextMin !== undefined ? { min: nextMin } : {}) } }
        : {}),
    };
  }
  if (group.type === "count") {
    const nextFilters = group.filters.map((f) => relaxStatFilter(f, ratio, notes));
    const origMin = group.value?.min;
    const nextMin =
      origMin !== undefined && origMin > 1 ? Math.max(1, origMin - relaxCountBy) : origMin;
    if (origMin !== undefined && nextMin !== undefined && nextMin !== origMin) {
      notes.push(`count.min ${origMin}->${nextMin}`);
    }
    return {
      ...group,
      filters: nextFilters,
      ...(group.value !== undefined
        ? { value: { ...group.value, ...(nextMin !== undefined ? { min: nextMin } : {}) } }
        : {}),
    };
  }
  if (group.type === "and") {
    return {
      ...group,
      filters: group.filters.map((f) => relaxStatFilter(f, ratio, notes)),
    };
  }
  return group;
}

function relaxEquipmentFilters(
  rawFilters: unknown,
  ratio: number,
  notes: string[],
): Record<string, unknown> | undefined {
  if (!isRecord(rawFilters)) {
    return undefined;
  }
  const clonedFilters: Record<string, unknown> = { ...rawFilters };
  const eqBlock = isRecord(clonedFilters.equipment_filters)
    ? clonedFilters.equipment_filters
    : null;
  const eqInner = eqBlock !== null && isRecord(eqBlock.filters) ? eqBlock.filters : null;
  if (eqBlock === null || eqInner === null) {
    return clonedFilters;
  }
  const nextEqInner: Record<string, unknown> = { ...eqInner };
  for (const key of ["ar", "ev", "es", "dps", "pdps", "edps", "ward"] as const) {
    const entry = nextEqInner[key];
    if (!isRecord(entry) || typeof entry.min !== "number" || entry.min <= 0) {
      continue;
    }
    const nextMin = scaleFloor(entry.min, ratio);
    if (nextMin !== entry.min) {
      nextEqInner[key] = { ...entry, min: nextMin };
      notes.push(`equipment.${key}.min ${entry.min}->${nextMin}`);
    }
  }
  clonedFilters.equipment_filters = { ...eqBlock, filters: nextEqInner };
  return clonedFilters;
}

/**
 * Single-call, zero-API dual `gzip_path` ultra-short link generator:
 * outputs both the strict `securable` query shortlink and a deterministically relaxed ("平替")
 * `securable` shortlink with softened floors (`min * 0.85`, reduced count/weight tails).
 * Permanently keeps `status.option = "securable"`.
 */
export function buildStrictAndRelaxedLinks(
  realm: Trade2Realm,
  league: string,
  queryBody: Trade2QueryBody,
  options: RelaxLinkOptions = {},
): StrictAndRelaxedLinksResult {
  const ratio =
    options.relaxRatio !== undefined &&
    Number.isFinite(options.relaxRatio) &&
    options.relaxRatio > 0 &&
    options.relaxRatio < 1
      ? options.relaxRatio
      : 0.85;
  const maxWeighted = Math.max(1, Math.trunc(options.maxRelaxedWeightedFilters ?? 8));
  const relaxCountBy = Math.max(1, Math.trunc(options.relaxCountMinBy ?? 1));

  const strictQuery = lockSecurableQuery(queryBody);
  const notes: string[] = [];
  const nextStats = (strictQuery.query.stats ?? []).map((g) =>
    relaxStatGroup(g, ratio, maxWeighted, relaxCountBy, notes),
  );
  const nextFilters = relaxEquipmentFilters(strictQuery.query.filters, ratio, notes);

  const relaxedQuery = lockSecurableQuery({
    ...strictQuery,
    query: {
      ...strictQuery.query,
      stats: nextStats,
      ...(nextFilters !== undefined ? { filters: nextFilters } : {}),
    },
  });

  const strictLink = buildTrade2Shortlink(realm, league, strictQuery, { format: "gzip_path" });
  const relaxedLink = buildTrade2Shortlink(realm, league, relaxedQuery, { format: "gzip_path" });

  return {
    strictUrl: strictLink.url,
    relaxedUrl: relaxedLink.url,
    format: "gzip_path",
    strictQuery: strictLink.queryPayload,
    relaxedQuery: relaxedLink.queryPayload,
    relaxedSummary: notes,
  };
}
