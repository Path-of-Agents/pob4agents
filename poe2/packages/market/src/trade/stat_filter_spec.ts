// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  hasForbiddenSubmissionControlChars,
} from "@pob4agents/core";
import type {
  Trade2QueryBody,
  Trade2StatFilter,
  Trade2StatFilterValue,
  Trade2StatGroup,
} from "@pob4agents/schema";
import { lockSecurableQuery } from "./securable.js";
import {
  buildStatFilterCandidateSummaries,
  deduplicateCountFracturedOverlaps,
  formatStatFilterCandidates,
  resolveInvertedPolarityStatFilter,
  throwAmbiguousStatFamiliesError,
} from "./stat_filter_polarity.js";
import {
  cloneTrade2StatFilter,
  normalizeStatMatchText,
  parseBaseTrade2StatId,
  parseCompoundTrade2StatId,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
} from "./stat_options.js";
import {
  resolveUnambiguousTrade2StatBySynonym,
  searchTrade2StatCatalog,
} from "./stat_search_helpers.js";

export type MergeableStatGroupType = "and" | "count" | "not";

export interface MergeStatFiltersOptions {
  readonly groupType?: MergeableStatGroupType | undefined;
  readonly minMatch?: number | undefined;
}

const STAT_GROUP_PREFIX_RE = new RegExp(`^(?:${TRADE2_STAT_GROUP_TYPES.join("|")})\\.`, "i");
const FINITE_NUM_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

type SupportedRangeOp = ">=" | "<=" | "=";

interface SplitStatFilterRange {
  readonly lhs: string;
  readonly op?: string | undefined;
  readonly rhs?: string | undefined;
  readonly invalidOp: boolean;
}

/**
 * Pure linear O(n) operator scan (zero regex backtracking): locates the earliest range/comparison
 * operator (`>=`, `<=`, `=`, or unsupported `!=`, `>`, `<`) and splits into trimmed `lhs`/`op`/`rhs`.
 */
function splitStatFilterRange(trimmed: string): SplitStatFilterRange {
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === ">" || ch === "<") {
      const next = trimmed[i + 1];
      if (next === "=") {
        return {
          lhs: trimmed.slice(0, i).trim(),
          op: `${ch}=`,
          rhs: trimmed.slice(i + 2).trim(),
          invalidOp: false,
        };
      }
      return {
        lhs: trimmed.slice(0, i).trim(),
        op: ch,
        rhs: trimmed.slice(i + 1).trim(),
        invalidOp: true,
      };
    }
    if (ch === "!" && trimmed[i + 1] === "=") {
      return {
        lhs: trimmed.slice(0, i).trim(),
        op: "!=",
        rhs: trimmed.slice(i + 2).trim(),
        invalidOp: true,
      };
    }
    if (ch === "=") {
      return {
        lhs: trimmed.slice(0, i).trim(),
        op: "=",
        rhs: trimmed.slice(i + 1).trim(),
        invalidOp: false,
      };
    }
  }
  return { lhs: trimmed, invalidOp: false };
}

function isSupportedRangeOp(op: string): op is SupportedRangeOp {
  return op === ">=" || op === "<=" || op === "=";
}

function looksLikeExplicitStatIdPart(lhs: string): boolean {
  if (lhs.length === 0) {
    return false;
  }
  return (
    STAT_GROUP_PREFIX_RE.test(lhs) || (!/\s/.test(lhs) && (lhs.includes("|") || lhs.includes("@")))
  );
}

