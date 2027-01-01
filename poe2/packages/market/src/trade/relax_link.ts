// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, roundDecimals } from "@pob4agents/core";
import type {
  Trade2QueryBody,
  Trade2Realm,
  Trade2StatFilter,
  Trade2StatGroup,
} from "@pob4agents/schema";
import {
  type BuiltTrade2Shortlink,
  buildTrade2Shortlink,
  decodeTrade2Shortlink,
  lockSecurableQuery,
} from "./securable.js";

export interface RelaxLinkOptions {
  /** Multiplier applied to numeric `min` floors on soft groups (default `0.85`). */
  readonly relaxRatio?: number | undefined;
  /** Maximum weighted stat filters to keep on the relaxed query (default `8`). */
  readonly maxRelaxedWeightedFilters?: number | undefined;
  /** Number of matches to reduce in `count` groups with `min > 1` (default `1`). */
  readonly relaxCountMinBy?: number | undefined;
  /** Optional shortlink encoder seam for testing fail-closed post-decode verification. */
  readonly buildShortlink?:
    | ((realm: Trade2Realm, league: string, query: Trade2QueryBody) => BuiltTrade2Shortlink)
    | undefined;
}

export interface HardFloorVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

export interface StrictAndRelaxedLinksResult {
  readonly strictUrl: string;
  readonly relaxedUrl: string | null;
  readonly format: "gzip_path";
  readonly strictQuery: Trade2QueryBody;
  readonly relaxedQuery: Trade2QueryBody | null;
  readonly relaxedSummary: readonly string[];
  readonly relaxedWithdrawn?: boolean | undefined;
  readonly relaxedWithdrawnReason?: string | undefined;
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
    // Hard load-bearing floors in `and` groups (resistances, attributes, Spirit, explicit pins)
    // MUST NEVER be relaxed or dropped.
    return group;
  }
  return group;
}

function hardFilterKey(id: string, option: string | number | undefined): string {
  return `${id}\0${option === undefined ? "" : `${typeof option}:${String(option)}`}`;
}

interface AggregatedAndBounds {
  count: number;
  maxMin: number | undefined;
  minMax: number | undefined;
}

function collectEnabledAndBounds(query: Trade2QueryBody): ReadonlyMap<string, AggregatedAndBounds> {
  const byKey = new Map<string, AggregatedAndBounds>();
  for (const grp of query.query.stats ?? []) {
    if (grp.disabled === true || grp.type !== "and") {
      continue;
    }
    for (const f of grp.filters) {
      if (f.disabled === true) {
        continue;
      }
      const key = hardFilterKey(f.id, f.value?.option);
      const existing = byKey.get(key) ?? { count: 0, maxMin: undefined, minMax: undefined };
      existing.count += 1;
      const minVal = f.value?.min;
      if (typeof minVal === "number" && Number.isFinite(minVal)) {
        existing.maxMin =
          existing.maxMin === undefined ? minVal : Math.max(existing.maxMin, minVal);
      }
      const maxVal = f.value?.max;
      if (typeof maxVal === "number" && Number.isFinite(maxVal)) {
        existing.minMax =
          existing.minMax === undefined ? maxVal : Math.min(existing.minMax, maxVal);
      }
      byKey.set(key, existing);
    }
  }
  return byKey;
}

/**
 * Audit a candidate/degraded/relaxed Trade2 query against the original query to guarantee that NO
 * enabled hard `and` constraint (resistance, attribute, Spirit, explicit floor) was dropped,
 * lowered, or collapsed to `max`-only.
 */
export function verifyQueryPreservesHardAndFloors(
  originalQuery: Trade2QueryBody,
  candidateQuery: Trade2QueryBody,
): HardFloorVerificationResult {
  const expected = collectEnabledAndBounds(originalQuery);
  if (expected.size === 0) {
    return { ok: true, violations: [] };
  }
  const actual = collectEnabledAndBounds(candidateQuery);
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

/**
 * Decode a generated relaxed Trade2 shortlink and verify that `status.option === "securable"`
 * and every hard load-bearing `and` constraint from `strictQuery` survived intact (`>=` original floor).
 */
export function verifyRelaxedLinkPreservesHardFloors(
  strictQuery: Trade2QueryBody,
  relaxedUrl: string,
): HardFloorVerificationResult {
  let decoded: Trade2QueryBody;
  try {
    decoded = decodeTrade2Shortlink(relaxedUrl);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, violations: [`failed to decode relaxed shortlink (${detail})`] };
  }

  const violations: string[] = [];
  if (decoded.query.status.option !== "securable") {
    violations.push(`status.option mutated to '${String(decoded.query.status.option)}'`);
  }

  const andAudit = verifyQueryPreservesHardAndFloors(strictQuery, decoded);
  violations.push(...andAudit.violations);

  return { ok: violations.length === 0, violations };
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
 * outputs the strict `securable` query shortlink as primary/default and a deterministically relaxed
 * ("平替") `securable` shortlink relaxing ONLY soft `weight`/`count`/equipment goals while keeping
 * every hard `and` load-bearing floor untouched. Post-decodes and verifies the relaxed shortlink;
 * withdraws it (`relaxedUrl: null`) fail-closed if any hard `and` floor was altered or dropped.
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

  const encode =
    options.buildShortlink ??
    ((r: Trade2Realm, l: string, q: Trade2QueryBody) =>
      buildTrade2Shortlink(r, l, q, { format: "gzip_path" }));

  const strictLink = buildTrade2Shortlink(realm, league, strictQuery, { format: "gzip_path" });
  const relaxedLink = encode(realm, league, relaxedQuery);
  const verification = verifyRelaxedLinkPreservesHardFloors(
    strictLink.queryPayload,
    relaxedLink.url,
  );

  if (!verification.ok) {
    return {
      strictUrl: strictLink.url,
      relaxedUrl: null,
      format: "gzip_path",
      strictQuery: strictLink.queryPayload,
      relaxedQuery: null,
      relaxedSummary: [],
      relaxedWithdrawn: true,
      relaxedWithdrawnReason: verification.violations.join("; "),
    };
  }

  return {
    strictUrl: strictLink.url,
    relaxedUrl: relaxedLink.url,
    format: "gzip_path",
    strictQuery: strictLink.queryPayload,
    relaxedQuery: relaxedLink.queryPayload,
    relaxedSummary: notes,
  };
}
