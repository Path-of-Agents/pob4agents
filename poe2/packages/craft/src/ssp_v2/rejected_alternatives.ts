// SPDX-License-Identifier: GPL-3.0-only
/**
 * CraftSolver v2 (`ssp_v2`) "Why A beats B" runner-up comparison extractor.
 * Evaluates competing non-recommended actions at the primary route's decision states via exact
 * fixed-policy affine evaluation (zero fabricated formulas; unreachable/infinite actions omitted).
 * Pure isomorphic module (0 node:* imports, 0 coupling to `mdp/*`).
 */

import { roundDecimals } from "../prng.js";
import { computeActionExpectedMoneyCost, type HyperedgeAction } from "./action_pruning.js";
import { AFFINE_INF_COST, type CompiledHyperAction, evaluateAffineMetric } from "./affine_eval.js";
import type { PrunedHypergraph } from "./bidir_graph.js";
import type { PolicyEvalOutput } from "./lagrangian_dual.js";
import type { FinisherParams } from "./playbook_replay.js";
import { encodeV2State, isGoalSatisfiedV2, popcountBits } from "./state_codec.js";
import type {
  RejectedAlternativeContrastKind,
  RejectedAlternativeReasonCode,
  ResolvedGoalSet,
  SspV2AlternativeActionMetrics,
  SspV2ProfileId,
  SspV2RejectedAlternative,
} from "./types.js";

const FEASIBLE_COST_CAP = 1e9;
const MAX_PLAYBOOK_SCAN_STEPS = 6;
const MAX_REJECTED_ALTERNATIVES = 2;

interface FixedPolicyMetrics {
  readonly money: number;
  readonly clicks: number;
  readonly restarts: number;
  readonly converged: boolean;
}

function evaluateFixedPolicyMetricsAtState(
  graph: PrunedHypergraph,
  rawPolicyIdx: Int32Array,
  finisher: FinisherParams,
  unitBaseCostEx: number,
  targetSid: number,
): FixedPolicyMetrics | null {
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
  if (chosen[targetSid] === undefined) return null;

  const goalBrickProb = 1 - finisher.corruptSuccessProb;
  const finisherClicks = finisher.divineExpectedRetries + (finisher.hasCorruptStep ? 1 : 0);
  const goalMoneyCost =
    finisher.divineExtraCostEx + finisher.corruptCostEx + goalBrickProb * effBase;
  const flags = { sccUnconverged: false };
  const moneyValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    chosen,
    (a) => a.moneyCost,
    goalMoneyCost,
    goalBrickProb,
    false,
    flags,
  );
  const clickValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    chosen,
    (a) => a.clickCost,
    finisherClicks,
    goalBrickProb,
    false,
    flags,
  );
  const restartValues = evaluateAffineMetric(
    nStates,
    graph.freshId,
    graph.goalIds,
    nonFreshRev,
    chosen,
    () => 0,
    goalBrickProb,
    goalBrickProb,
    true,
    flags,
  );
  const money = moneyValues[targetSid] ?? AFFINE_INF_COST;
  const clicks = clickValues[targetSid] ?? AFFINE_INF_COST;
  const restarts = restartValues[targetSid] ?? AFFINE_INF_COST;
  if (!Number.isFinite(money) || money >= FEASIBLE_COST_CAP || flags.sccUnconverged) {
    return null;
  }
  return { money, clicks, restarts, converged: true };
}

function actionLabel(act: HyperedgeAction): string {
  return act.omens.length > 0 ? `${act.leverName} + ${act.omens.join(" + ")}` : act.leverName;
}

function actionSignature(act: HyperedgeAction): string {
  return `${act.leverName}\0${[...act.omens].sort().join("\0")}`;
}

