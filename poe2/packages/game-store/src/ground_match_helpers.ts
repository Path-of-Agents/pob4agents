// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { GroundCookbookMatch } from "@pob4agents/game-data";
import type { HallucinationWarning, Poe2ReferenceEntry } from "@pob4agents/schema";

export const MAX_GROUND_BATCH_QUERIES = 10 as const;
const MAX_GROUND_REFERENCE_LIMIT = 20 as const;

function normalizeBatchDedupeKey(trimmed: string): string {
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}

/**
 * Validate and normalize a batch of `ground` queries:
 * rejects empty arrays, blank entries, and inputs exceeding `MAX_GROUND_BATCH_QUERIES`,
 * then deduplicates trimmed queries while preserving first-seen order.
 */
export function normalizeGroundBatchQueries(rawQueries: readonly string[]): readonly string[] {
  if (rawQueries.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Batch ground requires between 1 and ${MAX_GROUND_BATCH_QUERIES} non-empty queries.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (rawQueries.length > MAX_GROUND_BATCH_QUERIES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Batch ground accepts at most ${MAX_GROUND_BATCH_QUERIES} queries per call (got ${rawQueries.length}).`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Split queries into batches of at most ${MAX_GROUND_BATCH_QUERIES} terms.`,
      },
    );
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (let i = 0; i < rawQueries.length; i += 1) {
    const raw = rawQueries[i];
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Batch ground query at index ${i} must be a non-empty string.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const key = normalizeBatchDedupeKey(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

export function selectUniqueBoundedItems<T>(
  lists: readonly (readonly T[])[],
  getKey: (item: T) => string,
  maxTotal: number,
): { readonly items: readonly T[]; readonly totalUnique: number; readonly truncated: boolean } {
  // Emit unique items in round-robin rank order (rank 0 across all queries first, then rank 1...)
  // so every hitting query keeps its primary match ahead of secondary matches under any cap/trim.
  const seenAll = new Set<string>();
  const items: T[] = [];
  let rank = 0;
  while (true) {
    let progressed = false;
    for (const list of lists) {
      const item = list[rank];
      if (item === undefined) {
        continue;
      }
      progressed = true;
      const key = getKey(item);
      if (!seenAll.has(key)) {
        seenAll.add(key);
        if (items.length < maxTotal) {
          items.push(item);
        }
      }
    }
    if (!progressed) {
      break;
    }
    rank += 1;
  }
  const totalUnique = seenAll.size;
  return { items, totalUnique, truncated: totalUnique > maxTotal };
}

export function clampReferenceLimit(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return 5;
  }
  return Math.min(Math.max(1, Math.trunc(raw)), MAX_GROUND_REFERENCE_LIMIT);
}

export function mergeGroundWarnings(
  ...groups: readonly (readonly HallucinationWarning[])[]
): readonly HallucinationWarning[] {
  const seen = new Set<string>();
  const warnings: HallucinationWarning[] = [];
  for (const group of groups) {
    for (const warning of group) {
      const key = `${warning.ruleId}\u0000${warning.warning}`;
      if (!seen.has(key)) {
        seen.add(key);
        warnings.push(warning);
      }
    }
  }
  return warnings;
}

export function mergeGroundCookbookEntries(
  primary: readonly GroundCookbookMatch[],
  extra: readonly GroundCookbookMatch[],
  limit: number,
): readonly GroundCookbookMatch[] {
  if (extra.length === 0) {
    return primary;
  }
  const merged: GroundCookbookMatch[] = [];
  const seen = new Set<string>();
  for (const entry of [...primary, ...extra]) {
    const key = entry.slug.toLowerCase();
    if (!seen.has(key) && merged.length < limit) {
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

export function mergeGroundReferenceEntries(
  base: readonly Poe2ReferenceEntry[],
  affinity: readonly Poe2ReferenceEntry[],
  limit: number,
): readonly Poe2ReferenceEntry[] {
  const entries: Poe2ReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [...base, ...affinity]) {
    const key = entry.slug.toLowerCase();
    if (!seen.has(key) && entries.length < limit) {
      seen.add(key);
      entries.push(entry);
    }
  }
  return entries;
}
