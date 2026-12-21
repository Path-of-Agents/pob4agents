// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { isRecord, isUnknownArray, trimTrailingChars } from "@pob4agents/core";
import {
  atomicWriteFile,
  createNetHttpClient,
  isOfflineEnv,
  type NetHttpClient,
  resolveCacheDir,
} from "@pob4agents/platform";
import type { Trade2Realm } from "@pob4agents/schema";
import {
  buildCxPriceBook,
  type CxPriceBook,
  parsePoe2ScoutPayload,
  parsePoeNinjaExchangePayload,
  type SecondaryPriceFeed,
} from "./cx_valuation.js";

export const GGG_CX_API_BASE = "https://web.poecdn.com/api/currency-exchange/poe2" as const;
export const POE_NINJA_EXCHANGE_URL =
  "https://poe.ninja/poe2/api/economy/exchange/current/overview" as const;
export const POE2SCOUT_CURRENCY_URL = "https://poe2scout.com/api/items/currency/currency" as const;

const CX_CACHE_RETENTION_HOURS = 24;
const DEFAULT_CX_TIMEOUT_MS = 6_000;
const TOP_OF_HOUR_SEAL_BUFFER_MS = 6_000;
export const MAX_CX_STALE_AGE_SEC = 3 * 3600;

/**
 * Return the latest sealed UTC hour timestamp (`cur_hour - 3600`) with a `+6s` top-of-hour seal
 * buffer so requests at `:00:00..:00:05` UTC do not race GGG CDN bucket publication.
 * NEVER returns `cur_hour` (404) and NEVER requests bare path without `{hour_ts}` (genesis cursor trap).
 */
export function computeClosedHourTs(nowMs = Date.now()): number {
  const bufferedSec = Math.floor((nowMs - TOP_OF_HOUR_SEAL_BUFFER_MS) / 1000);
  const curHour = Math.floor(bufferedSec / 3600) * 3600;
  return curHour - 3600;
}

export function buildGggCxHourUrl(hourTs: number, baseUrl: string = GGG_CX_API_BASE): string {
  const aligned = Math.floor(hourTs / 3600) * 3600;
  return `${trimTrailingChars(baseUrl, "/")}/${aligned}`;
}

export interface FetchCxPriceBookOptions {
  readonly realm?: Trade2Realm | undefined;
  readonly league?: string | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly cacheDir?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly poeNinjaUrl?: string | undefined;
  readonly poe2ScoutUrl?: string | undefined;
  readonly includePoeNinjaFallback?: boolean | undefined;
  readonly includePoe2ScoutFallback?: boolean | undefined;
  readonly windowHours?: number | undefined;
  readonly nowMs?: number | undefined;
  readonly extraMetaMap?: Readonly<Record<string, string>> | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export type ResolveCxPriceBookOptions = FetchCxPriceBookOptions;

function hasNonEmptyMarkets(payload: unknown): boolean {
  return isRecord(payload) && isUnknownArray(payload.markets) && payload.markets.length > 0;
}

function cacheFileNameForRealmHour(realm: Trade2Realm, hourTs: number): string {
  return `cx_poe2_${realm}_${hourTs}.json.gz`;
}

function parseRealmCacheHour(fileName: string, realm: Trade2Realm): number | null {
  const prefix = `cx_poe2_${realm}_`;
  const suffix = ".json.gz";
  if (!fileName.startsWith(prefix) || !fileName.endsWith(suffix)) {
    return null;
  }
  const numPart = fileName.slice(prefix.length, fileName.length - suffix.length);
  if (!/^\d+$/.test(numPart)) {
    return null;
  }
  return Number.parseInt(numPart, 10);
}

function readHourlyCache(cacheDir: string, realm: Trade2Realm, hourTs: number): unknown | null {
  const filePath = path.join(cacheDir, "cx", cacheFileNameForRealmHour(realm, hourTs));
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
    return parsed;
  } catch {
    return null;
  }
}

function writeHourlyCache(
  cacheDir: string,
  realm: Trade2Realm,
  hourTs: number,
  payload: unknown,
): void {
  const cxDir = path.join(cacheDir, "cx");
  const filePath = path.join(cxDir, cacheFileNameForRealmHour(realm, hourTs));
  try {
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
    atomicWriteFile(filePath, gz, { guardRuntimePermission: false });
  } catch {
    // Best-effort cache write.
  }
}

