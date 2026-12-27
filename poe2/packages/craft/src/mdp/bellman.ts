// SPDX-License-Identifier: GPL-3.0-only
/**
 * Bellman Policy Iteration core (including 558ae24 5+ targets initialization &
 * `tol = min(curQ, 1e6)` convergence fix), xorshift64* policy replay, and playbook builder.
 * Pure isomorphic module (0 node:* imports).
 */

import type { ModPoolEngine } from "../pool/engine.js";
import type { PriceBook } from "../price_book.js";
import { Xorshift64Star } from "../prng.js";
import {
  EMPTY_STARTING_TAG_LOCK_CONTEXT,
  type StartingTagLockContext,
} from "../rules/dynamic_tags.js";
import type { BaseItemEntry, CraftingState, PolicyStep, TargetSpec } from "../types.js";
import {
  createFreshMdpState,
  encodeMdpState,
  type MdpAction,
  type MdpState,
  PoolStatsCache,
  stateToMdpKey,
} from "./cache.js";
import { actionsForMdpState } from "./transitions.js";

export const MDP_INF_COST = 1e12;
export const MDP_UNREACHABLE_INIT_COST = 1e6;
const BFS_STATE_CAP = 4000;
const MAX_POLICY_ITERS = 44;
const MAX_GS_SWEEPS = 30;

interface CompiledMdpAction {
  readonly actionIdx: number;
  readonly effCost: number;
  readonly numOmens: number;
  readonly rawCost: number;
  readonly transitions: ReadonlyArray<readonly [number, number]>;
}

interface CompiledBellmanGraph {
  readonly states: readonly MdpState[];
  readonly stateKeys: readonly number[];
  readonly anchorId: number;
  readonly activeIds: readonly number[];
  readonly nonAnchorRev: readonly number[];
  readonly compiledActions: ReadonlyArray<readonly CompiledMdpAction[]>;
  readonly rawActions: ReadonlyArray<readonly MdpAction[]>;
  readonly policyIdx: Int32Array;
  readonly valuesArr: Float64Array;
}

export interface BellmanSolution {
  readonly policy: Map<number, MdpAction>;
  readonly values: Map<number, number>;
  readonly statesByKey: Map<number, MdpState>;
  readonly iterations: number;
}

