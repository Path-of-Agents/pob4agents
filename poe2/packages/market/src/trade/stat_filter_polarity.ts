// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, foldHan } from "@pob4agents/core";
import type { Trade2StatFilter } from "@pob4agents/schema";
import {
  cloneTrade2StatFilter,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
} from "./stat_options.js";
import { resolveUnambiguousTrade2StatBySynonym } from "./stat_search_helpers.js";

export interface StatFilterCandidateSummary {
  readonly id: string;
  readonly text: string;
  readonly intlText: string;
  readonly filterMode: Trade2StatCatalogEntry["filterMode"];
}

export function buildStatFilterCandidateSummaries(
  candidates: readonly Trade2StatCatalogEntry[],
): readonly StatFilterCandidateSummary[] {
  return candidates.slice(0, 5).map((c) => ({
    id: c.id,
    text: c.text,
    intlText: c.intlText,
    filterMode: c.filterMode,
  }));
}

export function formatStatFilterCandidates(
  candidates: readonly Trade2StatCatalogEntry[],
): readonly string[] {
  return candidates.slice(0, 5).map((c) => {
    const label = c.text === c.intlText ? c.text : `${c.text} / ${c.intlText}`;
    return `${c.id} (${c.filterMode}): ${label}`;
  });
}

export function throwAmbiguousStatFamiliesError(
  trimmed: string,
  candidates: readonly Trade2StatCatalogEntry[],
  totalMatches: number,
): never {
  const formatted = formatStatFilterCandidates(candidates);
  const candidateEntries = buildStatFilterCandidateSummaries(candidates);
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Ambiguous --stat-filter '${echoArg(trimmed)}' matched ${candidates.length} distinct Trade2 stat families (${totalMatches} entries). Use an exact stat ID instead.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: `Top candidates:\n  - ${formatted.join("\n  - ")}`,
      details: {
        query: echoArg(trimmed),
        matchCount: candidates.length,
        candidates: formatted,
        candidateEntries,
      },
    },
  );
}

function areFilterBoundsEquivalent(a: Trade2StatFilter, b: Trade2StatFilter): boolean {
  if ((a.disabled === true) !== (b.disabled === true)) {
    return false;
  }
  const av = a.value;
  const bv = b.value;
  return (
    (av?.min ?? undefined) === (bv?.min ?? undefined) &&
    (av?.max ?? undefined) === (bv?.max ?? undefined) &&
    (av?.weight ?? undefined) === (bv?.weight ?? undefined) &&
    (av?.option ?? undefined) === (bv?.option ?? undefined)
  );
}

/**
 * Prevent `fractured` vs `explicit` double-counting inside a Trade2 `count` group:
 * on PoE2 Trade2, `explicit.stat_X` matches both explicit and fractured rolls, so including both
 * `explicit.stat_X` and `fractured.stat_X` with identical bounds/option lets one fractured mod
 * count twice. Distinct thresholds (e.g. `explicit life>=100` + `fractured life>=60`) are preserved.
 */
export function deduplicateCountFracturedOverlaps(
  filters: readonly Trade2StatFilter[],
): readonly Trade2StatFilter[] {
  const explicitsBySuffix = new Map<string, Trade2StatFilter[]>();
  for (const f of filters) {
    if (f.id.startsWith("explicit.stat_")) {
      const suffix = f.id.slice("explicit.".length);
      const list = explicitsBySuffix.get(suffix);
      if (list !== undefined) {
        list.push(f);
      } else {
        explicitsBySuffix.set(suffix, [f]);
      }
    }
  }
  if (explicitsBySuffix.size === 0) {
    return filters;
  }
  return filters.filter((f) => {
    if (!f.id.startsWith("fractured.stat_")) {
      return true;
    }
    const matchingExplicits = explicitsBySuffix.get(f.id.slice("fractured.".length));
    if (matchingExplicits === undefined) {
      return true;
    }
    return !matchingExplicits.some((exp) => areFilterBoundsEquivalent(exp, f));
  });
}

