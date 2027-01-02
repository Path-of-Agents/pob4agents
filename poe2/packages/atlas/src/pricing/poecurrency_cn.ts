// SPDX-License-Identifier: GPL-3.0-only
/**
 * CN in-game currency exchange price adapter powered by `poecurrency.top`.
 *
 * Source transparency: `poecurrency.top` is a non-RMT, community-verified clean order-book
 * aggregator of PoE2 CN in-game Alva/Faustus currency exchange bid/ask snapshots, also used by
 * open-source tools `poe2-vault` and `Poe2PriceGui`.
 *
 * Respects upstream non-commercial & 1-point/hour cadence via mandatory top-of-hour aligned local
 * atomic caching (`<cacheDir>/atlas/poecurrency_cn_<hourTs>.json.gz`).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  isRecord,
  isUnknownArray,
  ownValue,
  POB2_ENV_KEYS,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  redactSecrets,
  roundDecimals,
  trimOuterChars,
} from "@pob4agents/core";
import {
  atomicWriteFile,
  createNetHttpClient,
  isOfflineEnv,
  type NetHttpClient,
  resolveCacheDir,
} from "@pob4agents/platform";
import type { AtlasStore } from "../types.js";
import {
  type AtlasPriceQuote,
  CN_OCR_LOW_CONFIDENCE_TAG,
  CN_OCR_MAX_SPREAD_RATIO,
} from "./types.js";

export const POECURRENCY_SUMMARY_URL = "https://poecurrency.top/api/summary?version=2" as const;
export const POECURRENCY_VALIDATE_BASE_URL =
  "https://poecurrency.top/api/summary_validate" as const;

const CACHE_RETENTION_HOURS = 24;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface RawPoeCurrencyItem {
  readonly itemName: string;
  readonly engName: string;
  readonly latestBuy1: number;
  readonly latestSell1: number;
  readonly buyAvg12h: number;
  readonly sellAvg12h: number;
  readonly buyAvg24h: number;
  readonly sellAvg24h: number;
  readonly error: boolean;
  readonly errorInfo: string;
  readonly currencyUnit: "e" | "d" | "c";
  readonly latestDatetime: string;
}

export interface CleanedPoeCurrencyValue {
  readonly valueInUnit: number;
  readonly currencyUnit: "e" | "d" | "c";
  readonly lowConfidence: boolean;
  readonly reason?: string | undefined;
}

export interface ParsedPoeCurrencyBook {
  readonly divineRateEx: number | null;
  readonly chaosRateEx: number | null;
  readonly quotesByKey: Map<string, AtlasPriceQuote>;
  readonly warnings: string[];
}

export interface FetchCnPoeCurrencyOptions {
  readonly store?: AtlasStore | undefined;
  readonly client?: NetHttpClient | undefined;
  readonly cacheDir?: string | undefined;
  readonly summaryUrl?: string | undefined;
  readonly validateBaseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface FetchCnPoeCurrencyResult extends ParsedPoeCurrencyBook {
  readonly cacheHit: boolean;
  readonly hourBucketTs: number;
  readonly usedValidatedEndpoint: boolean;
}

/** Top-of-hour UTC alignment (`floor(nowMs / 3600s) * 3600`). */
export function computeCnHourBucketTs(nowMs = Date.now()): number {
  return Math.floor(nowMs / 3_600_000) * 3600;
}

export function buildPoeCurrencyRequestUrl(options: {
  readonly token?: string | undefined;
  readonly summaryUrl?: string | undefined;
  readonly validateBaseUrl?: string | undefined;
}): { readonly url: string; readonly usedValidatedEndpoint: boolean } {
  const token = options.token?.trim() ?? "";
  if (token.length > 0) {
    const base = options.validateBaseUrl ?? POECURRENCY_VALIDATE_BASE_URL;
    const sep = base.includes("?") ? "&" : "?";
    return {
      url: `${base}${sep}token=${encodeURIComponent(token)}&version=2`,
      usedValidatedEndpoint: true,
    };
  }
  return {
    url: options.summaryUrl ?? POECURRENCY_SUMMARY_URL,
    usedValidatedEndpoint: false,
  };
}

