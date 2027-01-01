// SPDX-License-Identifier: GPL-3.0-only
import type { ParsedXmlSpec } from "./build_planner_xml.js";

export interface StageIntervalPlan {
  readonly spec: ParsedXmlSpec;
  readonly title: string;
  readonly levelInterval: readonly [number, number];
}

const EXPLICIT_LEVEL_RANGE_RE =
  /(?:lv\.?|level|等级|級)\s*(\d{1,3})\s*(?:-|~|–|—|to|到)\s*(\d{1,3})\s*(?:级|級)?/i;
const BARE_LEVEL_RANGE_RE = /(\d{1,3})\s*(?:-|~|–|—)\s*(\d{1,3})\s*(?:级|級)?/g;
const ACT_PREFIX_RE = /\bact\s*$/i;
const LEVEL_SINGLE_RE = /(?:(?:lv\.?|level)\s*(\d{1,3})|(\d{1,3})\s*(?:级|級|\+))/i;

export function collectOrderedSpecNodeIds(spec: ParsedXmlSpec): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const add = (id: number): void => {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };
  for (const id of spec.nodes) add(id);
  for (const id of spec.ws1) add(id);
  for (const id of spec.ws2) add(id);
  for (const id of spec.ws3) add(id);
  return out;
}

export function parseTitleLevelHint(
  title: string,
):
  | { readonly kind: "range"; readonly min: number; readonly max: number }
  | { readonly kind: "single"; readonly level: number }
  | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const explicitRange = EXPLICIT_LEVEL_RANGE_RE.exec(trimmed);
  if (explicitRange?.[1] !== undefined && explicitRange[2] !== undefined) {
    const a = Number.parseInt(explicitRange[1], 10);
    const b = Number.parseInt(explicitRange[2], 10);
    if (a >= 1 && a <= 100 && b >= 1 && b <= 100) {
      return { kind: "range", min: Math.min(a, b), max: Math.max(a, b) };
    }
  }
  const sm = LEVEL_SINGLE_RE.exec(trimmed);
  const singleRaw = sm?.[1] ?? sm?.[2];
  if (singleRaw !== undefined) {
    const lv = Number.parseInt(singleRaw, 10);
    if (lv >= 1 && lv <= 100) {
      return { kind: "single", level: lv };
    }
  }
  BARE_LEVEL_RANGE_RE.lastIndex = 0;
  let bareMatch = BARE_LEVEL_RANGE_RE.exec(trimmed);
  while (bareMatch !== null) {
    const prefix = trimmed.slice(0, bareMatch.index);
    const isActRange = ACT_PREFIX_RE.test(prefix) || prefix.endsWith("第");
    if (!isActRange && bareMatch[1] !== undefined && bareMatch[2] !== undefined) {
      const a = Number.parseInt(bareMatch[1], 10);
      const b = Number.parseInt(bareMatch[2], 10);
      if (a >= 1 && a <= 100 && b >= 1 && b <= 100) {
        return { kind: "range", min: Math.min(a, b), max: Math.max(a, b) };
      }
    }
    bareMatch = BARE_LEVEL_RANGE_RE.exec(trimmed);
  }
  return null;
}

/**
 * Return `true` only when multiple `<Spec>` sets represent a genuine level progression:
 * either every Set declares an explicit level hint in its title, OR allocated passive node counts
 * strictly increase across sets. Parallel variants (e.g. Mapping vs Bossing) return `false`.
 */
export function isProgressionSpecSequence(specs: readonly ParsedXmlSpec[]): boolean {
  if (specs.length <= 1) {
    return true;
  }
  const hints = specs.map((sp) => parseTitleLevelHint(sp.title));
  if (hints.every((h) => h !== null)) {
    return true;
  }
  const nodeCounts = specs.map((sp) => collectOrderedSpecNodeIds(sp).length);
  for (let i = 1; i < nodeCounts.length; i += 1) {
    const prev = nodeCounts[i - 1] ?? 0;
    const cur = nodeCounts[i] ?? 0;
    if (cur <= prev) {
      return false;
    }
  }
  return true;
}

export function buildStageIntervalPlans(specs: readonly ParsedXmlSpec[]): StageIntervalPlan[] {
  const count = specs.length;
  if (count === 0) {
    return [];
  }
  if (count === 1) {
    const sp = specs[0];
    return sp !== undefined
      ? [{ spec: sp, title: sp.title || "Stage 1", levelInterval: [1, 100] }]
      : [];
  }

  const hints = specs.map((sp) => parseTitleLevelHint(sp.title));
  const plans: StageIntervalPlan[] = [];
  let prevEnd = 0;

  for (let i = 0; i < count; i += 1) {
    const sp = specs[i];
    if (sp === undefined) {
      continue;
    }
    const hint = hints[i] ?? null;
    const defaultStart = i === 0 ? 1 : Math.min(100, Math.floor((i * 100) / count) + 1);
    const defaultEnd =
      i === count - 1 ? 100 : Math.max(defaultStart, Math.floor(((i + 1) * 100) / count));
    let minLv: number;
    let maxLv: number;

    if (hint !== null && hint.kind === "range") {
      minLv = Math.max(1, Math.min(100, hint.min));
      maxLv = Math.max(minLv, Math.min(100, hint.max));
    } else if (hint !== null && hint.kind === "single") {
      minLv = prevEnd > 0 ? Math.min(100, prevEnd + 1) : 1;
      maxLv =
        i === count - 1 ? Math.max(minLv, Math.max(hint.level, 100)) : Math.max(minLv, hint.level);
      maxLv = Math.min(100, maxLv);
    } else {
      minLv = prevEnd > 0 && prevEnd < 100 ? Math.max(defaultStart, prevEnd + 1) : defaultStart;
      maxLv = i === count - 1 ? 100 : Math.max(minLv, defaultEnd);
    }

    prevEnd = maxLv;
    plans.push({
      spec: sp,
      title: sp.title || `Stage ${i + 1}`,
      levelInterval: [minLv, maxLv],
    });
  }
  return plans;
}
