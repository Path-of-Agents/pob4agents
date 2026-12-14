// SPDX-License-Identifier: GPL-3.0-only
import {
  type BridgeTransport,
  GAME_ID,
  normalizePoe2EquipmentSlot,
  readStringOr,
} from "@pob4agents/core";
import {
  applyAnointToAmuletRaw,
  applyRunesToItemRaw,
  computeParetoFrontier,
  eligibleRunesForItem,
  extractExistingAnoint,
  formatOrderedRecipe,
  type InstillRecipe,
  type ParetoRankingReport,
  type PriceLookup,
  priceInstillRecipe,
  type RankedCandidate,
  type RuneEntry,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  resolveRunePriceEx,
  scoreStatLinesOffline,
  socketEffectMultiplier,
} from "@pob4agents/solvers";
import type { RuntimeTreeTopology } from "../jewel/topology.js";
import { resolveLockedNodeIdsForWorker } from "../tree/unlock_guard.js";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readNumberArray,
  roundTo,
} from "../worker_adapter.js";
import {
  evalItemRawDeltasLive,
  evalItemRawMetricAndEhpDeltasLive,
  findEquippedSlotRaw,
  readMetricAndEhp,
  readMetricValue,
} from "./live_eval_core.js";

export {
  type BuildProfile,
  evalItemRawDeltasLive,
  extractBuildProfile,
  findEquippedSlotRaw,
  parseTooltipMetricDelta,
  readMetricValue,
} from "./live_eval_core.js";

const ALLOCATES_LINE_RE = /^(?:\{[^}]+\})*allocates\s+(.+)$/i;
const IMPLICITS_RE = /^Implicits:\s*(\d+)\s*$/i;

export interface LiveParetoRankingReport extends ParetoRankingReport {
  readonly game: "poe2";
  readonly evalMode: "live_cow" | "offline_heuristic";
  readonly shortlistedFrom?: number | undefined;
  readonly slot?: string | undefined;
  readonly itemType?: string | undefined;
  readonly replaceableSocketCount?: number | undefined;
  readonly lockedSockets?: readonly string[] | undefined;
  readonly currentAnoint?: string | null | undefined;
  readonly currentAnointStatus?: "optimal" | "upgrade_available" | "unanointed" | undefined;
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

export interface EvaluateRunesLiveOptions {
  readonly catalog: RuneInstillCatalog;
  readonly slot?: string | undefined;
  readonly itemType?: string | undefined;
  readonly rawItemText?: string | undefined;
  readonly baseName?: string | undefined;
  readonly charLevel?: number | undefined;
  readonly isShaman?: boolean | undefined;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly topLiveEval?: number | undefined;
  readonly includeSocketBound?: boolean | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

function buildEmptyRuneRankingReport(opts: {
  readonly metric: string;
  readonly slotName: string;
  readonly itemType: string;
  readonly warning: string;
  readonly lockedSockets: readonly string[];
}): LiveParetoRankingReport {
  return {
    game: GAME_ID,
    kind: "rune",
    metric: opts.metric,
    evaluatedCount: 0,
    bisAnchor: null,
    budgetChampion: null,
    paretoFrontier: [],
    topCandidates: [],
    warnings: [opts.warning],
    evalMode: "live_cow",
    slot: opts.slotName,
    itemType: opts.itemType || undefined,
    replaceableSocketCount: 0,
    ...(opts.lockedSockets.length > 0 ? { lockedSockets: opts.lockedSockets } : {}),
  };
}

export async function evaluateRunesLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateRunesLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const slotName = normalizePoe2EquipmentSlot(options.slot ?? "Body Armour", { command: "rune" });
  const metric = options.metric ?? "CombinedDPS";
  const warnings: string[] = [];

  let rawItemText = options.rawItemText ?? "";
  let itemType = options.itemType ?? "";
  let baseName = options.baseName ?? "";
  if (rawItemText.length === 0) {
    const equipped = await findEquippedSlotRaw(worker, slotName);
    rawItemText = equipped.rawText;
    itemType = itemType || readStringOr(equipped.meta, "type");
    baseName = baseName || readStringOr(equipped.meta, "baseName");
  }

  const parity = resolveItemAugmentTypes({
    itemType,
    rawText: rawItemText,
    baseName,
    socketBoundNames: options.catalog.socketBoundNames,
  });
  const lockedSockets = parity.lockedSocketIndices
    .map((idx) => parity.existingRunes[idx])
    .filter((rn): rn is string => rn !== undefined);
  const replaceableSocketCount =
    parity.runeSocketCount > 0 ? Math.max(0, parity.runeSocketCount - lockedSockets.length) : 0;

