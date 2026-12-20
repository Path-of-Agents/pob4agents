// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure local discrete-uniform & dual-roll convolution Divine Orb EV calculator.
 *
 * Enforces 6 hard guardrails:
 *   1. Reject Corrupted / Sanctified / Mirrored items.
 *   2. Strip `unscalable` modifiers (reusing `clipboard_meta.ts` / `clipboard_parser.ts`).
 *   3. Reject merged / non-Ctrl+Alt+C rare/magic mod lines and instruct `Ctrl+Alt+C`.
 *   4. Reject Unique items lacking explicit `(lo-hi)` roll ranges.
 *   5. Enforce explicit discrete convolution state-space caps.
 *   6. Enforce finite numeric integrity (zero NaN/Inf) and CDF monotonicity.
 *
 * Pure isomorphic module (0 node:* imports).
 */

import { detectDomainAndStrip, type ParsedModLine, parseItemDocument } from "./clipboard_parser.js";

export const MAX_DIVINE_CONVOLUTION_STATES = 50_000;
export const MAX_DIVINE_ROLL_DIMENSIONS = 12;
export const MAX_DIVINE_SINGLE_SPAN = 20_000;
export const MAX_DIVINE_DECIMAL_PLACES = 2;

export type DivineGateCode =
  | "immutable_item"
  | "no_scalable_mods"
  | "merged_mod_line_requires_ctrl_alt_c"
  | "unique_missing_ranges"
  | "state_space_limit_exceeded"
  | "invalid_numeric_input";

export type DivineRollDirection = "gte" | "lte";

export interface DiscreteUniformRange {
  readonly min: number;
  readonly max: number;
}

export interface DivineRollTargetSpec {
  /** One range for a single roll, or two+ ranges for dual/multi-roll convolution (e.g. Adds X to Y). */
  readonly ranges: readonly DiscreteUniformRange[];
  /** Target threshold. When `mode === "average"` (e.g. Adds X to Y avg damage), threshold is on `(sum / k)`. */
  readonly target: number;
  readonly mode?: "sum" | "average" | undefined;
  readonly direction?: DivineRollDirection | undefined;
  readonly label?: string | undefined;
}

export interface DiscreteConvolutionResult {
  readonly ok: true;
  readonly minSum: number;
  readonly maxSum: number;
  readonly stateCount: number;
  /** Exact probability mass function indexed by `sum - minSum`. */
  readonly pmf: readonly number[];
  readonly expectedSum: number;
}

export interface DiscreteConvolutionFailure {
  readonly ok: false;
  readonly gateCode: "state_space_limit_exceeded" | "invalid_numeric_input";
  readonly message: string;
}

export interface DivineHitProbSuccess {
  readonly ok: true;
  /** Joint probability (0..1) that one Divine Orb hits all target specs; directly feeds `FinisherSpec.divineRollHitProb`. */
  readonly hitProb: number;
  readonly perModHitProbs: readonly number[];
  readonly expectedDivines: number | null;
  readonly p50Divines: number | null;
  readonly p80Divines: number | null;
  readonly p95Divines: number | null;
}

export interface DivineHitProbFailure {
  readonly ok: false;
  readonly gateCode: "state_space_limit_exceeded" | "invalid_numeric_input";
  readonly message: string;
}

export type DivineHitProbResult = DivineHitProbSuccess | DivineHitProbFailure;

export interface DivineModRollAnalysis {
  readonly lineText: string;
  readonly ranges: readonly DiscreteUniformRange[];
  readonly currentValues: readonly number[];
  readonly expectedValue: number;
  readonly currentValue: number | null;
  readonly mode: "single" | "dual_avg";
  /** Probability a Divine Orb rolls strictly better than the current value (when current is known). */
  readonly probBeatCurrent: number | null;
  /** Probability a Divine Orb rolls at least as good as the current value. */
  readonly probAtLeastCurrent: number | null;
}

