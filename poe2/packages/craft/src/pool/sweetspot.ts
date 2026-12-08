// SPDX-License-Identifier: GPL-3.0-only
/**
 * #17 `craft sweetspot` — Pure offline legal-low-ilvl pool locking solver.
 * Computes the optimal legal `ilvl` window `[optimalMinIlvl, optimalMaxIlvl]` that unlocks
 * every requested target tier while blocking higher-ilvl dilution mods, with 3-to-1 reforge
 * `min(ilvl)` guidance. Pure isomorphic module (0 node:* imports).
 */

import { roundDecimals } from "../prng.js";
import { createCraftingState, effectiveTagsOf } from "../rules/state_helpers.js";
import { CRAFT_VERSION_RULES } from "../rules/version_rules.js";
import type { AffixSide, ModEntry, TargetSpec, WeightConfidence } from "../types.js";
import type { ModPoolEngine } from "./engine.js";
import { filterPoolWithFamilyExemption, parseOmens } from "./outcomes.js";
import type { TargetQueryInput } from "./target_resolver.js";

export interface SweetspotDilutionMod {
  readonly modId: string;
  readonly familyId: string;
  readonly affixSide: AffixSide;
  readonly displayTier: number;
  readonly requiredLevel: number;
  readonly weight: number;
  readonly statText: string;
}

export interface SweetspotTargetSummary {
  readonly label: string;
  readonly affixSide: AffixSide;
  readonly familyId: string;
  readonly minUnlockIlvl: number;
  readonly hitProbAtOptimal: number;
  readonly hitProbAtBaseline: number;
}

export interface SweetspotIlvlPoint {
  readonly ilvl: number;
  readonly totalPoolWeight: number;
  readonly combinedTargetWeight: number;
  readonly combinedHitProbability: number;
  readonly newlyUnlockedDilutionWeight: number;
}

export interface SweetspotReport {
  readonly game: "poe2";
  readonly patch: string;
  readonly baseType: string;
  readonly baseSlug: string;
  readonly lever: string;
  readonly omens: readonly string[];
  readonly minLegalIlvl: number;
  readonly optimalMinIlvl: number;
  readonly optimalMaxIlvl: number;
  readonly baselineIlvl: number;
  readonly optimalCombinedHitProb: number;
  readonly baselineCombinedHitProb: number;
  readonly relativeGainPct: number;
  readonly weightSavedVsBaseline: number;
  readonly weightConfidence: WeightConfidence;
  readonly targets: readonly SweetspotTargetSummary[];
  readonly blockedDilutionMods: readonly SweetspotDilutionMod[];
  readonly curve: readonly SweetspotIlvlPoint[];
  readonly reforgeNote: string;
  readonly warnings: readonly string[];
}

export interface SweetspotOptions {
  readonly maxSearchIlvl?: number;
  readonly baselineIlvl?: number;
  readonly leverName?: string;
  readonly omens?: readonly string[];
  readonly maxBlockedMods?: number;
}

function evalPoolAtIlvl(
  normalMods: readonly ModEntry[],
  ilvl: number,
  floor: number,
  targets: readonly TargetSpec[],
): {
  readonly eligible: readonly ModEntry[];
  readonly totalWeight: number;
  readonly targetWeights: readonly number[];
  readonly combinedTargetWeight: number;
} {
  const eligible = filterPoolWithFamilyExemption(normalMods, ilvl, floor);
  let totalWeight = 0;
  for (const m of eligible) totalWeight += m.weight;

  const targetWeights: number[] = [];
  const countedModIds = new Set<string>();
  let combinedTargetWeight = 0;
  for (const t of targets) {
    let tw = 0;
    for (const m of eligible) {
      if (t.matchingModIds.has(m.modId)) {
        tw += m.weight;
        if (!countedModIds.has(m.modId)) {
          countedModIds.add(m.modId);
          combinedTargetWeight += m.weight;
        }
      }
    }
    targetWeights.push(tw);
  }
  return { eligible, totalWeight, targetWeights, combinedTargetWeight };
}