function canonicalizeNameFallback(enName: string): string {
  return trimOuterChars(
    enName
      .trim()
      .toLowerCase()
      .replaceAll("'", "")
      .replaceAll("’", "")
      .replace(/[^a-z0-9]+/g, "_"),
    "_",
  );
}

function resolveCatalogKey(
  raw: RawPoeCurrencyItem,
  store?: AtlasStore,
): {
  readonly key: string;
  readonly en: string;
  readonly cn: string;
} {
  if (store !== undefined) {
    const byEn =
      raw.engName.length > 0 ? store.cxByEnLower.get(raw.engName.toLowerCase()) : undefined;
    if (byEn !== undefined) {
      return { key: byEn.key, en: byEn.en, cn: byEn.cn || raw.itemName };
    }
    const byCn = raw.itemName.length > 0 ? store.cxByCn.get(raw.itemName) : undefined;
    if (byCn !== undefined) {
      return { key: byCn.key, en: byCn.en, cn: byCn.cn || raw.itemName };
    }
  }
  const key =
    raw.engName.length > 0
      ? canonicalizeNameFallback(raw.engName)
      : canonicalizeNameFallback(raw.itemName);
  return { key, en: raw.engName, cn: raw.itemName };
}

function positiveOrZero(n: number | undefined): number {
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : 0;
}

function averagePositivePair(a: number, b: number): number | null {
  if (a > 0 && b > 0) return (a + b) / 2;
  if (a > 0) return a;
  if (b > 0) return b;
  return null;
}

/**
 * OCR cleaning guardrail for a single `poecurrency.top` row:
 * - Prefer `mid(latest_buy1, latest_sell1)` when `error !== true`, both sides > 0, and
 *   `max(b1, s1) / min(b1, s1) <= 2.5`.
 * - Otherwise fall back to 12h average (or 24h if 12h unavailable) and flag `[国服OCR低置信]`.
 */
export function cleanPoeCurrencyRow(row: RawPoeCurrencyItem): CleanedPoeCurrencyValue | null {
  const b1 = positiveOrZero(row.latestBuy1);
  const s1 = positiveOrZero(row.latestSell1);

  let anomalyReason: string | null = null;
  if (row.error) {
    anomalyReason = row.errorInfo.length > 0 ? `OCR error: ${row.errorInfo}` : "OCR error=true";
  } else if (b1 <= 0 || s1 <= 0) {
    anomalyReason = "单边盘口为0";
  } else {
    const spreadRatio = Math.max(b1, s1) / Math.min(b1, s1);
    if (spreadRatio > CN_OCR_MAX_SPREAD_RATIO) {
      anomalyReason = `买卖价差过宽 (${spreadRatio.toFixed(2)}x > ${CN_OCR_MAX_SPREAD_RATIO}x)`;
    }
  }

  if (anomalyReason === null) {
    return {
      valueInUnit: (b1 + s1) / 2,
      currencyUnit: row.currencyUnit,
      lowConfidence: false,
    };
  }

  const avg12h = averagePositivePair(positiveOrZero(row.buyAvg12h), positiveOrZero(row.sellAvg12h));
  if (avg12h !== null) {
    return {
      valueInUnit: avg12h,
      currencyUnit: row.currencyUnit,
      lowConfidence: true,
      reason: `${CN_OCR_LOW_CONFIDENCE_TAG} ${anomalyReason}，已回退 12h 均价`,
    };
  }

  const avg24h = averagePositivePair(positiveOrZero(row.buyAvg24h), positiveOrZero(row.sellAvg24h));
  if (avg24h !== null) {
    return {
      valueInUnit: avg24h,
      currencyUnit: row.currencyUnit,
      lowConfidence: true,
      reason: `${CN_OCR_LOW_CONFIDENCE_TAG} ${anomalyReason}，12h 缺失已回退 24h 均价`,
    };
  }

  return null;
}