  if (parity.isMirrored) {
    return buildEmptyRuneRankingReport({
      metric,
      slotName,
      itemType,
      warning: "Target item is Mirrored; socketed runes cannot be changed.",
      lockedSockets,
    });
  }
  if (lockedSockets.length > 0 && parity.runeSocketCount > 0 && replaceableSocketCount === 0) {
    return buildEmptyRuneRankingReport({
      metric,
      slotName,
      itemType,
      warning: `[socket-bound-locked] All ${parity.runeSocketCount} rune socket(s) on '${slotName}' are permanently locked by isSocketBound augment(s) (${lockedSockets.join(", ")}); 0 replaceable sockets available (cannot overwrite).`,
      lockedSockets,
    });
  }
  if (lockedSockets.length > 0) {
    warnings.push(
      `[socket-bound-partial] Preserving ${lockedSockets.length} locked isSocketBound socket(s) on '${slotName}' (${lockedSockets.join(", ")}); evaluating ${replaceableSocketCount} replaceable socket(s).`,
    );
  }

  let eligible = eligibleRunesForItem(
    parity,
    options.catalog,
    options.charLevel ?? 100,
    options.isShaman ?? false,
    options.includeSocketBound ?? false,
  );
  if (options.maxBudgetEx !== undefined) {
    const budget = options.maxBudgetEx;
    eligible = eligible.filter(([r]) => resolveRunePriceEx(r, options.priceBook)[0] <= budget);
  }

  const topLive = Math.max(1, options.topLiveEval ?? 28);
  const scored = eligible.map(([rune, mods]) => {
    const [costEx, src] = resolveRunePriceEx(rune, options.priceBook);
    const mult = socketEffectMultiplier(parity, rune.kind);
    const sc = scoreStatLinesOffline(mods, metric) * mult;
    return { rune, mods, costEx, src, mult, sc, eff: sc / Math.max(0.05, costEx) };
  });
  scored.sort((a, b) => b.sc - a.sc || b.eff - a.eff || a.costEx - b.costEx);
  const shortlist = scored.slice(0, topLive);

  let evalMode: "live_cow" | "offline_heuristic" = "live_cow";
  let candidates: RankedCandidate[] = [];

  try {
    const baseline = await readMetricValue(worker, metric);
    const validPairs: Array<{
      readonly entry: (typeof shortlist)[number];
      readonly mutatedRaw: string;
    }> = [];
    const lockedIdxSet = new Set<number>(parity.lockedSocketIndices);
    const replaceableExisting = parity.existingRunes.filter((_, idx) => !lockedIdxSet.has(idx));
    const hasOpenSocket = parity.runeSocketCount > parity.existingRunes.length;
    for (const entry of shortlist) {
      const targetRunes = hasOpenSocket
        ? [...lockedSockets, ...replaceableExisting, entry.rune.name]
        : [...lockedSockets, entry.rune.name, ...replaceableExisting.slice(1)];
      const applied = applyRunesToItemRaw(rawItemText, targetRunes, options.catalog, {
        itemType,
        baseName,
        charLevel: options.charLevel,
        isShaman: options.isShaman,
        allowOverwriteBound: false,
      });
      if (!applied.ok) {
        warnings.push(
          `[rune-rank-skipped] Skipped \`${entry.rune.name}\` (${applied.error.message}).`,
        );
        continue;
      }
      validPairs.push({ entry, mutatedRaw: applied.value });
    }
    const deltas = await evalItemRawDeltasLive(
      worker,
      slotName,
      validPairs.map((p) => p.mutatedRaw),
      metric,
      baseline,
      warnings,
    );
    for (let i = 0; i < validPairs.length; i += 1) {
      const pair = validPairs[i];
      if (pair === undefined) continue;
      const gain = deltas[i] ?? 0;
      const gainPct = baseline > 0 ? roundTo((gain / baseline) * 100, 3) : 0;
      const r: RuneEntry = pair.entry.rune;
      candidates.push({
        name: r.name,
        zhCn: r.zhCn,
        costEx: pair.entry.costEx,
        gain: roundTo(gain, 4),
        gainPct,
        efficiencyPerEx: roundTo(gain / pair.entry.costEx, 4),
        priceSource: pair.entry.src,
        isPareto: false,
        isBisAnchor: false,
        isBudgetChampion: false,
        pctOfBis: 0,
        details: {
          kind: r.kind,
          reqLevel: r.reqLevel,
          isSocketBound: r.isSocketBound,
          effectiveMods: pair.entry.mods,
          effectMultiplier: roundTo(pair.entry.mult, 3),
        },
      });
    }
  } catch (error) {
    evalMode = "offline_heuristic";
    warnings.push(
      `[live-eval-degraded] Live CoW rune evaluation failed on \`${slotName}\` (${error instanceof Error ? error.message : String(error)}); fell back to offline heuristic scoring.`,
    );
    candidates = scored.map((entry) => ({
      name: entry.rune.name,
      zhCn: entry.rune.zhCn,
      costEx: entry.costEx,
      gain: roundTo(entry.sc, 4),
      gainPct: roundTo(entry.sc, 4),
      efficiencyPerEx: roundTo(entry.sc / entry.costEx, 4),
      priceSource: entry.src,
      isPareto: false,
      isBisAnchor: false,
      isBudgetChampion: false,
      pctOfBis: 0,
      details: {
        kind: entry.rune.kind,
        reqLevel: entry.rune.reqLevel,
        isSocketBound: entry.rune.isSocketBound,
        effectiveMods: entry.mods,
        effectMultiplier: roundTo(entry.mult, 3),
      },
    }));
  }

