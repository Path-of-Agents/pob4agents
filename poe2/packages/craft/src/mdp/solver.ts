// SPDX-License-Identifier: GPL-3.0-only
/**
 * Clean-room PoE2 1.0 Crafting MDP Solver (`planCraft` & `evaluateNextActions`)
 * with #23 deterministic Buy-vs-Craft comparison hook (ZERO market arbitrage per B-01~B-05).
 * Pure isomorphic module (0 node:* imports).
 */

import type { ModPoolEngine } from "../pool/engine.js";
import type { TargetQueryInput } from "../pool/target_resolver.js";
import { compareBuyVsCraft, PriceBook } from "../price_book.js";
import { percentileSorted, roundDecimals } from "../prng.js";
import {
  EMPTY_STARTING_TAG_LOCK_CONTEXT,
  extractStartingTagLockContext,
  type StartingTagLockContext,
} from "../rules/dynamic_tags.js";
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
  MDP_UNREACHABLE_INIT_COST,
  replayConcretePolicy,
  solveBellmanPolicy,
} from "./bellman.js";
import {
  createFreshMdpState,
  encodeMdpState,
  type MdpAction,
  type MdpState,
  resolveBuiltInLever,
  stateToMdpKey,
} from "./cache.js";

interface UnmeasuredPlanContext {
  readonly patch: string;
  readonly bEntry: BaseItemEntry;
  readonly ilvl: number;
  readonly targets: readonly TargetSpec[];
  readonly warnings: readonly string[];
  readonly usedFallbackPrices: boolean;
  readonly buyPriceEx: number | null;
}

function buildUnmeasuredCraftPlan(
  ctx: UnmeasuredPlanContext,
  mdpStatesSolved: number,
  mdpIterations: number,
): CraftPlan {
  return {
    game: "poe2",
    patch: ctx.patch,
    baseType: ctx.bEntry.name,
    baseSlug: ctx.bEntry.poe2dbSlug,
    ilvl: ctx.ilvl,
    targets: ctx.targets.map((t) => t.label),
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
    warnings: ctx.warnings,
    usedFallbackPrices: ctx.usedFallbackPrices,
    buyPriceEx: ctx.buyPriceEx,
    buyVsCraft: null,
  };
}

function collectProtectedModIds(
  st: CraftingState,
  targets: readonly TargetSpec[],
  protectExisting: boolean,
): Set<string> {
  const protectedSet = new Set<string>();
  if (protectExisting) {
    for (const m of st.mods) protectedSet.add(m.modId);
  } else {
    for (const t of targets) {
      for (const m of st.mods) {
        if (t.matchingModIds.has(m.modId)) protectedSet.add(m.modId);
      }
    }
  }
  return protectedSet;
}

function policyRisksUnmeasuredTarget(
  startKey: MdpState,
  fullMask: number,
  unmeasuredMask: number,
  policy: ReadonlyMap<number, MdpAction>,
): boolean {
  const visited = new Set<number>([encodeMdpState(startKey)]);
  const queue: MdpState[] = [startKey];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined || cur.hitMask === fullMask) continue;
    const act = policy.get(encodeMdpState(cur));
    // v1 MdpState does not track per-mod requiredLevel, so Omen of Whittling cannot be proven
    // safe against removing an already-held unmeasured target.
    if (act === undefined || act.kind === "restart" || act.omens.includes("Omen of Whittling")) {
      return true;
    }
    for (const [ns, p] of act.transitions) {
      if (p <= 0.0) continue;
      if ((ns.hitMask & unmeasuredMask) !== unmeasuredMask) return true;
      const nc = encodeMdpState(ns);
      if (!visited.has(nc)) {
        visited.add(nc);
        queue.push(ns);
      }
    }
  }
  return false;
}