export interface DivineEvSuccessReport {
  readonly ok: true;
  readonly itemName: string;
  readonly rarity: string;
  readonly scalableModCount: number;
  readonly excludedUnscalableLines: readonly string[];
  readonly mods: readonly DivineModRollAnalysis[];
  readonly jointTargetHitProb: number | null;
  readonly expectedDivines: number | null;
  readonly p50Divines: number | null;
  readonly p80Divines: number | null;
  readonly p95Divines: number | null;
  readonly expectedCostEx: number | null;
}

export interface DivineEvBlockedReport {
  readonly ok: false;
  readonly gateCode: DivineGateCode;
  readonly message: string;
  readonly excludedUnscalableLines: readonly string[];
}

export type DivineEvReport = DivineEvSuccessReport | DivineEvBlockedReport;

export interface EvaluateDivineEvOptions {
  /** Optional desired target specs (one per target mod or custom ranges) to compute joint hit probability. */
  readonly targets?: readonly DivineRollTargetSpec[] | undefined;
  /** Optional Divine Orb price in Exalted Orbs to compute `expectedCostEx`. */
  readonly divinePriceEx?: number | undefined;
}

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return p;
}

function validateDiscreteRange(r: DiscreteUniformRange): string | null {
  if (!Number.isFinite(r.min) || !Number.isFinite(r.max)) {
    return "Roll range contains non-finite bound (NaN/Infinity).";
  }
  if (!Number.isInteger(r.min) || !Number.isInteger(r.max)) {
    return `Discrete uniform roll bounds must be integers (got ${r.min}..${r.max}).`;
  }
  if (r.min > r.max) {
    return `Roll range min (${r.min}) exceeds max (${r.max}).`;
  }
  if (r.max - r.min + 1 > MAX_DIVINE_SINGLE_SPAN) {
    return `Single roll span (${r.max - r.min + 1}) exceeds cap (${MAX_DIVINE_SINGLE_SPAN}).`;
  }
  return null;
}

function geometricQuantile(p: number, q: number): number | null {
  if (!Number.isFinite(p) || p <= 0) return null;
  if (p >= 1) return 1;
  const raw = Math.ceil(Math.log(1 - q) / Math.log(1 - p));
  return Number.isFinite(raw) && raw >= 1 ? raw : null;
}

/**
 * Exact discrete uniform hit probability for integer roll `X ~ Uniform{lo..hi}`.
 */
export function computeDiscreteUniformHitProb(
  lo: number,
  hi: number,
  target: number,
  direction: DivineRollDirection = "gte",
): number {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(target)) {
    return Number.NaN;
  }
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo > hi) {
    return Number.NaN;
  }
  const n = hi - lo + 1;
  if (direction === "lte") {
    const floorTarget = Math.floor(target);
    if (floorTarget >= hi) return 1;
    if (floorTarget < lo) return 0;
    return clampProb((floorTarget - lo + 1) / n);
  }
  const ceilTarget = Math.ceil(target);
  if (ceilTarget <= lo) return 1;
  if (ceilTarget > hi) return 0;
  return clampProb((hi - ceilTarget + 1) / n);
}

/**
 * Exact O(k * span) prefix-sum discrete convolution of independent integer uniform variables.
 * Enforces explicit state-space caps (`MAX_DIVINE_CONVOLUTION_STATES`, `MAX_DIVINE_ROLL_DIMENSIONS`).
 */
