// SPDX-License-Identifier: GPL-3.0-only
import { AppError, type BridgeTransport, EXIT_CODES, GAME_ID } from "@pob4agents/core";
import {
  type BuyVsCraftComparison,
  CraftMdpSolver,
  type CraftPlan,
  compareBuyVsCraft,
  computeIlvlSweetspot,
  craftingModFromEntry,
  createCraftingState,
  type ModPoolEngine,
  PriceBook,
  type SweetspotReport,
  type TargetQueryInput,
  withFracturedMod,
} from "@pob4agents/craft";
import { normalizePoe2EquipmentSlot } from "@pob4agents/game-data";
import { TRADE2_LOCKED_STATUS, type Trade2AuthTier, type Trade2Realm } from "@pob4agents/schema";
import {
  type AnalyzerWorker,
  ensureAnalyzerWorker,
  readFiniteNumber,
  readRecord,
  roundTo,
} from "./worker_adapter.js";

// ============================================================================
// Injected Securable Market Pricer Interface (ZERO unmerged importer coupling)
// ============================================================================

export type CraftBaseQuoteRarity = "normal" | "magic" | "any";

export interface SecurableQuoteFlexGroup {
  readonly minCount: number;
  readonly targets: readonly string[];
  /** Explicit minimum Trade2 stat threshold per candidate (derived from lowest accepted tier). */
  readonly minThresholds?: readonly (number | undefined)[] | undefined;
}

export interface SecurablePriceQuote {
  readonly statusOption: typeof TRADE2_LOCKED_STATUS;
  readonly authTier: Trade2AuthTier;
  readonly medianEx: number | null;
  readonly lowEx?: number | null | undefined;
  readonly sampleCount: number;
  readonly totalListings?: number | null | undefined;
  readonly statsFilterApplied?: boolean | undefined;
  readonly tradeUrl?: string | undefined;
  readonly degradedReason?: string | undefined;
}

export interface SecurableQuoteRequest {
  readonly baseName: string;
  readonly ilvl: number;
  readonly targets: readonly string[];
  /** Explicit minimum Trade2 stat threshold per target (derived from lowest accepted tier). */
  readonly targetMinThresholds?: readonly (number | undefined)[] | undefined;
  readonly flexibleGroups?: readonly SecurableQuoteFlexGroup[] | undefined;
  readonly baseRarity?: CraftBaseQuoteRarity | undefined;
  readonly requireStatFilters?: boolean | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly fracturedModId?: string | undefined;
  readonly statusOption: typeof TRADE2_LOCKED_STATUS;
}

export interface SecurableMarketPricer {
  quoteFinishedItem(req: SecurableQuoteRequest): Promise<SecurablePriceQuote>;
  quoteFracturedBase?(req: SecurableQuoteRequest): Promise<SecurablePriceQuote>;
  quoteNormalBase?(req: SecurableQuoteRequest): Promise<SecurablePriceQuote>;
}

// ============================================================================
// #23 Deterministic Buy-vs-Craft Orchestrator (ZERO B-01..B-05 Arbitrage)
// ============================================================================

export interface BuyVsCraftOrchestratorInput {
  readonly engine: ModPoolEngine;
  readonly baseName: string;
  readonly ilvl: number;
  readonly targets: readonly TargetQueryInput[];
  readonly realm?: Trade2Realm | undefined;
  readonly pricer?: SecurableMarketPricer | undefined;
  readonly priceBook?: PriceBook | undefined;
  readonly baseCostEx?: number | undefined;
  readonly fracturedTargetIndex?: number | undefined;
  readonly nSims?: number | undefined;
  readonly seed?: number | undefined;
}

export interface BuyVsCraftOrchestratorReport {
  readonly ok: true;
  readonly game: "poe2";
  readonly securableLocked: true;
  readonly baseName: string;
  readonly baseSlug: string;
  readonly ilvl: number;
  readonly targets: readonly string[];
  readonly authTier: Trade2AuthTier;
  readonly normalPlan: CraftPlan;
  readonly fracturedPlan: CraftPlan | null;
  readonly finishedQuote: SecurablePriceQuote | null;
  readonly fracturedQuote: SecurablePriceQuote | null;
  readonly comparison: BuyVsCraftComparison | null;
  readonly warnings: readonly string[];
}