function buildBuyVsCraftWithoutNormal(
  buyPriceEx: number | null,
  fracBaseCost: number | null,
  fracCraftCost: number | null,
): BuyVsCraftComparison | null {
  const options: Array<{
    readonly strategy: "buy_finished" | "craft_from_fractured";
    readonly baseCostEx: number;
    readonly craftCostEx: number;
    readonly totalExpectedEx: number;
  }> = [];
  if (fracBaseCost !== null && fracBaseCost > 0 && fracCraftCost !== null && fracCraftCost >= 0) {
    options.push({
      strategy: "craft_from_fractured",
      baseCostEx: roundDecimals(fracBaseCost, 2),
      craftCostEx: roundDecimals(fracCraftCost, 2),
      totalExpectedEx: roundDecimals(fracBaseCost + fracCraftCost, 2),
    });
  }
  if (buyPriceEx !== null && buyPriceEx > 0) {
    options.push({
      strategy: "buy_finished",
      baseCostEx: roundDecimals(buyPriceEx, 2),
      craftCostEx: 0,
      totalExpectedEx: roundDecimals(buyPriceEx, 2),
    });
  }
  if (options.length === 0) return null;
  options.sort((a, b) => a.totalExpectedEx - b.totalExpectedEx);
  const best = options[0];
  const second = options[1];
  if (best === undefined) return null;
  const savings =
    second !== undefined ? roundDecimals(second.totalExpectedEx - best.totalExpectedEx, 2) : 0;
  return {
    recommendation: best.strategy,
    bestExpectedEx: best.totalExpectedEx,
    savingsVsSecondBestEx: savings,
    options,
    notes:
      best.strategy === "buy_finished"
        ? `Buying finished item (${best.totalExpectedEx} Ex) is optimal among reachable options (fresh normal crafting unmeasured/unreachable).`
        : `Buying fractured base + self-crafting (${best.totalExpectedEx} Ex) is optimal among reachable options (fresh normal crafting unmeasured/unreachable).`,
  };
}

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
    solveStartKey: MdpState,
    restartKey: MdpState,
    base: BaseItemEntry,
    ilvl: number,
    targets: readonly TargetSpec[],
    priceBook: PriceBook,
    baseCostEx: number,
    startingTagLock: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
    fixedValues?: ReadonlyMap<number, number>,
  ): BellmanSolution {
    return solveBellmanPolicy(
      this.engine,
      solveStartKey,
      restartKey,
      base,
      ilvl,
      targets,
      priceBook,
      baseCostEx,
      startingTagLock,
      fixedValues,
    );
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

  private resolvePlanBuyVsCraft(
    bEntry: BaseItemEntry,
    ilvl: number,
    targets: readonly TargetSpec[],
    pb: PriceBook,
    baseCostEx: number,
    normalCraftCost: number | null,
    buyPriceEx: number | null,
    fullMask: number,
    unmeasuredMask: number,
    options?: PlanCraftOptions,
  ): BuyVsCraftComparison | null {
    const fracBaseCost = options?.fracturedBaseBuyoutEx ?? null;
    if ((buyPriceEx === null || buyPriceEx <= 0) && (fracBaseCost === null || fracBaseCost <= 0)) {
      return null;
    }
    let fracCraftCost = options?.fracturedCraftExpectedCostEx ?? null;
    if (
      fracCraftCost === null &&
      fracBaseCost !== null &&
      fracBaseCost > 0 &&
      options?.fracturedStartingState !== undefined &&
      options.fracturedStartingState !== null
    ) {
      const fracKey = stateToMdpKey(options.fracturedStartingState, targets);
      if ((fracKey.hitMask & unmeasuredMask) === unmeasuredMask) {
        const fracTagLock = extractStartingTagLockContext(
          bEntry.tags,
          options.fracturedStartingState.mods,
          targets,
        );
        // Fractured buyout restarts onto another purchased fractured base (`fracKey`) at
        // `fracBaseCost`, matching `ssp_v2/fractured_buyout.ts` (never reusing fresh-base values).
        const fracSol = this.solveBellman(
          fracKey,
          fracKey,
          bEntry,
          ilvl,
          targets,
          pb,
          fracBaseCost,
          fracTagLock,
        );
        const fracRaw = fracSol.values.get(encodeMdpState(fracKey));
        const fracValid =
          fracRaw !== undefined &&
          fracRaw < MDP_UNREACHABLE_INIT_COST &&
          (unmeasuredMask === 0 ||
            !policyRisksUnmeasuredTarget(fracKey, fullMask, unmeasuredMask, fracSol.policy));
        fracCraftCost = fracValid ? fracRaw : null;
      }
    }
    return normalCraftCost !== null
      ? compareBuyVsCraft({
          normalBaseCostEx: baseCostEx,
          normalCraftExpectedCostEx: normalCraftCost,
          finishedBuyoutEx: buyPriceEx,
          fracturedBaseBuyoutEx: fracBaseCost,
          fracturedCraftExpectedCostEx: fracCraftCost,
        })
      : buildBuyVsCraftWithoutNormal(buyPriceEx, fracBaseCost, fracCraftCost);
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
    let unmeasuredMask = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      if (t !== undefined && isUnmeasuredWeightOnlyTarget(t)) {
        unmeasuredMask |= 1 << i;
        warnings.push(formatUnmeasuredTargetWarning(t.label, bEntry.poe2dbSlug));
      }
    }

    const unmeasuredCtx: UnmeasuredPlanContext = {
      patch: this.engine.patch,
      bEntry,
      ilvl,
      targets,
      warnings,
      usedFallbackPrices: pb.usedFallback,
      buyPriceEx,
    };

    if (unmeasuredTargets.some((t) => !isTargetSatisfied(t, st))) {
      return buildUnmeasuredCraftPlan(unmeasuredCtx, 0, 0);
    }

    const startKey = stateToMdpKey(st, targets);
    const startCode = encodeMdpState(startKey);
    const freshKey = createFreshMdpState();
    const freshCode = encodeMdpState(freshKey);

    const policy = new Map<number, MdpAction>();
    const values = new Map<number, number>();
    let freshValues: ReadonlyMap<number, number> | undefined;
    let iters = 0;

    if (unmeasuredMask === 0) {
      const sol = this.solveBellman(freshKey, freshKey, bEntry, ilvl, targets, pb, baseCostEx);
      freshValues = sol.values;
      for (const [k, v] of sol.policy.entries()) policy.set(k, v);
      for (const [k, v] of sol.values.entries()) values.set(k, v);
      iters = sol.iterations;
    }

    const startingTagLock = extractStartingTagLockContext(bEntry.tags, st.mods, targets);
    if (!values.has(startCode)) {
      const sol2 = this.solveBellman(
        startKey,
        freshKey,
        bEntry,
        ilvl,
        targets,
        pb,
        baseCostEx,
        startingTagLock,
        freshValues,
      );
      for (const [k, v] of sol2.policy.entries()) {
        if (!policy.has(k)) policy.set(k, v);
      }
      for (const [k, v] of sol2.values.entries()) {
        if (!values.has(k)) values.set(k, v);
      }
      iters = Math.max(iters, sol2.iterations);
    }

    const fullMask = (1 << targets.length) - 1;
    const mdpExpected =
      (values.get(startCode) ?? MDP_INF_COST) + (st.rarity === "NORMAL" ? baseCostEx : 0.0);
    if (
      unmeasuredMask !== 0 &&
      (mdpExpected >= MDP_UNREACHABLE_INIT_COST ||
        policyRisksUnmeasuredTarget(startKey, fullMask, unmeasuredMask, policy))
    ) {
      return buildUnmeasuredCraftPlan(unmeasuredCtx, values.size, iters);
    }

    const replay = replayConcretePolicy(st, targets, policy, baseCostEx, nSims, seed);
    if (unmeasuredMask !== 0 && (replay.restartRate > 0 || replay.incompleteRate > 0)) {
      return buildUnmeasuredCraftPlan(unmeasuredCtx, values.size, iters);
    }

    const p50 = percentileSorted(replay.sortedCosts, 0.5);
    const p80 = percentileSorted(replay.sortedCosts, 0.8);
    const p95 = percentileSorted(replay.sortedCosts, 0.95);
    let sumSim = 0.0;
    for (const c of replay.sortedCosts) sumSim += c;
    const meanSim = sumSim / Math.max(1, replay.sortedCosts.length);
    const expCost = mdpExpected < MDP_INF_COST / 2 ? Math.min(mdpExpected, meanSim) : meanSim;

    const protectedSet = collectProtectedModIds(st, targets, options?.protectExisting === true);
    const cands = this.evaluateNextActions(st, targets, pb, protectedSet);
    const playbook = buildPolicyPlaybook(startKey, targets, policy);

    const freshRaw = values.get(freshCode);
    const freshReachable =
      unmeasuredMask === 0 && freshRaw !== undefined && freshRaw < MDP_UNREACHABLE_INIT_COST;
    const freshTotal = freshReachable ? freshRaw + baseCostEx : null;
    const startPolicyAct = policy.get(startCode);
    let rec: "craft" | "buy" | "stop_loss_restart" = "craft";
    if (buyPriceEx !== null && buyPriceEx > 0 && buyPriceEx < expCost * 0.95) {
      rec = "buy";
    } else if (
      st.rarity !== "NORMAL" &&
      (startPolicyAct?.kind === "restart" || (freshTotal !== null && expCost > freshTotal * 1.05))
    ) {
      rec = "stop_loss_restart";
    }

    const buyVsCraft = this.resolvePlanBuyVsCraft(
      bEntry,
      ilvl,
      targets,
      pb,
      baseCostEx,
      st.rarity === "NORMAL" ? expCost : freshTotal,
      buyPriceEx,
      fullMask,
      unmeasuredMask,
      options,
    );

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