export function convolveDiscreteUniformRanges(
  ranges: readonly DiscreteUniformRange[],
): DiscreteConvolutionResult | DiscreteConvolutionFailure {
  if (ranges.length === 0) {
    return { ok: false, gateCode: "invalid_numeric_input", message: "No roll ranges provided." };
  }
  if (ranges.length > MAX_DIVINE_ROLL_DIMENSIONS) {
    return {
      ok: false,
      gateCode: "state_space_limit_exceeded",
      message: `Roll dimension count (${ranges.length}) exceeds cap (${MAX_DIVINE_ROLL_DIMENSIONS}).`,
    };
  }

  let totalMin = 0;
  let totalMax = 0;
  for (const r of ranges) {
    const err = validateDiscreteRange(r);
    if (err !== null) {
      const isCap = err.includes("exceeds cap");
      return {
        ok: false,
        gateCode: isCap ? "state_space_limit_exceeded" : "invalid_numeric_input",
        message: err,
      };
    }
    totalMin += r.min;
    totalMax += r.max;
  }
  const finalStates = totalMax - totalMin + 1;
  if (!Number.isFinite(finalStates) || finalStates > MAX_DIVINE_CONVOLUTION_STATES) {
    return {
      ok: false,
      gateCode: "state_space_limit_exceeded",
      message: `Convolution state space (${finalStates}) exceeds cap (${MAX_DIVINE_CONVOLUTION_STATES}).`,
    };
  }

  let pmf: number[] = [1];
  for (const r of ranges) {
    const span = r.max - r.min + 1;
    const invSpan = 1 / span;
    const nextLen = pmf.length + span - 1;
    const prefix = new Float64Array(pmf.length + 1);
    for (let i = 0; i < pmf.length; i += 1) {
      prefix[i + 1] = (prefix[i] ?? 0) + (pmf[i] ?? 0);
    }
    const next: number[] = new Array<number>(nextLen);
    for (let s = 0; s < nextLen; s += 1) {
      const hiIdx = Math.min(s, pmf.length - 1);
      const loIdx = Math.max(0, s - span + 1);
      const sumProb = (prefix[hiIdx + 1] ?? 0) - (prefix[loIdx] ?? 0);
      next[s] = clampProb(sumProb * invSpan);
    }
    pmf = next;
  }

  // Normalize tiny floating-point drift so sum(pmf) === 1.
  let totalProb = 0;
  for (const p of pmf) totalProb += p;
  if (!Number.isFinite(totalProb) || totalProb <= 0) {
    return {
      ok: false,
      gateCode: "invalid_numeric_input",
      message: "Convolution produced invalid probability mass.",
    };
  }
  const normalized = pmf.map((p) => clampProb(p / totalProb));
  const expectedSum = (totalMin + totalMax) / 2;
  return {
    ok: true,
    minSum: totalMin,
    maxSum: totalMax,
    stateCount: normalized.length,
    pmf: normalized,
    expectedSum,
  };
}

function evalConvolutionTailProb(
  conv: DiscreteConvolutionResult,
  targetSum: number,
  direction: DivineRollDirection,
): number {
  if (direction === "lte") {
    const threshold = Math.floor(targetSum);
    if (threshold >= conv.maxSum) return 1;
    if (threshold < conv.minSum) return 0;
    let acc = 0;
    const endIdx = threshold - conv.minSum;
    for (let i = 0; i <= endIdx; i += 1) {
      acc += conv.pmf[i] ?? 0;
    }
    return clampProb(acc);
  }
  const threshold = Math.ceil(targetSum);
  if (threshold <= conv.minSum) return 1;
  if (threshold > conv.maxSum) return 0;
  let acc = 0;
  const startIdx = threshold - conv.minSum;
  for (let i = startIdx; i < conv.pmf.length; i += 1) {
    acc += conv.pmf[i] ?? 0;
  }
  return clampProb(acc);
}

/**
 * Exact dual-roll average hit probability: `P((X + Y) / 2 >= targetAvg)` for `Adds (a..b) to (c..d)`.
 */
export function computeDualRollAvgHitProb(
  lowRange: DiscreteUniformRange,
  highRange: DiscreteUniformRange,
  targetAvg: number,
  direction: DivineRollDirection = "gte",
): DivineHitProbResult {
  return computeDivineRollHitProb([
    { ranges: [lowRange, highRange], target: targetAvg, mode: "average", direction },
  ]);
}

/**
 * Compute joint single-Divine hit probability across one or more roll targets.
 * Output `hitProb` feeds `ssp_v2` `FinisherSpec.divineRollHitProb` directly.
 */
