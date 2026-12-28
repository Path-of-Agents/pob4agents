// SPDX-License-Identifier: GPL-3.0-only
/**
 * Hypergraph SSP policy iteration & profile weighting evaluator for CraftSolver v2 (`ssp_v2`).
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 */

import type { PrunedHypergraph } from "./bidir_graph.js";
import { computeActionExpectedMoneyCost, type HyperedgeAction } from "./hypergraph_actions.js";
import {
  type DualSolveResult,
  type PolicyEvalOutput,
  solveWith2dLagrangianGate,
} from "./lagrangian_dual.js";
import {
  type CompiledHyperAction,
  evaluateAffineMetric,
  type FinisherParams,
} from "./playbook_replay.js";
import { encodeV2State } from "./state_codec.js";
import type { HumanGateConfig, SspV2ProfileId } from "./types.js";

export const SSP_INF_COST = 1e12;
const MAX_POLICY_ITERS = 44;

export interface ProfileWeighting {
  readonly id: SspV2ProfileId;
  readonly label: string;
  readonly empiricalPenaltyMult: number;
  readonly useLagrangianGate: boolean;
  readonly optimizeClicksOnly: boolean;
}

export const ROUTE_PROFILES: readonly ProfileWeighting[] = [
  {
    id: "safe_steady",
    label: "体感约束推荐线（拉格朗日门控采样中满足重开/点击上限的最低成本方案）",
    empiricalPenaltyMult: 1.35,
    useLagrangianGate: true,
    optimizeClicksOnly: false,
  },
  {
    id: "min_cost",
    label: "极致省钱线（纯市场期望成本最低）",
    empiricalPenaltyMult: 1.0,
    useLagrangianGate: false,
    optimizeClicksOnly: false,
  },
  {
    id: "min_clicks",
    label: "最少步数线（平均点击通货次数最少）",
    empiricalPenaltyMult: 1.0,
    useLagrangianGate: false,
    optimizeClicksOnly: true,
  },
] as const;

function computeActionOptCost(
  act: HyperedgeAction,
  effMoneyCost: number,
  profile: ProfileWeighting,
  lambdaRestart: number,
  lambdaClick: number,
): number {
  const stepClicks = act.kind === "restart" ? 0 : 1.0;
  if (profile.optimizeClicksOnly) {
    return stepClicks;
  }
  let cost = effMoneyCost;
  if (act.confidence === "empirical_estimate" || act.confidence === "unmeasured") {
    cost *= profile.empiricalPenaltyMult;
  }
  if (lambdaClick > 0 && stepClicks > 0) {
    cost += lambdaClick * stepClicks;
  }
  if (lambdaRestart > 0 && act.replacementReturnProb > 0) {
    cost += lambdaRestart * act.replacementReturnProb;
  }
  return cost;
}

interface CompiledActionTopology {
  readonly actionIdx: number;
  readonly raw: HyperedgeAction;
  readonly clickCost: number;
  readonly transitions: ReadonlyArray<readonly [number, number]>;
}

interface CachedGraphPolicyTopology {
  readonly topologyBySid: readonly (readonly CompiledActionTopology[])[];
  readonly activeIds: readonly number[];
  readonly nonFreshRev: readonly number[];
  readonly properInit: Int32Array;
}

const graphPolicyTopologyCache = new WeakMap<PrunedHypergraph, CachedGraphPolicyTopology>();

/**
 * Construct a guaranteed-proper initial policy via fixed-point dead-state peeling followed
 * by reverse shortest-hop BFS from `goalIds`. Guarantees that every state capable of
 * reaching `goalIds` with probability 1 starts with a proper (finite-value) policy so
 * policy iteration never gets trapped in an initial closed non-goal cycle.
 */