function parseFiniteBound(raw: string, fullSpec: string): number {
  const trimmed = raw.trim();
  if (!FINITE_NUM_RE.test(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid numeric bound '${echoArg(trimmed)}' in --stat-filter '${echoArg(fullSpec)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Non-finite numeric bound '${echoArg(trimmed)}' in --stat-filter '${echoArg(fullSpec)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return value;
}

function parseRangeSuffix(
  op: string,
  rhsRaw: string,
  fullSpec: string,
): { readonly min?: number | undefined; readonly max?: number | undefined } {
  const rhs = rhsRaw.trim();
  if (op === ">=") {
    return { min: parseFiniteBound(rhs, fullSpec) };
  }
  if (op === "<=") {
    return { max: parseFiniteBound(rhs, fullSpec) };
  }
  if (rhs.includes("..")) {
    const parts = rhs.split("..");
    if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid range '${echoArg(rhs)}' in --stat-filter '${echoArg(fullSpec)}' (expected min..max).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const min = parseFiniteBound(parts[0], fullSpec);
    const max = parseFiniteBound(parts[1], fullSpec);
    if (min > max) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid range '${min}..${max}' in --stat-filter '${echoArg(fullSpec)}': min must be <= max.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return { min, max };
  }
  const exact = parseFiniteBound(rhs, fullSpec);
  return { min: exact, max: exact };
}

function applyRangeToFilter(
  filter: Trade2StatFilter,
  range: { readonly min?: number | undefined; readonly max?: number | undefined } | undefined,
): Trade2StatFilter {
  const cloned = cloneTrade2StatFilter(filter);
  if (range === undefined) {
    return cloned;
  }
  return {
    ...cloned,
    value: {
      ...(cloned.value ?? {}),
      ...range,
    },
  };
}

function parseExplicitStatIdFilter(trimmed: string, split: SplitStatFilterRange): Trade2StatFilter {
  const idPart = split.lhs;
  if (split.invalidOp && split.op !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported operator '${split.op}' in --stat-filter '${echoArg(trimmed)}' (expected >=, <=, or =).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (split.op !== undefined && (split.rhs === undefined || split.rhs.length === 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Missing numeric bound after '${split.op}' in --stat-filter '${echoArg(trimmed)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const range =
    split.op !== undefined && isSupportedRangeOp(split.op) && split.rhs !== undefined
      ? parseRangeSuffix(split.op, split.rhs, trimmed)
      : undefined;
  if (idPart.includes("|") || idPart.includes("@")) {
    const parsed = parseCompoundTrade2StatId(idPart);
    if (parsed === null) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid compound or option Trade2 stat ID '${echoArg(idPart)}' in --stat-filter.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: "Use '<group>.<stat>|<option>' or '<group>.<stat>@<option>' (or run 'pob2 trade stats <query>').",
        },
      );
    }
    if (parsed.mode === "compound_id") {
      return range !== undefined ? { id: parsed.id, value: { ...range } } : { id: parsed.id };
    }
    const valueObj: Trade2StatFilterValue = {
      option: parsed.optionValue,
      ...(range ?? {}),
    };
    return { id: parsed.baseStatId, value: valueObj };
  }
  const parsedBase = parseBaseTrade2StatId(idPart);
  if (parsedBase === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid Trade2 stat ID '${echoArg(idPart)}' in --stat-filter.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run 'pob2 trade stats <query>' to find the exact Trade2 stat ID.",
      },
    );
  }
  return range !== undefined
    ? { id: parsedBase.baseStatId, value: { ...range } }
    : { id: parsedBase.baseStatId };
}

/**
 * True when `rawSpec` targets an explicit Trade2 stat ID (scalar, `stat|option`, or `stat@option`,
 * with optional `>=`, `<=`, `=`, or `=min..max` suffix) rather than a free-text catalog lookup.
 */
export function isExplicitStatFilterSpec(rawSpec: string): boolean {
  const trimmed = rawSpec.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const split = splitStatFilterRange(trimmed);
  return looksLikeExplicitStatIdPart(split.lhs);
}

export type StatFilterResolutionKind =
  | "explicit_id"
  | "exact_text"
  | "synonym"
  | "inverted_polarity";

export interface ResolvedStatFilterSpec {
  readonly input: string;
  readonly filter: Trade2StatFilter;
  readonly resolution: StatFilterResolutionKind;
  readonly matchedId: string;
  readonly matchedText?: string | undefined;
  readonly matchedIntlText?: string | undefined;
}

/**
 * Resolve a CLI `--stat-filter` / stat-name specification into a validated `Trade2StatFilter`
 * along with transparent resolution metadata (`matchedId`, `matchedText`, `resolution`).
 * - Exact compound ID: `explicit.stat_3850797892|33` (optionally with `>=N`, `<=N`, `=N`, `=A..B`)
 * - Exact `value.option` shorthand: `enchant.stat_2954116742@12345` (optionally with range suffix)
 * - Exact scalar ID: `explicit.stat_3299347043>=80`, `explicit.stat_3299347043=80..120`, `explicit.stat_3299347043<=50`
 * - Bilingual text lookup via `catalog`: exact/unambiguous hit -> `Trade2StatFilter`; 0 or >1 hits fail closed
 *   with `AppError("POE2-INVALID-ARGS")` carrying up to 5 closest candidate `(id, text)` hints.
 */
export function resolveStatFilterSpec(
  rawSpec: string,
  catalog?: Trade2StatCatalog | undefined,
): ResolvedStatFilterSpec {
  if (hasForbiddenSubmissionControlChars(rawSpec, false)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid control characters in --stat-filter '${echoArg(rawSpec)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const trimmed = rawSpec.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--stat-filter' cannot be empty.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  const split = splitStatFilterRange(trimmed);
  if (looksLikeExplicitStatIdPart(split.lhs)) {
    const filter = parseExplicitStatIdFilter(trimmed, split);
    const catalogEntry =
      catalog?.byId.get(
        filter.value?.option !== undefined
          ? `${filter.id}@${String(filter.value.option)}`
          : filter.id,
      ) ?? catalog?.byId.get(filter.id);
    return {
      input: trimmed,
      filter,
      resolution: "explicit_id",
      matchedId:
        filter.value?.option !== undefined
          ? `${filter.id}@${String(filter.value.option)}`
          : filter.id,
      ...(catalogEntry !== undefined
        ? { matchedText: catalogEntry.text, matchedIntlText: catalogEntry.intlText }
        : {}),
    };
  }

  if (catalog === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Cannot resolve text --stat-filter '${echoArg(trimmed)}' without Trade2 stats metadata.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Pass an explicit stat ID (e.g. 'explicit.stat_3850797892|33') or provide Trade2 stats metadata.",
      },
    );
  }

  const norm = normalizeStatMatchText(trimmed);
  const exactHits = catalog.byExactNormalizedText.get(norm) ?? [];
  if (exactHits.length === 1 && exactHits[0] !== undefined) {
    const hit = exactHits[0];
    return {
      input: trimmed,
      filter: cloneTrade2StatFilter(hit.filter),
      resolution: "exact_text",
      matchedId: hit.id,
      matchedText: hit.text,
      matchedIntlText: hit.intlText,
    };
  }

  if (exactHits.length > 1) {
    const resolved = resolveUnambiguousTrade2StatBySynonym(catalog, trimmed);
    if (resolved.kind === "unique") {
      return {
        input: trimmed,
        filter: cloneTrade2StatFilter(resolved.entry.filter),
        resolution: "exact_text",
        matchedId: resolved.entry.id,
        matchedText: resolved.entry.text,
        matchedIntlText: resolved.entry.intlText,
      };
    }
    const candidates = formatStatFilterCandidates(exactHits);
    const candidateEntries = buildStatFilterCandidateSummaries(exactHits);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Ambiguous --stat-filter '${echoArg(trimmed)}' matched ${exactHits.length} Trade2 stats. Use an exact stat ID instead.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Top candidates:\n  - ${candidates.join("\n  - ")}`,
        details: {
          query: echoArg(trimmed),
          matchCount: exactHits.length,
          candidates,
          candidateEntries,
        },
      },
    );
  }

  if (split.invalidOp && split.op !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported operator '${split.op}' in --stat-filter '${echoArg(trimmed)}' (expected >=, <=, or =).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (split.op !== undefined && (split.rhs === undefined || split.rhs.length === 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Missing numeric bound after '${split.op}' in --stat-filter '${echoArg(trimmed)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const textRange =
    split.op !== undefined && isSupportedRangeOp(split.op) && split.rhs !== undefined
      ? parseRangeSuffix(split.op, split.rhs, trimmed)
      : undefined;
  const textPart = split.op !== undefined ? split.lhs : trimmed;

  if (textPart.length > 0) {
    const resolved = resolveUnambiguousTrade2StatBySynonym(catalog, textPart);
    if (resolved.kind === "unique") {
      return {
        input: trimmed,
        filter: applyRangeToFilter(resolved.entry.filter, textRange),
        resolution: "synonym",
        matchedId: resolved.entry.id,
        matchedText: resolved.entry.text,
        matchedIntlText: resolved.entry.intlText,
      };
    }
    if (resolved.kind === "ambiguous") {
      throwAmbiguousStatFamiliesError(trimmed, resolved.candidates, resolved.totalMatches);
    }
    const inverted = resolveInvertedPolarityStatFilter(catalog, textPart, textRange);
    if (inverted.kind === "unique") {
      return {
        input: trimmed,
        filter: inverted.filter,
        resolution: "inverted_polarity",
        matchedId: inverted.entry.id,
        matchedText: inverted.entry.text,
        matchedIntlText: inverted.entry.intlText,
      };
    }
    if (inverted.kind === "ambiguous") {
      throwAmbiguousStatFamiliesError(trimmed, inverted.candidates, inverted.totalMatches);
    }
  }

  const suggestions = searchTrade2StatCatalog(catalog, textPart || trimmed, { limit: 5 });
  const candidates = formatStatFilterCandidates(suggestions);
  const candidateEntries = buildStatFilterCandidateSummaries(suggestions);
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unknown --stat-filter '${echoArg(trimmed)}': no exact Trade2 stat match found.`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint:
        candidates.length > 0
          ? `Did you mean one of:\n  - ${candidates.join("\n  - ")}`
          : "Run 'pob2 trade stats <query>' to search valid Trade2 stat IDs.",
      details: { query: echoArg(trimmed), matchCount: 0, candidates, candidateEntries },
    },
  );
}

