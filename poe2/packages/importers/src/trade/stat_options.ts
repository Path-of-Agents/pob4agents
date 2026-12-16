// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  foldHan,
  hasForbiddenSubmissionControlChars,
  readOptionalString,
} from "@pob4agents/core";
import type { Trade2StatFilter } from "@pob4agents/schema";
import { isRecord } from "../shared/guards.js";

export const TRADE2_STAT_GROUP_TYPES = [
  "explicit",
  "implicit",
  "enchant",
  "crafted",
  "fractured",
  "desecrated",
  "sanctified",
  "rune",
  "sanctum",
  "pseudo",
  "monster",
  "skill",
  "ultimatum",
] as const;

export type Trade2StatCatalogGroupType = (typeof TRADE2_STAT_GROUP_TYPES)[number];

const TRADE2_STAT_GROUP_TYPE_SET: ReadonlySet<string> = new Set(TRADE2_STAT_GROUP_TYPES);
const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const BASE_STAT_ID_RE = /^([a-z]+)\.([a-zA-Z0-9_]+)$/;
const OPTION_ID_RE = /^[a-zA-Z0-9_-]+$/;
const INT_OPTION_RE = /^-?\d+$/;

export type Trade2StatFilterMode = "scalar" | "compound_id" | "value_option";

export interface ParsedCompoundTrade2StatId {
  readonly mode: "compound_id" | "value_option";
  readonly id: string;
  readonly baseStatId: string;
  readonly groupType: Trade2StatCatalogGroupType;
  readonly optionId: string;
  readonly optionValue: string | number;
}

export interface Trade2StatCatalogEntry {
  readonly id: string;
  readonly baseStatId: string;
  readonly optionId?: string | number | undefined;
  readonly filterMode: Trade2StatFilterMode;
  readonly groupType: string;
  readonly text: string;
  readonly intlText: string;
  readonly filter: Trade2StatFilter;
}

export interface Trade2StatCatalog {
  readonly entries: readonly Trade2StatCatalogEntry[];
  readonly byId: ReadonlyMap<string, Trade2StatCatalogEntry>;
  readonly byExactNormalizedText: ReadonlyMap<string, readonly Trade2StatCatalogEntry[]>;
  readonly optionEntriesByExactNormalizedText: ReadonlyMap<
    string,
    readonly Trade2StatCatalogEntry[]
  >;
}

export interface SearchTrade2StatCatalogOptions {
  readonly limit?: number | undefined;
  readonly groupType?: string | undefined;
  readonly compoundOnly?: boolean | undefined;
}

function isTrade2StatCatalogGroupType(value: string): value is Trade2StatCatalogGroupType {
  return TRADE2_STAT_GROUP_TYPE_SET.has(value);
}

function hasUnsafeTokenChars(raw: string): boolean {
  return (
    raw.length === 0 ||
    raw.trim() !== raw ||
    /\s/.test(raw) ||
    hasForbiddenSubmissionControlChars(raw, false) ||
    FORBIDDEN_PROTO_KEYS.has(raw)
  );
}

export function parseBaseTrade2StatId(
  raw: string,
): { readonly baseStatId: string; readonly groupType: Trade2StatCatalogGroupType } | null {
  if (hasUnsafeTokenChars(raw) || raw.includes("|") || raw.includes("@")) {
    return null;
  }
  const m = BASE_STAT_ID_RE.exec(raw);
  if (m === null) {
    return null;
  }
  const prefix = m[1];
  const suffix = m[2];
  if (
    prefix === undefined ||
    suffix === undefined ||
    !isTrade2StatCatalogGroupType(prefix) ||
    FORBIDDEN_PROTO_KEYS.has(prefix) ||
    FORBIDDEN_PROTO_KEYS.has(suffix)
  ) {
    return null;
  }
  return { baseStatId: raw, groupType: prefix };
}

function parseOptionValue(optionId: string): string | number {
  if (INT_OPTION_RE.test(optionId)) {
    const parsed = Number.parseInt(optionId, 10);
    if (Number.isSafeInteger(parsed) && String(parsed) === optionId) {
      return parsed;
    }
  }
  return optionId;
}

function isValidOptionIdSegment(optionId: string): boolean {
  return !hasUnsafeTokenChars(optionId) && OPTION_ID_RE.test(optionId);
}

/**
 * Parse a Trade2 compound stat ID (`<baseStatId>|<optionId>`) or CLI value-option shorthand
 * (`<baseStatId>@<optionId>`). Rejects multiple delimiters, whitespace, control characters,
 * unknown group prefixes, and prototype-pollution keys.
 */
