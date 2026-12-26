// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  echoPath,
  isPrototypePollutionKey,
  isRecord,
  ownValue,
  stripUtf8Bom,
} from "@pob4agents/core";
import {
  type DataQueryKind,
  parseTranslateDomains,
  type TranslateDomain,
} from "@pob4agents/game-store";
import type { Trade2Realm } from "@pob4agents/schema";
import { parseTrade2RealmFlag } from "../realm_flag.js";
import type { CliCommandContext } from "../types.js";

export const MAX_DATA_BATCH_QUERIES = 25;
export const MAX_BATCH_QUERIES_BYTES = 1024 * 1024;
const STDIN_READ_CHUNK_BYTES = 16 * 1024;

const UNREADABLE_QUERY_FILE_CODES: ReadonlySet<string> = new Set([
  "EISDIR",
  "EACCES",
  "EPERM",
  "EBUSY",
  "ENOTDIR",
  "ELOOP",
  "ENAMETOOLONG",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
]);

export type DataBatchDomain = DataQueryKind | "supports";

const VALID_BATCH_DOMAINS: ReadonlySet<string> = new Set([
  "gem",
  "unique",
  "mod",
  "base",
  "rune",
  "companion",
  "translate",
  "tree",
  "supports",
]);

const ALLOWED_BATCH_QUERY_KEYS: ReadonlySet<string> = new Set([
  "domain",
  "query",
  "id",
  "ids",
  "realm",
  "limit",
  "includeUnobtainable",
  "tameable",
  "maxSpirit",
  "neighbors",
  "class",
  "domains",
  "by",
  "skill",
  "part",
  "onlyPart",
  "allParts",
  "excludePart",
  "requireType",
  "onlyRequire",
  "lineage",
  "tier",
  "family",
  "withSupports",
]);

const SUPPORTS_ONLY_KEYS: readonly string[] = [
  "by",
  "skill",
  "part",
  "onlyPart",
  "allParts",
  "excludePart",
  "requireType",
  "onlyRequire",
  "lineage",
  "tier",
  "family",
  "withSupports",
];

function isBatchDomain(value: string): value is DataBatchDomain {
  return VALID_BATCH_DOMAINS.has(value);
}

function invalidBatchItem(index: number, message: string): never {
  throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `queries[${index}]: ${message}`, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

function readOptionalStringField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  index: number,
  allowEmpty = false,
): string | undefined {
  const val = ownValue(obj, key);
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "string") {
    invalidBatchItem(index, `Field '${key}' must be a string.`);
  }
  const trimmed = val.trim();
  if (!allowEmpty && trimmed.length === 0) {
    invalidBatchItem(index, `Field '${key}' must be a non-empty string.`);
  }
  return trimmed;
}

function readOptionalBooleanField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  index: number,
): boolean | undefined {
  const val = ownValue(obj, key);
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "boolean") {
    invalidBatchItem(index, `Field '${key}' must be a boolean.`);
  }
  return val;
}

function readOptionalIntField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  index: number,
  bounds: { readonly min: number; readonly max: number },
): number | undefined {
  const val = ownValue(obj, key);
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== "number" || !Number.isInteger(val) || val < bounds.min || val > bounds.max) {
    invalidBatchItem(
      index,
      `Field '${key}' must be an integer between ${bounds.min} and ${bounds.max}.`,
    );
  }
  return val;
}

function readOptionalStringArrayField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  index: number,
): readonly string[] | undefined {
  const val = ownValue(obj, key);
  if (val === undefined) {
    return undefined;
  }
  if (!Array.isArray(val) || val.length === 0) {
    invalidBatchItem(index, `Field '${key}' must be a non-empty string array.`);
  }
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== "string" || item.trim().length === 0) {
      invalidBatchItem(index, `Field '${key}' must contain only non-empty strings.`);
    }
    out.push(item.trim());
  }
  return out;
}

