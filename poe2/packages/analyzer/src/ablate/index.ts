// SPDX-License-Identifier: GPL-3.0-only
/**
 * `pob2 ablate` orchestration: rank what the build would lose without each
 * contribution.
 *
 * Passive-node ablation uses the zero-residue `eval_node_paths` batch kernel
 * (`mode: "remove"`) when available; gems, items, config switches, and fallback
 * node runs execute through CoW `runWhatIf` with early-stop protection. A run
 * that skips more than half its candidates fails loudly instead of returning a
 * ranking it cannot stand behind.
 */
import {
  AppError,
  type BridgeTransport,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  readStringOr,
} from "@pob4agents/core";
import type { UnsupportedModsAudit } from "@pob4agents/schema";
import { probeAndTriageRedText } from "../audit/red_text.js";
import { discoverRuntimeTreeTopology } from "../jewel/topology.js";
import { attachVersionStamp, type VersionStampMeta } from "../version_stamp.js";
import {
  type ShadowConfigOverrides,
  validateConfigOverridesRecord,
  withShadowConfigOverrides,
} from "../what_if/config_overrides.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  fetchBuildInfoOrEmpty,
  workerStampOptions,
} from "../worker_adapter.js";
import { annotateAblateBlindspots } from "./blindspots.js";
import {
  type AblateCandidate,
  type AblateKind,
  type AblateMetric,
  type AblateState,
  capCandidates,
  collectCandidates,
} from "./candidates.js";
import {
  ABLATE_EARLY_STOP_STREAK,
  canUseEvalNodePaths,
  evaluateCowCandidates,
  evaluateNodeCandidatesBatch,
  evaluatePairInteractions,
  readBaselineContext,
} from "./eval.js";
import {
  type AblateMeasurement,
  type AblatePair,
  type AblateRow,
  coverageOf,
  honestyFlags,
  pairInteractions,
  rankMeasurements,
} from "./rank.js";

/** Above this share of unmeasurable candidates the run is not a ranking. */
export const ABLATE_SKIP_RATIO_LIMIT = 0.5;

/** Default node cap when `eval_node_paths` is unavailable and serial CoW is used. */
export const DEFAULT_COW_NODE_MAX_SINGLES = 40;

export { ABLATE_EARLY_STOP_STREAK };

