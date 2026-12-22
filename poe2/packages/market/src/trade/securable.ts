// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  hasForbiddenSubmissionControlChars,
  hasPrototypePollutionKey,
  isRecord,
  isUnknownArray,
  ownValue,
} from "@pob4agents/core";
import {
  TRADE2_LOCKED_STATUS,
  TRADE2_REALM_HOSTS,
  type Trade2Currency,
  type Trade2QueryBody,
  Trade2QueryBodySchema,
  type Trade2Realm,
  type Trade2StatFilter,
  type Trade2StatGroup,
} from "@pob4agents/schema";
import { gzipDecodeBase64Url, gzipEncodeBase64UrlNoPad } from "./gzip_pure.js";

export { TRADE2_REALM_HOSTS };

export const TRADE2_GAME_REALM = "poe2" as const;

const MAX_SHORTLINK_QUERY_URL_CHARS = 1900;
const TARGET_TRIMMED_URL_CHARS = 1800;

/**
 * Permanently reject any attempt to override Trade2 status away from `securable` (Instant Buyout).
 */
export function assertSecurableStatusOnly(statusOption: string | undefined): void {
  if (statusOption !== undefined && statusOption !== TRADE2_LOCKED_STATUS) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      `In-person Trade2 status '${statusOption}' is permanently forbidden; only Instant Buyout ('securable') is allowed.`,
      { exitCode: EXIT_CODES.INVALID_ARGS, details: { statusOption } },
    );
  }
}

function assertValidRawSort(rawSort: unknown): void {
  if (!isRecord(rawSort)) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "Invalid Trade2 query 'sort': expected a plain object mapping field names to 'asc' or 'desc'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (hasPrototypePollutionKey(rawSort)) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "Invalid Trade2 query 'sort': contains a forbidden prototype key.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const keys = Object.getOwnPropertyNames(rawSort);
  if (keys.length === 0) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "Invalid Trade2 query 'sort': must specify at least one sort field.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  for (const key of keys) {
    if (key.length === 0 || key.trim() !== key || hasForbiddenSubmissionControlChars(key, false)) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        `Invalid Trade2 query 'sort' key '${echoArg(key)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const dir = ownValue(rawSort, key);
    if (dir !== "asc" && dir !== "desc") {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        `Invalid Trade2 query 'sort' direction for '${echoArg(key)}': expected 'asc' or 'desc'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }
}

const KNOWN_INNER_QUERY_KEYS: ReadonlySet<string> = new Set([
  "name",
  "type",
  "term",
  "stats",
  "filters",
  "status",
]);

const KNOWN_FILTER_BLOCK_KEYS: ReadonlySet<string> = new Set([
  "type_filters",
  "equipment_filters",
  "req_filters",
  "socket_filters",
  "trade_filters",
  "misc_filters",
  "map_filters",
  "sanctum_filters",
  "ultimatum_filters",
]);

function hoistMisplacedFilterBlocks(
  source: Readonly<Record<string, unknown>>,
  existingFilters: unknown,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = isRecord(existingFilters) ? { ...existingFilters } : {};
  let touched = false;
  if (isRecord(source.filters)) {
    for (const [k, v] of Object.entries(source.filters)) {
      if (!Object.hasOwn(merged, k)) {
        merged[k] = v;
        touched = true;
      }
    }
  }
  for (const key of KNOWN_FILTER_BLOCK_KEYS) {
    const val = ownValue(source, key);
    if (isRecord(val) && !Object.hasOwn(merged, key)) {
      merged[key] = val;
      touched = true;
    }
  }
  if (!touched && !isRecord(existingFilters)) {
    return undefined;
  }
  return merged;
}

function deepCloneJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (isUnknownArray(value)) {
    return value.map((item) => deepCloneJson(item));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, k, {
      value: deepCloneJson(v),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Deep-clone `body`, hard-lock `query.status = { option: "securable" }`, and validate via Zod v4.
 * Also wraps bare inner Trade2 query payloads (`{ name, type, stats, filters, ... }`) into `{ query }`,
 * while failing closed on objects that carry neither `query` nor any known inner query key.
 */
export function lockSecurableQuery(body: unknown): Trade2QueryBody {
  if (hasPrototypePollutionKey(body)) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "Trade2 query body contains a forbidden prototype key.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const cloned = deepCloneJson(body);
  if (!isRecord(cloned)) {
    throw new AppError(
      "POE2-SCHEMA-TYPE",
      "SchemaValidationError",
      "Trade2 query body must be a JSON object.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const hasSort = Object.hasOwn(cloned, "sort") && cloned.sort !== undefined;
  if (hasSort) {
    assertValidRawSort(cloned.sort);
  }

  let normalizedBody: Record<string, unknown>;
  if (Object.hasOwn(cloned, "query") && cloned.query !== undefined) {
    if (!isRecord(cloned.query)) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        "Trade2 query 'query' field must be a JSON object.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const mergedFilters = hoistMisplacedFilterBlocks(cloned, cloned.query.filters);
    const queryObj: Record<string, unknown> = {
      ...cloned.query,
      ...(mergedFilters !== undefined ? { filters: mergedFilters } : {}),
      status: { option: TRADE2_LOCKED_STATUS },
    };
    normalizedBody = {
      query: queryObj,
      ...(hasSort ? { sort: cloned.sort } : {}),
    };
  } else {
    const topKeys = Object.getOwnPropertyNames(cloned).filter((k) => k !== "query" && k !== "sort");
    const hasKnownInnerKey = topKeys.some(
      (k) => KNOWN_INNER_QUERY_KEYS.has(k) || KNOWN_FILTER_BLOCK_KEYS.has(k),
    );
    if (!hasKnownInnerKey) {
      throw new AppError(
        "POE2-SCHEMA-INVARIANT",
        "SchemaValidationError",
        "Trade2 query body must contain a 'query' object or known inner query fields (name, type, term, stats, filters, status).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const queryObj: Record<string, unknown> = {};
    for (const key of topKeys) {
      if (!KNOWN_FILTER_BLOCK_KEYS.has(key)) {
        queryObj[key] = ownValue(cloned, key);
      }
    }
    const mergedFilters = hoistMisplacedFilterBlocks(cloned, queryObj.filters);
    if (mergedFilters !== undefined) {
      queryObj.filters = mergedFilters;
    }
    queryObj.status = { option: TRADE2_LOCKED_STATUS };
    normalizedBody = {
      query: queryObj,
      ...(hasSort ? { sort: cloned.sort } : {}),
    };
  }

  const parsed = Trade2QueryBodySchema.safeParse(normalizedBody);
  if (!parsed.success) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      `Invalid Trade2 query body: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return parsed.data;
}

/**
 * True when the realm's gateway refuses a `sort` key in a Trade2 query body.
 *
 * The CN gateway answers `400 Unknown or invalid top-level filter: sort`, so a
 * CN query never carries the key — neither the default one nor a caller's.
 */
export function realmRejectsTrade2Sort(realm: Trade2Realm): boolean {
  return realm === "cn";
}

/**
 * Drop the `sort` key from a query body when the realm's gateway refuses it.
 *
 * The caller keeps its intent visible through the result's warnings; the key
 * itself can never reach the CN gateway.
 */
export function withoutRejectedTrade2Sort(
  body: Trade2QueryBody,
  realm: Trade2Realm,
): Trade2QueryBody {
  if (!realmRejectsTrade2Sort(realm) || body.sort === undefined) {
    return body;
  }
  const { sort: _sort, ...rest } = body;
  return rest;
}

/**
 * Preserve a caller-supplied `sort` verbatim; default to `{ price: "asc" }` only when omitted.
 *
 * On a realm whose gateway refuses the key, the `sort` is dropped instead: the
 * CN gateway answers `400 Unknown or invalid top-level filter: sort`, so a CN
 * query that carries one never returns a result.
 */
export function withDefaultTrade2Sort(body: Trade2QueryBody, realm?: Trade2Realm): Trade2QueryBody {
  const locked = lockSecurableQuery(body);
  if (realm !== undefined && realmRejectsTrade2Sort(realm)) {
    return withoutRejectedTrade2Sort(locked, realm);
  }
  if (locked.sort !== undefined) {
    return locked;
  }
  return lockSecurableQuery({ ...locked, sort: { price: "asc" } });
}

/** True when `body.sort` specifies a sort other than the default `{ price: "asc" }`. */
export function hasCustomTrade2Sort(body: Trade2QueryBody): boolean {
  if (body.sort === undefined) {
    return false;
  }
  const entries = Object.entries(body.sort);
  return !(entries.length === 1 && entries[0]?.[0] === "price" && entries[0]?.[1] === "asc");
}

export type Trade2CurrencyFilterOption = Trade2Currency | "any";

export interface ApplyTradeFiltersOptions {
  readonly budget?: number | undefined;
  readonly currency?: Trade2CurrencyFilterOption | undefined;
  readonly maxLevel?: number | undefined;
  readonly collapse?: boolean | undefined;
}

/**
 * Return a `securable`-locked copy of `body` with optional `--budget`, `--currency`,
 * `--max-level`, and server-side account `collapse`.
 */
export function applyTradeFilters(
  body: Trade2QueryBody,
  options: ApplyTradeFiltersOptions = {},
): Trade2QueryBody {
  if (options.currency === "any" && options.budget !== undefined && options.budget > 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Trade2 --budget requires a specific currency (exalted|chaos|divine), not 'any'.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const locked = lockSecurableQuery(body);
  const filters: Record<string, unknown> = isRecord(locked.query.filters)
    ? { ...locked.query.filters }
    : {};

  const tradeFilters: Record<string, unknown> = isRecord(filters.trade_filters)
    ? { ...filters.trade_filters }
    : {};
  const tradeInner: Record<string, unknown> = isRecord(tradeFilters.filters)
    ? { ...tradeFilters.filters }
    : {};

  if (options.budget !== undefined && options.budget > 0) {
    const existingPrice = isRecord(tradeInner.price) ? { ...tradeInner.price } : {};
    const existingOption =
      existingPrice.option === "exalted" ||
      existingPrice.option === "chaos" ||
      existingPrice.option === "divine"
        ? existingPrice.option
        : undefined;
    const resolvedCurrency = options.currency === "any" ? undefined : options.currency;
    tradeInner.price = {
      ...existingPrice,
      option: resolvedCurrency ?? existingOption ?? "exalted",
      max: options.budget,
    };
  } else if (options.currency === "any") {
    if (isRecord(tradeInner.price)) {
      const nextPrice: Record<string, unknown> = { ...tradeInner.price };
      delete nextPrice.option;
      if (Object.keys(nextPrice).length > 0) {
        tradeInner.price = nextPrice;
      } else {
        delete tradeInner.price;
      }
    }
  } else if (options.currency !== undefined) {
    const existingPrice = isRecord(tradeInner.price) ? { ...tradeInner.price } : {};
    tradeInner.price = { ...existingPrice, option: options.currency };
  }
  if (options.collapse === true) {
    tradeInner.collapse = { option: "true" };
  }
  if (Object.keys(tradeInner).length > 0) {
    tradeFilters.filters = tradeInner;
    filters.trade_filters = tradeFilters;
  } else if (Object.hasOwn(filters, "trade_filters")) {
    delete tradeFilters.filters;
    if (Object.keys(tradeFilters).length > 0) {
      filters.trade_filters = tradeFilters;
    } else {
      delete filters.trade_filters;
    }
  }

  if (
    options.maxLevel !== undefined &&
    Number.isInteger(options.maxLevel) &&
    options.maxLevel > 0
  ) {
    const reqFilters: Record<string, unknown> = isRecord(filters.req_filters)
      ? { ...filters.req_filters }
      : {};
    const reqInner: Record<string, unknown> = isRecord(reqFilters.filters)
      ? { ...reqFilters.filters }
      : {};
    reqInner.lvl = { max: options.maxLevel };
    reqFilters.filters = reqInner;
    filters.req_filters = reqFilters;
  }

  const nextQuery: Record<string, unknown> = { ...locked.query };
  if (Object.keys(filters).length > 0) {
    nextQuery.filters = filters;
  } else {
    delete nextQuery.filters;
  }

  return lockSecurableQuery({
    ...locked,
    query: nextQuery,
  });
}

export type ShortlinkFormat = "auto" | "gzip_path" | "query_json";

export interface BuiltTrade2Shortlink {
  readonly url: string;
  readonly format: "gzip_path" | "query_json";
  readonly queryPayload: Trade2QueryBody;
  readonly trimmedTailWeights: number;
}

function hasWeightSort(body: Trade2QueryBody): boolean {
  if (body.sort !== undefined) {
    for (const key of Object.keys(body.sort)) {
      if (key.startsWith("statgroup.")) {
        return true;
      }
    }
  }
  return (body.query.stats ?? []).some((g) => g.type === "weight");
}

function buildQueryJsonUrl(realm: Trade2Realm, league: string, body: Trade2QueryBody): string {
  const host = TRADE2_REALM_HOSTS[realm];
  const leagueSeg = encodeURIComponent(league);
  const compact = JSON.stringify(body);
  return `${host}/trade2/search/${TRADE2_GAME_REALM}/${leagueSeg}?q=${encodeURIComponent(compact)}`;
}

function buildGzipPathUrl(realm: Trade2Realm, league: string, body: Trade2QueryBody): string {
  const host = TRADE2_REALM_HOSTS[realm];
  const leagueSeg = encodeURIComponent(league);
  const encoded = gzipEncodeBase64UrlNoPad(JSON.stringify(body.query));
  return `${host}/trade2/search/${TRADE2_GAME_REALM}/${leagueSeg}/${encoded}`;
}

function trimLowestWeightFilter(body: Trade2QueryBody): Trade2QueryBody | null {
  const stats = body.query.stats ?? [];
  const weightIdx = stats.findIndex((g) => g.type === "weight" && g.filters.length > 1);
  if (weightIdx < 0) {
    return null;
  }
  const targetGroup = stats[weightIdx];
  if (targetGroup === undefined) {
    return null;
  }
  // Remove the lowest-weight filter (last after descending weight sort, or min weight).
  let minIdx = targetGroup.filters.length - 1;
  let minW = Number.POSITIVE_INFINITY;
  for (let i = 0; i < targetGroup.filters.length; i += 1) {
    const f = targetGroup.filters[i];
    const w = f?.value?.weight ?? 0;
    if (w < minW) {
      minW = w;
      minIdx = i;
    }
  }
  const nextFilters: Trade2StatFilter[] = targetGroup.filters.filter((_, i) => i !== minIdx);
  const nextGroups: Trade2StatGroup[] = stats.map((g, i) =>
    i === weightIdx ? { ...g, filters: nextFilters } : g,
  );
  return lockSecurableQuery({
    ...body,
    query: { ...body.query, stats: nextGroups },
  });
}

/**
 * Build a tri-realm (`intl`/`tw`/`cn`) Instant Buyout (`securable`) Trade2 browser shortlink.
 * - Format A (`gzip_path`): ultra-short gzip+base64url path for fixed/unique/tablet/relic links.
 * - Format B (`query_json`): `?q=<json>` preserving `"sort":{"statgroup.0":"desc"}` for Weighted Sum
 *   with automatic tail-weight trimming when URL length exceeds 1,900 chars (trims to `<= 1,800`).
 */
export function buildTrade2Shortlink(
  realm: Trade2Realm,
  league: string,
  body: Trade2QueryBody,
  options: { readonly format?: ShortlinkFormat | undefined } = {},
): BuiltTrade2Shortlink {
  let locked = lockSecurableQuery(withoutRejectedTrade2Sort(body, realm));
  const requested = options.format ?? "auto";
  const chosenFormat: "gzip_path" | "query_json" =
    requested === "auto"
      ? hasWeightSort(locked) || hasCustomTrade2Sort(locked)
        ? "query_json"
        : "gzip_path"
      : requested;

  if (chosenFormat === "gzip_path") {
    return {
      url: buildGzipPathUrl(realm, league, locked),
      format: "gzip_path",
      queryPayload: locked,
      trimmedTailWeights: 0,
    };
  }

  let trimmedCount = 0;
  let url = buildQueryJsonUrl(realm, league, locked);
  if (url.length > MAX_SHORTLINK_QUERY_URL_CHARS) {
    while (url.length > TARGET_TRIMMED_URL_CHARS) {
      const next = trimLowestWeightFilter(locked);
      if (next === null) {
        break;
      }
      locked = next;
      trimmedCount += 1;
      url = buildQueryJsonUrl(realm, league, locked);
    }
  }
  return {
    url,
    format: "query_json",
    queryPayload: locked,
    trimmedTailWeights: trimmedCount,
  };
}

/**
 * Decode either Format A (`gzip_path`) or Format B (`?q=`) Trade2 shortlink back into a validated query.
 */
export function decodeTrade2Shortlink(url: string): Trade2QueryBody {
  const qIdx = url.indexOf("?q=");
  if (qIdx >= 0) {
    const rawQ = url.slice(qIdx + 3).split("&")[0] ?? "";
    const parsed: unknown = JSON.parse(decodeURIComponent(rawQ));
    return Trade2QueryBodySchema.parse(parsed);
  }
  const clean = url.split("?")[0] ?? url;
  const seg = clean.split("/").pop() ?? "";
  const queryJson = gzipDecodeBase64Url(seg);
  const parsedQuery: unknown = JSON.parse(queryJson);
  return Trade2QueryBodySchema.parse({ query: parsedQuery });
}

export function buildTrade2WebResultUrl(
  realm: Trade2Realm,
  league: string,
  queryId: string,
): string {
  const host = TRADE2_REALM_HOSTS[realm];
  return `${host}/trade2/search/${TRADE2_GAME_REALM}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`;
}

export function extractWeightedBodyFromPobQuery(
  rawPobQuery: unknown,
  options: {
    readonly maxFilters?: number | undefined;
    readonly minWeight?: number | undefined;
  } = {},
): Trade2QueryBody {
  if (hasPrototypePollutionKey(rawPobQuery)) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "PoB2 query payload contains a forbidden prototype key.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (!isRecord(rawPobQuery)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "PoB2 query payload missing 'query' object.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  let innerQuery: Readonly<Record<string, unknown>>;
  if (Object.hasOwn(rawPobQuery, "query") && rawPobQuery.query !== undefined) {
    if (!isRecord(rawPobQuery.query)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "PoB2 query payload missing 'query' object.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      );
    }
    innerQuery = rawPobQuery.query;
  } else if (Object.hasOwn(rawPobQuery, "stats") && Array.isArray(rawPobQuery.stats)) {
    // Defensive compatibility for bare inner query payloads ({ filters, status, stats }).
    const unwrapped: Record<string, unknown> = {};
    for (const key of Object.getOwnPropertyNames(rawPobQuery)) {
      if (key !== "query" && key !== "sort") {
        unwrapped[key] = ownValue(rawPobQuery, key);
      }
    }
    innerQuery = unwrapped;
  } else {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "PoB2 query payload missing 'query' object.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const rawStats = Array.isArray(innerQuery.stats) ? innerQuery.stats : [];
  const nonEmptyGroups = rawStats.filter(
    (g) => isRecord(g) && Array.isArray(g.filters) && g.filters.length > 0,
  );
  const firstGroup = nonEmptyGroups[0];
  if (!isRecord(firstGroup) || firstGroup.type !== "weight") {
    const found = isRecord(firstGroup) ? String(firstGroup.type ?? "unknown") : "no stat group";
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `PoB2 query has no weighted stat group first (found: ${found}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const maxFilters = Math.max(1, options.maxFilters ?? 20);
  const trimmedFilters = Array.isArray(firstGroup.filters)
    ? firstGroup.filters.slice(0, maxFilters)
    : [];
  const nextFirst: Record<string, unknown> = {
    ...firstGroup,
    filters: trimmedFilters,
    value:
      options.minWeight !== undefined && Number.isFinite(options.minWeight)
        ? { min: options.minWeight }
        : {},
  };
  const nextGroups = [nextFirst, ...nonEmptyGroups.slice(1)];
  const queryCopy: Record<string, unknown> = {
    ...innerQuery,
    status: { option: TRADE2_LOCKED_STATUS },
    stats: nextGroups,
  };
  const cleanBody: Record<string, unknown> = {
    query: queryCopy,
    sort: { "statgroup.0": "desc" },
  };
  return lockSecurableQuery(cleanBody);
}