function parsePositiveIdList(
  obj: Readonly<Record<string, unknown>>,
  index: number,
): readonly number[] | undefined {
  const rawId = ownValue(obj, "id");
  const rawIds = ownValue(obj, "ids");
  if (rawId === undefined && rawIds === undefined) {
    return undefined;
  }
  const out: number[] = [];
  const seen = new Set<number>();
  const addId = (n: unknown, field: string): void => {
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0) {
      invalidBatchItem(index, `Field '${field}' must be a positive integer (or array thereof).`);
    }
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  };
  if (rawId !== undefined) {
    if (Array.isArray(rawId)) {
      if (rawId.length === 0) {
        invalidBatchItem(index, "Field 'id' array cannot be empty.");
      }
      for (const item of rawId) {
        addId(item, "id");
      }
    } else {
      addId(rawId, "id");
    }
  }
  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      invalidBatchItem(index, "Field 'ids' must be a non-empty array of positive integers.");
    }
    for (const item of rawIds) {
      addId(item, "ids");
    }
  }
  return out;
}

export interface ParsedBatchSupportsOpts {
  readonly by?: string | undefined;
  readonly skill?: string | undefined;
  readonly part?: string | undefined;
  readonly onlyPart?: string | undefined;
  readonly allParts?: boolean | undefined;
  readonly excludePart?: string | undefined;
  readonly requireType?: string | undefined;
  readonly onlyRequire?: string | undefined;
  readonly lineage?: boolean | undefined;
  readonly tier?: number | undefined;
  readonly family?: string | undefined;
  readonly withSupports?: readonly string[] | undefined;
}

export interface ParsedBatchQueryEntry {
  readonly index: number;
  readonly domain: DataBatchDomain;
  readonly query: string;
  readonly realm: Trade2Realm;
  readonly limit: number;
  readonly treeNodeIds?: readonly number[] | undefined;
  readonly includeNeighbors?: boolean | undefined;
  readonly treeClass?: string | undefined;
  readonly includeUnobtainable?: boolean | undefined;
  readonly tameable?: boolean | undefined;
  readonly maxSpirit?: number | undefined;
  readonly translateDomains?: readonly TranslateDomain[] | undefined;
  readonly supportsOpts?: ParsedBatchSupportsOpts | undefined;
}

