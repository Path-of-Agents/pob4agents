// SPDX-License-Identifier: GPL-3.0-only
import type { ExtremeSkillLevelSource, ExtremeTriggerModel } from "@pob4agents/schema";
import { roundDecimals } from "../shared/guards.js";

export interface TriggerModelInput {
  readonly skillName: string;
  readonly triggerSkillName?: string | undefined;
  readonly avgHit: number;
  readonly rawPanelDps: number;
  readonly triggerAps?: number | undefined;
  /**
   * Fixed flat added attack-time floor in seconds (e.g. Leap Slam's `+0.65s` travel/attack
   * time, where `totalUseTime = weaponAttackTime / IAS + 0.65s`), giving an asymptotic ceiling
   * of `1 / minUseTimeSec` uses/sec. Distinct from a fixed skill cooldown (`isFixedCooldownSkill`)
   * and from a fixed internal spawn/attack interval (`spawnIntervalSec`).
   */
  readonly minUseTimeSec?: number | undefined;
  readonly hitsPerTrigger?: number | undefined;
  readonly effectiveSkillLevel?: number | undefined;
  readonly skillLevelCap?: number | undefined;
  readonly skillLevelBreakdown?: readonly ExtremeSkillLevelSource[] | undefined;
  readonly durationSec?: number | undefined;
  /** Fixed internal attack/spawn interval in seconds (not scaled by CDR or IAS). */
  readonly spawnIntervalSec?: number | undefined;
  readonly activeLimit?: number | undefined;
  readonly cdrPct?: number | undefined;
  readonly hasTemporalis?: boolean | undefined;
  /** True only for true skill cooldowns (e.g. eligible for Temporalis flat CDR), not attack-time floors or fixed spawn intervals. */
  readonly isFixedCooldownSkill?: boolean | undefined;
}

const KNOWN_TRIGGER_MIN_USE_TIME: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
  readonly minUseTimeSec: number;
  readonly note: string;
}> = [
  {
    name: "Leap Slam",
    pattern: /\bleap\s+slam\b/i,
    minUseTimeSec: 0.65,
    note: "Leap Slam has a fixed +0.65s added attack-time floor (totalUseTime = weaponAttackTime / IAS + 0.65s; asymptotic ceiling ~1.538 triggers/sec, not a fixed cooldown or fixed tick interval); IAS only shrinks the weapon-swing portion with diminishing returns, and trigger APS above 1/0.65s yields 0 additional trigger DPS.",
  },
];

const KNOWN_INTERVAL_DURATION_SKILLS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly defaultDurationSec: number;
  readonly defaultSpawnIntervalSec: number;
  readonly defaultLimit: number;
  readonly isFixedCooldown: boolean;
}> = [
  {
    pattern: /\bstorm\s+caster\b|\blundara'?s\s+gale\b/i,
    defaultDurationSec: 6.0,
    defaultSpawnIntervalSec: 0.2,
    defaultLimit: 2,
    isFixedCooldown: false,
  },
];

export interface TriggerAssociationInput {
  readonly primarySkillName: string;
  readonly primarySkillId?: string | undefined;
  readonly primarySkillSource?: string | undefined;
  readonly primarySkillTypes?: readonly string[] | undefined;
  readonly candidateTriggerSkill: string;
  readonly buildXmlText?: string | undefined;
}

/**
 * Verify that `candidateTriggerSkill` (e.g. Leap Slam) has a real trigger relationship with
 * `primarySkillName` (e.g. Thunderstep -> Thunderous Impact, Mjölner -> Thundergod's Wrath,
 * or primary skill IS the trigger skill itself), preventing false pairings onto unrelated
 * utility skills like Shroud.
 */
