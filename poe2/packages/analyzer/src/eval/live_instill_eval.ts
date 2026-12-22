// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID } from "@pob4agents/core";
import { classifyImmutableItemFlagLine, detectImmutableItemFlag } from "@pob4agents/game-data";
import { callEvalUnallocatedNotables } from "@pob4agents/lua-bridge";
import {
  applyAnointToAmuletRaw,
  computeParetoFrontier,
  extractExistingAnoint,
  formatOrderedRecipe,
  type InstillRecipe,
  type PriceLookup,
  priceInstillRecipe,
  type RankedCandidate,
  type RuneInstillCatalog,
  scoreStatLinesOffline,
} from "@pob4agents/solvers";
import type { RuntimeTreeTopology } from "../jewel/topology.js";
import { resolveLockedNodeIdsForWorker } from "../tree/unlock_guard.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readNumberArray,
  roundTo,
} from "../worker_adapter.js";
import type { LiveParetoRankingReport } from "./live_eval.js";
import {
  evalItemRawMetricAndEhpDeltasLive,
  findEquippedSlotRaw,
  readMetricAndEhp,
} from "./live_eval_core.js";

const ALLOCATES_LINE_RE = /^(?:\{[^}]+\})*allocates\s+(.+)$/i;
const IMPLICITS_RE = /^Implicits:\s*(\d+)\s*$/i;
const CONCRETE_INSTILL_METRICS: ReadonlyMap<string, string> = new Map([
  ["totaldps", "TotalDPS"],
  ["life", "Life"],
  ["energyshield", "EnergyShield"],
  ["armour", "Armour"],
  ["evasion", "Evasion"],
  ["spirit", "Spirit"],
]);

export interface EvaluateInstillsLiveOptions {
  readonly catalog: RuneInstillCatalog;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly topLiveEval?: number | undefined;
  readonly ignoreCorrupted?: boolean | undefined;
  readonly priceBook?: PriceLookup | undefined;
  readonly engineDir?: string | undefined;
  readonly topologyOverride?: RuntimeTreeTopology | undefined;
}

interface PricedInstillEntry {
  readonly instill: InstillRecipe;
  readonly costEx: number;
  readonly priceSource: string;
  readonly displayEn: string;
  readonly displayZh: string;
}

function stripImmutableFlagsForHypothetical(rawText: string): string {
  return rawText
    .split(/\r?\n/)
    .filter((ln) => classifyImmutableItemFlagLine(ln) === null)
    .join("\n");
}

function stripAnointFromAmuletRaw(rawText: string): {
  readonly unanointedRaw: string;
  readonly existingAnoint: string | null;
} {
  const existing = extractExistingAnoint(rawText);
  if (existing === null) {
    return { unanointedRaw: rawText, existingAnoint: null };
  }
  const lines = rawText.split(/\r?\n/);
  const impIdx = lines.findIndex((ln) => IMPLICITS_RE.test(ln.trim()));
  let removedImplicit = false;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i] ?? "";
    if (ALLOCATES_LINE_RE.test(ln.trim())) {
      if (impIdx >= 0 && i > impIdx) {
        removedImplicit = true;
      }
      continue;
    }
    out.push(ln);
  }
  if (removedImplicit && impIdx >= 0) {
    const m = IMPLICITS_RE.exec((out[impIdx] ?? "").trim());
    if (m?.[1] !== undefined) {
      out[impIdx] = `Implicits: ${Math.max(0, Number.parseInt(m[1], 10) - 1)}`;
    }
  }
  return { unanointedRaw: out.join("\n"), existingAnoint: existing };
}

function scoreInstillsOfflineFallback(
  pool: readonly PricedInstillEntry[],
  metric: string,
): RankedCandidate[] {
  return pool.map((p) => {
    const gain = scoreStatLinesOffline(p.instill.stats, metric);
    return {
      name: p.instill.name,
      zhCn: p.instill.zhCn,
      costEx: p.costEx,
      gain: roundTo(gain, 4),
      gainPct: roundTo(gain, 4),
      efficiencyPerEx: roundTo(gain / p.costEx, 4),
      priceSource: p.priceSource,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        nodeId: p.instill.nodeId,
        orderedRecipe: p.instill.recipe,
        orderedDisplayEn: p.displayEn,
        orderedDisplayZh: p.displayZh,
        stats: p.instill.stats,
      },
    };
  });
}

