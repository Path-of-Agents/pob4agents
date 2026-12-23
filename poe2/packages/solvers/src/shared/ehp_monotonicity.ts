// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoB2 ISS #2656 non-monotonic TotalEHP jump detector.
 *
 * Compares `TotalEHP` movement against `min(5 *MaximumHitTaken)` and the raw
 * defensive chassis (`Life`, `EnergyShield`, `Armour`, `Evasion`,
 * `DeflectionRating`, `EffectiveBlockChance`, elemental/chaos resists) so
 * inverted or masked EHP jumps cannot mislead `what-if`, `prune`, `tree plan`,
 * or `ablate`. Pure isomorphic module (0 node:* imports).
 */
import { ownValue } from "@pob4agents/core";
import { roundDecimals } from "./guards.js";

export const MAX_HIT_TAKEN_KEYS = [
  "PhysicalMaximumHitTaken",
  "FireMaximumHitTaken",
  "ColdMaximumHitTaken",
  "LightningMaximumHitTaken",
  "ChaosMaximumHitTaken",
] as const;

export const DEFENCE_CHASSIS_KEYS = [
  "Life",
  "EnergyShield",
  "Mana",
  "ManaUnreserved",
  "Armour",
  "Evasion",
  "DeflectionRating",
  "EffectiveBlockChance",
  "FireResist",
  "ColdResist",
  "LightningResist",
  "ChaosResist",
] as const;

export type DefenceChassisDirection = "improved" | "degraded" | "mixed" | "unchanged";
export type EhpMonotonicityReason = "sign_inversion" | "masked_max_hit_drop";

export interface EhpMonotonicityOptions {
  /** Minimum % shift in minMaxHit or TotalEHP required to flag a sign inversion (default 2.0). */
  readonly minDivergencePct?: number | undefined;
  /** Minimum % drop in minMaxHit while TotalEHP stays flat/positive to flag masking (default 3.0). */
  readonly maskedDropPct?: number | undefined;
}

export interface MinMaxHitDeltaSummary {
  readonly beforeMinMaxHit: number | null;
  readonly afterMinMaxHit: number | null;
  readonly minMaxHitPct: number | null;
}

export interface EhpMonotonicityReport extends MinMaxHitDeltaSummary {
  readonly isAnomalous: boolean;
  readonly reason?: EhpMonotonicityReason | undefined;
  readonly ehpPct: number | null;
  readonly chassisDirection: DefenceChassisDirection;
  readonly warning?: string | undefined;
}

