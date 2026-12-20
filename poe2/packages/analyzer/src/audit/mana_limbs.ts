// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { BuildTransaction, captureDigest, withCowSnapshot } from "@pob4agents/lua-bridge";
import {
  type AnalyzerWorker,
  pctDelta,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";

// ============================================================================
// #19 Mana Sustainability (+1..+10 Skill Level Time-to-OOM Curve)
// ============================================================================

export interface ManaCurvePoint {
  readonly levelDelta: number;
  readonly skillLevel: number;
  readonly manaCost: number;
  readonly castsPerSec: number;
  readonly manaPerSec: number;
  readonly sustainedRecoveryPerSec: number;
  readonly netDrainPerSec: number;
  readonly timeToOomSec: number | null;
  readonly sustainable: boolean;
  readonly status: "sustainable" | "warning_oom" | "critical_oom" | "cannot_cast";
}

export interface CurrentManaOomFinding {
  readonly status: Exclude<ManaCurvePoint["status"], "sustainable">;
  readonly timeToOomSec: number | null;
  readonly netDrainPerSec: number;
  readonly message: string;
}

export interface ManaSustainabilityAudit {
  readonly skillName: string;
  readonly baseLevel: number;
  readonly unreservedMana: number;
  readonly sustainedRecoveryPerSec: number;
  readonly probeMode: "live_cow" | "analytical_curve";
  readonly curve: readonly ManaCurvePoint[];
  readonly firstOomLevelDelta: number | null;
  readonly maxSustainableLevelDelta: number;
  readonly currentOomFinding?: CurrentManaOomFinding | undefined;
}

export interface EvaluateManaCurveOptions {
  readonly mainSocketGroup?: number | undefined;
  readonly maxLevelDelta?: number | undefined;
  readonly liveProbe?: boolean | undefined;
  readonly oomWarningThresholdSec?: number | undefined;
  readonly manaCostGrowthPerLevel?: number | undefined;
}

function pickGroupGems(
  grp: Readonly<Record<string, unknown>>,
): ReadonlyArray<Record<string, unknown>> {
  const g1 = readRecordArray(grp, "gems");
  return g1.length > 0 ? g1 : readRecordArray(grp, "gemList");
}

function pickMainGemFromGroup(
  grp: Readonly<Record<string, unknown>>,
  groupIndex1: number,
): {
  readonly mainGroupIdx: number;
  readonly mainGemIdx: number;
  readonly baseLevel: number;
  readonly skillName: string;
} | null {
  const gems = pickGroupGems(grp);
  if (gems.length === 0) {
    return null;
  }
  const activeCandidates: Array<{ readonly gem: Record<string, unknown>; readonly idx1: number }> =
    [];
  for (let i = 0; i < gems.length; i += 1) {
    const gem = gems[i];
    if (gem !== undefined && gem.enabled !== false && gem.isSupport !== true) {
      activeCandidates.push({ gem, idx1: i + 1 });
    }
  }
  const mainActive = readInteger(grp, "mainActiveSkill", 1);
  const chosen =
    (mainActive >= 1 ? activeCandidates[mainActive - 1] : undefined) ??
    activeCandidates[0] ??
    (gems[0] !== undefined ? { gem: gems[0], idx1: 1 } : undefined);
  if (chosen === undefined) {
    return null;
  }
  const skillName =
    readStringOr(chosen.gem, "nameSpec").trim() ||
    readStringOr(chosen.gem, "name").trim() ||
    readStringOr(grp, "displayLabel").trim() ||
    readStringOr(grp, "label").trim() ||
    "Main Skill";
  return {
    mainGroupIdx: groupIndex1,
    mainGemIdx: chosen.idx1,
    baseLevel: Math.max(1, readInteger(chosen.gem, "level", 20)),
    skillName,
  };
}

function classifyManaPoint(
  manaCost: number,
  unreservedMana: number,
  netDrain: number,
  warnSec: number,
): {
  readonly timeToOomSec: number | null;
  readonly status: ManaCurvePoint["status"];
  readonly sustainable: boolean;
} {
  if (manaCost > unreservedMana && manaCost > 0) {
    return { timeToOomSec: 0, status: "cannot_cast", sustainable: false };
  }
  if (netDrain <= 1e-6) {
    return { timeToOomSec: null, status: "sustainable", sustainable: true };
  }
  const tOom = roundTo(Math.max(0, unreservedMana / netDrain), 2);
  if (tOom < 5) {
    return { timeToOomSec: tOom, status: "critical_oom", sustainable: false };
  }
  if (tOom < warnSec) {
    return { timeToOomSec: tOom, status: "warning_oom", sustainable: false };
  }
  return { timeToOomSec: tOom, status: "warning_oom", sustainable: false };
}

export async function evaluateManaSustainabilityCurve(
  worker: AnalyzerWorker,
  stats: Readonly<Record<string, unknown>>,
  skillGroups: readonly Readonly<Record<string, unknown>>[],
  options: EvaluateManaCurveOptions = {},
): Promise<ManaSustainabilityAudit> {
  const maxDelta = Math.max(1, Math.min(10, options.maxLevelDelta ?? 10));
  const warnSec = options.oomWarningThresholdSec ?? 15;
  const growthFactor = options.manaCostGrowthPerLevel ?? 1.085;

  const baseManaCost = readFiniteNumber(stats, "ManaCost", 0);
  const speed = Math.max(0, readFiniteNumber(stats, "Speed", 1));
  const unreservedMana = Math.max(
    0,
    readFiniteNumber(stats, "ManaUnreserved", readFiniteNumber(stats, "Mana", 0)),
  );
  const manaRegen = Math.max(
    0,
    readFiniteNumber(stats, "ManaRegenRecovery", readFiniteNumber(stats, "ManaRegen", 0)),
  );
  const manaLeech = Math.max(0, readFiniteNumber(stats, "ManaLeechGainRate", 0));
  const sustainedRecoveryPerSec = roundTo(manaRegen + manaLeech, 2);

  let mainGroupIdx = 1;
  let mainGemIdx = 1;
  let baseLevel = 20;
  let skillName = "Main Skill";

  let selectedTarget: ReturnType<typeof pickMainGemFromGroup> = null;
  const preferredGroup =
    options.mainSocketGroup !== undefined && Number.isInteger(options.mainSocketGroup)
      ? options.mainSocketGroup
      : undefined;
  if (preferredGroup !== undefined && preferredGroup >= 1 && preferredGroup <= skillGroups.length) {
    const grp = skillGroups[preferredGroup - 1];
    if (grp !== undefined && grp.enabled !== false) {
      selectedTarget = pickMainGemFromGroup(grp, preferredGroup);
    }
  }
  if (selectedTarget === null) {
    for (let gi = 0; gi < skillGroups.length; gi += 1) {
      const grp = skillGroups[gi];
      if (grp === undefined || grp.enabled === false) {
        continue;
      }
      const picked = pickMainGemFromGroup(grp, gi + 1);
      if (picked !== null) {
        selectedTarget = picked;
        break;
      }
    }
  }
  if (selectedTarget !== null) {
    mainGroupIdx = selectedTarget.mainGroupIdx;
    mainGemIdx = selectedTarget.mainGemIdx;
    baseLevel = selectedTarget.baseLevel;
    skillName = selectedTarget.skillName;
  }

  let probeMode: "live_cow" | "analytical_curve" = "analytical_curve";
  const measuredCosts = new Map<number, number>();
  measuredCosts.set(0, baseManaCost);

  if (options.liveProbe === true && baseManaCost > 0) {
    try {
      const tx = new BuildTransaction(worker, { scope: "ACTIVE_SETS", willCommit: false });
      const baseDigest = await captureDigest(worker);
      await tx.begin(baseDigest);
      try {
        for (let d = 1; d <= maxDelta; d += 1) {
          await worker.call("set_gem", {
            group: mainGroupIdx,
            index: mainGemIdx,
            level: baseLevel + d,
          });
          const sRes = await worker.call("get_stats", {});
          const sMap = readRecord(sRes, "stats");
          const cost = readFiniteNumber(sMap, "ManaCost", -1);
          if (cost >= 0) {
            measuredCosts.set(d, cost);
          }
        }
        probeMode = "live_cow";
      } finally {
        await tx.rollbackVerified(baseDigest);
      }
    } catch {
      probeMode = "analytical_curve";
    }
  }

  const curve: ManaCurvePoint[] = [];
  let firstOomLevelDelta: number | null = null;
  let maxSustainableLevelDelta = -1;

  for (let d = 0; d <= maxDelta; d += 1) {
    const liveCost = measuredCosts.get(d);
    const manaCost =
      liveCost !== undefined ? roundTo(liveCost, 2) : roundTo(baseManaCost * growthFactor ** d, 2);
    const manaPerSec = roundTo(manaCost * speed, 2);
    const netDrainPerSec = roundTo(Math.max(0, manaPerSec - sustainedRecoveryPerSec), 2);
    const cls = classifyManaPoint(manaCost, unreservedMana, netDrainPerSec, warnSec);

    if (cls.sustainable) {
      maxSustainableLevelDelta = d;
    } else if (firstOomLevelDelta === null) {
      firstOomLevelDelta = d;
    }

    curve.push({
      levelDelta: d,
      skillLevel: baseLevel + d,
      manaCost,
      castsPerSec: roundTo(speed, 2),
      manaPerSec,
      sustainedRecoveryPerSec,
      netDrainPerSec,
      timeToOomSec: cls.timeToOomSec,
      sustainable: cls.sustainable,
      status: cls.status,
    });
  }

  const basePoint = curve[0];
  const currentOomFinding: CurrentManaOomFinding | undefined =
    basePoint !== undefined && !basePoint.sustainable && basePoint.status !== "sustainable"
      ? {
          status: basePoint.status,
          timeToOomSec: basePoint.timeToOomSec,
          netDrainPerSec: basePoint.netDrainPerSec,
          message:
            basePoint.status === "cannot_cast"
              ? `Main skill \`${skillName}\` (Lv.${baseLevel}) cannot be cast at current level: mana cost (${basePoint.manaCost}) exceeds unreserved mana (${roundTo(unreservedMana, 2)}).`
              : `Main skill \`${skillName}\` (Lv.${baseLevel}) is currently OOM-prone at +0 gem level (timeToOomSec=${basePoint.timeToOomSec ?? 0}s, netDrain=${basePoint.netDrainPerSec}/s).`,
        }
      : undefined;

  return {
    skillName,
    baseLevel,
    unreservedMana: roundTo(unreservedMana, 2),
    sustainedRecoveryPerSec,
    probeMode,
    curve,
    firstOomLevelDelta,
    maxSustainableLevelDelta,
    ...(currentOomFinding !== undefined ? { currentOomFinding } : {}),
  };
}

export {
  BUILTIN_INTEGER_QUALITY_RULES,
  type DetectQualityBreakpointsOptions,
  detectQualityBreakpoints,
  QUALITY_TARGET_TIERS,
  type QualityBreakpointJump,
  type QualityBreakpointRule,
  type QualityBreakpointsAudit,
  qualityRulesFromGemRecords,
} from "./quality_breakpoints.js";

// ============================================================================
// #15 Vaal Incursion Prosthetic Limbs (`ModIncursionLimb` Arm 1..2, Leg 1..2)
// ============================================================================

export const INCURSION_LIMB_SLOTS = ["Arm 1", "Arm 2", "Leg 1", "Leg 2"] as const;
export type IncursionLimbSlot = (typeof INCURSION_LIMB_SLOTS)[number];

export interface EquippedIncursionLimb {
  readonly slot: IncursionLimbSlot;
  readonly itemId: number;
  readonly itemName: string;
  readonly rawText: string;
  readonly hasModIncursionLimbTag: boolean;
}

export interface IncursionLimbsAudit {
  readonly equippedLimbs: readonly EquippedIncursionLimb[];
  readonly hasEquippedLimbs: boolean;
  readonly dehydrated: boolean;
  readonly baselineDps: number;
  readonly dpsWithoutLimbs: number;
  readonly dpsDependencyPct: number;
  readonly baselineEhp: number;
  readonly ehpWithoutLimbs: number;
  readonly ehpDependencyPct: number;
  readonly resistsDropOnDeath: Readonly<Record<string, number>>;
  readonly attrBrickOnDeath: readonly string[];
  readonly lostOnDeathWarning: string | null;
}

export function isIncursionLimbSlot(slotName: string): slotName is IncursionLimbSlot {
  return (
    slotName === "Arm 1" || slotName === "Arm 2" || slotName === "Leg 1" || slotName === "Leg 2"
  );
}

export async function auditIncursionLimbs(
  worker: AnalyzerWorker,
  itemsPayload: Readonly<Record<string, unknown>>,
  baselineStats: Readonly<Record<string, unknown>>,
  options: { readonly evaluateCowDehydration?: boolean | undefined } = {},
): Promise<IncursionLimbsAudit> {
  const slots = readRecordArray(itemsPayload, "slots");
  const items = readRecordArray(itemsPayload, "items");
  const byId = new Map<number, Record<string, unknown>>();
  for (const it of items) {
    const id = readInteger(it, "id", 0);
    if (id > 0) {
      byId.set(id, it);
    }
  }

  const equippedLimbs: EquippedIncursionLimb[] = [];
  for (const sl of slots) {
    const sname = readStringOr(sl, "name").trim();
    const selId =
      readInteger(sl, "selItemId", 0) ||
      readInteger(sl, "selectedId", 0) ||
      readInteger(sl, "itemId", 0);
    if (!isIncursionLimbSlot(sname) || selId <= 0) {
      continue;
    }
    const meta = byId.get(selId);
    if (meta === undefined) {
      continue;
    }
    const rawText = readStringOr(meta, "raw");
    const hasTag =
      rawText.includes("ModIncursionLimb") ||
      readStringOr(meta, "type").toLowerCase().includes("limb") ||
      readStringOr(meta, "baseName").toLowerCase().includes("limb") ||
      true;
    equippedLimbs.push({
      slot: sname,
      itemId: selId,
      itemName: readStringOr(meta, "name") || readStringOr(meta, "baseName") || `${sname} Limb`,
      rawText,
      hasModIncursionLimbTag: hasTag,
    });
  }

  const baseDps =
    readFiniteNumber(baselineStats, "FullDPS", 0) > 0
      ? readFiniteNumber(baselineStats, "FullDPS", 0)
      : readFiniteNumber(
          baselineStats,
          "CombinedDPS",
          readFiniteNumber(baselineStats, "TotalDPS", 0),
        );
  const baseEhp = readFiniteNumber(baselineStats, "TotalEHP", 0);

  if (equippedLimbs.length === 0) {
    return {
      equippedLimbs: [],
      hasEquippedLimbs: false,
      dehydrated: false,
      baselineDps: baseDps,
      dpsWithoutLimbs: baseDps,
      dpsDependencyPct: 0,
      baselineEhp: baseEhp,
      ehpWithoutLimbs: baseEhp,
      ehpDependencyPct: 0,
      resistsDropOnDeath: {},
      attrBrickOnDeath: [],
      lostOnDeathWarning: null,
    };
  }

  let dpsWithoutLimbs = baseDps;
  let ehpWithoutLimbs = baseEhp;
  const resistsDropOnDeath: Record<string, number> = {};
  const attrBrickOnDeath: string[] = [];
  let dehydrated = false;

  if (options.evaluateCowDehydration !== false) {
    try {
      const cowRes = await withCowSnapshot(
        worker,
        async (w) => {
          for (const limb of equippedLimbs) {
            await w.call("unequip_slot", { slotName: limb.slot });
          }
          const stRes = await w.call("get_stats", {});
          return readRecord(stRes, "stats");
        },
        { apply: false, scope: "ACTIVE_SETS", verifyRestore: true },
      );
      const afterStats = cowRes.detail;
      dpsWithoutLimbs =
        readFiniteNumber(afterStats, "FullDPS", 0) > 0
          ? readFiniteNumber(afterStats, "FullDPS", 0)
          : readFiniteNumber(
              afterStats,
              "CombinedDPS",
              readFiniteNumber(afterStats, "TotalDPS", 0),
            );
      ehpWithoutLimbs = readFiniteNumber(afterStats, "TotalEHP", 0);
      dehydrated = true;

      for (const el of ["Fire", "Cold", "Lightning", "Chaos"] as const) {
        const beforeR = readFiniteNumber(baselineStats, `${el}Resist`, 0);
        const afterR = readFiniteNumber(afterStats, `${el}Resist`, beforeR);
        if (afterR < beforeR) {
          resistsDropOnDeath[el] = roundTo(afterR - beforeR, 1);
        }
      }
      for (const attr of ["Str", "Dex", "Int"] as const) {
        const afterVal = readFiniteNumber(afterStats, attr, 0);
        const reqVal = readFiniteNumber(afterStats, `Req${attr}`, 0);
        if (reqVal > 0 && afterVal < reqVal) {
          attrBrickOnDeath.push(`${attr} (${afterVal}/${reqVal})`);
        }
      }
    } catch {
      dehydrated = false;
    }
  }

  const dpsDependencyPct =
    baseDps > 1e-6 ? roundTo(((baseDps - dpsWithoutLimbs) / baseDps) * 100, 1) : 0;
  const ehpDependencyPct =
    baseEhp > 1e-6 ? roundTo(((baseEhp - ehpWithoutLimbs) / baseEhp) * 100, 1) : 0;

  const slotList = equippedLimbs.map((l) => l.slot).join(", ");
  const lostOnDeathWarning =
    `Vaal Incursion prosthetic limb(s) equipped in [${slotList}] (` +
    `ModIncursionLimb) are permanently lost on death! ` +
    (dehydrated
      ? `Dying strips ${dpsDependencyPct.toFixed(1)}% DPS and ${ehpDependencyPct.toFixed(1)}% EHP` +
        (attrBrickOnDeath.length > 0
          ? ` and bricks attribute requirements: ${attrBrickOnDeath.join(", ")}`
          : "") +
        "."
      : "Verify resistance and attribute floors without limb bonuses.");

  return {
    equippedLimbs,
    hasEquippedLimbs: true,
    dehydrated,
    baselineDps: roundTo(baseDps, 2),
    dpsWithoutLimbs: roundTo(dpsWithoutLimbs, 2),
    dpsDependencyPct,
    baselineEhp: roundTo(baseEhp, 2),
    ehpWithoutLimbs: roundTo(ehpWithoutLimbs, 2),
    ehpDependencyPct,
    resistsDropOnDeath,
    attrBrickOnDeath,
    lostOnDeathWarning,
  };
}

export interface IncursionLimbCandidate {
  readonly name: string;
  readonly rawText: string;
}

export interface IncursionLimbComparisonRow {
  readonly name: string;
  readonly slot: IncursionLimbSlot;
  readonly dps: number;
  readonly deltaDps: number;
  readonly deltaDpsPct: number;
  readonly totalEhp: number;
  readonly deltaEhp: number;
  readonly deltaEhpPct: number;
}

export async function compareIncursionLimbs(
  worker: AnalyzerWorker,
  slot: IncursionLimbSlot,
  candidates: readonly IncursionLimbCandidate[],
): Promise<{
  readonly slot: IncursionLimbSlot;
  readonly baselineDps: number;
  readonly baselineEhp: number;
  readonly rankings: readonly IncursionLimbComparisonRow[];
  readonly warning: string;
}> {
  const baseDigest = await captureDigest(worker);
  const baselineDps = typeof baseDigest.primaryDps === "number" ? baseDigest.primaryDps : 0;
  const baselineEhp = typeof baseDigest.totalEhp === "number" ? baseDigest.totalEhp : 0;

  const rows: IncursionLimbComparisonRow[] = [];
  for (const cand of candidates) {
    const res = await withCowSnapshot(
      worker,
      async (w) => {
        await w.call("add_item", { raw: cand.rawText, slotName: slot });
        return captureDigest(w);
      },
      { apply: false, scope: "ACTIVE_SETS", verifyRestore: true },
    );
    const afterDps =
      typeof res.detail.primaryDps === "number" ? res.detail.primaryDps : baselineDps;
    const afterEhp = typeof res.detail.totalEhp === "number" ? res.detail.totalEhp : baselineEhp;
    rows.push({
      name: cand.name,
      slot,
      dps: roundTo(afterDps, 2),
      deltaDps: roundTo(afterDps - baselineDps, 2),
      deltaDpsPct: pctDelta(afterDps - baselineDps, baselineDps),
      totalEhp: roundTo(afterEhp, 2),
      deltaEhp: roundTo(afterEhp - baselineEhp, 2),
      deltaEhpPct: pctDelta(afterEhp - baselineEhp, baselineEhp),
    });
  }

  rows.sort((a, b) => b.deltaDpsPct - a.deltaDpsPct || b.deltaEhpPct - a.deltaEhpPct);
  return {
    slot,
    baselineDps: roundTo(baselineDps, 2),
    baselineEhp: roundTo(baselineEhp, 2),
    rankings: rows,
    warning:
      "All ModIncursionLimb prosthetic limbs are lost on character death; avoid relying on limbs for hard resistance/attribute caps.",
  };
}