function buildBellmanGraph(
  engine: ModPoolEngine,
  solveStartKey: MdpState,
  restartKey: MdpState,
  base: BaseItemEntry,
  ilvl: number,
  targets: readonly TargetSpec[],
  priceBook: PriceBook,
  baseCostEx: number,
  startingTagLock: StartingTagLockContext = EMPTY_STARTING_TAG_LOCK_CONTEXT,
  fixedValues?: ReadonlyMap<number, number>,
): CompiledBellmanGraph {
  const fullMask = (1 << targets.length) - 1;
  const cache = new PoolStatsCache(engine, base, ilvl, targets, priceBook, startingTagLock);
  const stateActions = new Map<number, MdpAction[]>();
  const startCode = encodeMdpState(solveStartKey);
  const restartCode = encodeMdpState(restartKey);
  const visited = new Map<number, MdpState>([[startCode, solveStartKey]]);
  const queue: MdpState[] = [solveStartKey];
  let qHead = 0;

  while (qHead < queue.length && visited.size < BFS_STATE_CAP) {
    const cur = queue[qHead];
    qHead += 1;
    if (cur === undefined || cur.hitMask === fullMask) continue;
    const curCode = encodeMdpState(cur);
    if (fixedValues !== undefined && curCode !== startCode && fixedValues.has(curCode)) {
      continue;
    }
    const acts = actionsForMdpState(cur, restartKey, base, ilvl, targets, cache, baseCostEx);
    stateActions.set(curCode, acts);
    for (const act of acts) {
      for (const [nxt] of act.transitions) {
        const nk = encodeMdpState(nxt);
        if (!visited.has(nk)) {
          visited.set(nk, nxt);
          queue.push(nxt);
        }
      }
    }
  }

  const states: MdpState[] = [];
  const stateKeys: number[] = [];
  const stateIdx = new Map<number, number>();
  for (const [code, st] of visited.entries()) {
    stateIdx.set(code, states.length);
    states.push(st);
    stateKeys.push(code);
  }
  const nStates = states.length;
  const valuesArr = new Float64Array(nStates);
  for (let i = 0; i < nStates; i += 1) {
    const code = stateKeys[i];
    if (states[i]?.hitMask === fullMask) {
      valuesArr[i] = 0.0;
    } else if (
      fixedValues !== undefined &&
      code !== undefined &&
      code !== startCode &&
      fixedValues.has(code)
    ) {
      valuesArr[i] = fixedValues.get(code) ?? MDP_UNREACHABLE_INIT_COST;
    } else {
      valuesArr[i] = MDP_UNREACHABLE_INIT_COST;
    }
  }

  const compiledActions: CompiledMdpAction[][] = Array.from({ length: nStates }, () => []);
  const rawActions: MdpAction[][] = Array.from({ length: nStates }, () => []);
  const activeIds: number[] = [];
  const policyIdx = new Int32Array(nStates);
  policyIdx.fill(-1);

  for (const [code, acts] of stateActions.entries()) {
    if (acts.length === 0) continue;
    const sid = stateIdx.get(code);
    if (sid === undefined) continue;
    activeIds.push(sid);
    rawActions[sid] = acts;
    const cList: CompiledMdpAction[] = [];
    let initAi = -1;
    for (let ai = 0; ai < acts.length; ai += 1) {
      const a = acts[ai];
      if (a === undefined) continue;
      const trans: Array<readonly [number, number]> = [];
      let missingCost = 0.0;
      for (const [ns, p] of a.transitions) {
        const ni = stateIdx.get(encodeMdpState(ns));
        if (ni === undefined) {
          missingCost += p * MDP_INF_COST;
        } else {
          trans.push([ni, p]);
        }
      }
      cList.push({
        actionIdx: ai,
        effCost: a.costEx + missingCost,
        numOmens: a.omens.length,
        rawCost: a.costEx,
        transitions: trans,
      });
      // 558ae24 fix: initialize to first finite non-restart action so 5+ targets never lock on Restart
      if (initAi < 0 && a.kind !== "restart" && missingCost === 0.0) {
        initAi = ai;
      }
    }
    compiledActions[sid] = cList;
    policyIdx[sid] = Math.max(initAi, 0);
  }

  const startId = stateIdx.get(startCode) ?? 0;
  const anchorId = stateIdx.get(restartCode) ?? startId;
  const nonAnchorRev: number[] = [];
  for (let i = activeIds.length - 1; i >= 0; i -= 1) {
    const sid = activeIds[i];
    if (sid !== undefined && sid !== anchorId) nonAnchorRev.push(sid);
  }

  return {
    states,
    stateKeys,
    anchorId,
    activeIds,
    nonAnchorRev,
    compiledActions,
    rawActions,
    policyIdx,
    valuesArr,
  };
}

