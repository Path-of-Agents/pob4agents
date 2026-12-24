// SPDX-License-Identifier: GPL-3.0-only
import { type BridgeTransport, GAME_ID, readStringOr } from "@pob4agents/core";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import {
  applyRunesToItemRaw,
  buildSingleSocketRunePlan,
  checkSocketableLimitConflict,
  computeParetoFrontier,
  eligibleRunesForItem,
  getSocketableLimitInfo,
  type ParetoRankingReport,
  type PriceLookup,
  type RankedCandidate,
  type RuneEntry,
  type RuneInstillCatalog,
  remainingRunesOnTargetItem,
  resolveDefaultRuneMetric,
  resolveItemAugmentTypes,
  resolveRunePriceEx,
  scoreStatLinesOffline,
  socketEffectMultiplier,
} from "@pob4agents/solvers";
import { type AnalyzerWorker, ensureAnalyzerWorker, roundTo } from "../worker_adapter.js";
import { evalItemRawDeltasLive, findEquippedSlotRaw, readMetricValue } from "./live_eval_core.js";

export {
  type BuildProfile,
  evalItemRawDeltasLive,
  extractBuildProfile,
  findEquippedSlotRaw,
  parseTooltipMetricDelta,
  readMetricValue,
} from "./live_eval_core.js";

export interface LiveParetoRankingReport extends ParetoRankingReport {
  readonly game: "poe2";
  readonly evalMode: "live_cow" | "offline_heuristic";
  readonly shortlistedFrom?: number | undefined;
  readonly slot?: string | undefined;
  readonly itemType?: string | undefined;
  readonly targetSocketIndex?: number | undefined;
  readonly filledOpenSocket?: boolean | undefined;
  readonly replacedRune?: string | undefined;
  readonly replaceableSocketCount?: number | undefined;
  readonly lockedSockets?: readonly string[] | undefined;
  readonly currentAnoint?: string | null | undefined;
  readonly currentAnointStatus?: "optimal" | "upgrade_available" | "unanointed" | undefined;
  readonly hypothetical?: boolean | undefined;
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
  readonly equippedRunesElsewhere?: readonly string[] | undefined;
  readonly priceBook?: PriceLookup | undefined;
}

function buildEmptyRuneRankingReport(opts: {
  readonly metric: string;
  readonly metricAutoSelected?: boolean | undefined;
  readonly defaultMetricReason?: string | undefined;
  readonly slotName: string;
  readonly itemType: string;
  readonly warning: string;
  readonly lockedSockets: readonly string[];
}): LiveParetoRankingReport {
  return {
    game: GAME_ID,
    kind: "rune",
    metric: opts.metric,
    ...(opts.metricAutoSelected === true ? { metricAutoSelected: true as const } : {}),
    ...(opts.defaultMetricReason !== undefined
      ? { defaultMetricReason: opts.defaultMetricReason }
      : {}),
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

interface ScoredRuneEntry {
  readonly rune: RuneEntry;
  readonly mods: readonly string[];
  readonly costEx: number;
  readonly src: string;
  readonly mult: number;
  readonly sc: number;
  readonly eff: number;
}

async function evaluateRuneShortlistLive(params: {
  readonly worker: AnalyzerWorker;
  readonly slotName: string;
  readonly metric: string;
  readonly rawItemText: string;
  readonly itemType: string;
  readonly baseName: string;
  readonly parity: ReturnType<typeof resolveItemAugmentTypes>;
  readonly lockedSockets: readonly string[];
  readonly shortlist: readonly ScoredRuneEntry[];
  readonly options: EvaluateRunesLiveOptions;
  readonly warnings: string[];
}): Promise<RankedCandidate[]> {
  const baseline = await readMetricValue(params.worker, params.metric);
  const validPairs: Array<{
    readonly entry: ScoredRuneEntry;
    readonly mutatedRaw: string;
    readonly targetSocketIndex: number;
    readonly filledOpenSocket: boolean;
    readonly replacedRune?: string | undefined;
  }> = [];
  for (const entry of params.shortlist) {
    const plan = buildSingleSocketRunePlan(params.parity, entry.rune.name);
    if (plan === null) {
      params.warnings.push(
        `[rune-rank-skipped] Skipped \`${entry.rune.name}\` (no editable rune socket available).`,
      );
      continue;
    }
    const applied = applyRunesToItemRaw(
      params.rawItemText,
      plan.targetRunes,
      params.options.catalog,
      {
        itemType: params.itemType,
        baseName: params.baseName,
        charLevel: params.options.charLevel,
        isShaman: params.options.isShaman,
        allowOverwriteBound: false,
      },
    );
    if (!applied.ok) {
      params.warnings.push(
        `[rune-rank-skipped] Skipped \`${entry.rune.name}\` (${applied.error.message}).`,
      );
      continue;
    }
    const replacedRune = !plan.filledOpenSocket
      ? params.parity.existingRunes[plan.targetSocketIndex]
      : undefined;
    validPairs.push({
      entry,
      mutatedRaw: applied.value,
      targetSocketIndex: plan.targetSocketIndex,
      filledOpenSocket: plan.filledOpenSocket,
      ...(replacedRune !== undefined ? { replacedRune } : {}),
    });
  }
  const deltas = await evalItemRawDeltasLive(
    params.worker,
    params.slotName,
    validPairs.map((p) => p.mutatedRaw),
    params.metric,
    baseline,
    params.warnings,
  );
  const candidates: RankedCandidate[] = [];
  for (let i = 0; i < validPairs.length; i += 1) {
    const pair = validPairs[i];
    if (pair === undefined) continue;
    const gain = deltas[i] ?? 0;
    const gainPct = baseline > 0 ? roundTo((gain / baseline) * 100, 3) : 0;
    const r = pair.entry.rune;
    const limitInfo = getSocketableLimitInfo(params.options.catalog, r);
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
        targetSocketIndex: pair.targetSocketIndex,
        filledOpenSocket: pair.filledOpenSocket,
        ...(pair.replacedRune !== undefined ? { replacedRune: pair.replacedRune } : {}),
        ...(limitInfo !== null ? { limit: limitInfo.limit } : {}),
        ...(limitInfo?.limitId !== undefined ? { limitId: limitInfo.limitId } : {}),
        effectiveMods: pair.entry.mods,
        effectMultiplier: roundTo(pair.entry.mult, 3),
      },
    });
  }
  return candidates;
}