/**
 * Parse a CLI `--stat-filter` specification into a validated `Trade2StatFilter`.
 */
export function parseStatFilterSpec(
  rawSpec: string,
  catalog?: Trade2StatCatalog | undefined,
): Trade2StatFilter {
  return resolveStatFilterSpec(rawSpec, catalog).filter;
}

/**
 * Append validated `Trade2StatFilter[]` as a new `and` / `count` / `not` group onto `queryBody`,
 * preserving existing stat groups (including index-0 `weight` groups) and permanently locking
 * `query.status.option = "securable"`.
 */
export function mergeStatFiltersIntoQuery(
  queryBody: Trade2QueryBody,
  filters: readonly Trade2StatFilter[],
  options: MergeStatFiltersOptions = {},
): Trade2QueryBody {
  const groupType: MergeableStatGroupType = options.groupType ?? "and";
  if (groupType !== "and" && groupType !== "count" && groupType !== "not") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported --stat-group '${echoArg(String(groupType))}' (expected and|count|not).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.minMatch !== undefined && groupType !== "count") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--stat-min-match' is only valid when '--stat-group count' is used.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const locked = lockSecurableQuery(queryBody);
  if (filters.length === 0) {
    return locked;
  }

  const rawCloned = filters.map(cloneTrade2StatFilter);
  const clonedFilters =
    groupType === "count" ? deduplicateCountFracturedOverlaps(rawCloned) : rawCloned;

  if (options.minMatch !== undefined) {
    if (
      !Number.isInteger(options.minMatch) ||
      options.minMatch < 1 ||
      options.minMatch > clonedFilters.length
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '--stat-min-match' must be an integer between 1 and ${clonedFilters.length} (got ${String(options.minMatch)}).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const newGroup: Trade2StatGroup =
    groupType === "count"
      ? {
          type: "count",
          value: { min: Math.min(options.minMatch ?? 1, clonedFilters.length) },
          filters: [...clonedFilters],
        }
      : {
          type: groupType,
          filters: [...clonedFilters],
        };

  const existingStats = locked.query.stats ?? [];
  return lockSecurableQuery({
    ...locked,
    query: {
      ...locked.query,
      stats: [...existingStats, newGroup],
    },
  });
}