function readBoundedFdStdin(): string {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const buf = Buffer.allocUnsafe(STDIN_READ_CHUNK_BYTES);
  for (;;) {
    let bytesRead: number;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
      if (code === "EOF") {
        break;
      }
      if (code === "EAGAIN") {
        continue;
      }
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Failed to read stdin for '--queries -'${code.length > 0 ? ` (${code})` : ""}.`,
        { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
      );
    }
    if (bytesRead <= 0) {
      break;
    }
    totalBytes += bytesRead;
    if (totalBytes > MAX_BATCH_QUERIES_BYTES) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Stdin input for '--queries -' exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function readBoundedStdinText(ctx: CliCommandContext): string {
  if (ctx.io.readStdin !== undefined) {
    const raw = ctx.io.readStdin();
    const byteLen = Buffer.byteLength(raw, "utf8");
    if (byteLen > MAX_BATCH_QUERIES_BYTES) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Stdin input for '--queries -' exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB, got ${byteLen} bytes).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return raw;
  }
  return readBoundedFdStdin();
}

export function readBatchQueriesPayload(rawSpec: string, ctx: CliCommandContext): unknown {
  const trimmed = rawSpec.trim();
  if (trimmed === "-") {
    const stdinText = stripUtf8Bom(readBoundedStdinText(ctx)).trim();
    if (stdinText.length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Option '--queries -' received empty stdin.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    try {
      const parsed: unknown = JSON.parse(stdinText);
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Invalid JSON from stdin for '--queries -': ${msg}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Expected JSON array string, @file path, or '-' for '--queries'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const inlineBytes = Buffer.byteLength(trimmed, "utf8");
    if (inlineBytes > MAX_BATCH_QUERIES_BYTES) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Inline JSON for '--queries' exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    try {
      const parsed: unknown = JSON.parse(stripUtf8Bom(trimmed));
      return parsed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Invalid inline JSON: ${msg}`, {
        exitCode: EXIT_CODES.INVALID_ARGS,
      });
    }
  }
  const relPath = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  if (relPath.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Missing file path after '@' for '--queries'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const resolved = path.resolve(ctx.cwd, relPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (code === "ENOENT") {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `JSON input file not found: ${echoPath(resolved)}`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file cannot be accessed${code.length > 0 ? ` (${code})` : ""}: ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  if (!stat.isFile()) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input path is not a regular file: ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (stat.size > MAX_BATCH_QUERIES_BYTES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file exceeds maximum allowed size of ${MAX_BATCH_QUERIES_BYTES} bytes (1 MiB, got ${stat.size} bytes): ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  let raw: string;
  try {
    raw = stripUtf8Bom(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
    if (!UNREADABLE_QUERY_FILE_CODES.has(code)) {
      throw err;
    }
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `JSON input file cannot be read (${code}): ${echoPath(resolved)}`,
      { exitCode: EXIT_CODES.INVALID_ARGS, cause: err },
    );
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Failed to parse JSON file '${echoPath(resolved)}': ${msg}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
}

function parseSupportsEntryFields(
  raw: Readonly<Record<string, unknown>>,
  query: string,
  index: number,
): ParsedBatchSupportsOpts {
  const by = readOptionalStringField(raw, "by", index);
  const skill = readOptionalStringField(raw, "skill", index);
  const part = readOptionalStringField(raw, "part", index);
  const onlyPart = readOptionalStringField(raw, "onlyPart", index);
  const allParts = readOptionalBooleanField(raw, "allParts", index);
  const excludePart = readOptionalStringField(raw, "excludePart", index);
  const requireType = readOptionalStringField(raw, "requireType", index);
  const onlyRequire = readOptionalStringField(raw, "onlyRequire", index);
  const lineage = readOptionalBooleanField(raw, "lineage", index);
  const tier = readOptionalIntField(raw, "tier", index, { min: 0, max: 10 });
  const family = readOptionalStringField(raw, "family", index);
  const withSupports = readOptionalStringArrayField(raw, "withSupports", index);

  if (onlyPart !== undefined && allParts === true) {
    invalidBatchItem(index, "Fields 'onlyPart' and 'allParts' are mutually exclusive.");
  }
  if (by !== undefined) {
    if (query.length > 0) {
      invalidBatchItem(index, "Cannot combine 'query' with reverse-lookup 'by'; use 'skill'.");
    }
    if (
      part !== undefined ||
      onlyPart !== undefined ||
      allParts !== undefined ||
      excludePart !== undefined ||
      requireType !== undefined ||
      onlyRequire !== undefined ||
      lineage !== undefined ||
      tier !== undefined ||
      family !== undefined ||
      withSupports !== undefined
    ) {
      invalidBatchItem(index, "Forward-mode filter fields cannot be combined with 'by'.");
    }
  } else {
    if (skill !== undefined) {
      invalidBatchItem(index, "Field 'skill' is only valid with reverse-lookup 'by'.");
    }
    if (query.length === 0) {
      invalidBatchItem(index, "Domain 'supports' requires non-empty 'query' or 'by'.");
    }
  }
  return {
    by,
    skill,
    part,
    onlyPart,
    allParts,
    excludePart,
    requireType,
    onlyRequire,
    lineage,
    tier,
    family,
    withSupports,
  };
}

export function validateBatchQueryItem(
  raw: unknown,
  index: number,
  defaults: {
    readonly defaultRealm: Trade2Realm;
    readonly defaultLimit: number;
    readonly defaultSupportsLimit: number;
  },
): ParsedBatchQueryEntry {
  if (!isRecord(raw)) {
    invalidBatchItem(index, "Each query entry must be a JSON object.");
  }
  for (const key of Object.keys(raw)) {
    if (isPrototypePollutionKey(key) || !ALLOWED_BATCH_QUERY_KEYS.has(key)) {
      invalidBatchItem(index, `Unknown or forbidden key '${echoArg(key)}'.`);
    }
  }
  const rawDomain = readOptionalStringField(raw, "domain", index);
  if (rawDomain === undefined) {
    invalidBatchItem(
      index,
      "Missing required 'domain' (gem|unique|mod|base|rune|companion|translate|tree|supports).",
    );
  }
  const domainLower = rawDomain.toLowerCase();
  if (!isBatchDomain(domainLower)) {
    invalidBatchItem(
      index,
      `Unknown domain '${echoArg(rawDomain)}'. Expected one of: gem, unique, mod, base, rune, companion, translate, tree, supports.`,
    );
  }

  const query = readOptionalStringField(raw, "query", index, true) ?? "";
  const realmRaw = readOptionalStringField(raw, "realm", index);
  const realm = realmRaw !== undefined ? parseTrade2RealmFlag(realmRaw) : defaults.defaultRealm;
  const limit =
    readOptionalIntField(raw, "limit", index, { min: 1, max: 100 }) ??
    (domainLower === "supports" ? defaults.defaultSupportsLimit : defaults.defaultLimit);
  const includeUnobtainable = readOptionalBooleanField(raw, "includeUnobtainable", index);
  if (
    includeUnobtainable !== undefined &&
    domainLower !== "gem" &&
    domainLower !== "translate" &&
    domainLower !== "supports"
  ) {
    invalidBatchItem(
      index,
      "Field 'includeUnobtainable' is only valid for domain 'gem', 'translate', or 'supports'.",
    );
  }

  const treeNodeIds = parsePositiveIdList(raw, index);
  const includeNeighbors = readOptionalBooleanField(raw, "neighbors", index);
  const treeClass = readOptionalStringField(raw, "class", index);
  if (
    (treeNodeIds !== undefined || includeNeighbors !== undefined || treeClass !== undefined) &&
    domainLower !== "tree"
  ) {
    invalidBatchItem(
      index,
      "Fields 'id', 'ids', 'neighbors', and 'class' are only valid for 'tree'.",
    );
  }
  if (includeNeighbors === true) {
    const numStr = query.startsWith("#") ? query.slice(1).trim() : query;
    const hasNumericQuery = /^\d+$/.test(numStr) && Number.parseInt(numStr, 10) > 0;
    if ((treeNodeIds === undefined || treeNodeIds.length === 0) && !hasNumericQuery) {
      invalidBatchItem(
        index,
        "Field 'neighbors: true' requires 'id'/'ids' or a numeric node ID 'query'.",
      );
    }
  }

  const tameable = readOptionalBooleanField(raw, "tameable", index);
  const maxSpirit = readOptionalIntField(raw, "maxSpirit", index, { min: 0, max: 1000 });
  if ((tameable !== undefined || maxSpirit !== undefined) && domainLower !== "companion") {
    invalidBatchItem(index, "Fields 'tameable' and 'maxSpirit' are only valid for 'companion'.");
  }

  const rawTranslateDomains = readOptionalStringArrayField(raw, "domains", index);
  if (rawTranslateDomains !== undefined && domainLower !== "translate") {
    invalidBatchItem(index, "Field 'domains' is only valid for 'translate'.");
  }
  const translateDomains =
    rawTranslateDomains !== undefined ? parseTranslateDomains(rawTranslateDomains) : undefined;

  if (domainLower !== "supports") {
    for (const sk of SUPPORTS_ONLY_KEYS) {
      if (Object.hasOwn(raw, sk)) {
        invalidBatchItem(index, `Field '${sk}' is only valid for domain 'supports'.`);
      }
    }
    return {
      index,
      domain: domainLower,
      query,
      realm,
      limit,
      treeNodeIds,
      includeNeighbors,
      treeClass,
      includeUnobtainable,
      tameable,
      maxSpirit,
      translateDomains,
    };
  }

  const supportsOpts = parseSupportsEntryFields(raw, query, index);
  return {
    index,
    domain: "supports",
    query: supportsOpts.by ?? query,
    realm,
    limit,
    includeUnobtainable,
    supportsOpts,
  };
}