function extractRawItems(payload: unknown): RawPoeCurrencyItem[] {
  let categoryGroups: readonly unknown[];
  if (isUnknownArray(payload)) {
    categoryGroups = payload;
  } else if (isRecord(payload)) {
    categoryGroups = Object.values(payload);
  } else {
    return [];
  }
  const out: RawPoeCurrencyItem[] = [];
  for (const catVal of categoryGroups) {
    if (!isRecord(catVal)) {
      continue;
    }
    const rawItems = ownValue(catVal, "items");
    if (!isUnknownArray(rawItems)) {
      continue;
    }
    for (const row of rawItems) {
      if (!isRecord(row)) continue;
      const itemName = (readOptionalString(row, "item_name") ?? "").trim();
      const engName = (readOptionalString(row, "engname") ?? "").trim();
      if (itemName.length === 0 && engName.length === 0) continue;
      const rawUnit = (readOptionalString(row, "currency_unit") ?? "e").trim().toLowerCase();
      let currencyUnit: "e" | "d" | "c";
      if (rawUnit === "" || rawUnit === "e") {
        currencyUnit = "e";
      } else if (rawUnit === "d") {
        currencyUnit = "d";
      } else if (rawUnit === "c") {
        currencyUnit = "c";
      } else {
        continue;
      }
      out.push({
        itemName,
        engName,
        latestBuy1: positiveOrZero(readOptionalNumber(row, "latest_buy1")),
        latestSell1: positiveOrZero(readOptionalNumber(row, "latest_sell1")),
        buyAvg12h: positiveOrZero(readOptionalNumber(row, "buy_avg_12h")),
        sellAvg12h: positiveOrZero(readOptionalNumber(row, "sell_avg_12h")),
        buyAvg24h: positiveOrZero(readOptionalNumber(row, "buy_avg_24h")),
        sellAvg24h: positiveOrZero(readOptionalNumber(row, "sell_avg_24h")),
        error: readOptionalBoolean(row, "error") === true,
        errorInfo: (readOptionalString(row, "error_info") ?? "").trim(),
        currencyUnit,
        latestDatetime: (readOptionalString(row, "latest_datetime") ?? "").trim(),
      });
    }
  }
  return out;
}

/**
 * Parse and OCR-clean a `poecurrency.top` `/api/summary?version=2` JSON payload into CN quotes.
 */