export function computeDivineRollHitProb(
  specs: readonly DivineRollTargetSpec[],
): DivineHitProbResult {
  if (specs.length === 0) {
    return {
      ok: false,
      gateCode: "invalid_numeric_input",
      message: "At least one Divine roll target spec is required.",
    };
  }
  if (specs.length > MAX_DIVINE_ROLL_DIMENSIONS) {
    return {
      ok: false,
      gateCode: "state_space_limit_exceeded",
      message: `Target spec count (${specs.length}) exceeds cap (${MAX_DIVINE_ROLL_DIMENSIONS}).`,
    };
  }

  const perModHitProbs: number[] = [];
  let joint = 1;

  for (const spec of specs) {
    if (!Number.isFinite(spec.target)) {
      return {
        ok: false,
        gateCode: "invalid_numeric_input",
        message: "Target threshold must be a finite number.",
      };
    }
    const direction = spec.direction ?? "gte";
    const mode = spec.mode ?? "sum";
    let p: number;
    if (spec.ranges.length === 1) {
      const r = spec.ranges[0];
      if (r === undefined) {
        return { ok: false, gateCode: "invalid_numeric_input", message: "Empty range spec." };
      }
      const err = validateDiscreteRange(r);
      if (err !== null) {
        return {
          ok: false,
          gateCode: err.includes("exceeds cap")
            ? "state_space_limit_exceeded"
            : "invalid_numeric_input",
          message: err,
        };
      }
      p = computeDiscreteUniformHitProb(r.min, r.max, spec.target, direction);
    } else {
      const conv = convolveDiscreteUniformRanges(spec.ranges);
      if (!conv.ok) return conv;
      const scaledTarget = mode === "average" ? spec.target * spec.ranges.length : spec.target;
      p = evalConvolutionTailProb(conv, scaledTarget, direction);
    }
    if (!Number.isFinite(p)) {
      return {
        ok: false,
        gateCode: "invalid_numeric_input",
        message: "Computed non-finite Divine hit probability.",
      };
    }
    const clamped = clampProb(p);
    perModHitProbs.push(clamped);
    joint = clampProb(joint * clamped);
  }

  const expectedDivines = joint > 0 ? Math.round((1 / joint) * 1000) / 1000 : null;
  return {
    ok: true,
    hitProb: Math.round(joint * 1e8) / 1e8,
    perModHitProbs: perModHitProbs.map((p) => Math.round(p * 1e8) / 1e8),
    expectedDivines,
    p50Divines: geometricQuantile(joint, 0.5),
    p80Divines: geometricQuantile(joint, 0.8),
    p95Divines: geometricQuantile(joint, 0.95),
  };
}

function hasCtrlAltMetadata(mod: ParsedModLine): boolean {
  return mod.sideHint !== null || mod.nameHint !== null || mod.tierHint !== null;
}

function isMergedOrUnexpandedLine(
  mod: ParsedModLine,
  rarity: string,
  hasAnyCtrlAltHeader: boolean,
): boolean {
  if (mod.inlineRanges.length > 2) return true;
  // A rolled current value outside its reported (min-max) bounds indicates a merged/hybrid line
  // (or quality-mutated composite total) that cannot be safely modeled as one uniform roll.
  for (const r of mod.inlineRanges) {
    if (r.current !== undefined && (r.current < r.min || r.current > r.max)) {
      return true;
    }
  }
  if (rarity === "UNIQUE") return false;
  if (!hasAnyCtrlAltHeader && mod.inlineRanges.length === 0) return true;
  if (hasAnyCtrlAltHeader && !hasCtrlAltMetadata(mod) && mod.inlineRanges.length === 0) {
    return true;
  }
  return false;
}

function resolveDecimalGridScale(values: readonly number[]): number | null {
  for (const v of values) {
    if (!Number.isFinite(v)) return null;
  }
  for (let p = 0; p <= MAX_DIVINE_DECIMAL_PLACES; p += 1) {
    const scale = 10 ** p;
    const allAligned = values.every((v) => Math.abs(v * scale - Math.round(v * scale)) <= 1e-6);
    if (allAligned) return scale;
  }
  return null;
}

/**
 * Full clipboard-item Divine Orb EV evaluation enforcing all 6 hard gates.
 */
