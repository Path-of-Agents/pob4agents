// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isPrototypePollutionKey,
  isRecord,
  readStringOr,
} from "@pob4agents/core";
import type {
  DataQueryKind,
  queryGameData,
  SupportsForwardQueryResult,
  SupportsReverseQueryResult,
} from "@pob4agents/game-store";
import { parsePositiveIntCsv } from "../realm_flag.js";

type DataQueryResult = ReturnType<typeof queryGameData>;

export const HEAVY_DATA_QUERY_KINDS: ReadonlySet<DataQueryKind> = new Set<DataQueryKind>([
  "tree",
  "gem",
  "unique",
  "rune",
]);

export const DEFAULT_HEAVY_DATA_SLIM_LIMIT = 10;
export const DEFAULT_DATA_FULL_LIMIT = 20;
export const DEFAULT_SUPPORTS_SLIM_LIMIT = 20;
export const DEFAULT_SUPPORTS_FULL_LIMIT = 500;
export const MAX_SUPPORTS_MD_CHARS = 14_000;

export const DATA_SUGGESTED_FIELDS: readonly string[] = [
  "items",
  "count",
  "totalMatched",
  "warnings",
] as const;

export const SUPPORTS_FORWARD_SUGGESTED_FIELDS: readonly string[] = [
  "skill",
  "items",
  "count",
  "totalCount",
  "warnings",
] as const;

export const SUPPORTS_REVERSE_SUGGESTED_FIELDS: readonly string[] = [
  "support",
  "items",
  "count",
  "totalCount",
  "warnings",
] as const;

