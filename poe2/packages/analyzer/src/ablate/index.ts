// SPDX-License-Identifier: GPL-3.0-only
/**
 * `pob2 ablate` orchestration: rank what the build would lose without each
 * contribution.
 *
 * Every measurement goes through `runWhatIf`, so the build is restored by the
 * same CoW transaction that proves `what-if` leaves no drift. A run that skips
 * more than half its candidates fails loudly instead of returning a ranking it
 * cannot stand behind.
 */
import { AppError, type BridgeTransport, GAME_ID, isRecord } from "@pob4agents/core";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import { runWhatIf } from "../what_if/what_if.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  workerStampOptions,
} from "../worker_adapter.js";
import {
  type AblateCandidate,
  type AblateKind,
  type AblateMetric,
  type AblateState,
  capCandidates,
  collectCandidates,
} from "./candidates.js";
import {
  type AblateMeasurement,
  type AblatePair,
  type AblateRow,
  coverageOf,
  honestyFlags,
  pairCombinations,
  pairInteractions,
  rankMeasurements,
  readDpsDelta,
  readEhpDelta,
} from "./rank.js";

/** Above this share of unmeasurable candidates the run is not a ranking. */
export const ABLATE_SKIP_RATIO_LIMIT = 0.5;

export interface AblateOptions {
  readonly kind?: AblateKind | "all" | undefined;
  readonly metric?: AblateMetric | undefined;
  readonly top?: number | undefined;
  readonly pairs?: number | undefined;
  readonly maxSingles?: number | undefined;
  readonly pairPool?: number | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface AblateReport extends VersionStampMeta {
  readonly ok: true;
  readonly game: "poe2";
  readonly mode: "ablate";
  readonly kind: AblateKind | "all";
  readonly metric: AblateMetric;
  readonly dryRun: boolean;
  readonly candidateCount: number;
  readonly evaluated: number;
  readonly skipped: number;
  readonly skippedCandidates: readonly { readonly id: string; readonly reason: string }[];
  readonly skippedPairs: number;
  readonly complete: boolean;
  readonly qualityComplete: boolean;
  readonly coverage: ReturnType<typeof coverageOf>;
  readonly baseline: { readonly dps: number | null; readonly ehp: number | null };
  readonly ranked: readonly AblateRow[];
  readonly rankedByKind: Readonly<Record<string, readonly AblateRow[]>>;
  readonly pairs: readonly AblatePair[];
  readonly limits: {
    readonly top: number;
    readonly pairs: number;
    readonly maxSingles: number | null;
    readonly pairPool: number;
  };
  readonly limitations: readonly string[];
}

function readStatsNumbers(stats: Readonly<Record<string, unknown>>): {
  dps: number | null;
  ehp: number | null;
} {
  return { dps: readDpsDelta(stats), ehp: readEhpDelta(stats) };
}

async function readState(worker: AnalyzerWorker, kind: AblateKind | "all"): Promise<AblateState> {
  const wanted = (target: AblateKind): boolean => kind === "all" || kind === target;
  const state: {
    treeState?: unknown;
    skills?: unknown;
    items?: unknown;
    config?: unknown;
  } = {};
  if (wanted("node")) {
    state.treeState = await worker.call("get_tree_state", {});
  }
  if (wanted("gem")) {
    state.skills = await worker.call("list_skills", {});
  }
  if (wanted("item")) {
    state.items = await worker.call("list_items", {});
  }
  if (wanted("config")) {
    state.config = await worker.call("list_config", {});
  }
  return state;
}

function measureFromDelta(
  delta: Readonly<Record<string, unknown>>,
  verified: boolean,
): AblateMeasurement {
  return {
    dpsDelta: readDpsDelta(delta),
    ehpDelta: readEhpDelta(delta),
    verified,
  };
}

function readDeltaMap(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

interface ResolvedAblateOptions {
  readonly kind: AblateKind | "all";
  readonly metric: AblateMetric;
  readonly top: number;
  readonly pairs: number;
  readonly maxSingles: number;
  readonly pairPool: number;
  readonly dryRun: boolean;
}

function optionsWithDefaults(options: AblateOptions): ResolvedAblateOptions {
  return {
    kind: options.kind ?? "node",
    metric: options.metric ?? "dps",
    top: options.top ?? 20,
    pairs: options.pairs ?? 0,
    maxSingles: options.maxSingles ?? 0,
    pairPool: options.pairPool ?? 0,
    dryRun: options.dryRun ?? false,
  };
}

export async function runAblate(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: AblateOptions = {},
): Promise<AblateReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const resolved = optionsWithDefaults(options);

  const state = await readState(worker, resolved.kind);
  const allCandidates = collectCandidates(resolved.kind, state);
  const candidates = capCandidates(allCandidates, resolved.maxSingles);
  const info = await fetchBuildInfoOrEmpty(worker);

  if (resolved.dryRun) {
    return attachVersionStamp(
      {
        ok: true as const,
        game: GAME_ID,
        mode: "ablate" as const,
        kind: resolved.kind,
        metric: resolved.metric,
        dryRun: true,
        candidateCount: allCandidates.length,
        evaluated: 0,
        skipped: 0,
        skippedCandidates: [],
        skippedPairs: 0,
        complete: false,
        qualityComplete: false,
        coverage: { evaluated: 0, total: allCandidates.length, skipped: 0, byKind: {} },
        baseline: { dps: null, ehp: null },
        ranked: [],
        rankedByKind: {},
        pairs: [],
        limits: {
          top: resolved.top,
          pairs: resolved.pairs,
          maxSingles: resolved.maxSingles > 0 ? resolved.maxSingles : null,
          pairPool: resolved.pairPool,
        },
        limitations: ["Dry run: candidates are listed, nothing was measured."],
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          kind: candidate.kind,
          label: candidate.label,
          ...(candidate.detail === undefined ? {} : { detail: candidate.detail }),
        })),
      },
      workerStampOptions(worker, info),
    );
  }

  const baselineStats = await worker.call("get_stats", {});
  const baselineRaw = isRecord(baselineStats.stats) ? baselineStats.stats : {};
  const baseline = readStatsNumbers(baselineRaw);

  const measurements = new Map<string, AblateMeasurement>();
  for (const candidate of candidates) {
    try {
      const res = await runWhatIf(worker, candidate.spec, { apply: false });
      measurements.set(
        candidate.id,
        measureFromDelta(readDeltaMap(res.delta), res.verified === true),
      );
    } catch (err) {
      measurements.set(candidate.id, {
        dpsDelta: null,
        ehpDelta: null,
        verified: false,
        skippedReason: err instanceof Error ? err.message : String(err),
      });
      // A rollback that failed can leave the build changed; every later row
      // would then be measured against the wrong baseline. Fail closed instead.
      const failureStats = await worker.call("get_stats", {});
      const drifted = readStatsNumbers(isRecord(failureStats.stats) ? failureStats.stats : {});
      if (drifted.dps !== baseline.dps || drifted.ehp !== baseline.ehp) {
        throw new AppError(
          "POE2-ABLATE-INCOMPLETE",
          "BridgeError",
          `The build no longer matches the baseline after measuring '${candidate.id}'; the ranking would be unreliable.`,
          {
            exitCode: 5,
            details: { candidate: candidate.id, baseline, after: drifted },
          },
        );
      }
    }
  }

  // Ranking uses the attempted set; completeness must answer for *every*
  // candidate, including the ones a cap left unmeasured.
  const { rows, skipped } = rankMeasurements(candidates, measurements, {
    metric: resolved.metric,
    beforeDps: baseline.dps,
    beforeEhp: baseline.ehp,
  });
  const capSkipped = allCandidates
    .filter((candidate) => !measurements.has(candidate.id))
    .map((candidate) => ({
      id: candidate.id,
      reason: "not measured: excluded by --max-singles",
    }));
  const allSkipped = [...skipped, ...capSkipped];
  const flags = honestyFlags(candidates, measurements, skipped, 0);
  if (flags.skippedRatio > ABLATE_SKIP_RATIO_LIMIT) {
    throw new AppError(
      "POE2-ABLATE-INCOMPLETE",
      "BridgeError",
      `ablate skipped ${skipped.length} of ${candidates.length} candidates (>${Math.round(
        ABLATE_SKIP_RATIO_LIMIT * 100,
      )}%); the ranking would be misleading. Run 'pob2 verify ...' on the failing entries first.`,
      {
        exitCode: 5,
        details: { skipped: skipped.slice(0, 10), evaluated: measurements.size },
      },
    );
  }

  const pairPool =
    resolved.pairPool > 0
      ? rows.slice(0, resolved.pairPool)
      : rows.slice(0, Math.max(resolved.pairs + 1, 2));
  const poolCandidates = pairPool
    .map((row) => candidates.find((candidate) => candidate.id === row.id))
    .filter((candidate): candidate is AblateCandidate => candidate !== undefined);
  const pairMeasurements = new Map<string, number>();
  let skippedPairs = 0;
  if (resolved.pairs > 0) {
    for (const [a, b] of pairCombinations(poolCandidates, resolved.pairs)) {
      try {
        const res = await runWhatIf(worker, { ops: [a.spec, b.spec] }, { apply: false });
        const measurement = measureFromDelta(readDeltaMap(res.delta), res.verified === true);
        const delta = resolved.metric === "dps" ? measurement.dpsDelta : measurement.ehpDelta;
        if (delta === null) {
          skippedPairs += 1;
        } else {
          // Stored as a positive loss, the convention rank.ts uses.
          pairMeasurements.set(`${a.id}+${b.id}`, -delta);
        }
      } catch {
        skippedPairs += 1;
      }
    }
  }
  const pairs = pairInteractions(
    poolCandidates,
    measurements,
    pairMeasurements,
    resolved.metric,
    resolved.pairs,
  );

  const rankedByKind: Record<string, readonly AblateRow[]> = {};
  for (const row of rows) {
    const bucket = rankedByKind[row.kind] ?? [];
    rankedByKind[row.kind] = [...bucket, row];
  }
  const coverage = coverageOf(allCandidates, measurements, allSkipped);
  const finalFlags = honestyFlags(allCandidates, measurements, allSkipped, skippedPairs);

  return attachVersionStamp(
    {
      ok: true as const,
      game: GAME_ID,
      mode: "ablate" as const,
      kind: resolved.kind,
      metric: resolved.metric,
      dryRun: false,
      candidateCount: allCandidates.length,
      evaluated: measurements.size,
      skipped: allSkipped.length,
      skippedCandidates: allSkipped,
      skippedPairs,
      complete: finalFlags.complete,
      qualityComplete: finalFlags.qualityComplete,
      coverage,
      baseline,
      ranked: rows.slice(0, resolved.top),
      rankedByKind,
      pairs,
      limits: {
        top: resolved.top,
        pairs: resolved.pairs,
        maxSingles: resolved.maxSingles > 0 ? resolved.maxSingles : null,
        pairPool: resolved.pairPool,
      },
      limitations: [
        "A node removal is a path contribution: the engine also drops nodes that become unreachable.",
        "A gem result measures disabling the gem inside its group, not deleting the group.",
        "complete=false means some candidates could not be measured; qualityComplete=false also counts skipped pairs.",
      ],
    },
    workerStampOptions(worker, info),
  );
}

export type { AblateCandidate, AblateKind, AblateMetric };