function evaluateCurrentPolicy(
  graph: CompiledBellmanGraph,
  aArr: Float64Array,
  bArr: Float64Array,
): void {
  const { anchorId, nonAnchorRev, compiledActions, policyIdx, valuesArr } = graph;
  const nonAnchorPol: Array<readonly [number, number, ReadonlyArray<readonly [number, number]>]> =
    [];
  for (const sid of nonAnchorRev) {
    const act = compiledActions[sid]?.[policyIdx[sid] ?? 0];
    if (act === undefined) continue;
    const tr0 = act.transitions[0];
    if (act.transitions.length === 1 && tr0 !== undefined && tr0[0] === anchorId) {
      aArr[sid] = act.effCost;
      bArr[sid] = tr0[1];
    } else {
      nonAnchorPol.push([sid, act.effCost, act.transitions]);
    }
  }

  for (let sweep = 0; sweep < MAX_GS_SWEEPS; sweep += 1) {
    let maxDa = 0.0;
    let maxDb = 0.0;
    for (const [sid, effCost, trans] of nonAnchorPol) {
      let na = effCost;
      let nb = 0.0;
      let pSelf = 0.0;
      for (const [ni, p] of trans) {
        if (ni === sid) {
          pSelf += p;
        } else if (ni === anchorId) {
          nb += p;
        } else {
          na += p * (aArr[ni] ?? 0.0);
          nb += p * (bArr[ni] ?? 0.0);
        }
      }
      if (pSelf > 0.0) {
        if (pSelf < 1.0 - 1e-12) {
          const inv = 1.0 / (1.0 - pSelf);
          na *= inv;
          nb *= inv;
        } else {
          na = MDP_INF_COST;
        }
      }
      if (na > MDP_INF_COST) na = MDP_INF_COST;
      const da = Math.abs(na - (aArr[sid] ?? 0.0));
      const db = Math.abs(nb - (bArr[sid] ?? 0.0));
      if (da > maxDa) maxDa = da;
      if (db > maxDb) maxDb = db;
      aArr[sid] = na;
      bArr[sid] = nb;
    }
    if (maxDa < 1e-2 && maxDb < 1e-6) break;
  }

  const anchorPol = policyIdx[anchorId] ?? -1;
  let vAnchor = valuesArr[anchorId] ?? MDP_INF_COST;
  if (anchorPol >= 0) {
    const act = compiledActions[anchorId]?.[anchorPol];
    if (act !== undefined) {
      let aS = act.effCost;
      let bS = 0.0;
      for (const [ni, p] of act.transitions) {
        if (ni === anchorId) {
          bS += p;
        } else {
          aS += p * (aArr[ni] ?? 0.0);
          bS += p * (bArr[ni] ?? 0.0);
        }
      }
      vAnchor = bS < 1.0 - 1e-12 ? Math.min(MDP_INF_COST, aS / (1.0 - bS)) : MDP_INF_COST;
      valuesArr[anchorId] = vAnchor;
    }
  }

  for (const sid of nonAnchorRev) {
    const v = (aArr[sid] ?? 0.0) + (bArr[sid] ?? 0.0) * vAnchor;
    valuesArr[sid] = Math.min(v, MDP_INF_COST);
  }
}