function leverFamilyOf(act: HyperedgeAction): string {
  if (act.kind === "restart") return "restart";
  const nm = act.leverName;
  if (nm.includes("Transmutation")) return "transmute";
  if (nm.includes("Augmentation")) return "augment";
  if (nm.includes("Regal")) return "regal";
  if (nm.includes("Exalted")) return "exalt";
  if (nm.includes("Chaos")) return "chaos";
  if (nm.includes("Annulment")) return "annul";
  if (nm.includes("Fracturing")) return "fracture";
  if (nm.includes("Alchemy")) return "alchemy";
  if (
    nm.includes("Jawbone") ||
    nm.includes("Rib") ||
    nm.includes("Collarbone") ||
    nm.includes("Cranium") ||
    nm.includes("Vertebrae")
  ) {
    return "bone";
  }
  if (nm.includes("Essence")) return "essence";
  return nm;
}

function classifyContrast(
  best: HyperedgeAction,
  alt: HyperedgeAction,
): RejectedAlternativeContrastKind {
  if (leverFamilyOf(best) !== leverFamilyOf(alt)) return "different_lever";
  const bestOmenKey = [...best.omens].sort().join("\0");
  const altOmenKey = [...alt.omens].sort().join("\0");
  if (bestOmenKey !== altOmenKey) return "omen_vs_bare";
  return "orb_tier";
}

function contrastRank(kind: RejectedAlternativeContrastKind): number {
  return kind === "different_lever" ? 0 : kind === "omen_vs_bare" ? 1 : 2;
}

function oneStepBellmanQ(
  graph: PrunedHypergraph,
  act: HyperedgeAction,
  moneyValues: Float64Array,
  effBaseCostEx: number,
): number | null {
  let q = computeActionExpectedMoneyCost(act, effBaseCostEx);
  for (const [ns, p] of act.transitions) {
    const ni = graph.stateIndexByCode.get(encodeV2State(ns));
    if (ni === undefined) return null;
    const v = moneyValues[ni] ?? AFFINE_INF_COST;
    if (!Number.isFinite(v) || v >= FEASIBLE_COST_CAP) return null;
    q += p * v;
  }
  return Number.isFinite(q) && q < FEASIBLE_COST_CAP ? q : null;
}

function stepCostForDisplay(act: HyperedgeAction, effBaseCostEx: number): number {
  return roundDecimals(act.kind === "restart" ? effBaseCostEx : act.currencyCostEx, 2);
}

function shareMatchesHit(m: SspV2AlternativeActionMetrics): boolean {
  return m.poolWeightShare !== null && Math.abs(m.poolWeightShare - m.hitProbability) <= 1e-4;
}