export function parseCompoundTrade2StatId(raw: string): ParsedCompoundTrade2StatId | null {
  if (hasUnsafeTokenChars(raw)) {
    return null;
  }
  const pipeIdx = raw.indexOf("|");
  const atIdx = raw.indexOf("@");
  if ((pipeIdx >= 0 && atIdx >= 0) || (pipeIdx < 0 && atIdx < 0)) {
    return null;
  }
  const delimiter = pipeIdx >= 0 ? "|" : "@";
  const idx = pipeIdx >= 0 ? pipeIdx : atIdx;
  if (raw.indexOf(delimiter, idx + 1) >= 0) {
    return null;
  }
  const basePart = raw.slice(0, idx);
  const optionPart = raw.slice(idx + 1);
  const parsedBase = parseBaseTrade2StatId(basePart);
  if (parsedBase === null || !isValidOptionIdSegment(optionPart)) {
    return null;
  }
  const optionValue = parseOptionValue(optionPart);
  if (delimiter === "|") {
    return {
      mode: "compound_id",
      id: `${parsedBase.baseStatId}|${optionPart}`,
      baseStatId: parsedBase.baseStatId,
      groupType: parsedBase.groupType,
      optionId: optionPart,
      optionValue,
    };
  }
  return {
    mode: "value_option",
    id: parsedBase.baseStatId,
    baseStatId: parsedBase.baseStatId,
    groupType: parsedBase.groupType,
    optionId: optionPart,
    optionValue,
  };
}

/** Format a validated official `<baseStatId>|<optionId>` compound Trade2 stat ID. */
export function formatCompoundTrade2StatId(baseStatId: string, optionId: string | number): string {
  const parsedBase = parseBaseTrade2StatId(baseStatId);
  if (parsedBase === null) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid Trade2 base stat ID '${echoArg(baseStatId)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let optStr: string;
  if (typeof optionId === "number") {
    if (!Number.isSafeInteger(optionId)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid Trade2 numeric option ID '${String(optionId)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    optStr = String(optionId);
  } else {
    optStr = optionId;
  }
  if (!isValidOptionIdSegment(optStr)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid Trade2 stat option ID '${echoArg(optStr)}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return `${parsedBase.baseStatId}|${optStr}`;
}

/** True strictly for official `<baseStatId>|<optionId>` compound Trade2 stat IDs. */
export function isCompoundTrade2StatId(raw: string): boolean {
  const parsed = parseCompoundTrade2StatId(raw);
  return parsed !== null && parsed.mode === "compound_id";
}

export function normalizeStatMatchText(text: string): string {
  return foldHan(text).toLowerCase().replace(/\s+/g, " ").trim();
}

export function cloneTrade2StatFilter(filter: Trade2StatFilter): Trade2StatFilter {
  return {
    id: filter.id,
    ...(filter.value !== undefined ? { value: { ...filter.value } } : {}),
    ...(filter.disabled !== undefined ? { disabled: filter.disabled } : {}),
  };
}

interface RawOptionItem {
  readonly id: string | number;
  readonly key: string;
  readonly text: string;
}

interface ExtractedRawStatEntry {
  readonly id: string;
  readonly text: string;
  readonly groupType: string;
  readonly options: readonly RawOptionItem[];
}

function readRawOptions(entry: Readonly<Record<string, unknown>>): readonly RawOptionItem[] {
  if (!isRecord(entry.option) || !Array.isArray(entry.option.options)) {
    return [];
  }
  const out: RawOptionItem[] = [];
  for (const rawOpt of entry.option.options) {
    if (!isRecord(rawOpt)) {
      continue;
    }
    const text = readOptionalString(rawOpt, "text")?.trim() ?? "";
    const rawId = rawOpt.id;
    let optId: string | number | undefined;
    if (typeof rawId === "number" && Number.isFinite(rawId)) {
      optId = rawId;
    } else if (typeof rawId === "string") {
      const trimmed = rawId.trim();
      if (isValidOptionIdSegment(trimmed)) {
        optId = trimmed;
      }
    }
    if (optId === undefined || text.length === 0) {
      continue;
    }
    const key = String(optId);
    if (!isValidOptionIdSegment(key)) {
      continue;
    }
    out.push({ id: optId, key, text });
  }
  return out;
}

function extractRawStatEntries(statsDoc: unknown): {
  readonly ordered: readonly ExtractedRawStatEntry[];
  readonly byId: ReadonlyMap<string, ExtractedRawStatEntry>;
  readonly extraTextsById: ReadonlyMap<string, readonly string[]>;
} {
  const ordered: ExtractedRawStatEntry[] = [];
  const byId = new Map<string, ExtractedRawStatEntry>();
  const extraTextsById = new Map<string, string[]>();
  if (!isRecord(statsDoc) || !Array.isArray(statsDoc.result)) {
    return { ordered, byId, extraTextsById };
  }
  for (const grp of statsDoc.result) {
    if (!isRecord(grp) || !Array.isArray(grp.entries)) {
      continue;
    }
    const grpId = readOptionalString(grp, "id")?.trim().toLowerCase() ?? "";
    for (const rawEntry of grp.entries) {
      if (!isRecord(rawEntry)) {
        continue;
      }
      const id = readOptionalString(rawEntry, "id")?.trim() ?? "";
      const text = readOptionalString(rawEntry, "text")?.trim() ?? "";
      if (id.length === 0 || text.length === 0 || hasUnsafeTokenChars(id)) {
        continue;
      }
      const rawType = readOptionalString(rawEntry, "type")?.trim().toLowerCase() ?? "";
      const dotIdx = id.indexOf(".");
      const idPrefix = dotIdx > 0 ? id.slice(0, dotIdx).toLowerCase() : "";
      const groupType = rawType || grpId || idPrefix || "explicit";
      const options = readRawOptions(rawEntry);
      const existing = byId.get(id);
      if (existing !== undefined) {
        if (existing.text !== text) {
          const extras = extraTextsById.get(id) ?? [];
          if (!extras.includes(text)) {
            extras.push(text);
            extraTextsById.set(id, extras);
          }
        }
        continue;
      }
      const extracted: ExtractedRawStatEntry = { id, text, groupType, options };
      byId.set(id, extracted);
      ordered.push(extracted);
    }
  }
  return { ordered, byId, extraTextsById };
}

function formatOptionStatText(templateText: string, optionText: string): string {
  if (templateText.includes("#")) {
    return templateText.replace("#", () => optionText);
  }
  return `${templateText}: ${optionText}`;
}

function appendUniqueEntry(
  map: Map<string, Trade2StatCatalogEntry[]>,
  key: string,
  entry: Trade2StatCatalogEntry,
): void {
  if (key.length === 0) {
    return;
  }
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, [entry]);
  } else if (!existing.some((e) => e.id === entry.id)) {
    existing.push(entry);
  }
}