function evaluateCurrentAnointStatus(
  existingAnoint: string | null,
  metric: string,
  candidates: readonly RankedCandidate[],
  pf: ReturnType<typeof computeParetoFrontier>,
  warnings: string[],
): "optimal" | "upgrade_available" | "unanointed" | undefined {
  if (existingAnoint === null) {
    return "unanointed";
  }
  if (candidates.length === 0) {
    return undefined;
  }
  const bestNet = pf.ranked[0];
  if (pf.bisAnchor === null || bestNet === undefined || bestNet.gain <= 0) {
    const bestDesc =
      bestNet !== undefined
        ? `${bestNet.name} (${bestNet.gain >= 0 ? "+" : ""}${bestNet.gain.toFixed(2)} / ${bestNet.gainPct >= 0 ? "+" : ""}${bestNet.gainPct.toFixed(2)}%)`
        : "0";
    warnings.push(
      `[current-anoint-optimal] Current amulet anoint '${existingAnoint}' outperforms or matches all ${candidates.length} evaluated candidate(s) (best net delta: ${bestDesc}); keep '${existingAnoint}'.`,
    );
    return "optimal";
  }
  const bestEhpPct = bestNet.deltaEhpPct ?? 0;
  if (bestNet.gainPct < 1.0 && bestEhpPct <= -5.0) {
    warnings.push(
      `[instill-ehp-tradeoff] Top ${metric} candidate '${bestNet.name}' yields only +${bestNet.gainPct.toFixed(2)}% net ${metric} vs current '${existingAnoint}' while losing ${Math.abs(bestEhpPct).toFixed(1)}% TotalEHP (${(bestNet.deltaEhp ?? 0).toFixed(0)} EHP); keep '${existingAnoint}' unless intentionally trading defence.`,
    );
  }
  return "upgrade_available";
}

const MIN_EXACT_VERIFY_TOP = 25;

function mapNotableBatchToCandidates(params: {
  readonly evalPool: readonly PricedInstillEntry[];
  readonly res: Awaited<ReturnType<typeof callEvalUnallocatedNotables>>;
  readonly metricLow: string;
  readonly extraMetricKey: string | undefined;
  readonly existingAnoint: string | null;
}): RankedCandidate[] {
  const byNodeId = new Map(params.res.nodes.map((n) => [n.id, n]));
  const unDps = params.res.replacedBaseDps ?? params.res.baseDps;
  const unEhp = params.res.replacedBaseEhp ?? params.res.baseEhp;
  const unMetric = params.res.replacedBaseMetric ?? params.res.baseMetric ?? 0;
  const candidates: RankedCandidate[] = [];

  for (const entry of params.evalPool) {
    const row = byNodeId.get(entry.instill.nodeId);
    if (row === undefined) {
      continue;
    }
    let gainVsEq: number;
    let gainPctEq: number;
    let gainVsUn: number;
    let gainPctUn: number;

    if (params.metricLow === "balanced") {
      const dpsPctUn = unDps > 1e-9 ? ((row.dps - unDps) / unDps) * 100 : 0;
      const ehpPctUn = unEhp > 1e-9 ? ((row.ehp - unEhp) / unEhp) * 100 : 0;
      gainVsEq = row.dpsPct + 0.6 * row.ehpPct;
      gainPctEq = roundTo(gainVsEq, 3);
      gainVsUn = dpsPctUn + 0.6 * ehpPctUn;
      gainPctUn = roundTo(gainVsUn, 3);
    } else if (params.metricLow === "totalehp" || params.metricLow === "ehp") {
      gainVsEq = row.ehpDelta;
      gainPctEq = roundTo(row.ehpPct, 3);
      gainVsUn = row.ehp - unEhp;
      gainPctUn = unEhp > 1e-9 ? roundTo((gainVsUn / unEhp) * 100, 3) : 0;
    } else if (params.extraMetricKey !== undefined) {
      const val = row.metric ?? 0;
      gainVsEq = row.metricDelta ?? 0;
      gainPctEq = roundTo(row.metricPct ?? 0, 3);
      gainVsUn = val - unMetric;
      gainPctUn = unMetric > 1e-9 ? roundTo((gainVsUn / unMetric) * 100, 3) : 0;
    } else {
      gainVsEq = row.dpsDelta;
      gainPctEq = roundTo(row.dpsPct, 3);
      gainVsUn = row.dps - unDps;
      gainPctUn = unDps > 1e-9 ? roundTo((gainVsUn / unDps) * 100, 3) : 0;
    }

    const deltaEhp = roundTo(row.ehpDelta, 2);
    const deltaEhpPct = roundTo(row.ehpPct, 2);
    const topGain = params.existingAnoint !== null ? gainVsEq : gainVsUn;
    const topGainPct = params.existingAnoint !== null ? gainPctEq : gainPctUn;

    candidates.push({
      name: entry.instill.name,
      zhCn: entry.instill.zhCn,
      costEx: entry.costEx,
      gain: roundTo(topGain, 4),
      gainPct: topGainPct,
      efficiencyPerEx: roundTo(topGain / entry.costEx, 4),
      deltaEhp,
      deltaEhpPct,
      priceSource: entry.priceSource,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        nodeId: entry.instill.nodeId,
        orderedRecipe: entry.instill.recipe,
        orderedDisplayEn: entry.displayEn,
        orderedDisplayZh: entry.displayZh,
        stats: entry.instill.stats,
        existingAnoint: params.existingAnoint,
        gainVsEquipped: roundTo(gainVsEq, 4),
        gainPctVsEquipped: gainPctEq,
        gainVsUnanointed: roundTo(gainVsUn, 4),
        gainPctVsUnanointed: gainPctUn,
        deltaDpsPct: roundTo(row.dpsPct, 3),
        deltaEhp,
        deltaEhpPct,
      },
    });
  }
  return candidates;
}

