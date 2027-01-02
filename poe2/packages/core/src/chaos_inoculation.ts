// SPDX-License-Identifier: GPL-3.0-only

export interface ChaosInoculationCheckInput {
  readonly life?: number | undefined;
  readonly energyShield?: number | undefined;
  readonly chaosResist?: number | undefined;
  readonly rawChaosMaxHit?: number | string | null | undefined;
  readonly explicitFlag?: boolean | undefined;
}

const POS_INF_TEXT_RE = /^\+?inf(?:inity)?$/i;

function isPositiveInfinityChaosMaxHit(raw: number | string | null | undefined): boolean {
  if (raw === Number.POSITIVE_INFINITY) {
    return true;
  }
  if (typeof raw === "string") {
    return POS_INF_TEXT_RE.test(raw.trim());
  }
  return false;
}

/**
 * Single-source-of-truth Chaos Inoculation (CI) detector across PoE2 packages.
 * Strictly requires `life > 0 && life <= 1` (rejecting `0`, negative values, and `NaN`)
 * paired with a positive ES / 100% Chaos resist / `+Infinity` ChaosMaxHit signal, or an
 * explicit CI flag / strict `+Infinity` (never `NaN`, `-Infinity`, or `"-inf"`).
 */
export function isChaosInoculationFromStats(input: ChaosInoculationCheckInput): boolean {
  if (input.explicitFlag === true) {
    return true;
  }
  const hasPosInfMaxHit = isPositiveInfinityChaosMaxHit(input.rawChaosMaxHit);
  if (hasPosInfMaxHit) {
    return true;
  }
  const life = input.life;
  if (typeof life !== "number" || !Number.isFinite(life) || life <= 0 || life > 1) {
    return false;
  }
  const hasPositiveEs =
    typeof input.energyShield === "number" &&
    Number.isFinite(input.energyShield) &&
    input.energyShield > 0;
  const hasFullChaosResist =
    typeof input.chaosResist === "number" &&
    Number.isFinite(input.chaosResist) &&
    input.chaosResist === 100;
  return hasPositiveEs || hasFullChaosResist;
}
