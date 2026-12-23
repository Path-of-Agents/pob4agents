// SPDX-License-Identifier: GPL-3.0-only
/**
 * Clean-room PoE2 1.0 Crafting MDP Solver (`planCraft` & `evaluateNextActions`)
 * with #23 deterministic Buy-vs-Craft comparison hook (ZERO market arbitrage per B-01~B-05).
 * Pure isomorphic module (0 node:* imports).
 */

import type { ModPoolEngine } from "../pool/engine.js";
import type { TargetQueryInput } from "../pool/target_resolver.js";
import { compareBuyVsCraft, PriceBook } from "../price_book.js";
import { percentileSorted } from "../prng.js";
import { assertRareCraftableBase } from "../rules/errors.js";
import {
  cloneCraftingState,
  createCraftingState,
  formatUnmeasuredTargetWarning,
  hasDesecratedMod,
  hasFracturedCraftedMod,
  hasFracturedMod,
  hasOpenPrefix,
  hasOpenSuffix,
  isTargetSatisfied,
  isUnmeasuredWeightOnlyTarget,
  lowestConfidence,
} from "../rules/state_helpers.js";
import {
  boneFamilyForSlug,
  CRAFT_VERSION_RULES,
  countFracturableMods,
  selectBoneTierForIlvl,
} from "../rules/version_rules.js";
import type {
  ActionEval,
  BaseItemEntry,
  BuyVsCraftComparison,
  CraftingState,
  CraftPlan,
  TargetSpec,
  WeightConfidence,
} from "../types.js";
import {
  type BellmanSolution,
  buildPolicyPlaybook,
  MDP_INF_COST,
  replayConcretePolicy,
  solveBellmanPolicy,
} from "./bellman.js";
import {
  createFreshMdpState,
  encodeMdpState,
  type MdpState,
  resolveBuiltInLever,
  stateToMdpKey,
} from "./cache.js";

export interface PlanCraftOptions {
  readonly startingState?: CraftingState | null;
  readonly protectExisting?: boolean;
  readonly priceBook?: PriceBook | null;
  readonly currencyPricesEx?: Readonly<Record<string, number>> | null;
  readonly excluded?: readonly string[] | null;
  readonly baseCostEx?: number;
  readonly buyPriceEx?: number | null;
  readonly fracturedBaseBuyoutEx?: number | null;
  readonly fracturedCraftExpectedCostEx?: number | null;
  readonly fracturedStartingState?: CraftingState | null;
  readonly nSims?: number;
  readonly seed?: number;
}

export class CraftMdpSolver {
  readonly engine: ModPoolEngine;

  constructor(engine: ModPoolEngine) {
    this.engine = engine;
  }

  private actionCost(
    pb: PriceBook,
    leverName: string,
    omens: readonly string[] = [],
  ): number | null {
    const lv = resolveBuiltInLever(this.engine, leverName);
    if (pb.isExcluded(lv)) return null;
    const omEntries = omens.map((o) => resolveBuiltInLever(this.engine, o));
    if (omEntries.some((o) => pb.isExcluded(o))) return null;
    try {
      return pb.actionCost(lv, omEntries);
    } catch {
      return null;
    }
  }

  solveBellman(
    startKey: MdpState,
    base: BaseItemEntry,
    ilvl: number,
    targets: readonly TargetSpec[],
    priceBook: PriceBook,
    baseCostEx: number,
  ): BellmanSolution {
    return solveBellmanPolicy(this.engine, startKey, base, ilvl, targets, priceBook, baseCostEx);
  }