function formatSummaryZh(
  reasonCode: RejectedAlternativeReasonCode,
  rec: SspV2AlternativeActionMetrics,
  rej: SspV2AlternativeActionMetrics,
  deltaCost: number,
  costRatio: number | null,
): string {
  const recName = rec.omens.length > 0 ? `${rec.action} + ${rec.omens.join(" + ")}` : rec.action;
  const rejName = rej.omens.length > 0 ? `${rej.action} + ${rej.omens.join(" + ")}` : rej.action;
  const ratioTxt = costRatio !== null ? `，${costRatio.toFixed(2)}x` : "";
  const recShareTxt =
    rec.poolWeightShare !== null && !shareMatchesHit(rec)
      ? `，池权重占比 ${(rec.poolWeightShare * 100).toFixed(2)}%`
      : "";
  const rejShareTxt =
    rej.poolWeightShare !== null && !shareMatchesHit(rej)
      ? `，池权重占比 ${(rej.poolWeightShare * 100).toFixed(2)}%`
      : "";
  const bothShareTxt =
    rec.poolWeightShare !== null &&
    rej.poolWeightShare !== null &&
    !(shareMatchesHit(rec) && shareMatchesHit(rej))
      ? `（池权重占比 ${(rej.poolWeightShare * 100).toFixed(2)}% vs ${(rec.poolWeightShare * 100).toFixed(2)}%）`
      : rec.poolWeightShare === null && rej.poolWeightShare !== null && !shareMatchesHit(rej)
        ? `（池权重占比 ${(rej.poolWeightShare * 100).toFixed(2)}%）`
        : "";
  if (reasonCode === "ergonomic_gate") {
    return `改用 ${rejName} 期望总成本 ${rej.expectedTotalCostEx.toFixed(1)} Ex，但预计重开 ${rej.expectedRestarts.toFixed(1)} 次 / 点击 ${rej.expectedClicks.toFixed(1)} 次高于推荐 ${recName}（${rec.expectedRestarts.toFixed(1)} 次重开 / ${rec.expectedClicks.toFixed(1)} 次点击），受体感约束淘汰。`;
  }
  if (reasonCode === "fewer_clicks") {
    const extraClicks = Math.max(0, rej.expectedClicks - rec.expectedClicks);
    return `改用 ${rejName} 预计需 ${rej.expectedClicks.toFixed(1)} 次点击（多点 +${extraClicks.toFixed(1)} 次，期望 ${rej.expectedTotalCostEx.toFixed(1)} Ex），而推荐 ${recName} 仅需 ${rec.expectedClicks.toFixed(1)} 次点击。`;
  }
  if (rec.action === "Restart (Fresh Base)") {
    return `继续用 ${rejName} 续做期望总成本 ${rej.expectedTotalCostEx.toFixed(1)} Ex（较止损换白底重开 ${rec.expectedTotalCostEx.toFixed(1)} Ex 多花 +${deltaCost.toFixed(1)} Ex${ratioTxt}）；续做单步 ${rej.stepCostEx.toFixed(2)} Ex vs 重开底材 ${rec.stepCostEx.toFixed(2)} Ex，单步命中 ${(rej.hitProbability * 100).toFixed(2)}%${rejShareTxt}。`;
  }
  if (rej.action === "Restart (Fresh Base)") {
    return `继续用 ${recName} 续做期望总成本 ${rec.expectedTotalCostEx.toFixed(1)} Ex（较止损换白底重开 ${rej.expectedTotalCostEx.toFixed(1)} Ex 省 ${deltaCost.toFixed(1)} Ex）；续做单步 ${rec.stepCostEx.toFixed(2)} Ex（单步命中 ${(rec.hitProbability * 100).toFixed(2)}%${recShareTxt}）vs 重开底材 ${rej.stepCostEx.toFixed(2)} Ex。`;
  }
  return `改用 ${rejName} 期望总成本 ${rej.expectedTotalCostEx.toFixed(1)} Ex（较推荐 ${recName} ${rec.expectedTotalCostEx.toFixed(1)} Ex 多花 +${deltaCost.toFixed(1)} Ex${ratioTxt}）；单步成本 ${rej.stepCostEx.toFixed(2)} vs ${rec.stepCostEx.toFixed(2)} Ex，推进率 ${(rej.hitProbability * 100).toFixed(2)}% vs ${(rec.hitProbability * 100).toFixed(2)}%${bothShareTxt}。`;
}

