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
  cloneTrade2StatFilter,
  normalizeStatMatchText,
  parseBaseTrade2StatId,
  parseCompoundTrade2StatId,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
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

function formatCandidateLines(candidates: readonly Trade2StatCatalogEntry[]): readonly string[] {
  return candidates.slice(0, 5).map((c) => {
    const label = c.text === c.intlText ? c.text : `${c.text} / ${c.intlText}`;
    return `${c.id} (${c.filterMode}): ${label}`;
  });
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

/**
 * Parse a CLI `--stat-filter` specification into a validated `Trade2StatFilter`:
 * - Exact compound ID: `explicit.stat_3850797892|33` (optionally with `>=N`, `<=N`, `=N`, `=A..B`)
 * - Exact `value.option` shorthand: `enchant.stat_2954116742@12345` (optionally with range suffix)
 * - Exact scalar ID: `explicit.stat_3299347043>=80`, `explicit.stat_3299347043=80..120`, `explicit.stat_3299347043<=50`
 * - Bilingual text lookup via `catalog`: exact unique hit -> `Trade2StatFilter`; 0 or >1 hits fail closed
 *   with `AppError("POE2-INVALID-ARGS")` carrying up to 5 candidate hints.
 */
export function parseStatFilterSpec(
  rawSpec: string,
  catalog?: Trade2StatCatalog | undefined,
): Trade2StatFilter {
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
    return cloneTrade2StatFilter(exactHits[0].filter);
  }

  if (exactHits.length > 1) {
    const resolved = resolveUnambiguousTrade2StatBySynonym(catalog, trimmed);
    if (resolved.kind === "unique") {
      return cloneTrade2StatFilter(resolved.entry.filter);
    }
    const candidates = formatCandidateLines(exactHits);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Ambiguous --stat-filter '${echoArg(trimmed)}' matched ${exactHits.length} Trade2 stats. Use an exact stat ID instead.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Top candidates:\n  - ${candidates.join("\n  - ")}`,
        details: { query: echoArg(trimmed), matchCount: exactHits.length, candidates },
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
      return applyRangeToFilter(resolved.entry.filter, textRange);
    }
    if (resolved.kind === "ambiguous") {
      const candidates = formatCandidateLines(resolved.candidates);
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Ambiguous --stat-filter '${echoArg(trimmed)}' matched ${resolved.candidates.length} distinct Trade2 stat families (${resolved.totalMatches} entries). Use an exact stat ID instead.`,
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
          hint: `Top candidates:\n  - ${candidates.join("\n  - ")}`,
          details: {
            query: echoArg(trimmed),
            matchCount: resolved.candidates.length,
            candidates,
          },
        },
      );
    }
  }

  const suggestions = searchTrade2StatCatalog(catalog, textPart || trimmed, { limit: 5 });
  const candidates = formatCandidateLines(suggestions);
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
      details: { query: echoArg(trimmed), matchCount: 0, candidates },
    },
  );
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

  if (options.minMatch !== undefined) {
    if (
      !Number.isInteger(options.minMatch) ||
      options.minMatch < 1 ||
      options.minMatch > filters.length
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '--stat-min-match' must be an integer between 1 and ${filters.length} (got ${String(options.minMatch)}).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const clonedFilters = filters.map(cloneTrade2StatFilter);
  const newGroup: Trade2StatGroup =
    groupType === "count"
      ? {
          type: "count",
          value: { min: options.minMatch ?? 1 },
          filters: clonedFilters,
        }
      : {
          type: groupType,
          filters: clonedFilters,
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

const ITEM_META_HEADER_RE =
  /^(?:Rarity|Item Class|Unique ID|Item Level|Quality|Sockets|Radius|LevelReq|Requires|Implicits|Rune|Variant|Selected Variant|Has Alt Variant|League|Source|Crafted|Prefix|Suffix|Armour|Evasion(?: Rating)?|Energy Shield|Block Chance|Physical Damage|Elemental Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Weapon Range|Spirit|Charm Slots|Limited to|Requirements|稀\s*有\s*度|物品类别|物品種類|物品等级|物品等級)\s*[:：]/i;
const ITEM_STANDALONE_FLAG_RE =
  /^(?:Corrupted|Twice Corrupted|Mirrored|Sanctified|Unidentified|Split|已腐化|已复制|已複製|圣化|聖化)$/i;
const NON_EXPLICIT_MOD_TAG_RE = /^\{(?:implicit|enchant|rune)\}/i;
const NON_EXPLICIT_SUFFIX_RE = /\((?:implicit|enchant|rune)\)\s*$/i;
const LEADING_POB_TAG_RE = /^\{([^}]+)\}/;
const SELECTED_VARIANT_RE = /^Selected Variant:\s*(\d+)$/i;
const IMPLICITS_COUNT_RE = /^Implicits:\s*(\d+)$/i;

function matchesSelectedVariant(
  tagList: readonly string[],
  selectedVariant: number | null,
): boolean {
  if (selectedVariant === null) {
    return true;
  }
  for (const tag of tagList) {
    const low = tag.toLowerCase();
    if (!low.startsWith("variant:")) {
      continue;
    }
    const nums = low
      .slice("variant:".length)
      .split(",")
      .map((part) => Number.parseInt(part.trim(), 10))
      .filter((n) => Number.isInteger(n));
    if (nums.length > 0 && !nums.includes(selectedVariant)) {
      return false;
    }
  }
  return true;
}

/**
 * Extract 100% exact-matched explicit option-bearing stat filters (`compound_id` or `value_option`)
 * from a Unique item's raw PoB2/clipboard text. Never guesses on fuzzy or ambiguous lines.
 */
export function extractExactOptionStatFiltersFromItemRaw(
  rawText: string,
  catalog: Trade2StatCatalog,
): readonly Trade2StatFilter[] {
  const lines = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  let selectedVariant: number | null = null;
  const hasSeparators = lines.some((l) => l.trim().startsWith("--------"));
  for (const line of lines) {
    const m = SELECTED_VARIANT_RE.exec(line.trim());
    if (m?.[1] !== undefined) {
      const parsed = Number.parseInt(m[1], 10);
      if (Number.isInteger(parsed)) {
        selectedVariant = parsed;
      }
    }
  }

  let inTopHeader = hasSeparators;
  let skippedHeaderTitles = 0;
  let remainingImplicits = 0;
  const filters: Trade2StatFilter[] = [];
  const seenKeys = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith("--------")) {
      inTopHeader = false;
      continue;
    }
    if (inTopHeader) {
      continue;
    }
    const implMatch = IMPLICITS_COUNT_RE.exec(trimmed);
    if (implMatch?.[1] !== undefined) {
      const parsedCount = Number.parseInt(implMatch[1], 10);
      remainingImplicits = Number.isInteger(parsedCount) && parsedCount > 0 ? parsedCount : 0;
      skippedHeaderTitles = 2;
      continue;
    }
    if (ITEM_META_HEADER_RE.test(trimmed) || ITEM_STANDALONE_FLAG_RE.test(trimmed)) {
      continue;
    }
    if (!hasSeparators && skippedHeaderTitles < 2) {
      skippedHeaderTitles += 1;
      continue;
    }
    if (remainingImplicits > 0) {
      remainingImplicits -= 1;
      continue;
    }

    let modText = trimmed;
    let isNonExplicit = false;
    const tags: string[] = [];
    for (;;) {
      if (NON_EXPLICIT_MOD_TAG_RE.test(modText)) {
        isNonExplicit = true;
        break;
      }
      const tagMatch = LEADING_POB_TAG_RE.exec(modText);
      if (tagMatch?.[1] === undefined) {
        break;
      }
      tags.push(tagMatch[1]);
      modText = modText.slice(tagMatch[0].length).trim();
    }
    if (
      isNonExplicit ||
      modText.length === 0 ||
      NON_EXPLICIT_SUFFIX_RE.test(modText) ||
      !matchesSelectedVariant(tags, selectedVariant)
    ) {
      continue;
    }

    const norm = normalizeStatMatchText(modText);
    const hits = catalog.optionEntriesByExactNormalizedText.get(norm);
    if (hits === undefined || hits.length === 0) {
      continue;
    }
    const explicitHits = hits.filter((entry) => entry.groupType.toLowerCase() === "explicit");
    if (explicitHits.length !== 1) {
      continue;
    }
    const matched = explicitHits[0];
    if (matched === undefined) {
      continue;
    }
    const dedupKey = `${matched.filter.id}|${String(matched.filter.value?.option ?? "")}`;
    if (!seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      filters.push(cloneTrade2StatFilter(matched.filter));
    }
  }

  return filters;
}