export function hasTriggerSkillAssociation(input: TriggerAssociationInput): boolean {
  const primaryLow = input.primarySkillName.trim().toLowerCase();
  const triggerLow = input.candidateTriggerSkill.trim().toLowerCase();
  if (primaryLow.length === 0 || triggerLow.length === 0) {
    return false;
  }
  if (primaryLow === triggerLow || primaryLow.includes(triggerLow)) {
    return true;
  }
  const skillIdLow = (input.primarySkillId ?? "").trim().toLowerCase();
  const sourceLow = (input.primarySkillSource ?? "").trim().toLowerCase();
  const typesLow = new Set((input.primarySkillTypes ?? []).map((t) => t.trim().toLowerCase()));
  const xmlLow = (input.buildXmlText ?? "").toLowerCase();

  // Leap Slam triggers Thunderstep's Thunderous Impact on landing.
  if (triggerLow === "leap slam") {
    const isThunderous =
      primaryLow.includes("thunderous impact") ||
      skillIdLow.includes("thunderousimpact") ||
      sourceLow.includes("thunderstep");
    if (isThunderous) {
      return true;
    }
    const isMjolnerMeta =
      primaryLow.includes("thundergod") ||
      skillIdLow.includes("metacastlightningspellonhit") ||
      sourceLow.includes("mjölner") ||
      sourceLow.includes("mjolner");
    if (isMjolnerMeta) {
      return true;
    }
    if (
      (typesLow.has("triggered") || typesLow.has("inbuilttrigger") || typesLow.has("meta")) &&
      (xmlLow.includes("skills which leap") || xmlLow.includes("会跳跃的技能"))
    ) {
      return true;
    }
    return false;
  }

  return typesLow.has("triggered") || typesLow.has("inbuilttrigger") || typesLow.has("meta");
}

export function resolveKnownMinUseTime(skillName: string): {
  readonly minUseTimeSec: number | undefined;
  readonly note: string | undefined;
} {
  for (const entry of KNOWN_TRIGGER_MIN_USE_TIME) {
    if (entry.pattern.test(skillName)) {
      return { minUseTimeSec: entry.minUseTimeSec, note: entry.note };
    }
  }
  return { minUseTimeSec: undefined, note: undefined };
}

/**
 * Detect any known `minUseTime`-capped trigger skill from skill names or XML text.
 */
export function detectKnownTriggerSkillFromText(text: string): string | undefined {
  for (const entry of KNOWN_TRIGGER_MIN_USE_TIME) {
    if (entry.pattern.test(text)) {
      return entry.name;
    }
  }
  return undefined;
}

/**
 * Linear O(n) parser for `N% less [Skill Effect] Duration` (zero regex backtracking / ReDoS-proof).
 */
export function extractLessDurationPctLinear(text: string): number {
  const markers = ["% less duration", "% less skill effect duration"] as const;
  let maxPct = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const low = rawLine.trim().toLowerCase().replace(/\s+/g, " ");
    for (const marker of markers) {
      let searchFrom = 0;
      while (searchFrom < low.length) {
        const idx = low.indexOf(marker, searchFrom);
        if (idx <= 0) {
          break;
        }
        let start = idx;
        let seenDot = false;
        while (start > 0) {
          const code = low.charCodeAt(start - 1);
          if (code >= 48 && code <= 57) {
            start -= 1;
          } else if (code === 46 && !seenDot) {
            seenDot = true;
            start -= 1;
          } else {
            break;
          }
        }
        if (start < idx) {
          const parsed = Number.parseFloat(low.slice(start, idx));
          if (Number.isFinite(parsed) && parsed > maxPct) {
            maxPct = parsed;
          }
        }
        searchFrom = idx + marker.length;
      }
    }
  }
  return maxPct;
}

function isExactWildsurgeSupportName(label: string, gemName?: string): boolean {
  const check = (raw: string): boolean => {
    const norm = raw
      .trim()
      .toLowerCase()
      .replace(/^support:\s*/i, "");
    return norm === "wildsurge" || norm === "wildsurge support" || norm.startsWith("wildsurge ");
  };
  return check(label) || (gemName !== undefined && check(gemName));
}