export interface StatFilterRangeBounds {
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

const NATIVE_NEGATIVE_STAT_RE = /\b(?:reduced|less)\b/i;

interface PolarityRewriteRule {
  readonly pattern: RegExp;
  readonly positiveReplacement: string;
}

/**
 * Reverse-direction-only rewrite rules: maps user-entered negative wording (`reduced` / `less` /
 * CN `降低`/`减少`/`更少`/`总降`) onto positive official Trade2 stat templates (`increased` / `more` /
 * `提高`/`增加`/`更多`/`总增`).
 *
 * CRITICAL INVARIANT:
 * This module is ONLY invoked AFTER normal catalog resolution returns zero matches, AND refuses to
 * invert any official stat whose own English text already uses `reduced` or `less` (the ~25+
 * official PoE2 stats that natively store positive numbers for reduced/less magnitudes).
 */
const NEGATIVE_TO_POSITIVE_RULES: readonly PolarityRewriteRule[] = [
  { pattern: /\breduced\b/gi, positiveReplacement: "increased" },
  { pattern: /\bless\b/gi, positiveReplacement: "more" },
  { pattern: /\bslower\b/gi, positiveReplacement: "faster" },
  { pattern: /降低/g, positiveReplacement: "提高" },
  { pattern: /减少/g, positiveReplacement: "增加" },
  { pattern: /总降/g, positiveReplacement: "总增" },
  { pattern: /更少/g, positiveReplacement: "更多" },
];

/**
 * True when the official Trade2 stat entry natively phrases itself with `reduced` or `less`
 * (and therefore stores positive numbers on Trade2 — NEVER negate its bounds!).
 */
export function isNativeNegativePolarityStat(entry: Trade2StatCatalogEntry): boolean {
  return NATIVE_NEGATIVE_STAT_RE.test(entry.intlText);
}

function negateZeroSafe(value: number): number {
  return value === 0 ? 0 : -value;
}

/**
 * Invert numeric bounds when folding negative user phrasing (`reduced X >= 10`) onto a
 * positive-only official Trade2 stat (`increased X <= -10`).
 */
export function invertStatFilterRange(
  range: StatFilterRangeBounds | undefined,
): StatFilterRangeBounds {
  if (range === undefined || (range.min === undefined && range.max === undefined)) {
    return { max: -1 };
  }
  const nextMin = range.max !== undefined ? negateZeroSafe(range.max) : undefined;
  const nextMax = range.min !== undefined ? negateZeroSafe(range.min) : undefined;
  return {
    ...(nextMin !== undefined ? { min: nextMin } : {}),
    ...(nextMax !== undefined ? { max: nextMax } : {}),
  };
}

function buildPositiveCounterpartCandidates(rawText: string): readonly string[] {
  const folded = foldHan(rawText).trim();
  if (folded.length === 0) {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>([folded.toLowerCase()]);

  let combined = folded;
  for (const rule of NEGATIVE_TO_POSITIVE_RULES) {
    const single = folded.replace(rule.pattern, rule.positiveReplacement).trim();
    const singleLow = single.toLowerCase();
    if (single.length > 0 && !seen.has(singleLow)) {
      seen.add(singleLow);
      out.push(single);
    }
    combined = combined.replace(rule.pattern, rule.positiveReplacement).trim();
  }
  const combinedLow = combined.toLowerCase();
  if (combined.length > 0 && !seen.has(combinedLow)) {
    seen.add(combinedLow);
    out.push(combined);
  }
  return out;
}

export type InvertedPolarityResolution =
  | {
      readonly kind: "unique";
      readonly filter: Trade2StatFilter;
      readonly entry: Trade2StatCatalogEntry;
    }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly Trade2StatCatalogEntry[];
      readonly totalMatches: number;
    }
  | { readonly kind: "none" };

/**
 * Reverse-direction polarity fallback for `--stat-filter`:
 * Only called when direct catalog lookup returned `none`. Attempts to map user negative wording
 * (e.g. `reduced Pack Size in Map>=10`) to a positive-only official Trade2 stat (`increased Pack Size
 * in Map`) with inverted numeric bounds (`{ max: -10 }`). Never touches native `reduced`/`less` stats.
 */
export function resolveInvertedPolarityStatFilter(
  catalog: Trade2StatCatalog,
  textPart: string,
  range: StatFilterRangeBounds | undefined,
): InvertedPolarityResolution {
  const positiveCandidates = buildPositiveCounterpartCandidates(textPart);
  if (positiveCandidates.length === 0) {
    return { kind: "none" };
  }

  for (const posText of positiveCandidates) {
    const resolved = resolveUnambiguousTrade2StatBySynonym(catalog, posText);
    if (resolved.kind === "unique") {
      if (isNativeNegativePolarityStat(resolved.entry)) {
        // Hard guard: never invert an official stat that natively stores positive reduced/less values.
        continue;
      }
      const cloned = cloneTrade2StatFilter(resolved.entry.filter);
      const inverted = invertStatFilterRange(range);
      return {
        kind: "unique",
        entry: resolved.entry,
        filter: {
          ...cloned,
          value: {
            ...(cloned.value ?? {}),
            ...inverted,
          },
        },
      };
    }
    if (resolved.kind === "ambiguous") {
      const positiveOnly = resolved.candidates.filter((c) => !isNativeNegativePolarityStat(c));
      if (positiveOnly.length > 0) {
        return {
          kind: "ambiguous",
          candidates: positiveOnly,
          totalMatches: resolved.totalMatches,
        };
      }
    }
  }
  return { kind: "none" };
}