  const pf = computeParetoFrontier(candidates);
  return {
    game: GAME_ID,
    kind: "rune",
    metric,
    evaluatedCount: candidates.length,
    bisAnchor: pf.bisAnchor,
    budgetChampion: pf.budgetChampion,
    paretoFrontier: pf.paretoFrontier,
    topCandidates: pf.ranked.slice(0, Math.max(1, options.limit ?? 15)),
    warnings,
    evalMode,
    shortlistedFrom: evalMode === "live_cow" ? eligible.length : undefined,
    slot: slotName,
    itemType: itemType || undefined,
    ...(parity.runeSocketCount > 0 || lockedSockets.length > 0 ? { replaceableSocketCount } : {}),
    ...(lockedSockets.length > 0 ? { lockedSockets } : {}),
  };
}

export interface EvaluateInstillsLiveOptions {
  readonly catalog: RuneInstillCatalog;
  readonly metric?: string | undefined;
  readonly maxBudgetEx?: number | undefined;
  readonly limit?: number | undefined;
  readonly topLiveEval?: number | undefined;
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

export async function evaluateInstillsLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateInstillsLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const metric = options.metric ?? "CombinedDPS";
  const warnings: string[] = [];

  const pricedPool: Array<{
    readonly instill: InstillRecipe;
    readonly costEx: number;
    readonly priceSource: string;
    readonly displayEn: string;
    readonly displayZh: string;
  }> = [];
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
  const kLimit = Math.max(1, options.topLiveEval ?? 20);
  const prescored = activePool
    .map((p) => {
      const sc = scoreStatLinesOffline(p.instill.stats, metric);
      return { ...p, sc, eff: sc / Math.max(0.05, p.costEx) };
    })
    .sort((a, b) => b.sc - a.sc || b.eff - a.eff || a.costEx - b.costEx)
    .slice(0, kLimit);

  let evalMode: "live_cow" | "offline_heuristic" = "live_cow";
  let candidates: RankedCandidate[] = [];
  const { unanointedRaw, existingAnoint } = stripAnointFromAmuletRaw(equippedAm.rawText);

  try {
    const baselinePair = await readMetricAndEhp(worker, metric);
    const equippedBaseline = baselinePair.metricValue;
    const equippedEhpBaseline = baselinePair.totalEhp;

    const validPairs: Array<{
      readonly entry: (typeof prescored)[number];
      readonly mutated: string;
    }> = [];
    for (const entry of prescored) {
      if (
        existingAnoint !== null &&
        entry.instill.name.trim().toLowerCase() === existingAnoint.trim().toLowerCase()
      ) {
        continue;
      }
      const applied = applyAnointToAmuletRaw(equippedAm.rawText, entry.instill.name);
      if (!applied.ok) {
        warnings.push(applied.error.message);
        break;
      }
      validPairs.push({ entry, mutated: applied.value });
    }

    const batchRaws =
      existingAnoint !== null && validPairs.length > 0
        ? [unanointedRaw, ...validPairs.map((p) => p.mutated)]
        : validPairs.map((p) => p.mutated);

    const rawDeltas = await evalItemRawMetricAndEhpDeltasLive(
      worker,
      "Amulet",
      batchRaws,
      metric,
      equippedBaseline,
      equippedEhpBaseline,
      warnings,
    );

    const deltaUnanointed =
      existingAnoint !== null && rawDeltas.length > 0 ? (rawDeltas[0]?.delta ?? 0) : 0;
    const candDeltas =
      existingAnoint !== null && rawDeltas.length > 0 ? rawDeltas.slice(1) : rawDeltas;
    const unanointedBaseline = equippedBaseline + deltaUnanointed;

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
      // Top-level gain/gainPct/efficiencyPerEx ALWAYS reflect true net change vs equipped amulet (when anointed).
      const topGain = existingAnoint !== null ? gainVsEq : gainVsUn;
      const topGainPct = existingAnoint !== null ? gainPctEq : gainPctUn;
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
          existingAnoint,
          gainVsEquipped: roundTo(gainVsEq, 4),
          gainPctVsEquipped: gainPctEq,
          gainVsUnanointed: roundTo(gainVsUn, 4),
          gainPctVsUnanointed: gainPctUn,
          deltaEhp,
          deltaEhpPct,
        },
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
    shortlistedFrom: evalMode === "live_cow" ? activePool.length : undefined,
    ...(existingAnoint !== null ? { currentAnoint: existingAnoint } : { currentAnoint: null }),
    ...(currentAnointStatus !== undefined ? { currentAnointStatus } : {}),
  };
}