function setOwn(out: Record<string, unknown>, key: string, value: unknown): void {
  if (isPrototypePollutionKey(key)) {
    return;
  }
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function resolveDataSingleQueryFetchLimit(
  kind: DataQueryKind,
  options: {
    readonly full: boolean;
    readonly explicitLimit: number | undefined;
    readonly hasExplicitId: boolean;
    readonly maxLimit: number;
  },
): number {
  if (options.explicitLimit !== undefined) {
    return options.explicitLimit;
  }
  if (options.full) {
    return Math.min(options.maxLimit, DEFAULT_DATA_FULL_LIMIT);
  }
  if (options.hasExplicitId || !HEAVY_DATA_QUERY_KINDS.has(kind)) {
    return DEFAULT_DATA_FULL_LIMIT;
  }
  // Fetch the baseline 20 rows from core game-store so display slimming can compute exact
  // omitted counts even on domains without `totalMatched` (`gem`, `rune`).
  return DEFAULT_DATA_FULL_LIMIT;
}

function slimHeavyDataItem(
  kind: DataQueryKind,
  item: Readonly<Record<string, unknown>>,
  multiItem: boolean,
): { readonly item: Record<string, unknown>; readonly foldedCount: number } {
  let foldedCount = 0;
  const out: Record<string, unknown> = {};
  const name = readStringOr(item, "name");
  const zhCn = readStringOr(item, "zhCn");

  for (const [k, v] of Object.entries(item)) {
    if (kind === "tree" && multiItem && k === "switchVariants" && isRecord(v)) {
      const keys = Object.keys(v);
      if (keys.length > 0) {
        setOwn(out, "switchVariantKeys", keys);
        foldedCount += keys.length;
        continue;
      }
    }
    if (kind === "gem" && multiItem) {
      if (
        (k === "qualityStats" || k === "gemlingAltQualityStats") &&
        Array.isArray(v) &&
        v.length === 0
      ) {
        continue;
      }
      if (k === "description" && typeof v === "string") {
        const cps = Array.from(v);
        if (cps.length > 160) {
          setOwn(out, k, `${cps.slice(0, 157).join("")}...`);
          continue;
        }
      }
    }
    if (kind === "unique" && multiItem && k === "localizedName" && v === name) {
      continue;
    }
    if (kind === "rune" && multiItem && k === "zhTw" && zhCn.length > 0) {
      continue;
    }
    setOwn(out, k, v);
  }
  return { item: out, foldedCount };
}

export function slimDataSingleQueryPayload(
  res: DataQueryResult,
  options: {
    readonly full: boolean;
    readonly explicitLimit: number | undefined;
    readonly hasExplicitId: boolean;
  },
): Record<string, unknown> {
  if (
    options.full ||
    options.hasExplicitId ||
    options.explicitLimit !== undefined ||
    !HEAVY_DATA_QUERY_KINDS.has(res.kind)
  ) {
    return { ...res };
  }

  const rawItems = res.items;
  const keptRaw = rawItems.slice(0, DEFAULT_HEAVY_DATA_SLIM_LIMIT);
  const multiItem = rawItems.length > 1;
  let foldedCount = 0;
  const slimmedItems = keptRaw.map((entry) => {
    const slimmed = slimHeavyDataItem(res.kind, entry, multiItem);
    foldedCount += slimmed.foldedCount;
    return slimmed.item;
  });

  const totalKnown = Math.max(res.totalMatched ?? 0, rawItems.length);
  const itemsOmitted = Math.max(0, totalKnown - slimmedItems.length);
  const truncatedCount = itemsOmitted + foldedCount;

  if (truncatedCount === 0 && !multiItem) {
    return { ...res };
  }

  const out: Record<string, unknown> = {
    ...res,
    count: slimmedItems.length,
    ...(totalKnown > slimmedItems.length ? { totalMatched: totalKnown } : {}),
    items: slimmedItems,
    ...(truncatedCount > 0 ? { truncatedCount, suggestedFields: DATA_SUGGESTED_FIELDS } : {}),
  };
  return out;
}

export function resolveSupportsSingleQueryLimit(options: {
  readonly full: boolean;
  readonly explicitLimit: number | undefined;
}): number {
  if (options.explicitLimit !== undefined) {
    return options.explicitLimit;
  }
  return options.full ? DEFAULT_SUPPORTS_FULL_LIMIT : DEFAULT_SUPPORTS_SLIM_LIMIT;
}

function slimSupportsPartSummary(part: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const name = readStringOr(part, "name");
  const zhCn = readStringOr(part, "zhCn");
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(part)) {
    if (k === "zhTw" && (typeof v !== "string" || v.length === 0 || v === zhCn || v === name)) {
      continue;
    }
    if (
      k === "localizedName" &&
      (typeof v !== "string" || v.length === 0 || v === name || v === zhCn)
    ) {
      continue;
    }
    if (
      (k === "minionSkillTypes" || k === "addedSkillTypes") &&
      Array.isArray(v) &&
      v.length === 0
    ) {
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

function slimSupportsForwardItem(item: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const name = readStringOr(item, "name");
  const zhCn = readStringOr(item, "zhCn");
  const gemFamily = readStringOr(item, "gemFamily");
  const supportsAll = item.supportsAllParts === true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (k === "zhTw" && (typeof v !== "string" || v.length === 0 || v === zhCn || v === name)) {
      continue;
    }
    if (
      k === "localizedName" &&
      (typeof v !== "string" || v.length === 0 || v === name || v === zhCn)
    ) {
      continue;
    }
    if (
      (k === "excludeSkillTypes" ||
        k === "addSkillTypes" ||
        k === "unobtainableReasons" ||
        k === "unlockedBy" ||
        k === "unlockedPartIndices" ||
        k === "unlockedAddedSkillTypes") &&
      Array.isArray(v) &&
      v.length === 0
    ) {
      continue;
    }
    if (
      k === "gemFamilies" &&
      Array.isArray(v) &&
      (v.length === 0 || (v.length === 1 && v[0] === gemFamily))
    ) {
      continue;
    }
    if ((k === "supportedPartIndices" || k === "supportedPartNames") && supportsAll) {
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

function slimSupportsReverseItem(item: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const name = readStringOr(item, "name");
  const zhCn = readStringOr(item, "zhCn");
  const supportsAll = item.supportsAllParts === true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (k === "zhTw" && (typeof v !== "string" || v.length === 0 || v === zhCn || v === name)) {
      continue;
    }
    if (
      k === "localizedName" &&
      (typeof v !== "string" || v.length === 0 || v === name || v === zhCn)
    ) {
      continue;
    }
    if ((k === "supportedPartIndices" || k === "supportedPartNames") && supportsAll) {
      continue;
    }
    setOwn(out, k, v);
  }
  return out;
}

export function slimSupportsForwardPayload(
  res: SupportsForwardQueryResult,
  options: { readonly full: boolean; readonly explicitLimit: number | undefined },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const omitted = Math.max(0, res.totalCount - res.items.length);
  const slimSkillParts = res.skill.parts.map((part) =>
    slimSupportsPartSummary(Object.fromEntries(Object.entries(part))),
  );
  const slimItems = res.items.map((item) =>
    slimSupportsForwardItem(Object.fromEntries(Object.entries(item))),
  );
  const out: Record<string, unknown> = {
    ...res,
    skill: {
      ...res.skill,
      parts: slimSkillParts,
    },
    items: slimItems,
  };
  if (omitted > 0 && options.explicitLimit === undefined) {
    setOwn(out, "truncatedCount", omitted);
    setOwn(out, "suggestedFields", SUPPORTS_FORWARD_SUGGESTED_FIELDS);
  }
  return out;
}

export function slimSupportsReversePayload(
  res: SupportsReverseQueryResult,
  options: { readonly full: boolean; readonly explicitLimit: number | undefined },
): Record<string, unknown> {
  if (options.full) {
    return { ...res };
  }
  const omitted = Math.max(0, res.totalCount - res.items.length);
  const slimItems = res.items.map((item) =>
    slimSupportsReverseItem(Object.fromEntries(Object.entries(item))),
  );
  const out: Record<string, unknown> = {
    ...res,
    items: slimItems,
  };
  if (omitted > 0 && options.explicitLimit === undefined) {
    setOwn(out, "truncatedCount", omitted);
    setOwn(out, "suggestedFields", SUPPORTS_REVERSE_SUGGESTED_FIELDS);
  }
  return out;
}

export function validateTreeDataQueryFlags(options: {
  readonly rawKind: DataQueryKind;
  readonly rawIdArgs: readonly string[];
  readonly includeNeighbors: boolean;
  readonly rawClass: string | undefined;
  readonly batchQueries: readonly string[];
  readonly query: string;
}): {
  readonly treeNodeIds: readonly number[];
  readonly hasPositionalNumericTreeId: boolean;
} {
  const { rawKind, rawIdArgs, includeNeighbors, rawClass, batchQueries, query } = options;
  const hasBatchQueries = batchQueries.length > 0;
  if ((rawIdArgs.length > 0 || includeNeighbors) && rawKind !== "tree") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Options '--id' and '--neighbors' are only valid for 'pob2 data tree'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (rawClass !== undefined && rawKind !== "tree") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--class' is only valid for 'pob2 data tree'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const treeNodeIds: number[] = [];
  const seenTreeIds = new Set<number>();
  for (const rawIdChunk of rawIdArgs) {
    for (const nid of parsePositiveIntCsv(rawIdChunk, "--id")) {
      if (!seenTreeIds.has(nid)) {
        seenTreeIds.add(nid);
        treeNodeIds.push(nid);
      }
    }
  }
  if (hasBatchQueries && (query.length > 0 || treeNodeIds.length > 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Cannot mix positional query arguments or '--id' with '-q'/'--query' on 'data ${rawKind}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Use either positional \`pob2 data ${rawKind} "<term>"\` or repeatable \`pob2 data ${rawKind} -q "<t1>" -q "<t2>"\`.`,
      },
    );
  }
  const positionalTreeIdStr = query.startsWith("#") ? query.slice(1).trim() : query;
  const hasPositionalNumericTreeId =
    rawKind === "tree" &&
    treeNodeIds.length === 0 &&
    /^\d+$/.test(positionalTreeIdStr) &&
    Number.parseInt(positionalTreeIdStr, 10) > 0;
  if (
    includeNeighbors &&
    !hasBatchQueries &&
    treeNodeIds.length === 0 &&
    !hasPositionalNumericTreeId
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--neighbors' requires '--id <id1,id2,...>' or a numeric node ID query.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (includeNeighbors && hasBatchQueries) {
    const nonNumeric = batchQueries.find((raw) => {
      const trimmed = raw.trim();
      const digits = trimmed.startsWith("#") ? trimmed.slice(1).trim() : trimmed;
      if (!/^\d+$/.test(digits)) {
        return true;
      }
      const n = Number.parseInt(digits, 10);
      return !Number.isSafeInteger(n) || n <= 0;
    });
    if (nonNumeric !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '--neighbors' with 'data tree -q' requires every '-q' term to be a positive numeric node ID (got '${echoArg(nonNumeric)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  return { treeNodeIds, hasPositionalNumericTreeId };
}