/**
 * Index dual-form Trade2 stats metadata across target and English (`intl`) realms:
 * - scalar stats (`filterMode: "scalar"`)
 * - pre-expanded `stat|option` compound IDs (`filterMode: "compound_id"`)
 * - nested `entry.option.options[]` stats (`filterMode: "value_option"`)
 */
export function indexTrade2StatCatalog(
  targetStatsDoc: unknown,
  intlStatsDoc?: unknown,
): Trade2StatCatalog {
  const target = extractRawStatEntries(targetStatsDoc);
  const intl =
    intlStatsDoc === undefined || intlStatsDoc === targetStatsDoc
      ? target
      : extractRawStatEntries(intlStatsDoc);

  const entries: Trade2StatCatalogEntry[] = [];
  const byId = new Map<string, Trade2StatCatalogEntry>();
  const byExactNormalizedText = new Map<string, Trade2StatCatalogEntry[]>();
  const optionEntriesByExactNormalizedText = new Map<string, Trade2StatCatalogEntry[]>();

  const registerEntry = (
    entry: Trade2StatCatalogEntry,
    extraAliases: readonly string[] = [],
  ): void => {
    if (byId.has(entry.id)) {
      return;
    }
    byId.set(entry.id, entry);
    entries.push(entry);
    for (const t of [entry.text, entry.intlText, ...extraAliases]) {
      const norm = normalizeStatMatchText(t);
      appendUniqueEntry(byExactNormalizedText, norm, entry);
      if (entry.filterMode !== "scalar") {
        appendUniqueEntry(optionEntriesByExactNormalizedText, norm, entry);
      }
    }
  };

  const registerRawPair = (
    primary: ExtractedRawStatEntry,
    intlEntry: ExtractedRawStatEntry | undefined,
  ): void => {
    const targetText = primary.text;
    const intlText = intlEntry?.text ?? primary.text;
    const primaryOptions = primary.options;
    const intlOptions = intlEntry?.options ?? [];

    if (primaryOptions.length > 0 || intlOptions.length > 0) {
      const intlOptByKey = new Map<string, RawOptionItem>();
      for (const opt of intlOptions) {
        if (!intlOptByKey.has(opt.key)) {
          intlOptByKey.set(opt.key, opt);
        }
      }
      const seenOptKeys = new Set<string>();
      for (const opt of primaryOptions) {
        seenOptKeys.add(opt.key);
        const intlOpt = intlOptByKey.get(opt.key);
        registerEntry({
          id: `${primary.id}@${opt.key}`,
          baseStatId: primary.id,
          optionId: opt.id,
          filterMode: "value_option",
          groupType: primary.groupType,
          text: formatOptionStatText(targetText, opt.text),
          intlText: formatOptionStatText(intlText, intlOpt?.text ?? opt.text),
          filter: { id: primary.id, value: { option: opt.id } },
        });
      }
      for (const intlOpt of intlOptions) {
        if (seenOptKeys.has(intlOpt.key)) {
          continue;
        }
        const formattedIntl = formatOptionStatText(intlText, intlOpt.text);
        registerEntry({
          id: `${primary.id}@${intlOpt.key}`,
          baseStatId: primary.id,
          optionId: intlOpt.id,
          filterMode: "value_option",
          groupType: primary.groupType,
          text: formattedIntl,
          intlText: formattedIntl,
          filter: { id: primary.id, value: { option: intlOpt.id } },
        });
      }
      return;
    }

    const extraAliases = [
      ...(target.extraTextsById.get(primary.id) ?? []),
      ...(intl.extraTextsById.get(primary.id) ?? []),
    ];
    const parsedCompound = parseCompoundTrade2StatId(primary.id);
    if (parsedCompound !== null && parsedCompound.mode === "compound_id") {
      registerEntry(
        {
          id: parsedCompound.id,
          baseStatId: parsedCompound.baseStatId,
          optionId: parsedCompound.optionId,
          filterMode: "compound_id",
          groupType: primary.groupType,
          text: targetText,
          intlText,
          filter: { id: parsedCompound.id },
        },
        extraAliases,
      );
      return;
    }

    registerEntry(
      {
        id: primary.id,
        baseStatId: primary.id,
        filterMode: "scalar",
        groupType: primary.groupType,
        text: targetText,
        intlText,
        filter: { id: primary.id },
      },
      extraAliases,
    );
  };

  for (const entry of target.ordered) {
    registerRawPair(entry, intl.byId.get(entry.id));
  }
  if (intl !== target) {
    for (const entry of intl.ordered) {
      if (!target.byId.has(entry.id)) {
        registerRawPair(entry, entry);
      }
    }
  }

  return {
    entries,
    byId,
    byExactNormalizedText,
    optionEntriesByExactNormalizedText,
  };
}