export function solveBellmanPolicy(
  engine: ModPoolEngine,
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
  const graph = buildBellmanGraph(
    engine,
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
  const nStates = graph.states.length;
  const aArr = Float64Array.from(graph.valuesArr);
  const bArr = new Float64Array(nStates);

  let iters = 0;
  for (let it = 0; it < MAX_POLICY_ITERS; it += 1) {
    iters += 1;
    evaluateCurrentPolicy(graph, aArr, bArr);

    let changed = false;
    for (const sid of graph.activeIds) {
      const curAi = graph.policyIdx[sid] ?? 0;
      let curQ = MDP_INF_COST * 10.0;
      let bestAi = -1;
      let bestQ = MDP_INF_COST * 10.0;
      let bestNo = 0;
      let bestRc = 0.0;
      const acts = graph.compiledActions[sid] ?? [];
      for (const a of acts) {
        let q = a.effCost;
        for (const [ni, p] of a.transitions) {
          q += p * (graph.valuesArr[ni] ?? MDP_INF_COST);
        }
        if (a.actionIdx === curAi) curQ = q;
        const better =
          bestAi < 0 ||
          q < bestQ ||
          (q === bestQ && (a.numOmens < bestNo || (a.numOmens === bestNo && a.rawCost < bestRc)));
        if (better) {
          bestAi = a.actionIdx;
          bestQ = q;
          bestNo = a.numOmens;
          bestRc = a.rawCost;
        }
      }
      // 558ae24 fix: cap tol at 1e-5 * min(curQ, 1e6) so finite improvements beat INF_COST
      const tol = curQ < 1.0 ? 1e-6 : 1e-5 * Math.min(curQ, 1e6);
      if (bestAi !== curAi && curQ - bestQ > tol) {
        graph.policyIdx[sid] = bestAi;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const values = new Map<number, number>();
  const statesByKey = new Map<number, MdpState>();
  for (let i = 0; i < nStates; i += 1) {
    const code = graph.stateKeys[i];
    const st = graph.states[i];
    if (code !== undefined && st !== undefined) {
      values.set(code, graph.valuesArr[i] ?? MDP_INF_COST);
      statesByKey.set(code, st);
    }
  }
  const policy = new Map<number, MdpAction>();
  for (const sid of graph.activeIds) {
    const code = graph.stateKeys[sid];
    const act = graph.rawActions[sid]?.[graph.policyIdx[sid] ?? 0];
    if (code !== undefined && act !== undefined) {
      policy.set(code, act);
    }
  }
  return { policy, values, statesByKey, iterations: iters };
}

interface CompiledStepEntry {
  readonly costEx: number;
  readonly cp0: number;
  readonly nid0: number;
  readonly rest: ReadonlyArray<readonly [number, number]>;
}

export function replayConcretePolicy(
  startState: CraftingState,
  targets: readonly TargetSpec[],
  policy: ReadonlyMap<number, MdpAction>,
  baseCostEx: number,
  nSims: number,
  seed: number,
): {
  readonly sortedCosts: readonly number[];
  readonly restartRate: number;
  readonly incompleteRate: number;
} {
  const rng = Xorshift64Star.fromSeed(seed === 0 ? 1 : Math.abs(Math.trunc(seed)));
  const fullMask = (1 << targets.length) - 1;
  const startKey = stateToMdpKey(startState, targets);
  const freshKey = createFreshMdpState();

  const stateIdx = new Map<number, number>();
  const states: MdpState[] = [];
  const intern = (st: MdpState): number => {
    const code = encodeMdpState(st);
    const existing = stateIdx.get(code);
    if (existing !== undefined) return existing;
    const sid = states.length;
    stateIdx.set(code, sid);
    states.push(st);
    return sid;
  };

  const startId = intern(startKey);
  const freshId = intern(freshKey);
  for (const [code, act] of policy.entries()) {
    if (!stateIdx.has(code)) {
      const sid = states.length;
      stateIdx.set(code, sid);
      // Dummy non-goal placeholder if state code only appeared as key
      states.push({
        rarity: "RARE",
        hitMask: Math.floor(code / 2048),
        nPref: (code >> 2) & 3,
        nSuff: (code >> 4) & 3,
        hasCrafted: ((code >> 6) & 1) !== 0,
        hasDesecrated: ((code >> 7) & 1) !== 0,
        hasFracturedTarget: ((code >> 8) & 1) !== 0,
        hasAbyssMark: ((code >> 9) & 1) !== 0,
        ...(((code >> 10) & 1) !== 0 ? { hasStartingTagLock: true } : {}),
      });
    }
    for (const [ns] of act.transitions) {
      intern(ns);
    }
  }

  const isGoal = states.map((s) => s.hitMask === fullMask);
  const stepTable: Array<CompiledStepEntry | null> = Array.from(
    { length: states.length },
    () => null,
  );
  for (const [code, act] of policy.entries()) {
    if (act.kind === "restart" || act.transitions.length === 0) continue;
    const ordered: Array<readonly [number, number]> = [];
    for (const [ns, p] of act.transitions) {
      if (p <= 0.0) continue;
      const nid = stateIdx.get(encodeMdpState(ns));
      if (nid !== undefined) ordered.push([p, nid]);
    }
    if (ordered.length === 0) continue;
    ordered.sort((a, b) => (b[0] !== a[0] ? b[0] - a[0] : a[1] - b[1]));
    let acc = 0.0;
    const cum: Array<readonly [number, number]> = [];
    const lastI = ordered.length - 1;
    for (let i = 0; i < ordered.length; i += 1) {
      const pair = ordered[i];
      if (pair === undefined) continue;
      acc += pair[0];
      cum.push([i === lastI ? 1.0 : acc, pair[1]]);
    }
    const first = cum[0];
    const sid = stateIdx.get(code);
    if (first !== undefined && sid !== undefined) {
      stepTable[sid] = {
        costEx: act.costEx,
        cp0: first[0],
        nid0: first[1],
        rest: cum.slice(1),
      };
    }
  }

  const initCost = startState.rarity === "NORMAL" ? baseCostEx : 0.0;
  const runs = Math.max(10, nSims);
  const costs: number[] = [];
  let restarts = 0;
  let incomplete = 0;
  for (let sim = 0; sim < runs; sim += 1) {
    let cur = startId;
    let totalC = initCost;
    let didRestart = false;
    for (let step = 0; step < 800; step += 1) {
      if (isGoal[cur] === true) break;
      const entry = stepTable[cur];
      if (entry === undefined || entry === null) {
        cur = freshId;
        totalC += baseCostEx;
        didRestart = true;
        continue;
      }
      totalC += entry.costEx;
      if (entry.rest.length === 0) {
        cur = entry.nid0;
      } else {
        const r = rng.nextFloat();
        if (r <= entry.cp0) {
          cur = entry.nid0;
        } else {
          for (const [cp, nid] of entry.rest) {
            if (r <= cp) {
              cur = nid;
              break;
            }
          }
        }
      }
    }
    if (isGoal[cur] !== true) incomplete += 1;
    costs.push(totalC);
    if (didRestart) restarts += 1;
  }
  costs.sort((a, b) => a - b);
  return {
    sortedCosts: costs,
    restartRate: restarts / Math.max(1, costs.length),
    incompleteRate: incomplete / Math.max(1, costs.length),
  };
}

function popcount(n: number): number {
  let x = n >>> 0;
  let c = 0;
  while (x !== 0) {
    x &= x - 1;
    c += 1;
  }
  return c;
}

export function buildPolicyPlaybook(
  startKey: MdpState,
  targets: readonly TargetSpec[],
  policy: ReadonlyMap<number, MdpAction>,
): PolicyStep[] {
  const steps: PolicyStep[] = [];
  let cur = startKey;
  const fullMask = (1 << targets.length) - 1;
  const seen = new Set<number>();

  for (let stepIdx = 1; stepIdx < 12; stepIdx += 1) {
    const code = encodeMdpState(cur);
    if (cur.hitMask === fullMask || seen.has(code)) break;
    seen.add(code);
    const act = policy.get(code);
    if (act === undefined) break;

    const prog = act.transitions.filter(([ns]) => ns.hitMask > cur.hitMask);
    let hitP = 0.0;
    for (const [, p] of prog) hitP += p;

    let nextSt = act.transitions[0]?.[0];
    if (prog.length > 0) {
      let bestPair = prog[0];
      for (const pair of prog.slice(1)) {
        if (bestPair === undefined) {
          bestPair = pair;
          continue;
        }
        const pcA = popcount(pair[0].hitMask);
        const pcB = popcount(bestPair[0].hitMask);
        if (pcA > pcB || (pcA === pcB && pair[1] > bestPair[1])) {
          bestPair = pair;
        }
      }
      nextSt = bestPair?.[0];
    }
    if (nextSt === undefined) break;

    const missStates = act.transitions
      .filter(([ns]) => ns.hitMask <= cur.hitMask)
      .map(([ns]) => ns);
    let onMiss = "止损重开（换白底重新起手）";
    const firstMiss = missStates[0];
    if (firstMiss !== undefined) {
      const mAct = policy.get(encodeMdpState(firstMiss));
      if (mAct !== undefined && mAct.kind === "lever") {
        const omTxt = mAct.omens.length > 0 ? ` + ${mAct.omens.join(" + ")}` : "";
        onMiss = `抢救: ${mAct.leverName}${omTxt}`;
      }
    }

    const newBits = nextSt.hitMask & ~cur.hitMask;
    const goalNames: string[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      if ((newBits & (1 << i)) !== 0) {
        const lbl = targets[i]?.label;
        if (lbl !== undefined) goalNames.push(lbl);
      }
    }
    steps.push({
      stepIndex: stepIdx,
      stage: `${cur.rarity} (${cur.nPref}P/${cur.nSuff}S)`,
      action: act.leverName,
      omens: act.omens,
      goal: goalNames.length > 0 ? goalNames.join(", ") : "推进稀有度/槽位检查点",
      stepCostEx: act.costEx,
      hitProbability: hitP,
      onMiss,
      weightConfidence: act.confidence,
      notes: act.note,
    });
    cur = nextSt;
  }
  return steps;
}