function collectPlaybookSids(
  graph: PrunedHypergraph,
  policyIdx: Int32Array,
  stateValues: Float64Array,
  goalSet: ResolvedGoalSet,
): Array<{ readonly stepIndex: number; readonly sid: number; readonly stage: string }> {
  const out: Array<{ readonly stepIndex: number; readonly sid: number; readonly stage: string }> =
    [];
  const seen = new Set<number>();
  let cur = graph.startId;
  const isContinuingSid = (sid: number | undefined): boolean => {
    if (sid === undefined) return false;
    if (graph.goalIds.has(sid)) return true;
    const pi = policyIdx[sid] ?? -1;
    return pi >= 0 && graph.actionsBySid[sid]?.[pi]?.kind !== "restart";
  };

  for (let stepIndex = 1; stepIndex <= MAX_PLAYBOOK_SCAN_STEPS; stepIndex += 1) {
    if (graph.goalIds.has(cur) || seen.has(cur)) break;
    seen.add(cur);
    const curState = graph.states[cur];
    const pi = policyIdx[cur] ?? -1;
    const act = pi >= 0 ? graph.actionsBySid[cur]?.[pi] : undefined;
    if (curState === undefined || act === undefined) break;
    out.push({
      stepIndex,
      sid: cur,
      stage: `${curState.rarity} (${curState.nPref}P/${curState.nSuff}S)`,
    });

    const curHits = popcountBits(curState.hitMask);
    const curMust = popcountBits(curState.hitMask & goalSet.mustHaveMask);
    const isTargetProg = (ns: typeof curState): boolean =>
      isGoalSatisfiedV2(ns.hitMask, goalSet) ||
      popcountBits(ns.hitMask & goalSet.mustHaveMask) > curMust ||
      popcountBits(ns.hitMask) > curHits ||
      (curState.fracturedTargetIdx < 0 && ns.fracturedTargetIdx >= 0);
    const isStageProg = (ns: typeof curState): boolean =>
      isTargetProg(ns) || (curState.rarity === "NORMAL" && ns.rarity === "MAGIC");
    const targetProg = act.transitions.filter(([ns]) => isTargetProg(ns));
    const prog =
      targetProg.length > 0 ? targetProg : act.transitions.filter(([ns]) => isStageProg(ns));
    let nextState = act.transitions[0]?.[0];
    if (prog.length > 0) {
      prog.sort((a, b) => {
        const sidA = graph.stateIndexByCode.get(encodeV2State(a[0]));
        const sidB = graph.stateIndexByCode.get(encodeV2State(b[0]));
        const contDiff = (isContinuingSid(sidB) ? 1 : 0) - (isContinuingSid(sidA) ? 1 : 0);
        if (contDiff !== 0) return contDiff;
        const goalDiff =
          (sidB !== undefined && graph.goalIds.has(sidB) ? 1 : 0) -
          (sidA !== undefined && graph.goalIds.has(sidA) ? 1 : 0);
        if (goalDiff !== 0) return goalDiff;
        const vA = sidA !== undefined ? (stateValues[sidA] ?? AFFINE_INF_COST) : AFFINE_INF_COST;
        const vB = sidB !== undefined ? (stateValues[sidB] ?? AFFINE_INF_COST) : AFFINE_INF_COST;
        if (Math.abs(vA - vB) > 1e-3) return vA - vB;
        return b[1] - a[1];
      });
      nextState = prog[0]?.[0];
    }
    if (nextState === undefined) break;
    const nextSid = graph.stateIndexByCode.get(encodeV2State(nextState));
    if (nextSid === undefined) break;
    cur = nextSid;
  }
  return out;
}

export interface BuildRejectedAlternativesInput {
  readonly graph: PrunedHypergraph;
  readonly goalSet: ResolvedGoalSet;
  readonly profileId: SspV2ProfileId;
  readonly evalOutput: PolicyEvalOutput;
  readonly finisher: FinisherParams;
  readonly effBaseCostEx: number;
  readonly chargeInitialBase: boolean;
}

interface CandidateEvalRow {
  readonly entry: SspV2RejectedAlternative;
  readonly rejectedFamily: string;
  readonly sortGap: number;
}