  evaluateNextActions(
    state: CraftingState,
    targets: readonly TargetSpec[],
    priceBook: PriceBook,
    protectedModIds?: ReadonlySet<string>,
  ): ActionEval[] {
    const unhitIds = new Set<string>();
    const hitTargetIds = new Set<string>();
    for (const t of targets) {
      if (isTargetSatisfied(t, state)) {
        for (const mid of t.matchingModIds) hitTargetIds.add(mid);
        continue;
      }
      for (const mid of t.matchingModIds) unhitIds.add(mid);
    }
    const protectedSet = protectedModIds ?? new Set<string>();
    const cands: Array<readonly [string, readonly string[]]> = [];

    if (state.rarity === "NORMAL") {
      cands.push(
        ["Orb of Transmutation", []],
        ["Greater Orb of Transmutation", []],
        ["Perfect Orb of Transmutation", []],
        ["Orb of Alchemy", []],
      );
    } else if (state.rarity === "MAGIC") {
      if (hasOpenPrefix(state, "MAGIC") || hasOpenSuffix(state, "MAGIC")) {
        cands.push(
          ["Orb of Augmentation", []],
          ["Greater Orb of Augmentation", []],
          ["Perfect Orb of Augmentation", []],
        );
      }
      cands.push(["Regal Orb", []], ["Greater Regal Orb", []], ["Perfect Regal Orb", []]);
      for (const ess of this.engine.listLevers("essence")) {
        const forced = ess.forcedMods[state.base.poe2dbSlug];
        if (forced !== undefined && unhitIds.has(forced)) {
          cands.push([ess.name, []]);
        }
      }
    } else if (state.rarity === "RARE") {
      for (const ex of ["Exalted Orb", "Greater Exalted Orb", "Perfect Exalted Orb"]) {
        cands.push(
          [ex, []],
          [ex, ["Omen of Sinistral Exaltation"]],
          [ex, ["Omen of Dextral Exaltation"]],
        );
      }
      for (const ch of ["Chaos Orb", "Greater Chaos Orb", "Perfect Chaos Orb"]) {
        cands.push([ch, []], [ch, ["Omen of Whittling"]]);
      }
      cands.push(
        ["Orb of Annulment", []],
        ["Orb of Annulment", ["Omen of Sinistral Annulment"]],
        ["Orb of Annulment", ["Omen of Dextral Annulment"]],
      );
      if (hasDesecratedMod(state)) {
        cands.push(["Orb of Annulment", ["Omen of Light"]]);
      }
      if (
        countFracturableMods(state.mods) >=
          CRAFT_VERSION_RULES.singleItemModCaps.fractureMinFracturableMods &&
        !hasFracturedMod(state)
      ) {
        cands.push(["Fracturing Orb", []]);
      }
      const craftedLevers = [
        ...this.engine.listLevers("perfect_or_corrupted_essence"),
        ...this.engine.listLevers("alloy"),
      ];
      for (const lv of craftedLevers) {
        const forced = lv.forcedMods[state.base.poe2dbSlug];
        if (forced !== undefined && unhitIds.has(forced)) {
          cands.push(
            [lv.name, []],
            [lv.name, ["Omen of Sinistral Crystallisation"]],
            [lv.name, ["Omen of Dextral Crystallisation"]],
          );
        }
      }
      const bfam = boneFamilyForSlug(state.base.poe2dbSlug);
      if (bfam !== null && !hasDesecratedMod(state)) {
        const bname = selectBoneTierForIlvl(state.ilvl, bfam).name;
        cands.push([bname, []], [bname, ["Omen of Abyssal Echoes"]]);
      }
    }

    const results: ActionEval[] = [];
    for (const [lname, omens] of cands) {
      const c = this.actionCost(priceBook, lname, omens);
      if (c === null) continue;
      const targetSet = lname === "Fracturing Orb" ? hitTargetIds : unhitIds;
      const ev = this.engine.evaluateAction(state, targetSet, lname, omens, protectedSet);
      if (ev.hitProbability <= 0.0 && ev.whittling === null) continue;
      const expC = ev.hitProbability > 0 ? c / ev.hitProbability : null;
      results.push({
        lever: ev.lever.name,
        omens: ev.omens.map((o) => o.name),
        stepCostEx: c,
        hitProbability: ev.hitProbability,
        expectedCostPerHitEx: expC,
        collateralRisk: ev.collateralRemoveProbability,
        weightConfidence: ev.weightConfidence,
        notes: ev.notes,
        whittling: ev.whittling,
      });
    }
    results.sort((a, b) => {
      const aNull = a.expectedCostPerHitEx === null ? 1 : 0;
      const bNull = b.expectedCostPerHitEx === null ? 1 : 0;
      if (aNull !== bNull) return aNull - bNull;
      return (a.expectedCostPerHitEx ?? MDP_INF_COST) - (b.expectedCostPerHitEx ?? MDP_INF_COST);
    });
    return results;
  }