export function evaluateItemDivineEv(
  rawItemText: string,
  options: EvaluateDivineEvOptions = {},
): DivineEvReport {
  const doc = parseItemDocument(rawItemText);
  const excludedUnscalableLines: string[] = [];

  // Gate 1: Immutable items cannot be Divined.
  if (doc.corrupted || doc.sanctified || doc.mirrored) {
    const flags = [
      doc.corrupted ? "Corrupted" : null,
      doc.sanctified ? "Sanctified" : null,
      doc.mirrored ? "Mirrored" : null,
    ].filter((s): s is string => s !== null);
    return {
      ok: false,
      gateCode: "immutable_item",
      message: `该装备带有 ${flags.join("/")} 不可修改标记，禁止使用神圣石重骰数值。`,
      excludedUnscalableLines,
    };
  }

  // Gate 2: Strip unscalable lines & non-explicit domains (implicit/enchant/rune) using rawLine + sideHint.
  const explicitScalable: ParsedModLine[] = [];
  for (const mod of doc.rawModLines) {
    if (mod.sideHint === "implicit" || mod.sideHint === "enchant" || mod.sideHint === "rune") {
      continue;
    }
    const strippedRaw = detectDomainAndStrip(mod.rawLine);
    const strippedClean = detectDomainAndStrip(mod.cleanText);
    if (
      strippedRaw.domain === "implicit" ||
      strippedRaw.domain === "enchant" ||
      strippedRaw.domain === "rune" ||
      strippedClean.domain === "implicit" ||
      strippedClean.domain === "enchant" ||
      strippedClean.domain === "rune"
    ) {
      continue;
    }
    if (mod.unscalable || strippedRaw.unscalable || strippedClean.unscalable) {
      excludedUnscalableLines.push(mod.rawLine);
      continue;
    }
    explicitScalable.push(mod);
  }

  if (explicitScalable.length === 0) {
    return {
      ok: false,
      gateCode: "no_scalable_mods",
      message: "剥离不可缩放（Unscalable）与基底/符文词缀后无可用神圣石重骰的显式词缀。",
      excludedUnscalableLines,
    };
  }

  // Gate 3: Merged / plain Ctrl+C mod lines on Rare/Magic items require Ctrl+Alt+C.
  const hasAnyCtrlAltHeader = explicitScalable.some(hasCtrlAltMetadata);
  for (const mod of explicitScalable) {
    if (isMergedOrUnexpandedLine(mod, doc.rarity, hasAnyCtrlAltHeader)) {
      return {
        ok: false,
        gateCode: "merged_mod_line_requires_ctrl_alt_c",
        message:
          "检测到普通 Ctrl+C 文本或合并词缀行，无法安全拆解复合词缀区间；请在游戏中按 Ctrl+Alt+C 复制详细词缀区间后再估算神圣石期望。",
        excludedUnscalableLines,
      };
    }
  }

  // Gate 4: Unique items without explicit (lo-hi) roll ranges must be refused.
  const rangedMods = explicitScalable.filter((m) => m.inlineRanges.length > 0);
  if (doc.rarity === "UNIQUE" && rangedMods.length === 0) {
    return {
      ok: false,
      gateCode: "unique_missing_ranges",
      message:
        "暗金装备未包含词缀数值区间 (lo-hi)，拒绝估算神圣石期望；请按 Ctrl+Alt+C 复制带区间文本后重试。",
      excludedUnscalableLines,
    };
  }
  if (rangedMods.length === 0) {
    return {
      ok: false,
      gateCode: "no_scalable_mods",
      message: "未检出任何可重骰数值区间 (lo-hi)，无法计算神圣石期望。",
      excludedUnscalableLines,
    };
  }

  // Gate 5 & 6: Build per-mod discrete uniform / dual-roll convolution analysis (with exact 10^p decimal grid scaling).
  const mods: DivineModRollAnalysis[] = [];
  for (const mod of rangedMods) {
    const rawValuesToAlign: number[] = [];
    for (const r of mod.inlineRanges) {
      rawValuesToAlign.push(r.min, r.max);
      if (r.current !== undefined) rawValuesToAlign.push(r.current);
    }
    const scale = resolveDecimalGridScale(rawValuesToAlign);
    if (scale === null) {
      return {
        ok: false,
        gateCode: "invalid_numeric_input",
        message: `词缀「${mod.cleanText}」包含非有限或超过 ${MAX_DIVINE_DECIMAL_PLACES} 位小数的区间数值，拒绝估算神圣石期望。`,
        excludedUnscalableLines,
      };
    }
    const scaledRanges: DiscreteUniformRange[] = mod.inlineRanges.map((r) => ({
      min: Math.round(r.min * scale),
      max: Math.round(r.max * scale),
    }));
    const conv = convolveDiscreteUniformRanges(scaledRanges);
    if (!conv.ok) {
      return {
        ok: false,
        gateCode: conv.gateCode,
        message: conv.message,
        excludedUnscalableLines,
      };
    }
    const ranges: DiscreteUniformRange[] = mod.inlineRanges.map((r) => ({
      min: r.min,
      max: r.max,
    }));
    const isDual = ranges.length === 2;
    const currentValues = mod.inlineRanges
      .map((r) => r.current)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const hasAllCurrent = currentValues.length === ranges.length;
    const scaledCurrentSum = hasAllCurrent
      ? currentValues.reduce((acc, v) => acc + Math.round(v * scale), 0)
      : null;
    const unscaledExpectedSum = conv.expectedSum / scale;
    const expectedValue = isDual ? unscaledExpectedSum / 2 : unscaledExpectedSum;
    const currentValue =
      scaledCurrentSum !== null
        ? isDual
          ? scaledCurrentSum / (2 * scale)
          : scaledCurrentSum / scale
        : null;
    const probBeatCurrent =
      scaledCurrentSum !== null ? evalConvolutionTailProb(conv, scaledCurrentSum + 1, "gte") : null;
    const probAtLeastCurrent =
      scaledCurrentSum !== null ? evalConvolutionTailProb(conv, scaledCurrentSum, "gte") : null;

    mods.push({
      lineText: mod.cleanText,
      ranges,
      currentValues,
      expectedValue: Math.round(expectedValue * 1000) / 1000,
      currentValue: currentValue !== null ? Math.round(currentValue * 1000) / 1000 : null,
      mode: isDual ? "dual_avg" : "single",
      probBeatCurrent: probBeatCurrent !== null ? Math.round(probBeatCurrent * 1e8) / 1e8 : null,
      probAtLeastCurrent:
        probAtLeastCurrent !== null ? Math.round(probAtLeastCurrent * 1e8) / 1e8 : null,
    });
  }

  let jointRes: DivineHitProbSuccess | null = null;
  if (options.targets !== undefined && options.targets.length > 0) {
    const hit = computeDivineRollHitProb(options.targets);
    if (!hit.ok) {
      return {
        ok: false,
        gateCode: hit.gateCode,
        message: hit.message,
        excludedUnscalableLines,
      };
    }
    jointRes = hit;
  }

  const expectedDivines = jointRes?.expectedDivines ?? null;
  const divinePriceEx =
    options.divinePriceEx !== undefined &&
    Number.isFinite(options.divinePriceEx) &&
    options.divinePriceEx > 0
      ? options.divinePriceEx
      : null;
  const expectedCostEx =
    expectedDivines !== null && divinePriceEx !== null
      ? Math.round(expectedDivines * divinePriceEx * 100) / 100
      : null;

  return {
    ok: true,
    itemName: doc.itemName || doc.baseRaw || "Item",
    rarity: doc.rarity,
    scalableModCount: mods.length,
    excludedUnscalableLines,
    mods,
    jointTargetHitProb: jointRes?.hitProb ?? null,
    expectedDivines,
    p50Divines: jointRes?.p50Divines ?? null,
    p80Divines: jointRes?.p80Divines ?? null,
    p95Divines: jointRes?.p95Divines ?? null,
    expectedCostEx,
  };
}