function buildProperInitialPolicy(
  nStates: number,
  goalIds: ReadonlySet<number>,
  compiledBySid: readonly (readonly CompiledActionTopology[])[],
): Int32Array {
  const init = new Int32Array(nStates);
  init.fill(-1);
  const alive = new Uint8Array(nStates);
  for (let sid = 0; sid < nStates; sid += 1) {
    if (goalIds.has(sid) || (compiledBySid[sid]?.length ?? 0) > 0) {
      alive[sid] = 1;
    }
  }

  for (let pass = 0; pass < 8; pass += 1) {
    const revEdges: Array<Array<readonly [number, number]>> = Array.from(
      { length: nStates },
      () => [],
    );
    for (let u = 0; u < nStates; u += 1) {
      if (alive[u] === 0 || goalIds.has(u)) continue;
      const acts = compiledBySid[u] ?? [];
      for (let ci = 0; ci < acts.length; ci += 1) {
        const a = acts[ci];
        if (a === undefined) continue;
        let allAlive = true;
        for (const [v, p] of a.transitions) {
          if (p > 1e-12 && alive[v] === 0) {
            allAlive = false;
            break;
          }
        }
        if (!allAlive) continue;
        for (const [v, p] of a.transitions) {
          if (p > 1e-12) revEdges[v]?.push([u, ci]);
        }
      }
    }

    init.fill(-1);
    const reached = new Uint8Array(nStates);
    const q: number[] = [];
    for (const gid of goalIds) {
      if (gid >= 0 && gid < nStates) {
        reached[gid] = 1;
        q.push(gid);
      }
    }
    let head = 0;
    while (head < q.length) {
      const v = q[head];
      head += 1;
      if (v === undefined) continue;
      for (const [u, ci] of revEdges[v] ?? []) {
        if (reached[u] === 0) {
          reached[u] = 1;
          init[u] = ci;
          q.push(u);
        }
      }
    }

    let pruned = false;
    for (let u = 0; u < nStates; u += 1) {
      if (alive[u] === 1 && reached[u] === 0) {
        alive[u] = 0;
        pruned = true;
      }
    }
    if (!pruned) break;
  }
  return init;
}

function getOrBuildGraphTopology(graph: PrunedHypergraph): CachedGraphPolicyTopology {
  const cached = graphPolicyTopologyCache.get(graph);
  if (cached !== undefined) return cached;

  const nStates = graph.states.length;
  const topologyBySid: CompiledActionTopology[][] = Array.from({ length: nStates }, () => []);
  const activeIds: number[] = [];
  for (let sid = 0; sid < nStates; sid += 1) {
    if (graph.goalIds.has(sid)) continue;
    const rawActs = graph.actionsBySid[sid] ?? [];
    if (rawActs.length === 0) continue;
    activeIds.push(sid);
    const list: CompiledActionTopology[] = [];
    for (let ai = 0; ai < rawActs.length; ai += 1) {
      const a = rawActs[ai];
      if (a === undefined) continue;
      const trans: Array<readonly [number, number]> = [];
      let missingProb = 0;
      for (const [ns, p] of a.transitions) {
        const ni = graph.stateIndexByCode.get(encodeV2State(ns));
        if (ni === undefined) missingProb += p;
        else trans.push([ni, p]);
      }
      if (missingProb > 1e-12) continue;
      list.push({
        actionIdx: ai,
        raw: a,
        clickCost: a.kind === "restart" ? 0 : 1.0,
        transitions: trans,
      });
    }
    topologyBySid[sid] = list;
  }

  const nonFreshRev: number[] = [];
  for (let i = activeIds.length - 1; i >= 0; i -= 1) {
    const sid = activeIds[i];
    if (sid !== undefined && sid !== graph.freshId) nonFreshRev.push(sid);
  }
  const properInit = buildProperInitialPolicy(nStates, graph.goalIds, topologyBySid);
  const built: CachedGraphPolicyTopology = {
    topologyBySid,
    activeIds,
    nonFreshRev,
    properInit,
  };
  graphPolicyTopologyCache.set(graph, built);
  return built;
}

function compileGraphActions(
  topology: CachedGraphPolicyTopology,
  nStates: number,
  profile: ProfileWeighting,
  lambdaRestart: number,
  lambdaClick: number,
  effBaseCost: number,
): CompiledHyperAction[][] {
  const compiledBySid: CompiledHyperAction[][] = Array.from({ length: nStates }, () => []);
  for (let i = 0; i < topology.activeIds.length; i += 1) {
    const sid = topology.activeIds[i];
    if (sid === undefined) continue;
    const topoActs = topology.topologyBySid[sid] ?? [];
    const list: CompiledHyperAction[] = new Array(topoActs.length);
    for (let ci = 0; ci < topoActs.length; ci += 1) {
      const t = topoActs[ci];
      if (t === undefined) continue;
      const a = t.raw;
      const effMoney = computeActionExpectedMoneyCost(a, effBaseCost);
      const effAct: HyperedgeAction =
        Math.abs(effMoney - a.baseCostEx) <= 1e-12 ? a : { ...a, baseCostEx: effMoney };
      list[ci] = {
        actionIdx: t.actionIdx,
        raw: effAct,
        optCost: computeActionOptCost(effAct, effMoney, profile, lambdaRestart, lambdaClick),
        moneyCost: effMoney,
        clickCost: t.clickCost,
        transitions: t.transitions,
      };
    }
    compiledBySid[sid] = list;
  }
  return compiledBySid;
}