  planCraft(
    base: string | BaseItemEntry,
    ilvl: number,
    targetMods: readonly TargetQueryInput[],
    options?: PlanCraftOptions,
  ): CraftPlan {
    const bEntry = typeof base === "string" ? this.engine.resolveBase(base) : base;
    assertRareCraftableBase(bEntry.name);
    const pb =
      options?.priceBook ??
      PriceBook.build(
        options?.currencyPricesEx,
        options?.excluded !== undefined && options.excluded !== null
          ? { excluded: options.excluded }
          : undefined,
      );
    const targets = targetMods.map((t) => this.engine.resolveTarget(bEntry.poe2dbSlug, t, ilvl));
    if (targets.length === 0) {
      throw new Error("At least one target modifier is required.");
    }

    const baseCostEx = options?.baseCostEx ?? 2.0;
    const nSims = options?.nSims ?? 600;
    const seed = options?.seed ?? 42;
    const buyPriceEx = options?.buyPriceEx ?? null;
    const st =
      options?.startingState !== undefined && options.startingState !== null
        ? cloneCraftingState(options.startingState)
        : createCraftingState(bEntry, ilvl, { rarity: "NORMAL" });

    const warnings: string[] = [...pb.warnings];
    if (this.engine.store.patchMismatchWarning !== null) {
      warnings.push(this.engine.store.patchMismatchWarning);
    }
    if (hasFracturedCraftedMod(st)) {
      warnings.push("当前分裂词缀占用唯一 Crafted 名额，0.5.0+ 已禁止全部精华/合金动作。");
    }
    if (!bEntry.hasMeasuredWeights) {
      warnings.push(`底材 \`${bEntry.poe2dbSlug}\` 常规权重未实测（confidence=unmeasured）。`);
    }
    const unmeasuredTargets = targets.filter(isUnmeasuredWeightOnlyTarget);
    for (const ut of unmeasuredTargets) {
      warnings.push(formatUnmeasuredTargetWarning(ut.label, bEntry.poe2dbSlug));
    }

    const buildUnmeasuredPlan = (mdpStatesSolved: number, mdpIterations: number): CraftPlan => ({
      game: "poe2",
      patch: this.engine.patch,
      baseType: bEntry.name,
      baseSlug: bEntry.poe2dbSlug,
      ilvl,
      targets: targets.map((t) => t.label),
      expectedCostEx: null,
      expectedCostDiv: null,
      p50CostEx: null,
      p80CostEx: null,
      p95CostEx: null,
      restartRate: null,
      mdpStatesSolved,
      mdpIterations,
      recommendation: "unmeasured",
      weightConfidence: "unmeasured",
      policySteps: [],
      candidateActions: [],
      warnings,
      usedFallbackPrices: pb.usedFallback,
      buyPriceEx,
      buyVsCraft: null,
    });

    const unhitUnmeasuredTargets = unmeasuredTargets.filter((t) => !isTargetSatisfied(t, st));
    if (unhitUnmeasuredTargets.length > 0) {
      return buildUnmeasuredPlan(0, 0);
    }

    const startKey = stateToMdpKey(st, targets);
    const startCode = encodeMdpState(startKey);
    const freshKey = createFreshMdpState();
    const freshCode = encodeMdpState(freshKey);

    const sol = this.solveBellman(freshKey, bEntry, ilvl, targets, pb, baseCostEx);
    const policy = new Map(sol.policy);
    const values = new Map(sol.values);
    let iters = sol.iterations;

    if (!values.has(startCode)) {
      const sol2 = this.solveBellman(startKey, bEntry, ilvl, targets, pb, baseCostEx);
      for (const [k, v] of sol2.policy.entries()) policy.set(k, v);
      for (const [k, v] of sol2.values.entries()) values.set(k, v);
      iters = Math.max(iters, sol2.iterations);
    }

    const mdpExpected =
      (values.get(startCode) ?? MDP_INF_COST) + (st.rarity === "NORMAL" ? baseCostEx : 0.0);
    if (unmeasuredTargets.length > 0 && mdpExpected >= MDP_INF_COST / 2) {
      return buildUnmeasuredPlan(values.size, iters);
    }

    const replay = replayConcretePolicy(st, targets, policy, baseCostEx, nSims, seed);
    const p50 = percentileSorted(replay.sortedCosts, 0.5);
    const p80 = percentileSorted(replay.sortedCosts, 0.8);
    const p95 = percentileSorted(replay.sortedCosts, 0.95);
    let sumSim = 0.0;
    for (const c of replay.sortedCosts) sumSim += c;
    const meanSim = sumSim / Math.max(1, replay.sortedCosts.length);
    const expCost = mdpExpected < MDP_INF_COST / 2 ? Math.min(mdpExpected, meanSim) : meanSim;

    const protectedSet = new Set<string>();
    if (options?.protectExisting === true) {
      for (const m of st.mods) protectedSet.add(m.modId);
    } else {
      for (const t of targets) {
        for (const m of st.mods) {
          if (t.matchingModIds.has(m.modId)) protectedSet.add(m.modId);
        }
      }
    }

    const cands = this.evaluateNextActions(st, targets, pb, protectedSet);
    const playbook = buildPolicyPlaybook(startKey, targets, policy);

    const freshTotal = (values.get(freshCode) ?? MDP_INF_COST) + baseCostEx;
    const startPolicyAct = policy.get(startCode);
    let rec: "craft" | "buy" | "stop_loss_restart" = "craft";
    if (buyPriceEx !== null && buyPriceEx > 0 && buyPriceEx < expCost * 0.95) {
      rec = "buy";
    } else if (
      st.rarity !== "NORMAL" &&
      (startPolicyAct?.kind === "restart" || expCost > freshTotal * 1.05)
    ) {
      rec = "stop_loss_restart";
    }

    // #23 Pure Buy-vs-Craft comparison hook
    let buyVsCraft: BuyVsCraftComparison | null = null;
    const fracBaseCost = options?.fracturedBaseBuyoutEx ?? null;
    if ((buyPriceEx !== null && buyPriceEx > 0) || (fracBaseCost !== null && fracBaseCost > 0)) {
      let fracCraftCost = options?.fracturedCraftExpectedCostEx ?? null;
      if (
        fracCraftCost === null &&
        fracBaseCost !== null &&
        fracBaseCost > 0 &&
        options?.fracturedStartingState !== undefined &&
        options.fracturedStartingState !== null
      ) {
        const fracKey = stateToMdpKey(options.fracturedStartingState, targets);
        const fracSol = this.solveBellman(fracKey, bEntry, ilvl, targets, pb, fracBaseCost);
        fracCraftCost = fracSol.values.get(encodeMdpState(fracKey)) ?? MDP_INF_COST;
      }
      buyVsCraft = compareBuyVsCraft({
        normalBaseCostEx: baseCostEx,
        normalCraftExpectedCostEx: st.rarity === "NORMAL" ? expCost : freshTotal,
        finishedBuyoutEx: buyPriceEx,
        fracturedBaseBuyoutEx: fracBaseCost,
        fracturedCraftExpectedCostEx: fracCraftCost,
      });
    }

    const confs: WeightConfidence[] =
      playbook.length > 0
        ? playbook.map((s) => s.weightConfidence)
        : cands.slice(0, 5).map((a) => a.weightConfidence);
    if (!bEntry.hasMeasuredWeights || unmeasuredTargets.length > 0) confs.push("unmeasured");
    const overallConf: WeightConfidence = confs.length > 0 ? lowestConfidence(confs) : "unmeasured";

    return {
      game: "poe2",
      patch: this.engine.patch,
      baseType: bEntry.name,
      baseSlug: bEntry.poe2dbSlug,
      ilvl,
      targets: targets.map((t) => t.label),
      expectedCostEx: expCost,
      expectedCostDiv: pb.divineRateEx > 0 ? expCost / pb.divineRateEx : null,
      p50CostEx: p50,
      p80CostEx: p80,
      p95CostEx: p95,
      restartRate: replay.restartRate,
      mdpStatesSolved: values.size,
      mdpIterations: iters,
      recommendation: rec,
      weightConfidence: overallConf,
      policySteps: playbook,
      candidateActions: cands.slice(0, 12),
      warnings,
      usedFallbackPrices: pb.usedFallback,
      buyPriceEx,
      buyVsCraft,
    };
  }
}