/**
 * Bilingual (`foldHan` + case-insensitive) deterministic search over a `Trade2StatCatalog`.
 * Exact ID and exact text hits rank first, followed by exact `baseStatId`, prefix, substring,
 * and multi-token matches.
 */
export function searchTrade2StatCatalog(
  catalog: Trade2StatCatalog,
  query: string,
  options: SearchTrade2StatCatalogOptions = {},
): readonly Trade2StatCatalogEntry[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 20)));
  const groupFilter = options.groupType?.trim().toLowerCase() || undefined;
  const compoundOnly = options.compoundOnly === true;
  const rawTrimmed = query.trim();
  const qRawLower = rawTrimmed.toLowerCase();
  const qNorm = normalizeStatMatchText(rawTrimmed);
  const tokens = qNorm.length > 0 ? qNorm.split(" ").filter((t) => t.length > 0) : [];

  const scored: Array<{
    readonly tier: number;
    readonly len: number;
    readonly entry: Trade2StatCatalogEntry;
  }> = [];

  for (const entry of catalog.entries) {
    if (groupFilter !== undefined && entry.groupType.toLowerCase() !== groupFilter) {
      continue;
    }
    if (compoundOnly && entry.filterMode === "scalar") {
      continue;
    }
    if (qNorm.length === 0) {
      scored.push({
        tier: 0,
        len: Math.min(entry.text.length, entry.intlText.length),
        entry,
      });
      continue;
    }

    const idLow = entry.id.toLowerCase();
    const baseLow = entry.baseStatId.toLowerCase();
    const normText = normalizeStatMatchText(entry.text);
    const normIntl = normalizeStatMatchText(entry.intlText);

    let tier = -1;
    if (idLow === qRawLower) {
      tier = 0;
    } else if (normText === qNorm || normIntl === qNorm) {
      tier = 1;
    } else if (baseLow === qRawLower) {
      tier = 2;
    } else if (
      idLow.startsWith(qRawLower) ||
      normText.startsWith(qNorm) ||
      normIntl.startsWith(qNorm)
    ) {
      tier = 3;
    } else if (normText.includes(qNorm) || normIntl.includes(qNorm) || idLow.includes(qRawLower)) {
      tier = 4;
    } else if (
      tokens.length > 1 &&
      tokens.every((tok) => normText.includes(tok) || normIntl.includes(tok) || idLow.includes(tok))
    ) {
      tier = 5;
    }

    if (tier >= 0) {
      scored.push({
        tier,
        len: Math.min(entry.text.length, entry.intlText.length),
        entry,
      });
    }
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.len !== b.len) return a.len - b.len;
    return a.entry.id.localeCompare(b.entry.id);
  });

  return scored.slice(0, limit).map((s) => s.entry);
}