export function parsePoeCurrencySummary(
  payload: unknown,
  store?: AtlasStore,
): ParsedPoeCurrencyBook {
  const rows = extractRawItems(payload);
  const warnings: string[] = [];
  const cleanedEntries: {
    readonly key: string;
    readonly en: string;
    readonly cn: string;
    readonly cleaned: CleanedPoeCurrencyValue;
  }[] = [];

  for (const row of rows) {
    const cleaned = cleanPoeCurrencyRow(row);
    if (cleaned === null) continue;
    const resolved = resolveCatalogKey(row, store);
    if (resolved.key.length === 0) continue;
    cleanedEntries.push({
      key: resolved.key,
      en: resolved.en,
      cn: resolved.cn,
      cleaned,
    });
  }

  let divineRateEx: number | null = null;
  for (const entry of cleanedEntries) {
    if (entry.key === "divine_orb" && entry.cleaned.currencyUnit === "e") {
      divineRateEx = roundDecimals(entry.cleaned.valueInUnit, 4);
      break;
    }
  }

  let chaosAnchorEx: number | null = null;
  for (const entry of cleanedEntries) {
    if (entry.key === "chaos_orb") {
      if (entry.cleaned.currencyUnit === "e") {
        chaosAnchorEx = roundDecimals(entry.cleaned.valueInUnit, 4);
        break;
      }
      if (entry.cleaned.currencyUnit === "d" && divineRateEx !== null && divineRateEx > 0) {
        chaosAnchorEx = roundDecimals(entry.cleaned.valueInUnit * divineRateEx, 4);
        break;
      }
    }
  }

  const quotesByKey = new Map<string, AtlasPriceQuote>();
  quotesByKey.set("exalted_orb", {
    key: "exalted_orb",
    en: "Exalted Orb",
    cn: "崇高石",
    exalted: 1,
    divine: divineRateEx !== null && divineRateEx > 0 ? roundDecimals(1 / divineRateEx, 6) : 0,
    source: "poecurrency_cn",
    thinBookWarning: false,
    lowConfidence: false,
  });

  let lowConfCount = 0;
  let skippedDivUnitWithoutRate = 0;
  let skippedChaosUnitWithoutRate = 0;

  for (const entry of cleanedEntries) {
    if (entry.key === "exalted_orb") continue;
    let exalted: number;
    if (entry.cleaned.currencyUnit === "d") {
      if (divineRateEx === null || divineRateEx <= 0) {
        skippedDivUnitWithoutRate += 1;
        continue;
      }
      exalted = entry.cleaned.valueInUnit * divineRateEx;
    } else if (entry.cleaned.currencyUnit === "c") {
      if (chaosAnchorEx === null || chaosAnchorEx <= 0) {
        skippedChaosUnitWithoutRate += 1;
        continue;
      }
      exalted = entry.cleaned.valueInUnit * chaosAnchorEx;
    } else {
      exalted = entry.cleaned.valueInUnit;
    }
    if (!Number.isFinite(exalted) || exalted <= 0) continue;
    const roundedEx = roundDecimals(exalted, 4);
    const roundedDiv =
      divineRateEx !== null && divineRateEx > 0 ? roundDecimals(roundedEx / divineRateEx, 6) : 0;
    if (entry.cleaned.lowConfidence) {
      lowConfCount += 1;
    }
    quotesByKey.set(entry.key, {
      key: entry.key,
      ...(entry.en.length > 0 ? { en: entry.en } : {}),
      ...(entry.cn.length > 0 ? { cn: entry.cn } : {}),
      exalted: roundedEx,
      divine: roundedDiv,
      source: "poecurrency_cn",
      thinBookWarning: entry.cleaned.lowConfidence,
      lowConfidence: entry.cleaned.lowConfidence,
      ...(entry.cleaned.lowConfidence ? { lowConfidenceTag: CN_OCR_LOW_CONFIDENCE_TAG } : {}),
      ...(entry.cleaned.reason !== undefined ? { warning: entry.cleaned.reason } : {}),
    });
  }

  if (lowConfCount > 0) {
    warnings.push(
      `${CN_OCR_LOW_CONFIDENCE_TAG} 共 ${lowConfCount} 项国服通货触发异常/单边0/宽价差护栏并已回退 12h/24h 均价。`,
    );
  }
  if (skippedDivUnitWithoutRate > 0) {
    warnings.push(
      `跳过 ${skippedDivUnitWithoutRate} 项以神圣石(d)计价的国服通货：缺少有效的神圣石/崇高石锚点汇率。`,
    );
  }
  if (skippedChaosUnitWithoutRate > 0) {
    warnings.push(
      `跳过 ${skippedChaosUnitWithoutRate} 项以混沌石(c)计价的国服通货：缺少有效的混沌石/崇高石锚点汇率。`,
    );
  }

  const chaosQuote = quotesByKey.get("chaos_orb");
  return {
    divineRateEx,
    chaosRateEx: chaosQuote?.exalted ?? null,
    quotesByKey,
    warnings,
  };
}

function cnCacheFilePath(cacheDir: string, hourTs: number): string {
  return path.join(cacheDir, "atlas", `poecurrency_cn_${hourTs}.json.gz`);
}

function readHourlyCnCache(cacheDir: string, hourTs: number): unknown | null {
  const filePath = cnCacheFilePath(cacheDir, hourTs);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
    return parsed;
  } catch {
    return null;
  }
}

function writeHourlyCnCache(cacheDir: string, hourTs: number, payload: unknown): void {
  const filePath = cnCacheFilePath(cacheDir, hourTs);
  try {
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
    atomicWriteFile(filePath, gz, { guardRuntimePermission: false });
  } catch {
    // Best-effort atomic cache write.
  }
}

function pruneOldCnCaches(cacheDir: string, latestHourTs: number): void {
  const dir = path.join(cacheDir, "atlas");
  if (!fs.existsSync(dir)) return;
  const cutoff = latestHourTs - CACHE_RETENTION_HOURS * 3600;
  try {
    for (const name of fs.readdirSync(dir)) {
      const m = /^poecurrency_cn_(\d+)\.json\.gz$/.exec(name);
      if (m?.[1] === undefined) continue;
      const h = Number.parseInt(m[1], 10);
      if (h < cutoff) {
        try {
          fs.unlinkSync(path.join(dir, name));
        } catch {
          // Ignore individual unlink failures.
        }
      }
    }
  } catch {
    // Ignore prune errors.
  }
}