export function solveHypergraphPolicy(
  graph: PrunedHypergraph,
  profile: ProfileWeighting,
  finisher: FinisherParams,
  lambdaRestart: number,
  lambdaClick: number,
  baseCostEx: number,
  baseCostOverrideEx?: number,
  warmStartPolicy?: Int32Array,
): PolicyEvalOutput {
  const nStates = graph.states.length;
  const policyIdx = new Int32Array(nStates);
  policyIdx.fill(-1);
  const canWarmStart = warmStartPolicy !== undefined && warmStartPolicy.length === nStates;
  const effBaseCost = Math.max(0.1, baseCostOverrideEx ?? baseCostEx);
  const topology = getOrBuildGraphTopology(graph);
  const compiledBySid = compileGraphActions(
    topology,
    nStates,
    profile,
    lambdaRestart,
    lambdaClick,
    effBaseCost,
  );
  const { activeIds, nonFreshRev, properInit } = topology;

  for (let i = 0; i < activeIds.length; i += 1) {
    const sid = activeIds[i];
    if (sid === undefined) continue;
    const list = compiledBySid[sid] ?? [];
    if (list.length === 0) {
      policyIdx[sid] = -1;
      continue;
    }
    const warmAi = canWarmStart ? (warmStartPolicy[sid] ?? -1) : -1;
    let warmCompiledIdx = -1;
    if (warmAi >= 0) {
      for (let ci = 0; ci < list.length; ci += 1) {
        if (list[ci]?.actionIdx === warmAi) {
          warmCompiledIdx = ci;
          break;
        }
      }
    }
    const fallbackCi = properInit[sid] ?? -1;
    policyIdx[sid] = warmCompiledIdx >= 0 ? warmCompiledIdx : Math.max(fallbackCi, 0);
  }

  const goalBrickProb = 1 - finisher.corruptSuccessProb;
  const finisherClicks = finisher.divineExpectedRetries + (finisher.hasCorruptStep ? 1 : 0);
  const goalMoneyCost =
    finisher.divineExtraCostEx + finisher.corruptCostEx + goalBrickProb * effBaseCost;
  const goalOptCost = profile.optimizeClicksOnly
    ? finisherClicks
    : goalMoneyCost + goalBrickProb * lambdaRestart + finisherClicks * lambdaClick;

  let optValues: Float64Array = new Float64Array(nStates);
  let policyConverged = activeIds.length === 0;
  let objectiveSettled = true;
  const chosen: Array<CompiledHyperAction | undefined> = new Array(nStates);
  for (let iter = 0; iter < MAX_POLICY_ITERS; iter += 1) {
    for (let sid = 0; sid < nStates; sid += 1) {
      const pi = policyIdx[sid] ?? -1;
      chosen[sid] = pi >= 0 ? compiledBySid[sid]?.[pi] : undefined;
    }
    const objectiveFlags = { sccUnconverged: false };
    optValues = evaluateAffineMetric(
      nStates,
      graph.freshId,
      graph.goalIds,
      nonFreshRev,
      chosen,
      (a) => a.optCost,
      goalOptCost,
      goalBrickProb,
      false,
      objectiveFlags,
    );
    objectiveSettled = !objectiveFlags.sccUnconverged;

    let changed = false;
    for (const sid of activeIds) {
      const curCi = policyIdx[sid] ?? -1;
      const acts = compiledBySid[sid] ?? [];
      if (acts.length === 0) continue;
      let curQ = SSP_INF_COST * 10;
      let bestCi = -1;
      let bestQ = SSP_INF_COST * 10;
      for (let ci = 0; ci < acts.length; ci += 1) {
        const a = acts[ci];
        if (a === undefined) continue;
        let q = a.optCost;
        for (const [ni, p] of a.transitions) {
          q += p * (optValues[ni] ?? SSP_INF_COST);
        }
        if (ci === curCi) curQ = q;
        if (bestCi < 0 || q < bestQ) {
          bestCi = ci;
          bestQ = q;
        }
      }
      // Tight relative improvement tolerance so small single-step gains on rare-hit crafts
      // (which multiply into huge expected cost savings) are never prematurely ignored.
      const tol = 1e-9 * Math.max(1, Math.abs(curQ));
      if (bestCi >= 0 && bestCi !== curCi && curQ - bestQ > tol) {
        policyIdx[sid] = bestCi;
        changed = true;
      }
    }
    if (!changed) {
      policyConverged = objectiveSettled;
      break;
    }
  }

  const finalChosen: Array<CompiledHyperAction | undefined> = Array.from(
    { length: nStates },
    (_, sid) => {
      const pi = policyIdx[sid] ?? -1;
      return pi >= 0 ? compiledBySid[sid]?.[pi] : undefined;
    },
  );

  // Map compiled list indices back to original graph.actionsBySid indices for replay/playbook
  const mappedPolicyIdx = new Int32Array(nStates);
  mappedPolicyIdx.fill(-1);
  for (let sid = 0; sid < nStates; sid += 1) {
    const pi = policyIdx[sid] ?? -1;
    const chosenEntry = pi >= 0 ? compiledBySid[sid]?.[pi] : undefined;
    if (chosenEntry !== undefined) {
      mappedPolicyIdx[sid] = chosenEntry.actionIdx;
    }
  }

  const evalFlags = { sccUnconverged: false };
  const moneyValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    finalChosen,
    (a) => a.moneyCost,
    goalMoneyCost,
    goalBrickProb,
    false,
    evalFlags,
  );
  const clickValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    finalChosen,
    (a) => a.clickCost,
    finisherClicks,
    goalBrickProb,
    false,
    evalFlags,
  );
  const restartValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    finalChosen,
    () => 0,
    goalBrickProb,
    goalBrickProb,
    true,
    evalFlags,
  );

  return {
    policyIdx: mappedPolicyIdx,
    solvedUnitBaseCostEx: effBaseCost,
    moneyValues,
    clickValues,
    restartValues,
    converged: policyConverged && !evalFlags.sccUnconverged,
  };
}