function collectExactVerifyNodeIds(
  candidates: readonly RankedCandidate[],
  shortlistFloor: number,
): Set<number> {
  const pf = computeParetoFrontier(candidates);
  const keep = new Set<number>();
  const addNodeId = (c: RankedCandidate): void => {
    const rawId = c.details.nodeId;
    if (typeof rawId === "number" && Number.isFinite(rawId)) {
      keep.add(Math.trunc(rawId));
    }
  };
  for (const c of pf.ranked.slice(0, shortlistFloor)) {
    addNodeId(c);
  }
  for (const c of pf.paretoFrontier) {
    addNodeId(c);
  }
  if (pf.bisAnchor !== null) addNodeId(pf.bisAnchor);
  if (pf.budgetChampion !== null) addNodeId(pf.budgetChampion);
  return keep;
}

async function evalInstillsViaLuaNotableBatch(params: {
  readonly worker: AnalyzerWorker;
  readonly evalPool: readonly PricedInstillEntry[];
  readonly metric: string;
  readonly limit: number;
  readonly existingAnoint: string | null;
  readonly unanointedRaw: string;
  readonly warnings: string[];
}): Promise<RankedCandidate[]> {
  if (params.evalPool.length === 0) {
    return [];
  }
  const metricLow = params.metric.trim().toLowerCase();
  const extraMetricKey = CONCRETE_INSTILL_METRICS.get(metricLow);
  const needsEhpForRank =
    metricLow === "totalehp" || metricLow === "ehp" || metricLow === "balanced";
  const shortlistFloor = Math.max(MIN_EXACT_VERIFY_TOP, params.limit);
  const useTwoPassFastScreen = !needsEhpForRank && params.evalPool.length > shortlistFloor;

  const baseReq = {
    includeKeystones: false,
    useFullDPS: metricLow === "fulldps",
    skipTranslate: true,
    ...(extraMetricKey !== undefined ? { metric: extraMetricKey } : {}),
    ...(params.existingAnoint !== null
      ? { replaceSlotName: "Amulet", replaceItemRaw: params.unanointedRaw }
      : {}),
  };

  const pass1Res = await callEvalUnallocatedNotables(
    params.worker,
    {
      ...baseReq,
      nodeIds: params.evalPool.map((p) => p.instill.nodeId),
      ...(useTwoPassFastScreen ? { skipEHP: true } : {}),
    },
    90_000,
  );
  if (pass1Res.errorCount > 0) {
    params.warnings.push(
      `[live-eval-degraded] eval_unallocated_notables(${params.metric}) skipped ${pass1Res.errorCount} candidate(s) due to calculation errors.`,
    );
  }

  const pass1Candidates = mapNotableBatchToCandidates({
    evalPool: params.evalPool,
    res: pass1Res,
    metricLow,
    extraMetricKey,
    existingAnoint: params.existingAnoint,
  });

  if (!useTwoPassFastScreen || pass1Candidates.length === 0) {
    return pass1Candidates;
  }

  const verifyIds = collectExactVerifyNodeIds(pass1Candidates, shortlistFloor);
  const verifyPool = params.evalPool.filter((entry) => verifyIds.has(entry.instill.nodeId));
  if (verifyPool.length === 0) {
    return pass1Candidates;
  }

  const pass2Res = await callEvalUnallocatedNotables(
    params.worker,
    {
      ...baseReq,
      nodeIds: verifyPool.map((p) => p.instill.nodeId),
    },
    60_000,
  );
  if (pass2Res.errorCount > 0) {
    params.warnings.push(
      `[live-eval-degraded] eval_unallocated_notables(${params.metric}) exact verification skipped ${pass2Res.errorCount} shortlisted candidate(s).`,
    );
  }
  const verifiedCandidates = mapNotableBatchToCandidates({
    evalPool: verifyPool,
    res: pass2Res,
    metricLow,
    extraMetricKey,
    existingAnoint: params.existingAnoint,
  });
  const verifiedByNodeId = new Map<number, RankedCandidate>();
  for (const cand of verifiedCandidates) {
    const rawId = cand.details.nodeId;
    if (typeof rawId === "number" && Number.isFinite(rawId)) {
      verifiedByNodeId.set(Math.trunc(rawId), cand);
    }
  }
  return pass1Candidates.map((cand) => {
    const rawId = cand.details.nodeId;
    if (typeof rawId === "number" && Number.isFinite(rawId)) {
      return verifiedByNodeId.get(Math.trunc(rawId)) ?? cand;
    }
    return cand;
  });
}

