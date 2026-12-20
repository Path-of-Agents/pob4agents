// SPDX-License-Identifier: GPL-3.0-only
/**
 * Ranking and honesty bookkeeping for `pob2 ablate`.
 *
 * A measurement is one candidate's cost to the build: how much DPS or EHP the
 * build loses without it. Ranking, pair interaction and the completeness flags
 * are pure so the arithmetic can be tested without an engine.
 */
import { isRecord, ownValue } from "@pob4agents/core";
import type { AblateCandidate, AblateKind, AblateMetric } from "./candidates.js";

/** One measured candidate. `null` means the engine reported no such stat. */
export interface AblateMeasurement {
  readonly dpsDelta: number | null;
  readonly ehpDelta: number | null;
  /** Whether the CoW rollback was proven drift-free for this measurement. */
  readonly verified: boolean;
  /** Set when the measurement could not be taken. */
  readonly skippedReason?: string | undefined;
  /** Set when ISS #2656 non-monotonic TotalEHP jump is detected on this candidate. */
  readonly ehpMonotonicityWarning?: string | undefined;
}

export interface AblateRow {
  readonly id: string;
  readonly kind: AblateKind;
  readonly label: string;
  readonly detail?: string | undefined;
  /** Loss on the chosen metric (positive = the build loses this much). */
  readonly loss: number;
  readonly lossPct: number | null;
  readonly dps: number | null;
  readonly ehp: number | null;
  readonly dpsPct: number | null;
  readonly ehpPct: number | null;
  readonly verified: boolean;
  readonly rank: number;
  /** Attached on 0-delta rows backed by red text, unsimulated mechanics, or cross-dim EHP/DPS. */
  readonly blindspotNote?: string | undefined;
  /** Attached when TotalEHP moved non-monotonically vs minMaxHit / defensive chassis (ISS #2656). */
  readonly ehpMonotonicityWarning?: string | undefined;
}

export interface AblatePair {
  readonly a: string;
  readonly b: string;
  /** loss(a,b) - loss(a) - loss(b): positive means the two hurt more together. */
  readonly interaction: number;
  readonly labels: readonly [string, string];
}

export interface AblateCoverage {
  readonly evaluated: number;
  readonly total: number;
  readonly skipped: number;
  readonly byKind: Readonly<Record<string, { readonly evaluated: number; readonly total: number }>>;
}

export const DPS_METRIC_KEYS: readonly string[] = [
  "FullDPS",
  "CombinedDPS",
  "MinionCombinedDPS",
  "TotalDPS",
  "TotalDotDPS",
  "AverageDamage",
];

export const EHP_METRIC_KEYS: readonly string[] = ["TotalEHP"];

export interface BaselineMetricSelection {
  readonly key: string | null;
  readonly value: number | null;
}

/**
 * Pick the highest-priority positive finite stat from a raw engine stat map.
 * Falls back to the first finite (e.g. `0`) stat only when every candidate key
 * is non-positive, preventing an inactive `FullDPS = 0` from hiding `CombinedDPS`.
 */
export function selectBaselineMetric(
  stats: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): BaselineMetricSelection {
  let firstFinite: BaselineMetricSelection | null = null;
  for (const key of keys) {
    const value = ownValue(stats, key);
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 0) {
        return { key, value };
      }
      if (firstFinite === null) {
        firstFinite = { key, value };
      }
    }
  }
  return firstFinite ?? { key: null, value: null };
}

export function selectBaselineDps(
  stats: Readonly<Record<string, unknown>>,
): BaselineMetricSelection {
  return selectBaselineMetric(stats, DPS_METRIC_KEYS);
}

export function selectBaselineEhp(
  stats: Readonly<Record<string, unknown>>,
): BaselineMetricSelection {
  return selectBaselineMetric(stats, EHP_METRIC_KEYS);
}

function extractDeltaEntry(
  entry: unknown,
): { readonly delta: number; readonly active: boolean } | null {
  if (typeof entry === "number" && Number.isFinite(entry)) {
    return { delta: entry, active: entry !== 0 };
  }
  if (!isRecord(entry)) {
    return null;
  }
  const delta = ownValue(entry, "delta");
  if (typeof delta !== "number" || !Number.isFinite(delta)) {
    return null;
  }
  const before = ownValue(entry, "before");
  const after = ownValue(entry, "after");
  const hasPositiveScale =
    (typeof before === "number" && Number.isFinite(before) && before > 0) ||
    (typeof after === "number" && Number.isFinite(after) && after > 0);
  return { delta, active: hasPositiveScale || delta !== 0 };
}