function readFiniteStat(
  stats: Readonly<Record<string, unknown>> | undefined,
  key: string,
): number | null {
  if (stats === undefined) return null;
  const v = ownValue(stats, key);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function computeMinMaxHit(
  stats: Readonly<Record<string, unknown>> | undefined,
): number | null {
  if (stats === undefined) return null;
  let minVal = Number.POSITIVE_INFINITY;
  let found = false;
  for (const key of MAX_HIT_TAKEN_KEYS) {
    const v = readFiniteStat(stats, key);
    if (v !== null && v > 0) {
      found = true;
      if (v < minVal) minVal = v;
    }
  }
  return found ? minVal : null;
}

export function computeMinMaxHitDeltaPct(
  beforeStats: Readonly<Record<string, unknown>> | undefined,
  afterStats: Readonly<Record<string, unknown>> | undefined,
): MinMaxHitDeltaSummary {
  const beforeMinMaxHit = computeMinMaxHit(beforeStats);
  const afterMinMaxHit = computeMinMaxHit(afterStats);
  if (beforeMinMaxHit === null || afterMinMaxHit === null || beforeMinMaxHit <= 0) {
    return { beforeMinMaxHit, afterMinMaxHit, minMaxHitPct: null };
  }
  const minMaxHitPct = roundDecimals(
    ((afterMinMaxHit - beforeMinMaxHit) / beforeMinMaxHit) * 100,
    3,
  );
  return { beforeMinMaxHit, afterMinMaxHit, minMaxHitPct };
}

function isManaDefensiveChassis(
  beforeStats: Readonly<Record<string, unknown>> | undefined,
  afterStats: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const bMom = readFiniteStat(beforeStats, "sharedMindOverMatter") ?? 0;
  const aMom = readFiniteStat(afterStats, "sharedMindOverMatter") ?? 0;
  if (bMom > 0 || aMom > 0) {
    return true;
  }
  const bLife = readFiniteStat(beforeStats, "Life");
  const aLife = readFiniteStat(afterStats, "Life");
  const bEs = readFiniteStat(beforeStats, "EnergyShield");
  const aEs = readFiniteStat(afterStats, "EnergyShield");
  if (bLife === null && aLife === null && bEs === null && aEs === null) {
    return true;
  }
  const maxMana = Math.max(
    readFiniteStat(beforeStats, "Mana") ?? 0,
    readFiniteStat(afterStats, "Mana") ?? 0,
    readFiniteStat(beforeStats, "ManaUnreserved") ?? 0,
    readFiniteStat(afterStats, "ManaUnreserved") ?? 0,
  );
  const maxLifeEs = Math.max(bLife ?? 0, aLife ?? 0, bEs ?? 0, aEs ?? 0);
  return maxMana >= Math.max(800, maxLifeEs * 1.2);
}

function classifyChassisDirection(
  beforeStats: Readonly<Record<string, unknown>> | undefined,
  afterStats: Readonly<Record<string, unknown>> | undefined,
): DefenceChassisDirection {
  const includeManaChassis = isManaDefensiveChassis(beforeStats, afterStats);
  let improved = false;
  let degraded = false;
  for (const key of DEFENCE_CHASSIS_KEYS) {
    if ((key === "Mana" || key === "ManaUnreserved") && !includeManaChassis) {
      continue;
    }
    const b = readFiniteStat(beforeStats, key);
    const a = readFiniteStat(afterStats, key);
    if (b === null || a === null) continue;
    const diff = a - b;
    const isResistOrChance = key.endsWith("Resist") || key.endsWith("Chance");
    const relTol = isResistOrChance ? 0.5 : Math.max(1, Math.abs(b) * 0.005);
    if (diff > relTol) {
      improved = true;
    } else if (diff < -relTol) {
      degraded = true;
    }
  }
  if (improved && degraded) return "mixed";
  if (improved) return "improved";
  if (degraded) return "degraded";
  return "unchanged";
}

function formatAnomalyWarning(
  reason: EhpMonotonicityReason,
  ehpPct: number,
  minMaxHitPct: number | null,
  chassisDirection: DefenceChassisDirection,
): string {
  const ehpStr = `${ehpPct >= 0 ? "+" : ""}${roundDecimals(ehpPct, 2)}%`;
  const maxHitStr =
    minMaxHitPct !== null
      ? `${minMaxHitPct >= 0 ? "+" : ""}${roundDecimals(minMaxHitPct, 2)}%`
      : "N/A";
  if (reason === "masked_max_hit_drop") {
    return `[ehp-non-monotonic] PoB2 TotalEHP 仅变化 ${ehpStr}，但五维最低最大承伤 minMaxHit 实际下降 ${maxHitStr}（ISS #2656 非单调跳变风险，请以 minMaxHit 与血盾底盘为准）。`;
  }
  return `[ehp-non-monotonic] PoB2 TotalEHP (${ehpStr}) 与防御底盘(${chassisDirection})/minMaxHit (${maxHitStr}) 方向反转（ISS #2656 非单调跳变，已避免仅凭 TotalEHP 误判）。`;
}

export function detectEhpMonotonicityAnomaly(
  beforeStats: Readonly<Record<string, unknown>> | undefined,
  afterStats: Readonly<Record<string, unknown>> | undefined,
  options: EhpMonotonicityOptions = {},
): EhpMonotonicityReport {
  const minDiv = options.minDivergencePct ?? 2.0;
  const maskedDrop = options.maskedDropPct ?? 3.0;
  const { beforeMinMaxHit, afterMinMaxHit, minMaxHitPct } = computeMinMaxHitDeltaPct(
    beforeStats,
    afterStats,
  );
  const chassisDirection = classifyChassisDirection(beforeStats, afterStats);
  const beforeEhp = readFiniteStat(beforeStats, "TotalEHP");
  const afterEhp = readFiniteStat(afterStats, "TotalEHP");
  const ehpPct =
    beforeEhp !== null && afterEhp !== null && beforeEhp > 0
      ? roundDecimals(((afterEhp - beforeEhp) / beforeEhp) * 100, 3)
      : null;

  if (ehpPct === null) {
    return {
      isAnomalous: false,
      ehpPct: null,
      beforeMinMaxHit,
      afterMinMaxHit,
      minMaxHitPct,
      chassisDirection,
    };
  }

  let reason: EhpMonotonicityReason | undefined;
  if (minMaxHitPct !== null) {
    if ((minMaxHitPct <= -minDiv && ehpPct >= 0.5) || (minMaxHitPct >= minDiv && ehpPct <= -0.5)) {
      reason = "sign_inversion";
    } else if (minMaxHitPct <= -maskedDrop && ehpPct > -1.0) {
      reason = "masked_max_hit_drop";
    }
  }
  if (reason === undefined) {
    const chassisVsEhpInverted =
      (chassisDirection === "improved" &&
        ehpPct <= -minDiv &&
        (minMaxHitPct === null || minMaxHitPct >= -0.5)) ||
      (chassisDirection === "degraded" &&
        ehpPct >= minDiv &&
        (minMaxHitPct === null || minMaxHitPct <= 0.5));
    if (chassisVsEhpInverted) {
      reason = "sign_inversion";
    }
  }

  if (reason === undefined) {
    return {
      isAnomalous: false,
      ehpPct,
      beforeMinMaxHit,
      afterMinMaxHit,
      minMaxHitPct,
      chassisDirection,
    };
  }

  return {
    isAnomalous: true,
    reason,
    ehpPct,
    beforeMinMaxHit,
    afterMinMaxHit,
    minMaxHitPct,
    chassisDirection,
    warning: formatAnomalyWarning(reason, ehpPct, minMaxHitPct, chassisDirection),
  };
}