async function evalInstillsViaLegacyTooltip(params: {
  readonly worker: AnalyzerWorker;
  readonly evalPool: readonly PricedInstillEntry[];
  readonly amuletRaw: string;
  readonly unanointedRaw: string;
  readonly existingAnoint: string | null;
  readonly metric: string;
  readonly topLiveEval?: number | undefined;
  readonly warnings: string[];
}): Promise<RankedCandidate[]> {
  const kLimit = Math.max(1, params.topLiveEval ?? 20);
  const prescored = params.evalPool
    .map((p) => {
      const sc = scoreStatLinesOffline(p.instill.stats, params.metric);
      return { ...p, sc, eff: sc / Math.max(0.05, p.costEx) };
    })
    .sort((a, b) => b.sc - a.sc || b.eff - a.eff || a.costEx - b.costEx)
    .slice(0, kLimit);

  const baselinePair = await readMetricAndEhp(params.worker, params.metric);
  const equippedBaseline = baselinePair.metricValue;
  const equippedEhpBaseline = baselinePair.totalEhp;

  const validPairs: Array<{
    readonly entry: (typeof prescored)[number];
    readonly mutated: string;
  }> = [];
  for (const entry of prescored) {
    const applied = applyAnointToAmuletRaw(params.amuletRaw, entry.instill.name);
    if (!applied.ok) {
      params.warnings.push(applied.error.message);
      break;
    }
    validPairs.push({ entry, mutated: applied.value });
  }

  const batchRaws =
    params.existingAnoint !== null && validPairs.length > 0
      ? [params.unanointedRaw, ...validPairs.map((p) => p.mutated)]
      : validPairs.map((p) => p.mutated);

  const rawDeltas = await evalItemRawMetricAndEhpDeltasLive(
    params.worker,
    "Amulet",
    batchRaws,
    params.metric,
    equippedBaseline,
    equippedEhpBaseline,
    params.warnings,
  );

  const deltaUnanointed =
    params.existingAnoint !== null && rawDeltas.length > 0 ? (rawDeltas[0]?.delta ?? 0) : 0;
  const candDeltas =
    params.existingAnoint !== null && rawDeltas.length > 0 ? rawDeltas.slice(1) : rawDeltas;
  const unanointedBaseline = equippedBaseline + deltaUnanointed;

  const candidates: RankedCandidate[] = [];
  for (let i = 0; i < validPairs.length; i += 1) {
    const pair = validPairs[i];
    if (pair === undefined) continue;
    const gainVsEq = candDeltas[i]?.delta ?? 0;
    const deltaEhpRaw = candDeltas[i]?.deltaEhp ?? 0;
    const gainVsUn = gainVsEq - deltaUnanointed;
    const gainPctEq = equippedBaseline > 0 ? roundTo((gainVsEq / equippedBaseline) * 100, 3) : 0;
    const gainPctUn =
      unanointedBaseline > 0 ? roundTo((gainVsUn / unanointedBaseline) * 100, 3) : 0;
    const deltaEhp = roundTo(deltaEhpRaw, 2);
    const deltaEhpPct =
      equippedEhpBaseline > 0 ? roundTo((deltaEhpRaw / equippedEhpBaseline) * 100, 2) : 0;
    const topGain = params.existingAnoint !== null ? gainVsEq : gainVsUn;
    const topGainPct = params.existingAnoint !== null ? gainPctEq : gainPctUn;
    candidates.push({
      name: pair.entry.instill.name,
      zhCn: pair.entry.instill.zhCn,
      costEx: pair.entry.costEx,
      gain: roundTo(topGain, 4),
      gainPct: topGainPct,
      efficiencyPerEx: roundTo(topGain / pair.entry.costEx, 4),
      deltaEhp,
      deltaEhpPct,
      priceSource: pair.entry.priceSource,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        nodeId: pair.entry.instill.nodeId,
        orderedRecipe: pair.entry.instill.recipe,
        orderedDisplayEn: pair.entry.displayEn,
        orderedDisplayZh: pair.entry.displayZh,
        stats: pair.entry.instill.stats,
        existingAnoint: params.existingAnoint,
        gainVsEquipped: roundTo(gainVsEq, 4),
        gainPctVsEquipped: gainPctEq,
        gainVsUnanointed: roundTo(gainVsUn, 4),
        gainPctVsUnanointed: gainPctUn,
        deltaEhp,
        deltaEhpPct,
      },
    });
  }
  return candidates;
}