/**
 * Re-evaluate a fixed policy's exact expected money vector at an arbitrary stock-adjusted
 * base unit price (preserving exact per-outcome jackpot restart floors).
 */
export function evaluateFixedPolicyMoney(
  graph: PrunedHypergraph,
  rawPolicyIdx: Int32Array,
  finisher: FinisherParams,
  unitBaseCostEx: number,
): Float64Array {
  const nStates = graph.states.length;
  const effBase = Math.max(0.1, unitBaseCostEx);
  const chosen: Array<CompiledHyperAction | undefined> = Array.from({ length: nStates });
  const nonFreshRev: number[] = [];
  for (let sid = nStates - 1; sid >= 0; sid -= 1) {
    if (graph.goalIds.has(sid)) continue;
    const rawAi = rawPolicyIdx[sid] ?? -1;
    const a = rawAi >= 0 ? graph.actionsBySid[sid]?.[rawAi] : undefined;
    if (a === undefined) continue;
    const trans: Array<readonly [number, number]> = [];
    let missingProb = 0;
    for (const [ns, p] of a.transitions) {
      const ni = graph.stateIndexByCode.get(encodeV2State(ns));
      if (ni === undefined) missingProb += p;
      else trans.push([ni, p]);
    }
    if (missingProb > 1e-12) continue;
    const effMoney = computeActionExpectedMoneyCost(a, effBase);
    chosen[sid] = {
      actionIdx: rawAi,
      raw: a,
      optCost: effMoney,
      moneyCost: effMoney,
      clickCost: a.kind === "restart" ? 0 : 1.0,
      transitions: trans,
    };
    if (sid !== graph.freshId) nonFreshRev.push(sid);
  }
  const goalBrickProb = 1 - finisher.corruptSuccessProb;
  const goalMoneyCost =
    finisher.divineExtraCostEx + finisher.corruptCostEx + goalBrickProb * effBase;
  return evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    chosen,
    (a) => a.moneyCost,
    goalMoneyCost,
    goalBrickProb,
    false,
  );
}

export function solveProfileWithOptionalGate(
  graph: PrunedHypergraph,
  profile: ProfileWeighting,
  gate: HumanGateConfig,
  finisher: FinisherParams,
  baseCostEx: number,
  baseCostOverrideEx?: number,
  minClicksAnchor?: PolicyEvalOutput,
): DualSolveResult {
  if (!profile.useLagrangianGate) {
    return {
      solution: solveHypergraphPolicy(
        graph,
        profile,
        finisher,
        0,
        0,
        baseCostEx,
        baseCostOverrideEx,
      ),
      achievedTier: "best",
    };
  }
  const probeUnit = Math.max(0.1, baseCostOverrideEx ?? baseCostEx);
  return solveWith2dLagrangianGate(
    (lr, lc, warm) =>
      solveHypergraphPolicy(graph, profile, finisher, lr, lc, baseCostEx, baseCostOverrideEx, warm),
    graph.startId,
    gate,
    minClicksAnchor,
    probeUnit,
    (policyIdx, unitEx) => evaluateFixedPolicyMoney(graph, policyIdx, finisher, unitEx),
  );
}