export interface AblateOptions {
  readonly kind?: AblateKind | "all" | undefined;
  readonly metric?: AblateMetric | undefined;
  readonly top?: number | undefined;
  readonly pairs?: number | undefined;
  readonly maxSingles?: number | undefined;
  readonly pairPool?: number | undefined;
  readonly dryRun?: boolean | undefined;
  readonly configOverrides?: ShadowConfigOverrides | undefined;
  /** Optional pre-computed red-text/unsimulated audit used to annotate 0-delta rows with `blindspotNote`. */
  readonly unsupportedMods?: UnsupportedModsAudit | undefined;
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
  readonly baseline: {
    readonly dps: number | null;
    readonly ehp: number | null;
    readonly dpsKey?: string | undefined;
  };
  readonly ranked: readonly AblateRow[];
  readonly rankedByKind: Readonly<Record<string, readonly AblateRow[]>>;
  readonly pairs: readonly AblatePair[];
  readonly limits: {
    readonly top: number;
    readonly pairs: number;
    readonly maxSingles: number | null;
    readonly pairPool: number;
  };
  readonly shadowConfig?: ShadowConfigOverrides | undefined;
  readonly shadowRestoreFallback?: string | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly limitations: readonly string[];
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

async function readState(
  worker: AnalyzerWorker,
  kind: AblateKind | "all",
  treeVersion: string | undefined,
  className: string | undefined,
  ascendClassName: string | undefined,
): Promise<AblateState> {
  const wanted = (target: AblateKind): boolean => kind === "all" || kind === target;
  const state: {
    treeState?: unknown;
    nodeMeta?: AblateState["nodeMeta"];
    skills?: unknown;
    items?: unknown;
    config?: unknown;
  } = {};
  if (wanted("node")) {
    state.treeState = await worker.call("get_tree_state", {});
    try {
      const topology = await discoverRuntimeTreeTopology(worker, {
        engineDir: worker.engineDir,
        treeVersion,
        className,
        ascendClassName,
      });
      if (topology.nodes.size > 0) {
        state.nodeMeta = topology.nodes;
      }
    } catch {
      // Fall back to raw node IDs when topology files/RPC are unavailable.
    }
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

function applyDefaultCowNodeCap(
  candidates: readonly AblateCandidate[],
  cap: number,
): { readonly kept: readonly AblateCandidate[]; readonly truncated: boolean } {
  let nodeCount = 0;
  let truncated = false;
  const kept: AblateCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.kind === "node") {
      if (nodeCount < cap) {
        kept.push(candidate);
        nodeCount += 1;
      } else {
        truncated = true;
      }
    } else {
      kept.push(candidate);
    }
  }
  return { kept, truncated };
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

function buildDryRunReport(
  worker: AnalyzerWorker,
  info: Readonly<Record<string, unknown>>,
  resolved: ResolvedAblateOptions,
  allCandidates: readonly AblateCandidate[],
  candidates: readonly AblateCandidate[],
): AblateReport {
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

function countMetricSuccesses(
  measurements: ReadonlyMap<string, AblateMeasurement>,
  metric: AblateMetric,
): number {
  let count = 0;
  for (const m of measurements.values()) {
    if (m.skippedReason !== undefined) {
      continue;
    }
    const delta = metric === "dps" ? m.dpsDelta : m.ehpDelta;
    if (delta !== null) {
      count += 1;
    }
  }
  return count;
}

function groupRankedByKind(
  rows: readonly AblateRow[],
): Readonly<Record<string, readonly AblateRow[]>> {
  const map = new Map<string, AblateRow[]>();
  for (const row of rows) {
    const bucket = map.get(row.kind) ?? [];
    bucket.push(row);
    map.set(row.kind, bucket);
  }
  return Object.fromEntries(map);
}

function buildAblateLimitations(params: {
  readonly usedBatchNodes: boolean;
  readonly appliedDefaultCowNodeCap: boolean;
  readonly evaluatedCount: number;
  readonly totalCandidates: number;
  readonly rows: readonly AblateRow[];
}): readonly string[] {
  const limitations: string[] = [
    params.usedBatchNodes
      ? "Passive node removals used eval_node_paths batch mode (isolated self contribution without dropping downstream path nodes)."
      : "A node removal is a path contribution: the engine also drops nodes that become unreachable.",
    "A gem result measures disabling the gem inside its group, not deleting the group.",
    "complete=false means some candidates could not be measured; qualityComplete=false also counts skipped pairs.",
  ];
  if (params.appliedDefaultCowNodeCap) {
    limitations.push(
      `Serial CoW fallback capped node evaluation to the top ${DEFAULT_COW_NODE_MAX_SINGLES} prioritized passive nodes (evaluated ${params.evaluatedCount} of ${params.totalCandidates}); pass --max-singles to override.`,
    );
  }
  const ehpJumpCount = params.rows.filter((r) => r.ehpMonotonicityWarning !== undefined).length;
  if (ehpJumpCount > 0) {
    limitations.push(
      `Detected ISS #2656 non-monotonic TotalEHP jump on ${ehpJumpCount} candidate(s); inspect row.ehpMonotonicityWarning before judging defensive impact.`,
    );
  }
  return limitations;
}

async function executeAblateOnWorker(
  activeWorker: AnalyzerWorker,
  params: {
    readonly resolved: ResolvedAblateOptions;
    readonly info: Readonly<Record<string, unknown>>;
    readonly treeVersion: string | undefined;
    readonly className: string | undefined;
    readonly ascendClassName: string | undefined;
    readonly shadowConfig: ShadowConfigOverrides | undefined;
    readonly excludedConfigKeys: ReadonlySet<string> | undefined;
    readonly precomputedUnsupportedMods: UnsupportedModsAudit | undefined;
  },
): Promise<AblateReport> {
  const {
    resolved,
    info,
    treeVersion,
    className,
    ascendClassName,
    shadowConfig,
    excludedConfigKeys,
    precomputedUnsupportedMods,
  } = params;
  const rawState = await readState(
    activeWorker,
    resolved.kind,
    treeVersion,
    className,
    ascendClassName,
  );
  const state: AblateState =
    excludedConfigKeys !== undefined ? { ...rawState, excludedConfigKeys } : rawState;
  const allCandidates = collectCandidates(resolved.kind, state);
  let candidates = capCandidates(allCandidates, resolved.maxSingles);

  if (resolved.dryRun) {
    return buildDryRunReport(activeWorker, info, resolved, allCandidates, candidates);
  }

  const baselineStats = await activeWorker.call("get_stats", {});
  const baselineRaw = isRecord(baselineStats.stats) ? baselineStats.stats : {};
  const baseline = readBaselineContext(baselineRaw);

  const measurements = new Map<string, AblateMeasurement>();
  const nodeSlice = candidates.filter((candidate) => candidate.kind === "node");
  let usedBatchNodes = false;
  let appliedDefaultCowNodeCap = false;

  if (nodeSlice.length > 0 && canUseEvalNodePaths(activeWorker, resolved.metric, baseline)) {
    usedBatchNodes = await evaluateNodeCandidatesBatch(
      activeWorker,
      nodeSlice,
      baseline,
      measurements,
    );
  }

  let cowCandidates: readonly AblateCandidate[];
  if (usedBatchNodes) {
    cowCandidates = candidates.filter((candidate) => candidate.kind !== "node");
  } else {
    if (resolved.maxSingles === 0 && nodeSlice.length > DEFAULT_COW_NODE_MAX_SINGLES) {
      const capped = applyDefaultCowNodeCap(candidates, DEFAULT_COW_NODE_MAX_SINGLES);
      candidates = capped.kept;
      appliedDefaultCowNodeCap = capped.truncated;
    }
    cowCandidates = candidates;
  }

  const priorSuccessCount = usedBatchNodes
    ? countMetricSuccesses(measurements, resolved.metric)
    : 0;
  await evaluateCowCandidates(
    activeWorker,
    cowCandidates,
    resolved.metric,
    baseline,
    measurements,
    priorSuccessCount,
  );

  // Ranking uses the attempted set; completeness must answer for *every*
  // candidate, including the ones a cap left unmeasured.
  const { rows: rawRows, skipped } = rankMeasurements(candidates, measurements, {
    metric: resolved.metric,
    beforeDps: baseline.dps.value,
    beforeEhp: baseline.ehp.value,
  });
  let unsupportedMods = precomputedUnsupportedMods;
  if (unsupportedMods === undefined && rawRows.some((row) => Math.abs(row.loss) < 1e-4)) {
    try {
      const probeRes = await probeAndTriageRedText(activeWorker);
      if (probeRes.probeOk) {
        unsupportedMods = probeRes.audit;
      }
    } catch {
      // Degrade cleanly on minimal mock workers without red_text_probe.
    }
  }
  const rows = annotateAblateBlindspots(rawRows, candidates, resolved.metric, unsupportedMods);
  const capReason = appliedDefaultCowNodeCap
    ? `not measured: excluded by default serial CoW node cap (${DEFAULT_COW_NODE_MAX_SINGLES}); pass --max-singles to override`
    : "not measured: excluded by --max-singles";
  const capSkipped = allCandidates
    .filter((candidate) => !measurements.has(candidate.id))
    .map((candidate) => ({
      id: candidate.id,
      reason: capReason,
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
  const { pairMeasurements, skippedPairs } = await evaluatePairInteractions(
    activeWorker,
    poolCandidates,
    resolved.pairs,
    resolved.metric,
    baseline,
    usedBatchNodes,
  );
  const pairs = pairInteractions(
    poolCandidates,
    measurements,
    pairMeasurements,
    resolved.metric,
    resolved.pairs,
  );

  const rankedByKind = groupRankedByKind(rows);
  const coverage = coverageOf(allCandidates, measurements, allSkipped);
  const finalFlags = honestyFlags(allCandidates, measurements, allSkipped, skippedPairs);
  const limitations = buildAblateLimitations({
    usedBatchNodes,
    appliedDefaultCowNodeCap,
    evaluatedCount: measurements.size,
    totalCandidates: allCandidates.length,
    rows,
  });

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
      baseline: {
        dps: baseline.dps.value,
        ehp: baseline.ehp.value,
        ...(baseline.dps.key !== null ? { dpsKey: baseline.dps.key } : {}),
      },
      ranked: rows.slice(0, resolved.top),
      rankedByKind,
      pairs,
      limits: {
        top: resolved.top,
        pairs: resolved.pairs,
        maxSingles:
          resolved.maxSingles > 0
            ? resolved.maxSingles
            : appliedDefaultCowNodeCap
              ? DEFAULT_COW_NODE_MAX_SINGLES
              : null,
        pairPool: resolved.pairPool,
      },
      ...(shadowConfig !== undefined ? { shadowConfig } : {}),
      limitations,
    },
    workerStampOptions(activeWorker, info),
  );
}

export async function runAblate(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: AblateOptions = {},
): Promise<AblateReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const resolved = optionsWithDefaults(options);
  const shadowConfig = validateConfigOverridesRecord(options.configOverrides, "--config", {
    allowCustomMods: false,
  });
  const excludedConfigKeys =
    shadowConfig !== undefined ? new Set<string>(Object.keys(shadowConfig)) : undefined;

  const info = await fetchBuildInfoOrEmpty(worker);
  const treeVersion = readStringOr(info, "treeVersion").trim() || undefined;
  const className = readStringOr(info, "className").trim() || undefined;
  const ascendClassName = readStringOr(info, "ascendClassName").trim() || undefined;
  const runParams = {
    resolved,
    info,
    treeVersion,
    className,
    ascendClassName,
    shadowConfig,
    excludedConfigKeys,
    precomputedUnsupportedMods: options.unsupportedMods,
  };

  if (shadowConfig !== undefined && !resolved.dryRun) {
    const shadowRun = await withShadowConfigOverrides(worker, shadowConfig, (w) =>
      executeAblateOnWorker(w, runParams),
    );
    if (!shadowRun.shadowVerified) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        "Shadow --config restore verification failed after ablate; build slot state may have drifted.",
        {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
          details: {
            shadowConfig,
            ...(shadowRun.shadowRestoreFallback !== undefined
              ? { shadowRestoreFallback: shadowRun.shadowRestoreFallback }
              : {}),
          },
        },
      );
    }
    if (shadowRun.shadowRestoreFallback !== undefined) {
      const fallbackWarning = `[shadow-config-restore-fallback] ${shadowRun.shadowRestoreFallback}`;
      return {
        ...shadowRun.result,
        shadowRestoreFallback: shadowRun.shadowRestoreFallback,
        warnings: [...(shadowRun.result.warnings ?? []), fallbackWarning],
      };
    }
    return shadowRun.result;
  }
  return executeAblateOnWorker(worker, runParams);
}

export type { AblateCandidate, AblateKind, AblateMetric };