function pruneOldHourlyCaches(cacheDir: string, realm: Trade2Realm, latestHourTs: number): void {
  const cxDir = path.join(cacheDir, "cx");
  if (!fs.existsSync(cxDir)) {
    return;
  }
  const cutoff = latestHourTs - CX_CACHE_RETENTION_HOURS * 3600;
  try {
    for (const name of fs.readdirSync(cxDir)) {
      const hour = parseRealmCacheHour(name, realm);
      if (hour !== null && hour < cutoff) {
        try {
          fs.unlinkSync(path.join(cxDir, name));
        } catch {
          // Ignore individual unlink failures.
        }
      }
    }
  } catch {
    // Ignore prune failures.
  }
}

function findLatestCachedSnapshots(
  cacheDir: string,
  realm: Trade2Realm,
  maxCount: number,
  minAcceptedHourTs: number,
): {
  readonly hours: number[];
  readonly snapshots: unknown[];
  readonly rejectedTooStale: boolean;
} {
  const cxDir = path.join(cacheDir, "cx");
  if (!fs.existsSync(cxDir)) {
    return { hours: [], snapshots: [], rejectedTooStale: false };
  }
  const found: number[] = [];
  try {
    for (const name of fs.readdirSync(cxDir)) {
      const hour = parseRealmCacheHour(name, realm);
      if (hour !== null) {
        found.push(hour);
      }
    }
  } catch {
    return { hours: [], snapshots: [], rejectedTooStale: false };
  }
  found.sort((a, b) => b - a);
  const newest = found[0];
  if (newest === undefined) {
    return { hours: [], snapshots: [], rejectedTooStale: false };
  }
  if (newest < minAcceptedHourTs) {
    return { hours: [], snapshots: [], rejectedTooStale: true };
  }
  const hours: number[] = [];
  const snapshots: unknown[] = [];
  for (const h of found) {
    if (h < minAcceptedHourTs || hours.length >= maxCount) {
      break;
    }
    const data = readHourlyCache(cacheDir, realm, h);
    if (data !== null) {
      hours.push(h);
      snapshots.push(data);
    }
  }
  return { hours, snapshots, rejectedTooStale: false };
}

function safeResolveCacheDir(
  options: FetchCxPriceBookOptions,
  client: NetHttpClient,
): string | null {
  if (options.cacheDir !== undefined && options.cacheDir.trim().length > 0) {
    return options.cacheDir;
  }
  if (client.cacheDir !== undefined && client.cacheDir.trim().length > 0) {
    return client.cacheDir;
  }
  try {
    return resolveCacheDir(undefined, options.env);
  } catch {
    return null;
  }
}

async function fetchPoeNinjaSecondary(
  client: NetHttpClient,
  options: FetchCxPriceBookOptions,
  timeoutMs: number,
  warnings: string[],
): Promise<SecondaryPriceFeed | null> {
  const ninjaBase = options.poeNinjaUrl ?? POE_NINJA_EXCHANGE_URL;
  const sep = ninjaBase.includes("?") ? "&" : "?";
  const leagueName = (options.league ?? "Standard").trim() || "Standard";
  const url = `${ninjaBase}${sep}league=${encodeURIComponent(leagueName)}&type=Currency`;
  try {
    const resp = await client.request({ method: "GET", url, timeoutMs });
    if (resp.status === 200) {
      const parsed: unknown = JSON.parse(resp.body.toString("utf8"));
      const feed = parsePoeNinjaExchangePayload(parsed);
      if (Object.keys(feed.pricesEx).length > 0) {
        return feed;
      }
    }
  } catch {
    warnings.push("poe.ninja/poe2 secondary fallback unavailable.");
  }
  return null;
}

async function fetchPoe2ScoutSecondary(
  client: NetHttpClient,
  options: FetchCxPriceBookOptions,
  timeoutMs: number,
  warnings: string[],
): Promise<SecondaryPriceFeed | null> {
  const scoutUrl = options.poe2ScoutUrl ?? POE2SCOUT_CURRENCY_URL;
  const sep = scoutUrl.includes("?") ? "&" : "?";
  const leagueParam = options.league ? `${sep}league=${encodeURIComponent(options.league)}` : "";
  try {
    const resp = await client.request({
      method: "GET",
      url: `${scoutUrl}${leagueParam}`,
      timeoutMs,
    });
    if (resp.status === 200) {
      const parsed: unknown = JSON.parse(resp.body.toString("utf8"));
      const feed = parsePoe2ScoutPayload(parsed);
      if (Object.keys(feed.pricesEx).length > 0) {
        return feed;
      }
    }
  } catch {
    warnings.push("poe2scout tertiary fallback unavailable; using available sources + baseline.");
  }
  return null;
}