function safeResolveCacheDir(
  options: FetchCnPoeCurrencyOptions,
  client: NetHttpClient,
  env: Readonly<NodeJS.ProcessEnv>,
): string | null {
  if (options.cacheDir !== undefined && options.cacheDir.trim().length > 0) {
    return options.cacheDir;
  }
  if (client.cacheDir !== undefined && client.cacheDir.trim().length > 0) {
    return client.cacheDir;
  }
  try {
    return resolveCacheDir(undefined, env);
  } catch {
    return null;
  }
}

/**
 * Fetch CN in-game currency exchange prices from `poecurrency.top` with mandatory 1-hour
 * top-of-hour aligned atomic disk cache and OCR cleaning guardrails.
 */
export async function fetchCnPoeCurrencyBook(
  options: FetchCnPoeCurrencyOptions = {},
): Promise<FetchCnPoeCurrencyResult> {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const hourBucketTs = computeCnHourBucketTs(nowMs);
  const offline = options.offline === true || isOfflineEnv(env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const token = (options.token ?? env[POB2_ENV_KEYS.CN_POECURRENCY_TOKEN] ?? "").trim();
  const tokenSecrets = token.length > 0 ? [...new Set([token, encodeURIComponent(token)])] : [];
  const { url, usedValidatedEndpoint } = buildPoeCurrencyRequestUrl({
    token,
    summaryUrl: options.summaryUrl,
    validateBaseUrl: options.validateBaseUrl,
  });

  const client =
    options.client ??
    createNetHttpClient({
      cacheDir: options.cacheDir,
      offline,
      env,
      proxy: options.proxy,
      extraSecretsToRedact: tokenSecrets,
    });
  const effectiveOffline = offline || client.offline;
  const cacheDir = safeResolveCacheDir(options, client, env);

  if (cacheDir !== null) {
    const cached = readHourlyCnCache(cacheDir, hourBucketTs);
    if (cached !== null) {
      const parsed = parsePoeCurrencySummary(cached, options.store);
      return {
        ...parsed,
        cacheHit: true,
        hourBucketTs,
        usedValidatedEndpoint,
      };
    }
  }

  if (effectiveOffline) {
    return {
      divineRateEx: null,
      chaosRateEx: null,
      quotesByKey: new Map(),
      warnings: ["离线模式下未命中当前整点国服通货缓存，未发起 poecurrency.top 网络请求。"],
      cacheHit: false,
      hourBucketTs,
      usedValidatedEndpoint,
    };
  }

  try {
    const resp = await client.request({
      method: "GET",
      url,
      headers: { Accept: "application/json" },
      timeoutMs,
    });
    if (resp.status !== 200) {
      return {
        divineRateEx: null,
        chaosRateEx: null,
        quotesByKey: new Map(),
        warnings: [`poecurrency.top 返回 HTTP ${resp.status}；国服物价未混入国际服数据。`],
        cacheHit: false,
        hourBucketTs,
        usedValidatedEndpoint,
      };
    }
    const rawJson: unknown = JSON.parse(resp.body.toString("utf8"));
    const parsed = parsePoeCurrencySummary(rawJson, options.store);
    if (cacheDir !== null && parsed.quotesByKey.size > 1) {
      writeHourlyCnCache(cacheDir, hourBucketTs, rawJson);
      pruneOldCnCaches(cacheDir, hourBucketTs);
    }
    return {
      ...parsed,
      cacheHit: false,
      hourBucketTs,
      usedValidatedEndpoint,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const queryStripped = rawMsg.replace(/([?&]token=)[^&\s'"`)]+/gi, "$1[REDACTED]");
    const safeMsg = redactSecrets(client.redact(queryStripped), tokenSecrets);
    return {
      divineRateEx: null,
      chaosRateEx: null,
      quotesByKey: new Map(),
      warnings: [`poecurrency.top 请求失败 (${safeMsg})；国服物价未混入国际服数据。`],
      cacheHit: false,
      hourBucketTs,
      usedValidatedEndpoint,
    };
  }
}