export function computeIlvlSweetspot(
  engine: ModPoolEngine,
  baseNameOrSlug: string,
  targetQueries: readonly TargetQueryInput[],
  options?: SweetspotOptions,
): SweetspotReport {
  if (targetQueries.length === 0) {
    throw new Error("computeIlvlSweetspot requires at least one target modifier.");
  }
  const baseRes = engine.resolveBaseDetailed(baseNameOrSlug);
  const base = baseRes.base;
  const lever = engine.resolveLever(options?.leverName ?? "Exalted Orb");
  const omenEntries = (options?.omens ?? []).map((o) => engine.resolveLever(o));
  const parsedOmens = parseOmens(omenEntries);
  const floor = lever.minModLevelFloor ?? 1;

  const rawNormal = engine.getModTiers(base.poe2dbSlug, "normal");
  const maxPoolIlvl = rawNormal.reduce((acc, m) => Math.max(acc, m.requiredLevel), 82);
  const maxSearchIlvl = Math.max(options?.maxSearchIlvl ?? 84, maxPoolIlvl);
  const baselineIlvl = options?.baselineIlvl ?? Math.max(82, maxPoolIlvl);

  // Resolve targets at maxSearchIlvl so every legal tier is visible
  const targets = targetQueries.map((q) => engine.resolveTarget(base.poe2dbSlug, q, maxSearchIlvl));

  // Determine which sides are relevant
  const targetSides = new Set<AffixSide>(targets.map((t) => t.affixSide));
  const effectiveSideCon: AffixSide | null =
    parsedOmens.sideConstraint ?? (targetSides.size === 1 ? ([...targetSides][0] ?? null) : null);

  const dummyState = createCraftingState(base, maxSearchIlvl, { rarity: "RARE" });
  const effTags = effectiveTagsOf(dummyState);
  const poolNormal = rawNormal.filter((m) => {
    if (m.affixSide !== "prefix" && m.affixSide !== "suffix") return false;
    if (effectiveSideCon !== null && m.affixSide !== effectiveSideCon) return false;
    if (m.weight <= 0) return false;
    return engine.isTagEligible(m, effTags);
  });

  // Minimum ilvl that unlocks ALL requested targets
  const minUnlocks: number[] = [];
  for (const t of targets) {
    const normalMatches = t.matchingEntries.filter((m) => m.sourcePool === "normal");
    const pool = normalMatches.length > 0 ? normalMatches : t.matchingEntries;
    const minReq = pool.reduce((acc, m) => Math.min(acc, m.requiredLevel), Infinity);
    minUnlocks.push(Number.isFinite(minReq) ? minReq : 1);
  }
  const minLegalIlvl = Math.max(1, ...minUnlocks);

  // Collect all distinct breakpoint ilvls from minLegalIlvl..maxSearchIlvl
  const breakpointSet = new Set<number>([minLegalIlvl, maxSearchIlvl, baselineIlvl]);
  for (const m of poolNormal) {
    if (m.requiredLevel >= minLegalIlvl && m.requiredLevel <= maxSearchIlvl) {
      breakpointSet.add(m.requiredLevel);
      if (m.requiredLevel - 1 >= minLegalIlvl) {
        breakpointSet.add(m.requiredLevel - 1);
      }
    }
  }
  const breakpoints = [...breakpointSet]
    .filter((lvl) => lvl >= minLegalIlvl && lvl <= maxSearchIlvl)
    .sort((a, b) => a - b);

  let bestProb = -1.0;
  let optimalMinIlvl = minLegalIlvl;
  let optimalMaxIlvl = minLegalIlvl;
  const curve: SweetspotIlvlPoint[] = [];
  let prevWeight = 0;

  for (const lvl of breakpoints) {
    const ev = evalPoolAtIlvl(poolNormal, lvl, floor, targets);
    const allTargetsEligible = ev.targetWeights.every((w) => w > 0);
    const combProb = ev.totalWeight > 0 ? ev.combinedTargetWeight / ev.totalWeight : 0.0;
    const newlyAdded = Math.max(0, ev.totalWeight - prevWeight);
    prevWeight = ev.totalWeight;
    curve.push({
      ilvl: lvl,
      totalPoolWeight: ev.totalWeight,
      combinedTargetWeight: ev.combinedTargetWeight,
      combinedHitProbability: roundDecimals(combProb, 6),
      newlyUnlockedDilutionWeight: newlyAdded,
    });

    if (allTargetsEligible) {
      if (combProb > bestProb + 1e-12) {
        bestProb = combProb;
        optimalMinIlvl = lvl;
        optimalMaxIlvl = lvl;
      } else if (Math.abs(combProb - bestProb) <= 1e-12 && lvl > optimalMaxIlvl) {
        optimalMaxIlvl = lvl;
      }
    }
  }

  // Extend optimalMaxIlvl up to (next dilution breakpoint - 1) if no new mod enters in between
  let nextHigherModLvl = maxSearchIlvl + 1;
  for (const m of poolNormal) {
    if (m.requiredLevel > optimalMaxIlvl && m.requiredLevel < nextHigherModLvl) {
      nextHigherModLvl = m.requiredLevel;
    }
  }
  if (nextHigherModLvl <= maxSearchIlvl) {
    const probeMax = nextHigherModLvl - 1;
    if (probeMax > optimalMaxIlvl) {
      const evProbe = evalPoolAtIlvl(poolNormal, probeMax, floor, targets);
      const probProbe =
        evProbe.totalWeight > 0 ? evProbe.combinedTargetWeight / evProbe.totalWeight : 0.0;
      if (Math.abs(probProbe - bestProb) <= 1e-12) {
        optimalMaxIlvl = probeMax;
      }
    }
  } else {
    optimalMaxIlvl = maxSearchIlvl;
  }

  const optEval = evalPoolAtIlvl(poolNormal, optimalMaxIlvl, floor, targets);
  const baseEval = evalPoolAtIlvl(poolNormal, baselineIlvl, floor, targets);
  const optProb =
    optEval.totalWeight > 0 ? optEval.combinedTargetWeight / optEval.totalWeight : 0.0;
  const baseProb =
    baseEval.totalWeight > 0 ? baseEval.combinedTargetWeight / baseEval.totalWeight : 0.0;
  const relativeGainPct =
    baseProb > 0 ? roundDecimals(((optProb - baseProb) / baseProb) * 100.0, 2) : 0.0;
  const weightSaved = Math.max(0, baseEval.totalWeight - optEval.totalWeight);

  const allWantedIds = new Set<string>();
  for (const t of targets) {
    for (const mid of t.matchingModIds) allWantedIds.add(mid);
  }
  const optModIds = new Set(optEval.eligible.map((m) => m.modId));
  const blockedDilutionMods: SweetspotDilutionMod[] = baseEval.eligible
    .filter((m) => !optModIds.has(m.modId) && !allWantedIds.has(m.modId))
    .sort((a, b) => b.weight - a.weight || a.requiredLevel - b.requiredLevel)
    .slice(0, options?.maxBlockedMods ?? 15)
    .map((m) => ({
      modId: m.modId,
      familyId: m.familyId,
      affixSide: m.affixSide,
      displayTier: m.displayTier,
      requiredLevel: m.requiredLevel,
      weight: m.weight,
      statText: m.statText,
    }));

  const targetSummaries: SweetspotTargetSummary[] = targets.map((t, i) => {
    const optTw = optEval.targetWeights[i] ?? 0;
    const baseTw = baseEval.targetWeights[i] ?? 0;
    return {
      label: t.label,
      affixSide: t.affixSide,
      familyId: t.familyId,
      minUnlockIlvl: minUnlocks[i] ?? 1,
      hitProbAtOptimal: optEval.totalWeight > 0 ? roundDecimals(optTw / optEval.totalWeight, 6) : 0,
      hitProbAtBaseline:
        baseEval.totalWeight > 0 ? roundDecimals(baseTw / baseEval.totalWeight, 6) : 0,
    };
  });

  const warnings: string[] = [];
  if (baseRes.staleBaseWarning !== null) {
    warnings.push(baseRes.staleBaseWarning.message);
  }
  if (!base.hasMeasuredWeights) {
    warnings.push(
      `底材 \`${base.poe2dbSlug}\` 常规权重未实测（weightConfidence=unmeasured），ilvl 甜点窗口基于等权占位估算，仅供参考。`,
    );
  }

  const reforgeNote =
    `${CRAFT_VERSION_RULES.patch10Notes.benchNameZh}（${CRAFT_VERSION_RULES.patch10Notes.benchNameEn}，原重铸台）3 合 1 规则：输出物品物等 = min(ilvl_1, ilvl_2, ilvl_3)。` +
    `若用 3 合 1 回收胚子，请确保三件胚子均 >= ${optimalMinIlvl}（避免单件低物等拉低卡掉目标档位）；` +
    `反之，将 2 件高物等胚子与 1 件 ilvl ${optimalMaxIlvl} 胚子 3 合 1，可精确把成品物等压回甜点上限 ilvl ${optimalMaxIlvl}。`;

  return {
    game: "poe2",
    patch: engine.patch,
    baseType: base.name,
    baseSlug: base.poe2dbSlug,
    lever: lever.name,
    omens: omenEntries.map((o) => o.name),
    minLegalIlvl,
    optimalMinIlvl,
    optimalMaxIlvl,
    baselineIlvl,
    optimalCombinedHitProb: roundDecimals(optProb, 6),
    baselineCombinedHitProb: roundDecimals(baseProb, 6),
    relativeGainPct,
    weightSavedVsBaseline: weightSaved,
    weightConfidence: base.hasMeasuredWeights ? "verified_community" : "unmeasured",
    targets: targetSummaries,
    blockedDilutionMods,
    curve,
    reforgeNote,
    warnings,
  };
}
