// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey } from "../guards.js";
import { hasStrictTraditionalHan } from "./han_script.js";

export interface ResolvedUniqueZhBucket {
  readonly en: string;
  readonly cn: string | null;
  readonly tw: string | null;
  readonly extraCn: readonly string[];
  readonly extraTw: readonly string[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build a deterministic unique-title lookup list sorted longest-first (then lexicographically)
 * so `<UniqueTitle> <BaseType>` entries resolve to their canonical short unique title without
 * depending on object property insertion order.
 */
export function buildUniqueTitleLookupList(
  zhToUnique: Readonly<Record<string, string>>,
): readonly string[] {
  const uniqueTitles = new Set<string>();
  for (const rawEn of Object.values(zhToUnique)) {
    const trimmed = rawEn.trim();
    if (trimmed.length > 0 && !isPrototypePollutionKey(trimmed)) {
      uniqueTitles.add(trimmed);
    }
  }
  return [...uniqueTitles].sort((a, b) => b.length - a.length || compareCodeUnits(a, b));
}

/**
 * Resolve a reference unique name (e.g. `Against the Darkness Time-Lost Diamond`) to its
 * canonical short unique title (`Against the Darkness`) when backed by a known unique title.
 */
export function resolveCanonicalUniqueTitle(
  entryName: string,
  knownUniqueTitlesByLength: readonly string[],
): string {
  const trimmed = entryName.trim();
  for (const title of knownUniqueTitlesByLength) {
    if (trimmed === title || trimmed.startsWith(`${title} `)) {
      return title;
    }
  }
  return trimmed;
}

/**
 * Group `zh_to_unique` entries by lowercase English unique title with deterministic code-unit
 * ordering so canonical CN/TW selection never depends on `Object.entries` insertion order.
 */
export function indexUniqueZhCandidates(
  zhToUnique: Readonly<Record<string, string>>,
): Map<string, ResolvedUniqueZhBucket> {
  const raw = new Map<string, { en: string; cns: Set<string>; tws: Set<string> }>();
  for (const [zhRaw, enRaw] of Object.entries(zhToUnique)) {
    const en = enRaw.trim();
    const zh = zhRaw.trim();
    if (en.length === 0 || zh.length === 0 || isPrototypePollutionKey(en)) {
      continue;
    }
    const low = en.toLowerCase();
    let rec = raw.get(low);
    if (rec === undefined) {
      rec = { en, cns: new Set(), tws: new Set() };
      raw.set(low, rec);
    }
    if (hasStrictTraditionalHan(zh)) {
      rec.tws.add(zh);
    } else {
      rec.cns.add(zh);
    }
  }

  const result = new Map<string, ResolvedUniqueZhBucket>();
  for (const [low, rec] of raw) {
    const sortedCn = [...rec.cns].sort(compareCodeUnits);
    const sortedTw = [...rec.tws].sort(compareCodeUnits);
    result.set(low, {
      en: rec.en,
      cn: sortedCn[0] ?? null,
      tw: sortedTw[0] ?? null,
      extraCn: sortedCn.slice(1),
      extraTw: sortedTw.slice(1),
    });
  }
  return result;
}

/**
 * Select the canonical Simplified Chinese unique name, preferring verified reference `nameZh`
 * over `zh_to_unique` fallback candidates and preserving all other CN strings as secondary
 * search-only candidates.
 */
export function selectCanonicalUniqueCn(
  refNameZh: string | undefined,
  bucket: ResolvedUniqueZhBucket | undefined,
): { readonly cn: string | null; readonly secondaryCn: readonly string[] } {
  const refTrimmed = refNameZh?.trim() ?? "";
  const refClean =
    refTrimmed.length > 0 && !hasStrictTraditionalHan(refTrimmed) ? refTrimmed : null;
  const primary = refClean ?? bucket?.cn ?? null;
  const secondary: string[] = [];
  if (bucket !== undefined) {
    for (const cand of [bucket.cn, ...bucket.extraCn]) {
      if (cand !== null && cand !== primary && !secondary.includes(cand)) {
        secondary.push(cand);
      }
    }
  }
  return { cn: primary, secondaryCn: secondary };
}