/**
 * Fetch currency exchange prices following strict §1.4 source priority:
 * 1st: GGG Official Zero-Auth CDN CX (`GET .../poe2/{hour_ts}`, 3h rolling VWAP, hourly `.json.gz` cache)
 * 2nd: `poe.ninja/poe2` (`parsePoeNinjaExchangePayload`)
 * 3rd: `poe2scout.com` (`parsePoe2ScoutPayload`)
 * 4th: `buildCxPriceBook([])` (`offline_baseline`)
 */
export async function fetchOfficialCxPriceBook(
  options: FetchCxPriceBookOptions = {},
): Promise<CxPriceBook> {
  const realm: Trade2Realm = options.realm ?? "intl";
  const nowMs = options.nowMs ?? Date.now();
  const offline = options.offline === true || isOfflineEnv(options.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_CX_TIMEOUT_MS;
  const client =
    options.client ??
    createNetHttpClient({
      cacheDir: options.cacheDir,
      offline,
      env: options.env,
      proxy: options.proxy,
    });
  const effectiveOffline = offline || client.offline;
  const cacheDir = safeResolveCacheDir(options, client);
  const baseUrl = options.baseUrl ?? GGG_CX_API_BASE;
  const windowHours = Math.max(1, Math.min(6, options.windowHours ?? 3));
  const warnings: string[] = [];

  const firstClosed = computeClosedHourTs(nowMs);
  const minAcceptedStaleHourTs = firstClosed - MAX_CX_STALE_AGE_SEC;
  const snapshots: unknown[] = [];
  const hoursAggregated: number[] = [];
  let stale = false;

  // 1st priority: GGG Official Zero-Auth CDN CX (up to 3h lookback; never bare genesis or open cur_hour).
  let anchorHour: number | null = null;
  for (let shift = 0; shift < 3; shift += 1) {
    const cand = firstClosed - shift * 3600;
    const cached = cacheDir !== null ? readHourlyCache(cacheDir, realm, cand) : null;
    if (cached !== null) {
      anchorHour = cand;
      snapshots.push(cached);
      hoursAggregated.push(cand);
      break;
    }
    if (effectiveOffline) {
      continue;
    }
    try {
      const resp = await client.request({
        method: "GET",
        url: buildGggCxHourUrl(cand, baseUrl),
        headers: { "Cache-Control": "no-cache" },
        timeoutMs,
      });
      if (resp.status === 200) {
        const parsed: unknown = JSON.parse(resp.body.toString("utf8"));
        if (cacheDir !== null && hasNonEmptyMarkets(parsed)) {
          writeHourlyCache(cacheDir, realm, cand, parsed);
        }
        anchorHour = cand;
        snapshots.push(parsed);
        hoursAggregated.push(cand);
        break;
      }
      if (resp.status === 404) {
        continue;
      }
      warnings.push(`GGG CDN CX returned HTTP ${resp.status} for hour ${cand}.`);
      break;
    } catch (err) {
      warnings.push(
        `GGG CDN CX fetch error: ${client.redact(err instanceof Error ? err.message : String(err))}`,
      );
      break;
    }
  }

  if (anchorHour !== null) {
    for (let i = 1; i < windowHours; i += 1) {
      const h = anchorHour - i * 3600;
      if (h < minAcceptedStaleHourTs) {
        break;
      }
      const cached = cacheDir !== null ? readHourlyCache(cacheDir, realm, h) : null;
      if (cached !== null) {
        snapshots.push(cached);
        hoursAggregated.push(h);
        continue;
      }
      if (effectiveOffline) {
        continue;
      }
      try {
        const resp = await client.request({
          method: "GET",
          url: buildGggCxHourUrl(h, baseUrl),
          headers: { "Cache-Control": "no-cache" },
          timeoutMs,
        });
        if (resp.status === 200) {
          const parsed: unknown = JSON.parse(resp.body.toString("utf8"));
          if (cacheDir !== null && hasNonEmptyMarkets(parsed)) {
            writeHourlyCache(cacheDir, realm, h, parsed);
          }
          snapshots.push(parsed);
          hoursAggregated.push(h);
        }
      } catch {
        // Keep partial rolling window rather than failing.
      }
    }
    if (cacheDir !== null) {
      pruneOldHourlyCaches(cacheDir, realm, anchorHour);
    }
  } else if (cacheDir !== null) {
    const staleLocal = findLatestCachedSnapshots(
      cacheDir,
      realm,
      windowHours,
      minAcceptedStaleHourTs,
    );
    if (staleLocal.snapshots.length > 0) {
      snapshots.push(...staleLocal.snapshots);
      hoursAggregated.push(...staleLocal.hours);
      stale = true;
      warnings.push("[cx-stale] Using cached GGG CDN CX snapshot (<= 3h old).");
    } else if (staleLocal.rejectedTooStale) {
      warnings.push(
        `[cx-stale-rejected] Rejected cached '${realm}' GGG CDN CX snapshot older than 3 hours.`,
      );
    }
  }

  // Verify GGG CDN CX snapshots yielded usable live rates for the requested league;
  // HTTP 200 `{ markets: [] }` or 0 usable league rates MUST fall through to 2nd poe.ninja -> 3rd poe2scout.
  const prelimBook =
    snapshots.length > 0
      ? buildCxPriceBook(snapshots, {
          league: options.league,
          hoursAggregated,
          stale,
          extraMetaMap: options.extraMetaMap,
          extraWarnings: warnings,
        })
      : null;
  const gggHasUsableRates =
    prelimBook !== null &&
    prelimBook.sourceSummary !== "offline_baseline" &&
    Object.values(prelimBook.quotesByKey).some(
      (q) => q.source === "ggg_cx_api" && q.key !== "exalted_orb",
    );

  // Secondary/tertiary fallbacks in strict §1.4 priority order: 2nd poe.ninja -> 3rd poe2scout.
  const secondaryFeeds: SecondaryPriceFeed[] = [];
  const needSecondary = snapshots.length === 0 || stale || !gggHasUsableRates;
  if (!effectiveOffline) {
    const tryNinja =
      options.includePoeNinjaFallback === true ||
      (options.includePoeNinjaFallback !== false && needSecondary);
    let ninjaFeed: SecondaryPriceFeed | null = null;
    if (tryNinja) {
      ninjaFeed = await fetchPoeNinjaSecondary(client, options, timeoutMs, warnings);
      if (ninjaFeed !== null) {
        secondaryFeeds.push(ninjaFeed);
      }
    }

    const tryScout =
      options.includePoe2ScoutFallback === true ||
      (options.includePoe2ScoutFallback !== false && needSecondary && ninjaFeed === null);
    if (tryScout) {
      const scoutFeed = await fetchPoe2ScoutSecondary(client, options, timeoutMs, warnings);
      if (scoutFeed !== null) {
        secondaryFeeds.push(scoutFeed);
      }
    }
  }

  if (prelimBook !== null && secondaryFeeds.length === 0 && gggHasUsableRates) {
    return prelimBook;
  }

  return buildCxPriceBook(gggHasUsableRates ? snapshots : [], {
    league: options.league,
    hoursAggregated: gggHasUsableRates ? hoursAggregated : [],
    secondaryFeeds,
    stale: gggHasUsableRates ? stale : false,
    extraMetaMap: options.extraMetaMap,
    extraWarnings: warnings,
  });
}

/**
 * Shared non-throwing CX resolver for all Trade2 & Craft M2/M3 CLI commands.
 * Honors `offline` / `POB2_OFFLINE`, hourly `.json.gz` disk cache, and strict priority:
 * 1st GGG official CDN CX -> 2nd `poe.ninja/poe2` -> 3rd `poe2scout.com` -> 4th `offline_baseline`.
 */
export async function resolveCxPriceBook(
  options: ResolveCxPriceBookOptions = {},
): Promise<CxPriceBook> {
  try {
    return await fetchOfficialCxPriceBook(options);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return buildCxPriceBook([], {
      league: options.league,
      extraMetaMap: options.extraMetaMap,
      extraWarnings: [`CX live resolution failed (${detail}); fell back to offline_baseline.`],
    });
  }
}