export async function evaluateRunesLive(
  workerOrTransport: AnalyzerWorker | BridgeTransport,
  options: EvaluateRunesLiveOptions,
): Promise<LiveParetoRankingReport> {
  const worker = ensureAnalyzerWorker(workerOrTransport);
  const slotName = normalizePoe2EquipmentSlot(options.slot ?? "Body Armour", { command: "rune" });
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
  const resolvedMetric = resolveDefaultRuneMetric({
    explicitMetric: options.metric,
    slotName,
    baseType: parity.baseType,
    itemType,
  });
  const metric = resolvedMetric.metric;
  const metricAutoSelected = resolvedMetric.autoSelected;
  const defaultMetricReason = resolvedMetric.reason;
  const lockedSockets = parity.lockedSocketIndices
    .map((idx) => parity.existingRunes[idx])
    .filter((rn): rn is string => rn !== undefined);
  const replaceableSocketCount =
    parity.runeSocketCount > 0 ? Math.max(0, parity.runeSocketCount - lockedSockets.length) : 0;

  if (parity.isMirrored) {
    return buildEmptyRuneRankingReport({
      metric,
      metricAutoSelected,
      defaultMetricReason,
      slotName,
      itemType,
      warning: "Target item is Mirrored; socketed runes cannot be changed.",
      lockedSockets,
    });
  }
  if (lockedSockets.length > 0 && parity.runeSocketCount > 0 && replaceableSocketCount === 0) {
    return buildEmptyRuneRankingReport({
      metric,
      metricAutoSelected,
      defaultMetricReason,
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
  const elsewhere = options.equippedRunesElsewhere ?? [];
  const samplePlan = parity.runeSocketCount > 0 ? buildSingleSocketRunePlan(parity, "") : null;
  const survivingOnTarget =
    samplePlan !== null
      ? remainingRunesOnTargetItem(parity, samplePlan.targetSocketIndex)
      : parity.existingRunes;
  const activeEquippedRunes =
    elsewhere.length > 0 ? [...elsewhere, ...survivingOnTarget] : survivingOnTarget;
  if (activeEquippedRunes.length > 0) {
    eligible = eligible.filter(
      ([r]) => checkSocketableLimitConflict(options.catalog, r, activeEquippedRunes) === null,
    );
  }

  const topLive =
    options.topLiveEval !== undefined
      ? Math.max(1, options.topLiveEval)
      : Math.max(1, eligible.length);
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
    candidates = await evaluateRuneShortlistLive({
      worker,
      slotName,
      metric,
      rawItemText,
      itemType,
      baseName,
      parity,
      lockedSockets,
      shortlist,
      options,
      warnings,
    });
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
  const targetSocketIndex = samplePlan?.targetSocketIndex;
  const filledOpenSocket = samplePlan?.filledOpenSocket;
  const replacedRune =
    samplePlan !== null && !samplePlan.filledOpenSocket
      ? parity.existingRunes[samplePlan.targetSocketIndex]
      : undefined;
  return {
    game: GAME_ID,
    kind: "rune",
    metric,
    ...(metricAutoSelected ? { metricAutoSelected: true as const } : {}),
    ...(defaultMetricReason !== undefined ? { defaultMetricReason } : {}),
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
    ...(targetSocketIndex !== undefined ? { targetSocketIndex } : {}),
    ...(filledOpenSocket !== undefined ? { filledOpenSocket } : {}),
    ...(replacedRune !== undefined ? { replacedRune } : {}),
    ...(parity.runeSocketCount > 0 || lockedSockets.length > 0 ? { replaceableSocketCount } : {}),
    ...(lockedSockets.length > 0 ? { lockedSockets } : {}),
  };
}
