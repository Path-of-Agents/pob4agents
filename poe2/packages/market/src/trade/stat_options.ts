// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  foldHan,
  hasForbiddenSubmissionControlChars,
  isPrototypePollutionKey,
  isRecord,
  readOptionalString,
} from "@pob4agents/core";
import type { Trade2StatFilter } from "@pob4agents/schema";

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
  readonly annotation?: string | undefined;
  readonly variantTypes?: readonly string[] | undefined;
  readonly variantIds?: readonly string[] | undefined;
}

/**
 * Retired/reworked PoE2 0.5.5+ Trade2 stat IDs that still linger in GGG's stats endpoint
 * and must be excluded from `trade stats` search output.
 * - `rune.stat_280497929`: reworked Helmet ES-to-Mana rune (`# to maximum Mana per 2 Item Energy Shield on Equipped Helmet`).
 */
export const RETIRED_TRADE2_STAT_IDS: ReadonlySet<string> = new Set(["rune.stat_280497929"]);

/**
 * Slot & `[Local]` disambiguation annotations for identical-text Trade2 stat IDs (keyed by
 * prefix-agnostic `stat_<hash>` so explicit/fractured/desecrated/rune variants all carry the tag).
 */
export const TRADE2_STAT_ANNOTATIONS: ReadonlyMap<string, string> = new Map([
  ["stat_2886964002", "[Staff / 2H]"],
  ["stat_586295982", "[Wand / 1H]"],
  ["stat_3217704906", "[Focus]"],
  ["stat_3981240776", "[Body Armour / Amulet / Global]"],
  ["stat_2704225257", "[Body Armour / Rune]"],
  ["stat_4015621042", "[Local]"],
  ["stat_1062208444", "[Local]"],
  ["stat_124859000", "[Local]"],
  ["stat_1999113824", "[Local]"],
  ["stat_3321629045", "[Local]"],
  ["stat_2451402625", "[Local]"],
  ["stat_3523867985", "[Local]"],
  ["stat_210067635", "[Local]"],
]);

export function lookupTrade2StatAnnotation(statId: string): string | undefined {
  const dotIdx = statId.indexOf(".");
  const withoutPrefix = dotIdx > 0 ? statId.slice(dotIdx + 1) : statId;
  const pipeIdx = withoutPrefix.indexOf("|");
  const atIdx = withoutPrefix.indexOf("@");
  const endIdx = pipeIdx >= 0 && atIdx >= 0 ? Math.min(pipeIdx, atIdx) : Math.max(pipeIdx, atIdx);
  const hashKey = endIdx > 0 ? withoutPrefix.slice(0, endIdx) : withoutPrefix;
  return TRADE2_STAT_ANNOTATIONS.get(hashKey);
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

function isTrade2StatCatalogGroupType(value: string): value is Trade2StatCatalogGroupType {
  return TRADE2_STAT_GROUP_TYPE_SET.has(value);
}

function hasUnsafeTokenChars(raw: string): boolean {
  return (
    raw.length === 0 ||
    raw.trim() !== raw ||
    /\s/.test(raw) ||
    hasForbiddenSubmissionControlChars(raw, false) ||
    isPrototypePollutionKey(raw)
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
    isPrototypePollutionKey(prefix) ||
    isPrototypePollutionKey(suffix)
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
    const annotation = entry.annotation ?? lookupTrade2StatAnnotation(entry.baseStatId);
    const enriched: Trade2StatCatalogEntry =
      annotation !== undefined ? { ...entry, annotation } : entry;
    byId.set(enriched.id, enriched);
    entries.push(enriched);
    for (const t of [enriched.text, enriched.intlText, ...extraAliases]) {
      const norm = normalizeStatMatchText(t);
      appendUniqueEntry(byExactNormalizedText, norm, enriched);
      if (enriched.filterMode !== "scalar") {
        appendUniqueEntry(optionEntriesByExactNormalizedText, norm, enriched);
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