export async function orchestrateBuyVsCraft(
  input: BuyVsCraftOrchestratorInput,
): Promise<BuyVsCraftOrchestratorReport> {
  if (input.targets.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Buy-vs-Craft requires at least one target modifier.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  const solver = new CraftMdpSolver(input.engine);
  const pb = input.priceBook ?? PriceBook.build();
  const baseEntry = input.engine.resolveBase(input.baseName);
  const resolvedTargets = input.targets.map((t) =>
    input.engine.resolveTarget(baseEntry.poe2dbSlug, t, input.ilvl),
  );
  const targetLabels = resolvedTargets.map((t) => t.label);
  const warnings: string[] = [];

  let baseCostEx = input.baseCostEx ?? 2.0;
  let finishedQuote: SecurablePriceQuote | null = null;
  let fracturedQuote: SecurablePriceQuote | null = null;
  let authTier: Trade2AuthTier = "none";

  const quoteReq: SecurableQuoteRequest = {
    baseName: baseEntry.name,
    ilvl: input.ilvl,
    targets: targetLabels,
    realm: input.realm ?? "intl",
    statusOption: TRADE2_LOCKED_STATUS,
  };

  if (input.pricer !== undefined) {
    if (typeof input.pricer.quoteNormalBase === "function" && input.baseCostEx === undefined) {
      try {
        const nb = await input.pricer.quoteNormalBase(quoteReq);
        if (nb.medianEx !== null && nb.medianEx > 0) {
          baseCostEx = nb.medianEx;
        }
      } catch (error) {
        warnings.push(
          `[buy-vs-craft-degraded] Normal base securable quote failed (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
    }

    try {
      finishedQuote = await input.pricer.quoteFinishedItem(quoteReq);
      authTier = finishedQuote.authTier;
      if (finishedQuote.degradedReason !== undefined) {
        warnings.push(`Finished item quote degraded (${finishedQuote.degradedReason}).`);
      }
    } catch (error) {
      warnings.push(
        `[buy-vs-craft-degraded] Finished item securable quote failed (${error instanceof Error ? error.message : String(error)}).`,
      );
    }

    if (typeof input.pricer.quoteFracturedBase === "function") {
      try {
        const fracIdx = Math.max(
          0,
          Math.min(input.fracturedTargetIndex ?? 0, resolvedTargets.length - 1),
        );
        const fracTarget = resolvedTargets[fracIdx];
        const firstModId = fracTarget !== undefined ? [...fracTarget.matchingModIds][0] : undefined;
        fracturedQuote = await input.pricer.quoteFracturedBase({
          ...quoteReq,
          ...(firstModId !== undefined ? { fracturedModId: firstModId } : {}),
        });
        if (authTier === "none") authTier = fracturedQuote.authTier;
      } catch (error) {
        warnings.push(
          `[buy-vs-craft-degraded] Fractured base securable quote failed (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
    }
  }

  const normalPlan = solver.planCraft(baseEntry, input.ilvl, input.targets, {
    priceBook: pb,
    baseCostEx,
    buyPriceEx: finishedQuote?.medianEx ?? null,
    nSims: input.nSims ?? 300,
    seed: input.seed ?? 42,
  });

  let fracturedPlan: CraftPlan | null = null;
  if (
    fracturedQuote?.medianEx !== undefined &&
    fracturedQuote.medianEx !== null &&
    fracturedQuote.medianEx > 0
  ) {
    const fracIdx = Math.max(
      0,
      Math.min(input.fracturedTargetIndex ?? 0, resolvedTargets.length - 1),
    );
    const fracTarget = resolvedTargets[fracIdx];
    const modId = fracTarget !== undefined ? [...fracTarget.matchingModIds][0] : undefined;
    const modEntry =
      modId !== undefined
        ? input.engine.store.getModsForSlug(baseEntry.poe2dbSlug).find((m) => m.modId === modId)
        : undefined;
    if (modEntry !== undefined) {
      const fracMod = withFracturedMod(craftingModFromEntry(modEntry));
      const fracState = createCraftingState(baseEntry, input.ilvl, {
        rarity: "RARE",
        mods: [fracMod],
      });
      fracturedPlan = solver.planCraft(baseEntry, input.ilvl, input.targets, {
        startingState: fracState,
        priceBook: pb,
        baseCostEx: fracturedQuote.medianEx,
        buyPriceEx: finishedQuote?.medianEx ?? null,
        nSims: input.nSims ?? 300,
        seed: input.seed ?? 42,
      });
    }
  }

  const comparison =
    normalPlan.expectedCostEx !== null
      ? compareBuyVsCraft({
          normalBaseCostEx: baseCostEx,
          normalCraftExpectedCostEx: normalPlan.expectedCostEx,
          finishedBuyoutEx: finishedQuote?.medianEx ?? null,
          fracturedBaseBuyoutEx: fracturedQuote?.medianEx ?? null,
          fracturedCraftExpectedCostEx:
            fracturedPlan !== null ? fracturedPlan.expectedCostEx : null,
        })
      : null;

  for (const w of normalPlan.warnings) {
    if (!warnings.includes(w)) warnings.push(w);
  }

  return {
    ok: true,
    game: GAME_ID,
    securableLocked: true,
    baseName: baseEntry.name,
    baseSlug: baseEntry.poe2dbSlug,
    ilvl: input.ilvl,
    targets: targetLabels,
    authTier,
    normalPlan,
    fracturedPlan,
    finishedQuote,
    fracturedQuote,
    comparison,
    warnings,
  };
}

// ============================================================================
// #18 `craft for-slot` Budget Optimizer
// ============================================================================

export interface CraftSlotCandidateBundle {
  readonly label: string;
  readonly baseName: string;
  readonly ilvl: number;
  readonly targets: readonly TargetQueryInput[];
  readonly estimatedDpsGainPct?: number | undefined;
  readonly estimatedEhpGainPct?: number | undefined;
}

export interface CraftForSlotInput {
  readonly slot: string;
  readonly budgetEx: number;
  readonly engine: ModPoolEngine;
  readonly candidates: readonly CraftSlotCandidateBundle[];
  readonly worker?: AnalyzerWorker | BridgeTransport | undefined;
  readonly pricer?: SecurableMarketPricer | undefined;
  readonly priceBook?: PriceBook | undefined;
  readonly realm?: Trade2Realm | undefined;
  readonly nSims?: number | undefined;
  readonly seed?: number | undefined;
}

export interface CraftForSlotCandidateResult {
  readonly rank: number;
  readonly label: string;
  readonly baseName: string;
  readonly baseSlug: string;
  readonly requestedIlvl: number;
  readonly optimalIlvl: number | null;
  readonly targets: readonly string[];
  readonly expectedCostEx: number | null;
  readonly p80CostEx: number | null;
  readonly withinBudget: boolean;
  readonly bestAcquisitionEx: number | null;
  readonly recommendation: BuyVsCraftComparison["recommendation"] | "unmeasured";
  readonly buyVsCraft: BuyVsCraftComparison | null;
  readonly sweetspot: SweetspotReport | null;
  readonly estimatedDpsGainPct: number;
  readonly estimatedEhpGainPct: number;
  readonly dpsGainPer100Ex: number;
}

export interface CraftForSlotReport {
  readonly ok: true;
  readonly game: "poe2";
  readonly slot: string;
  readonly budgetEx: number;
  readonly securableLocked: true;
  readonly gradientUsed: boolean;
  readonly withinBudgetCount: number;
  readonly candidates: readonly CraftForSlotCandidateResult[];
  readonly warnings: readonly string[];
}

export async function optimizeCraftForSlot(input: CraftForSlotInput): Promise<CraftForSlotReport> {
  const canonSlot = normalizePoe2EquipmentSlot(input.slot, { command: "craft for-slot" });
  if (!Number.isFinite(input.budgetEx) || input.budgetEx <= 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Budget (`budgetEx`) must be a positive number.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  if (input.candidates.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "`craft for-slot` requires at least one candidate crafting bundle.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const warnings: string[] = [];
  let gradWeights: Record<string, unknown> = {};
  let gradientUsed = false;

  if (input.worker !== undefined) {
    const worker = ensureAnalyzerWorker(input.worker);
    try {
      const grad = await worker.call("compute_grad_build", { includeResists: true });
      gradWeights = readRecord(grad, "weights");
      gradientUsed = Object.keys(gradWeights).length > 0;
    } catch (error) {
      warnings.push(
        `[craft-for-slot-degraded] compute_grad_build unavailable (${error instanceof Error ? error.message : String(error)}); ranking with candidate/offline metrics.`,
      );
    }
  }

  const evaluated: Array<Omit<CraftForSlotCandidateResult, "rank">> = [];

  for (const cand of input.candidates) {
    const bvc = await orchestrateBuyVsCraft({
      engine: input.engine,
      baseName: cand.baseName,
      ilvl: cand.ilvl,
      targets: cand.targets,
      realm: input.realm,
      pricer: input.pricer,
      priceBook: input.priceBook,
      nSims: input.nSims ?? 250,
      seed: input.seed ?? 42,
    });

    let sweetspot: SweetspotReport | null = null;
    try {
      sweetspot = computeIlvlSweetspot(input.engine, cand.baseName, cand.targets, {
        maxSearchIlvl: Math.max(82, cand.ilvl),
      });
    } catch {
      sweetspot = null;
    }

    let estDpsPct = cand.estimatedDpsGainPct ?? 0;
    let estEhpPct = cand.estimatedEhpGainPct ?? 0;
    if (gradientUsed && estDpsPct === 0 && estEhpPct === 0) {
      for (const tLabel of bvc.targets) {
        const low = tLabel.toLowerCase();
        const dimKey = low.includes("physical")
          ? "flat_phys"
          : low.includes("life")
            ? "flat_life"
            : low.includes("energy shield")
              ? "flat_es"
              : low.includes("crit")
                ? "crit_multi"
                : low.includes("speed")
                  ? "inc_speed"
                  : low.includes("fire")
                    ? "fire_res"
                    : "inc_damage";
        const wRec = readRecord(gradWeights, dimKey);
        estDpsPct += roundTo(readFiniteNumber(wRec, "relDpsPerUnit", 0) * 1000, 2);
        estEhpPct += roundTo(readFiniteNumber(wRec, "relEhpPerUnit", 0) * 1000, 2);
      }
    }

    const bestCost = bvc.comparison !== null ? Math.max(0.01, bvc.comparison.bestExpectedEx) : null;
    const withinBudget = bestCost !== null && bestCost <= input.budgetEx;
    const dpsGainPer100Ex = bestCost !== null ? roundTo((estDpsPct / bestCost) * 100, 2) : 0;

    evaluated.push({
      label: cand.label,
      baseName: bvc.baseName,
      baseSlug: bvc.baseSlug,
      requestedIlvl: cand.ilvl,
      optimalIlvl: sweetspot?.optimalMinIlvl ?? null,
      targets: bvc.targets,
      expectedCostEx:
        bvc.normalPlan.expectedCostEx !== null ? roundTo(bvc.normalPlan.expectedCostEx, 2) : null,
      p80CostEx: bvc.normalPlan.p80CostEx !== null ? roundTo(bvc.normalPlan.p80CostEx, 2) : null,
      withinBudget,
      bestAcquisitionEx: bvc.comparison !== null ? roundTo(bvc.comparison.bestExpectedEx, 2) : null,
      recommendation: bvc.comparison !== null ? bvc.comparison.recommendation : "unmeasured",
      buyVsCraft: bvc.comparison,
      sweetspot,
      estimatedDpsGainPct: roundTo(estDpsPct, 2),
      estimatedEhpGainPct: roundTo(estEhpPct, 2),
      dpsGainPer100Ex,
    });
  }

  evaluated.sort((a, b) => {
    if (a.withinBudget !== b.withinBudget) return a.withinBudget ? -1 : 1;
    if (b.dpsGainPer100Ex !== a.dpsGainPer100Ex) return b.dpsGainPer100Ex - a.dpsGainPer100Ex;
    if (a.bestAcquisitionEx === null && b.bestAcquisitionEx === null) return 0;
    if (a.bestAcquisitionEx === null) return 1;
    if (b.bestAcquisitionEx === null) return -1;
    return a.bestAcquisitionEx - b.bestAcquisitionEx;
  });

  const ranked: CraftForSlotCandidateResult[] = evaluated.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));

  return {
    ok: true,
    game: GAME_ID,
    slot: canonSlot,
    budgetEx: roundTo(input.budgetEx, 2),
    securableLocked: true,
    gradientUsed,
    withinBudgetCount: ranked.filter((r) => r.withinBudget).length,
    candidates: ranked,
    warnings,
  };
}