function finiteNonNeg(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

function finitePositiveOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

function finiteOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

function finiteNonNegOrUndefined(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

const MIN_EFFECTIVE_INTERVAL_SEC = 1e-3;

/**
 * Evaluate PoE2 universal trigger (`minUseTime` capped) or interval/duration/cap frequency model.
 */
export function evaluateTriggerModel(input: TriggerModelInput): ExtremeTriggerModel {
  const notes: string[] = [];
  const avgHit = finiteNonNeg(input.avgHit, 0);
  const rawPanelDps = finiteNonNeg(input.rawPanelDps, 0);
  const inputTriggerAps = finitePositiveOrUndefined(input.triggerAps);
  const inputDurationSec = finitePositiveOrUndefined(input.durationSec);
  const inputSpawnIntervalSec = finitePositiveOrUndefined(input.spawnIntervalSec);
  const inputActiveLimit = finitePositiveOrUndefined(input.activeLimit);
  const inputCdrPct = finiteOrUndefined(input.cdrPct);
  const effectiveSkillLevel = finiteNonNegOrUndefined(input.effectiveSkillLevel);
  const skillLevelCap = finitePositiveOrUndefined(input.skillLevelCap);

  // 1. Trigger-driven build model (e.g. Leap Slam fixed +0.65s added attack-time floor, Mjölner + Thunderstep; not a fixed cooldown/tick interval)
  const triggerSkill = input.triggerSkillName?.trim() ?? "";
  const knownTrigger = resolveKnownMinUseTime(triggerSkill || input.skillName);
  const minUseTimeSec =
    finitePositiveOrUndefined(input.minUseTimeSec) ?? knownTrigger.minUseTimeSec;
  if (triggerSkill.length > 0 || (inputTriggerAps !== undefined && minUseTimeSec !== undefined)) {
    const triggerAps = finiteNonNeg(input.triggerAps, 1);
    const maxRate =
      minUseTimeSec !== undefined && minUseTimeSec > 0
        ? 1 / minUseTimeSec
        : Number.POSITIVE_INFINITY;
    const effectiveTriggerRate = Math.min(triggerAps, maxRate);
    const cappedByMinUseTime = triggerAps > maxRate + 1e-6;
    const hitsPerTrigger = Math.max(1, finiteNonNeg(input.hitsPerTrigger, 1));
    const modeledRealDps = roundDecimals(avgHit * effectiveTriggerRate * hitsPerTrigger, 2);

    if (knownTrigger.note !== undefined) {
      notes.push(knownTrigger.note);
    }
    if (cappedByMinUseTime && minUseTimeSec !== undefined) {
      notes.push(
        `Trigger APS (${roundDecimals(triggerAps, 2)}) exceeds 1/${minUseTimeSec}s cap (${roundDecimals(maxRate, 3)}/s); clamped to ${roundDecimals(effectiveTriggerRate, 3)}/s.`,
      );
    }
    if (
      effectiveSkillLevel !== undefined &&
      skillLevelCap !== undefined &&
      effectiveSkillLevel >= skillLevelCap
    ) {
      notes.push(
        `Skill level ${effectiveSkillLevel} reached cap L${skillLevelCap}; additional +level mods yield 0 level scaling.`,
      );
    }

    return {
      kind: "trigger",
      skillName: input.skillName,
      ...(triggerSkill.length > 0 ? { triggerSkillName: triggerSkill } : {}),
      avgHit: roundDecimals(avgHit, 2),
      rawPanelDps: roundDecimals(rawPanelDps, 2),
      modeledRealDps,
      triggerAps: roundDecimals(triggerAps, 3),
      ...(minUseTimeSec !== undefined ? { minUseTimeSec } : {}),
      effectiveTriggerRate: roundDecimals(effectiveTriggerRate, 3),
      hitsPerTrigger: roundDecimals(hitsPerTrigger, 2),
      ...(effectiveSkillLevel !== undefined ? { effectiveSkillLevel } : {}),
      ...(skillLevelCap !== undefined ? { skillLevelCap } : {}),
      ...(input.skillLevelBreakdown !== undefined && input.skillLevelBreakdown.length > 0
        ? { skillLevelBreakdown: input.skillLevelBreakdown }
        : {}),
      ...(inputDurationSec !== undefined
        ? { durationSec: roundDecimals(inputDurationSec, 3) }
        : {}),
      ...(inputCdrPct !== undefined && inputCdrPct !== 0
        ? { cdrPct: roundDecimals(inputCdrPct, 2) }
        : {}),
      cappedByMinUseTime,
      notes,
    };
  }

  // 2. Interval / duration / active-limit skill model (e.g. Storm Caster / Lundara's Gale)
  const knownInterval = KNOWN_INTERVAL_DURATION_SKILLS.find((s) => s.pattern.test(input.skillName));
  if (
    knownInterval !== undefined ||
    (inputDurationSec !== undefined &&
      inputSpawnIntervalSec !== undefined &&
      inputActiveLimit !== undefined)
  ) {
    const durationSec = Math.max(0.05, inputDurationSec ?? knownInterval?.defaultDurationSec ?? 4);
    const baseInterval = Math.max(
      0.05,
      inputSpawnIntervalSec ?? knownInterval?.defaultSpawnIntervalSec ?? 0.5,
    );
    const activeLimit = Math.max(1, inputActiveLimit ?? knownInterval?.defaultLimit ?? 4);
    const cdrPct = inputCdrPct ?? 0;
    const isFixedCd = input.isFixedCooldownSkill ?? knownInterval?.isFixedCooldown ?? false;
    const hasTemporalis = input.hasTemporalis === true;
    // Fixed internal attack/spawn intervals (e.g. archon_of_chayula_tornado_attack_interval_ms)
    // are not scaled by CooldownRecovery in PoB2 CalcOffence.lua; keep cdrPct diagnostic-only.
    const effectiveInterval = Math.max(MIN_EFFECTIVE_INTERVAL_SEC, baseInterval);
    const avgActiveCount = Math.min(activeLimit, durationSec / effectiveInterval);
    const procRatePerSec = 1 / effectiveInterval;
    const modeledRealDps = roundDecimals(avgHit * avgActiveCount * procRatePerSec, 2);

    if (hasTemporalis && !isFixedCd) {
      notes.push(
        "Temporalis flat cooldown reduction only reduces fixed skill cooldowns; non-fixed interval spawns do not benefit from flat CD reduction.",
      );
    }
    const cdrNote = cdrPct !== 0 ? `, CDR=${roundDecimals(cdrPct, 1)}%` : "";
    notes.push(
      `Interval/duration/cap model: avgActive = min(${activeLimit}, ${roundDecimals(durationSec, 2)}s / ${roundDecimals(effectiveInterval, 3)}s${cdrNote}) = ${roundDecimals(avgActiveCount, 2)}.`,
    );

    return {
      kind: "interval_duration_cap",
      skillName: input.skillName,
      avgHit: roundDecimals(avgHit, 2),
      rawPanelDps: roundDecimals(rawPanelDps, 2),
      modeledRealDps,
      durationSec: roundDecimals(durationSec, 3),
      spawnIntervalSec: roundDecimals(effectiveInterval, 3),
      activeLimit,
      avgActiveCount: roundDecimals(avgActiveCount, 3),
      cdrPct: roundDecimals(cdrPct, 2),
      ...(hasTemporalis ? { hasTemporalisFixedCdOnly: true } : {}),
      cappedByMinUseTime: false,
      notes,
    };
  }

  return {
    kind: "standard",
    skillName: input.skillName,
    avgHit: roundDecimals(avgHit, 2),
    rawPanelDps: roundDecimals(rawPanelDps, 2),
    modeledRealDps: roundDecimals(rawPanelDps, 2),
    ...(effectiveSkillLevel !== undefined ? { effectiveSkillLevel } : {}),
    ...(skillLevelCap !== undefined ? { skillLevelCap } : {}),
    ...(input.skillLevelBreakdown !== undefined && input.skillLevelBreakdown.length > 0
      ? { skillLevelBreakdown: input.skillLevelBreakdown }
      : {}),
    ...(inputDurationSec !== undefined ? { durationSec: roundDecimals(inputDurationSec, 3) } : {}),
    ...(inputCdrPct !== undefined && inputCdrPct !== 0
      ? { cdrPct: roundDecimals(inputCdrPct, 2) }
      : {}),
    cappedByMinUseTime: false,
    notes,
  };
}

export interface TrueDpsCandidateAudit {
  readonly blocked: boolean;
  readonly trueDpsDeltaPct: number;
  readonly reason: string | null;
}

/**
 * Check candidate against G7_TRUE_DPS:
 * - Trigger minUseTime ceiling (blocks fake IAS / trigger speed gains once capped)
 * - Interval/duration/cap skills (blocks heavy less Duration penalties like Wildsurge -75% less Duration)
 * - Skill level cap (blocks +level gains when skill is already at L40 cap)
 */
export function evaluateCandidateTrueDps(
  model: ExtremeTriggerModel,
  candidate: {
    readonly label: string;
    readonly gemName?: string | undefined;
    readonly deltaDpsPct: number;
    readonly modLines?: readonly string[] | undefined;
    readonly lessDurationPct?: number | undefined;
    readonly addedAttackSpeedPct?: number | undefined;
    readonly addedSkillLevels?: number | undefined;
  },
): TrueDpsCandidateAudit {
  const combined = `${candidate.label}\n${(candidate.modLines ?? []).join("\n")}`;

  // 1. Trigger minUseTime ceiling (e.g., Leap Slam 0.65s floor)
  if (model.kind === "trigger" && model.cappedByMinUseTime) {
    const isPureSpeedGain =
      (candidate.addedAttackSpeedPct !== undefined && candidate.addedAttackSpeedPct > 0) ||
      (/\b(?:attack\s+speed|faster\s+attacks|rapid\s+attacks|onslaught)\b/i.test(combined) &&
        !/\b(?:more\s+damage|increased\s+damage|critical|lightning|fire|cold|penetration|level)\b/i.test(
          combined,
        ));
    if (isPureSpeedGain) {
      return {
        blocked: true,
        trueDpsDeltaPct: 0,
        reason: `Trigger skill (${model.triggerSkillName ?? model.skillName}) is already capped by minUseTime=${model.minUseTimeSec ?? "?"}s (${model.effectiveTriggerRate ?? "?"}/s); attack speed candidate yields 0% true trigger DPS.`,
      };
    }
  }

  // 2. Skill level cap check (e.g. L40 cap)
  if (
    model.effectiveSkillLevel !== undefined &&
    model.skillLevelCap !== undefined &&
    model.effectiveSkillLevel >= model.skillLevelCap &&
    ((candidate.addedSkillLevels !== undefined && candidate.addedSkillLevels > 0) ||
      /\+\d+\s+to\s+level\s+of\s+all/i.test(combined))
  ) {
    return {
      blocked: true,
      trueDpsDeltaPct: 0,
      reason: `Skill '${model.skillName}' is already at level cap L${model.skillLevelCap}; +level gain is capped and yields 0% real scaling.`,
    };
  }

  // 3. Interval/duration/cap less-duration trap (e.g. Wildsurge -75% less Duration)
  const deltaDpsPct = Number.isFinite(candidate.deltaDpsPct) ? candidate.deltaDpsPct : 0;
  if (model.kind === "interval_duration_cap") {
    let lessDurPct = Math.max(
      finiteNonNeg(candidate.lessDurationPct, 0),
      extractLessDurationPctLinear(combined),
    );
    if (lessDurPct === 0 && isExactWildsurgeSupportName(candidate.label, candidate.gemName)) {
      lessDurPct = 75;
    }
    const modelDuration = finitePositiveOrUndefined(model.durationSec);
    const modelInterval = finitePositiveOrUndefined(model.spawnIntervalSec);
    if (lessDurPct > 0 && modelDuration !== undefined && modelInterval !== undefined) {
      const safeInterval = Math.max(MIN_EFFECTIVE_INTERVAL_SEC, modelInterval);
      const baseAvg = finitePositiveOrUndefined(model.avgActiveCount) ?? 1;
      const newDur = modelDuration * Math.max(0.05, 1 - lessDurPct / 100);
      const limit = finitePositiveOrUndefined(model.activeLimit) ?? 4;
      const newAvg = Math.min(limit, newDur / safeInterval);
      const ratio = baseAvg > 0 ? newAvg / baseAvg : 1;
      const panelFactor = 1 + deltaDpsPct / 100;
      const trueDpsDeltaPct = roundDecimals((panelFactor * ratio - 1) * 100, 2);
      if (trueDpsDeltaPct <= 0) {
        return {
          blocked: true,
          trueDpsDeltaPct,
          reason: `Interval/duration skill '${model.skillName}' loses active uptime under -${lessDurPct}% less Duration (avgActive ${roundDecimals(baseAvg, 2)} -> ${roundDecimals(newAvg, 2)}); net true DPS is ${trueDpsDeltaPct}% (pseudo-gain rejected).`,
        };
      }
      return { blocked: false, trueDpsDeltaPct, reason: null };
    }
  }

  return {
    blocked: false,
    trueDpsDeltaPct: roundDecimals(deltaDpsPct, 2),
    reason: null,
  };
}