export async function evaluateInstillsLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateInstillsLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = options.metric ?? "CombinedDPS";
  const warnings: string[] = [];

  const pricedPool: PricedInstillEntry[] = [];
  for (const inst of options.catalog.instills) {
    const priced = priceInstillRecipe(inst, options.catalog, options.priceBook);
    if (!priced.ok) {
      warnings.push(priced.error.message);
      continue;
    }
    if (options.maxBudgetEx !== undefined && priced.value.totalCostEx > options.maxBudgetEx) {
      continue;
    }
    const enFmt = formatOrderedRecipe(inst.recipe, options.catalog, "en");
    const zhFmt = formatOrderedRecipe(inst.recipe, options.catalog, "zh-CN");
    pricedPool.push({
      instill: inst,
      costEx: priced.value.totalCostEx,
      priceSource: priced.value.priceSources.join(","),
      displayEn: enFmt.ok ? enFmt.value : inst.recipe.join(" -> "),
      displayZh: zhFmt.ok ? zhFmt.value : inst.recipe.join(" -> "),
    });
  }

  const equippedAm = await findEquippedSlotRaw(worker, "Amulet");
  if (equippedAm.rawText.trim().length === 0) {
    return {
      game: GAME_ID,
      kind: "instill",
      metric,
      evaluatedCount: 0,
      bisAnchor: null,
      budgetChampion: null,
      paretoFrontier: [],
      topCandidates: [],
      warnings: ["No equipped Amulet found for live instillation evaluation."],
      evalMode: "live_cow",
    };
  }

  const { unanointedRaw, existingAnoint } = stripAnointFromAmuletRaw(equippedAm.rawText);
  const immutableReason = detectImmutableItemFlag(equippedAm.rawText);
  let hypothetical = false;
  if (immutableReason !== null) {
    if (options.ignoreCorrupted !== true) {
      return {
        game: GAME_ID,
        kind: "instill",
        metric,
        evaluatedCount: 0,
        bisAnchor: null,
        budgetChampion: null,
        paretoFrontier: [],
        topCandidates: [],
        warnings: [
          `Cannot instill amulet: item is ${immutableReason}. Re-run with --ignore-corrupted to evaluate a hypothetical replacement amulet.`,
        ],
        evalMode: "live_cow",
        currentAnoint: existingAnoint,
      };
    }
    hypothetical = true;
    warnings.push(
      `[hypothetical] Current equipped Amulet is ${immutableReason} and cannot be instilled directly; ranking below is hypothetical for a replacement amulet.`,
    );
  }

  let allocIds = new Set<number>();
  try {
    const ts = await worker.call("get_tree_state", {});
    allocIds = new Set(readNumberArray(ts, "allocatedNodes").map((n) => Math.trunc(n)));
  } catch {
    allocIds = new Set();
  }

  const lockedIds = await resolveLockedNodeIdsForWorker(worker, {
    allocatedNodeIds: allocIds,
    engineDir: options.engineDir ?? worker.engineDir,
    topologyOverride: options.topologyOverride,
  });

  const unlockedPool = pricedPool.filter((p) => !lockedIds.has(p.instill.nodeId));
  const filteredPool = unlockedPool.filter((p) => !allocIds.has(p.instill.nodeId));
  const activePool = filteredPool.length > 0 ? filteredPool : unlockedPool;
  const evalTargets =
    existingAnoint === null
      ? activePool
      : activePool.filter(
          (p) => p.instill.name.trim().toLowerCase() !== existingAnoint.trim().toLowerCase(),
        );

  let evalMode: "live_cow" | "offline_heuristic" = "live_cow";
  let candidates: RankedCandidate[] = [];
  let usedFullLuaBatch = false;

  try {
    const effectiveUnanointedRaw = hypothetical
      ? stripImmutableFlagsForHypothetical(unanointedRaw)
      : unanointedRaw;
    if (worker.getCaps().evalUnallocatedNotables === true) {
      candidates = await evalInstillsViaLuaNotableBatch({
        worker,
        evalPool: evalTargets,
        metric,
        limit: Math.max(1, options.limit ?? 15),
        existingAnoint,
        unanointedRaw: effectiveUnanointedRaw,
        warnings,
      });
      usedFullLuaBatch = true;
    } else {
      const effectiveAmuletRaw = hypothetical
        ? stripImmutableFlagsForHypothetical(equippedAm.rawText)
        : equippedAm.rawText;
      candidates = await evalInstillsViaLegacyTooltip({
        worker,
        evalPool: evalTargets,
        amuletRaw: effectiveAmuletRaw,
        unanointedRaw: effectiveUnanointedRaw,
        existingAnoint,
        metric,
        topLiveEval: options.topLiveEval,
        warnings,
      });
    }
  } catch (error) {
    evalMode = "offline_heuristic";
    warnings.push(
      `[live-eval-degraded] Live CoW instillation evaluation failed (${error instanceof Error ? error.message : String(error)}); fell back to offline heuristic scoring.`,
    );
    candidates = scoreInstillsOfflineFallback(activePool, metric);
  }

  const pf = computeParetoFrontier(candidates);
  const currentAnointStatus =
    evalMode === "live_cow"
      ? evaluateCurrentAnointStatus(existingAnoint, metric, candidates, pf, warnings)
      : undefined;
  return {
    game: GAME_ID,
    kind: "instill",
    metric,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, options.limit ?? 15)),
    warnings,
    evalMode,
    shortlistedFrom: evalMode === "live_cow" && !usedFullLuaBatch ? activePool.length : undefined,
    ...(hypothetical ? { hypothetical: true as const } : {}),
    currentAnoint: existingAnoint,
    ...(currentAnointStatus !== undefined ? { currentAnointStatus } : {}),
  };
}