function readMetricDelta(
  delta: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  preferredKey?: string | null,
): number | null {
  if (preferredKey !== undefined) {
    if (preferredKey === null) {
      return null;
    }
    const entry = extractDeltaEntry(ownValue(delta, preferredKey));
    return entry === null ? null : entry.delta;
  }
  let fallback: number | null = null;
  for (const key of keys) {
    const entry = extractDeltaEntry(ownValue(delta, key));
    if (entry === null) {
      continue;
    }
    if (entry.active) {
      return entry.delta;
    }
    if (fallback === null) {
      fallback = entry.delta;
    }
  }
  return fallback;
}

/**
 * Extract a DPS delta from either a `what-if` `{ before, after, delta, deltaPct }`
 * table or a numeric delta map (e.g. `eval_node_paths`). When `preferredKey` is
 * pinned from baseline selection, only that exact key is consulted.
 */
export function readDpsDelta(
  delta: Readonly<Record<string, unknown>>,
  preferredKey?: string | null,
): number | null {
  return readMetricDelta(delta, DPS_METRIC_KEYS, preferredKey);
}

export function readEhpDelta(
  delta: Readonly<Record<string, unknown>>,
  preferredKey?: string | null,
): number | null {
  return readMetricDelta(delta, EHP_METRIC_KEYS, preferredKey);
}

function metricLoss(measurement: AblateMeasurement, metric: AblateMetric): number | null {
  const delta = metric === "dps" ? measurement.dpsDelta : measurement.ehpDelta;
  // A negative delta means the build lost that much, so the loss is its negation.
  if (delta === null) {
    return null;
  }
  return delta === 0 ? 0 : -delta;
}

function pct(loss: number | null, before: number | null): number | null {
  if (loss === null || before === null || before === 0) {
    return null;
  }
  const value = (loss / Math.abs(before)) * 100;
  return value === 0 ? 0 : value;
}

export interface RankOptions {
  readonly metric: AblateMetric;
  /** Build totals used for the percentage columns. */
  readonly beforeDps?: number | null | undefined;
  readonly beforeEhp?: number | null | undefined;
}

/**
 * Rank measured candidates by loss, largest first. Candidates with no value on
 * the chosen metric are returned in `skipped` instead of being ranked as zero.
 */
