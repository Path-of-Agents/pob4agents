// SPDX-License-Identifier: GPL-3.0-only
/**
 * Ranking and honesty bookkeeping for `pob2 ablate`.
 *
 * A measurement is one candidate's cost to the build: how much DPS or EHP the
 * build loses without it. Ranking, pair interaction and the completeness flags
 * are pure so the arithmetic can be tested without an engine.
 */
import type { AblateCandidate, AblateKind, AblateMetric } from "./candidates.js";

/** One measured candidate. `null` means the engine reported no such stat. */
export interface AblateMeasurement {
  readonly dpsDelta: number | null;
  readonly ehpDelta: number | null;
  /** Whether the CoW rollback was proven drift-free for this measurement. */
  readonly verified: boolean;
  /** Set when the measurement could not be taken. */
  readonly skippedReason?: string | undefined;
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
];

export const EHP_METRIC_KEYS: readonly string[] = ["TotalEHP"];

/** Pick the first present DPS stat from a what-if delta table. */
export function readDpsDelta(delta: Readonly<Record<string, unknown>>): number | null {
  for (const key of DPS_METRIC_KEYS) {
    const entry = delta[key];
    if (typeof entry === "number" && Number.isFinite(entry)) {
      return entry;
    }
  }
  return null;
}

export function readEhpDelta(delta: Readonly<Record<string, unknown>>): number | null {
  for (const key of EHP_METRIC_KEYS) {
    const entry = delta[key];
    if (typeof entry === "number" && Number.isFinite(entry)) {
      return entry;
    }
  }
  return null;
}

function metricLoss(measurement: AblateMeasurement, metric: AblateMetric): number | null {
  const delta = metric === "dps" ? measurement.dpsDelta : measurement.ehpDelta;
  // A negative delta means the build lost that much, so the loss is its negation.
  return delta === null ? null : -delta;
}

function pct(loss: number | null, before: number | null): number | null {
  if (loss === null || before === null || before === 0) {
    return null;
  }
  return (loss / Math.abs(before)) * 100;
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