export function buildRejectedAlternatives(
  input: BuildRejectedAlternativesInput,
): SspV2RejectedAlternative[] {
  const { graph, goalSet, profileId, evalOutput, finisher, effBaseCostEx, chargeInitialBase } =
    input;
  const playbookSids = collectPlaybookSids(
    graph,
    evalOutput.policyIdx,
    evalOutput.moneyValues,
    goalSet,
  );
  const allRows: CandidateEvalRow[] = [];

  for (const { stepIndex, sid, stage } of playbookSids) {
    const bestAi = evalOutput.policyIdx[sid] ?? -1;
    const actions = graph.actionsBySid[sid] ?? [];
    const bestAct = bestAi >= 0 ? actions[bestAi] : undefined;
    if (bestAct === undefined || actions.length <= 1) continue;

    const initOffset = sid === graph.startId && chargeInitialBase ? effBaseCostEx : 0;
    const bestFixed = evaluateFixedPolicyMetricsAtState(
      graph,
      evalOutput.policyIdx,
      finisher,
      effBaseCostEx,
      sid,
    );
    if (bestFixed === null) continue;
    const bestTotalCost = initOffset + bestFixed.money;
    const bestSig = actionSignature(bestAct);

    // Pre-screen by (rejectedFamily, contrastKind) using exact 1-step Bellman Q so fixed-policy
    // evaluation only runs on the strongest runner-up per distinct intuitive category.
    // Within the same lever bucket, prefer actions that actually advance toward a target
    // (`progressProb > 0`) over 0%-progress detour steps (e.g. wrong-side exalt before optimal step).
    const bestPerBucket = new Map<
      string,
      { readonly ai: number; readonly q: number; readonly hasProg: boolean }
    >();
    for (let ai = 0; ai < actions.length; ai += 1) {
      if (ai === bestAi) continue;
      const altAct = actions[ai];
      if (altAct === undefined || actionSignature(altAct) === bestSig) continue;
      const q = oneStepBellmanQ(graph, altAct, evalOutput.moneyValues, effBaseCostEx);
      if (q === null) continue;
      const contrast = classifyContrast(bestAct, altAct);
      const fam = leverFamilyOf(altAct);
      const bucketKey = `${fam}\0${contrast}`;
      const hasProg = altAct.kind === "restart" || altAct.progressProb > 1e-12;
      const prev = bestPerBucket.get(bucketKey);
      const better =
        prev === undefined ||
        (hasProg && !prev.hasProg) ||
        (hasProg === prev.hasProg &&
          (q < prev.q - 1e-6 ||
            (Math.abs(q - prev.q) <= 1e-6 &&
              actionLabel(altAct).localeCompare(actionLabel(actions[prev.ai] ?? altAct)) < 0)));
      if (better) {
        bestPerBucket.set(bucketKey, { ai, q, hasProg });
      }
    }

    for (const { ai } of bestPerBucket.values()) {
      const altAct = actions[ai];
      if (altAct === undefined) continue;
      const altPolicy = Int32Array.from(evalOutput.policyIdx);
      altPolicy[sid] = ai;
      const altFixed = evaluateFixedPolicyMetricsAtState(
        graph,
        altPolicy,
        finisher,
        effBaseCostEx,
        sid,
      );
      if (altFixed === null) continue;
      const altTotalCost = initOffset + altFixed.money;
      const deltaCost = altTotalCost - bestTotalCost;
      const deltaClicks = altFixed.clicks - bestFixed.clicks;
      const deltaRestarts = altFixed.restarts - bestFixed.restarts;

      let reasonCode: RejectedAlternativeReasonCode | null = null;
      let sortGap = deltaCost;
      if (profileId === "min_clicks") {
        if (deltaClicks > 0.05) {
          reasonCode = "fewer_clicks";
          sortGap = deltaClicks;
        } else if (deltaCost > 0.05) {
          reasonCode = "higher_expected_cost";
          sortGap = deltaCost;
        }
      } else if (deltaCost > 0.05) {
        reasonCode = "higher_expected_cost";
        sortGap = deltaCost;
      } else if (profileId === "safe_steady" && (deltaRestarts > 0.05 || deltaClicks > 0.1)) {
        reasonCode = "ergonomic_gate";
        sortGap = Math.max(0, deltaRestarts) + Math.max(0, deltaClicks) * 0.1;
      }
      if (reasonCode === null) continue;

      const recMetrics: SspV2AlternativeActionMetrics = {
        action: bestAct.leverName,
        omens: bestAct.omens,
        stepCostEx: stepCostForDisplay(bestAct, effBaseCostEx),
        hitProbability: roundDecimals(bestAct.progressProb, 6),
        poolWeightShare:
          bestAct.poolWeightShare !== undefined && bestAct.poolWeightShare !== null
            ? roundDecimals(bestAct.poolWeightShare, 6)
            : null,
        expectedTotalCostEx: roundDecimals(bestTotalCost, 2),
        expectedClicks: roundDecimals(bestFixed.clicks, 1),
        expectedRestarts: roundDecimals(bestFixed.restarts, 1),
      };
      const rejMetrics: SspV2AlternativeActionMetrics = {
        action: altAct.leverName,
        omens: altAct.omens,
        stepCostEx: stepCostForDisplay(altAct, effBaseCostEx),
        hitProbability: roundDecimals(altAct.progressProb, 6),
        poolWeightShare:
          altAct.poolWeightShare !== undefined && altAct.poolWeightShare !== null
            ? roundDecimals(altAct.poolWeightShare, 6)
            : null,
        expectedTotalCostEx: roundDecimals(altTotalCost, 2),
        expectedClicks: roundDecimals(altFixed.clicks, 1),
        expectedRestarts: roundDecimals(altFixed.restarts, 1),
      };
      const deltaRounded = roundDecimals(altTotalCost - bestTotalCost, 2);
      const costRatio =
        bestTotalCost > 1e-6 ? roundDecimals(altTotalCost / bestTotalCost, 2) : null;
      const contrastKind = classifyContrast(bestAct, altAct);
      allRows.push({
        rejectedFamily: leverFamilyOf(altAct),
        sortGap,
        entry: {
          stepIndex,
          stage,
          contrastKind,
          reasonCode,
          recommended: recMetrics,
          rejected: rejMetrics,
          deltaExpectedCostEx: deltaRounded,
          costRatio,
          summary: formatSummaryZh(reasonCode, recMetrics, rejMetrics, deltaRounded, costRatio),
        },
      });
    }
  }

  if (allRows.length === 0) return [];

  const cmp = (a: CandidateEvalRow, b: CandidateEvalRow): number => {
    const crDiff = contrastRank(a.entry.contrastKind) - contrastRank(b.entry.contrastKind);
    if (crDiff !== 0) return crDiff;
    if (Math.abs(a.sortGap - b.sortGap) > 1e-6) return a.sortGap - b.sortGap;
    if (a.entry.stepIndex !== b.entry.stepIndex) return a.entry.stepIndex - b.entry.stepIndex;
    const lblA = `${a.entry.rejected.action}|${a.entry.rejected.omens.join("+")}`;
    const lblB = `${b.entry.rejected.action}|${b.entry.rejected.omens.join("+")}`;
    return lblA.localeCompare(lblB);
  };

  const step1Rows = allRows.filter((r) => r.entry.stepIndex === 1).sort(cmp);
  const laterRichRows = allRows
    .filter((r) => r.entry.stepIndex > 1 && r.entry.contrastKind !== "orb_tier")
    .sort(cmp);
  const picked: CandidateEvalRow[] = [];
  const usedKeys = new Set<string>();
  const tryPick = (row: CandidateEvalRow | undefined): boolean => {
    if (row === undefined || picked.length >= MAX_REJECTED_ALTERNATIVES) return false;
    const k = `${row.entry.stepIndex}\0${row.entry.rejected.action}\0${row.entry.rejected.omens.join("+")}`;
    if (usedKeys.has(k)) return false;
    usedKeys.add(k);
    picked.push(row);
    return true;
  };

  // Slot 1: always anchor on the immediate decision point (step 1) when available.
  const first = step1Rows[0] ?? laterRichRows[0];
  tryPick(first);

  // Slot 2: if step 1 already has a second high-contrast (different_lever / omen_vs_bare) option,
  // prefer immediate decision; otherwise surface a rich later-step lever contrast before falling
  // back to a second orb-tier variant at step 1.
  const step1SecondRich = step1Rows.find((r) => r !== first && r.entry.contrastKind !== "orb_tier");
  if (step1SecondRich !== undefined) {
    tryPick(step1SecondRich);
  } else if (laterRichRows.length > 0) {
    tryPick(laterRichRows[0]);
  }
  for (const row of [...step1Rows, ...laterRichRows]) {
    if (picked.length >= MAX_REJECTED_ALTERNATIVES) break;
    tryPick(row);
  }

  return picked
    .sort((a, b) =>
      a.entry.stepIndex !== b.entry.stepIndex ? a.entry.stepIndex - b.entry.stepIndex : cmp(a, b),
    )
    .map((r) => r.entry);
}