export function rankMeasurements(
  candidates: readonly AblateCandidate[],
  measurements: ReadonlyMap<string, AblateMeasurement>,
  options: RankOptions,
): {
  readonly rows: readonly AblateRow[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
} {
  const rows: AblateRow[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const candidate of candidates) {
    const measurement = measurements.get(candidate.id);
    if (measurement === undefined) {
      skipped.push({ id: candidate.id, reason: "not measured" });
      continue;
    }
    if (measurement.skippedReason !== undefined) {
      skipped.push({ id: candidate.id, reason: measurement.skippedReason });
      continue;
    }
    const loss = metricLoss(measurement, options.metric);
    if (loss === null) {
      skipped.push({
        id: candidate.id,
        reason: `no ${options.metric} stat reported by the engine`,
      });
      continue;
    }
    // A negative loss means removing the piece *increased* the metric (for
    // example a drawback lifted); it stays in the ranking with its sign.
    rows.push({
      id: candidate.id,
      kind: candidate.kind,
      label: candidate.label,
      ...(candidate.detail === undefined ? {} : { detail: candidate.detail }),
      loss,
      lossPct: pct(
        loss,
        options.metric === "dps" ? (options.beforeDps ?? null) : (options.beforeEhp ?? null),
      ),
      dps: measurement.dpsDelta,
      ehp: measurement.ehpDelta,
      dpsPct: pct(
        measurement.dpsDelta === null ? null : -measurement.dpsDelta,
        options.beforeDps ?? null,
      ),
      ehpPct: pct(
        measurement.ehpDelta === null ? null : -measurement.ehpDelta,
        options.beforeEhp ?? null,
      ),
      verified: measurement.verified,
      rank: 0,
      ...(measurement.ehpMonotonicityWarning !== undefined
        ? { ehpMonotonicityWarning: measurement.ehpMonotonicityWarning }
        : {}),
    });
  }
  // Largest real losses first. A negative loss means removing the piece made
  // the build better, so it sorts last instead of competing with real losses.
  rows.sort((a, b) => b.loss - a.loss);
  const ranked = rows.map((row, index) => ({ ...row, rank: index + 1 }));
  return { rows: ranked, skipped };
}

/**
 * Pair interaction over a sampled pool.
 *
 * `combos` holds the pairs to measure. `interaction = loss(both) - loss(a) - loss(b)`;
 * a **positive** value means the two hurt more together than the sum of their
 * parts, a negative one means they overlap.
 */
export function pairInteractions(
  pool: readonly AblateCandidate[],
  measurements: ReadonlyMap<string, AblateMeasurement>,
  pairMeasurements: ReadonlyMap<string, number>,
  metric: AblateMetric,
  pairs: number,
): readonly AblatePair[] {
  const out: AblatePair[] = [];
  if (pairs <= 0 || pool.length < 2) {
    return out;
  }
  const combos = pairCombinations(pool, pairs);
  for (const [a, b] of combos) {
    const both = pairMeasurements.get(`${a.id}+${b.id}`);
    const singleA = measurements.get(a.id);
    const singleB = measurements.get(b.id);
    if (both === undefined || singleA === undefined || singleB === undefined) {
      continue;
    }
    const lossA = metricLoss(singleA, metric);
    const lossB = metricLoss(singleB, metric);
    if (lossA === null || lossB === null) {
      continue;
    }
    out.push({
      a: a.id,
      b: b.id,
      labels: [a.label, b.label],
      interaction: both - lossA - lossB,
    });
  }
  out.sort((left, right) => Math.abs(right.interaction) - Math.abs(left.interaction));
  return out;
}

/** Deterministic pair sample: every `step`-th combination, `pairs` of them. */
export function pairCombinations(
  pool: readonly AblateCandidate[],
  pairs: number,
): readonly (readonly [AblateCandidate, AblateCandidate])[] {
  const combos: (readonly [AblateCandidate, AblateCandidate])[] = [];
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      const a = pool[i];
      const b = pool[j];
      if (a !== undefined && b !== undefined) {
        combos.push([a, b]);
      }
    }
  }
  if (combos.length <= pairs) {
    return combos;
  }
  const step = Math.max(1, Math.floor(combos.length / pairs));
  const sampled: (readonly [AblateCandidate, AblateCandidate])[] = [];
  for (let i = 0; i < combos.length && sampled.length < pairs; i += step) {
    const combo = combos[i];
    if (combo !== undefined) {
      sampled.push(combo);
    }
  }
  return sampled;
}

export function coverageOf(
  candidates: readonly AblateCandidate[],
  measurements: ReadonlyMap<string, AblateMeasurement>,
  skipped: readonly { readonly id: string }[],
): AblateCoverage {
  const byKind: Record<string, { evaluated: number; total: number }> = {};
  for (const candidate of candidates) {
    const bucket = byKind[candidate.kind] ?? { evaluated: 0, total: 0 };
    bucket.total += 1;
    if (measurements.has(candidate.id)) {
      bucket.evaluated += 1;
    }
    byKind[candidate.kind] = bucket;
  }
  return {
    evaluated: measurements.size,
    total: candidates.length,
    skipped: skipped.length,
    byKind,
  };
}

export interface HonestyFlags {
  readonly complete: boolean;
  readonly qualityComplete: boolean;
  readonly skippedRatio: number;
}

/** `complete` means every candidate was measured; `quality` adds zero skips. */
export function honestyFlags(
  candidates: readonly AblateCandidate[],
  measurements: ReadonlyMap<string, AblateMeasurement>,
  skipped: readonly { readonly id: string }[],
  skippedPairs: number,
): HonestyFlags {
  const complete = candidates.length > 0 && measurements.size === candidates.length;
  const skippedRatio = candidates.length === 0 ? 0 : skipped.length / candidates.length;
  return {
    complete,
    qualityComplete: complete && skipped.length === 0 && skippedPairs === 0,
    skippedRatio,
  };
}
