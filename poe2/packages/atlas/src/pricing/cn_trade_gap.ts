// SPDX-License-Identifier: GPL-3.0-only
/**
 * Targeted CN Trade2 L1 gap filler for missing items when a user explicitly configures
 * `POB2_CN_POESESSID` (consumed exclusively through `@pob4agents/market`'s `Trade2AuthProvider`).
 *
 * STRICT INVARIANT (item:444): Live Trade2 listings are NEVER persisted to disk cache.
 */
import { roundDecimals } from "@pob4agents/core";
import {
  createTrade2AuthProvider,
  createTrade2Client,
  type Trade2AuthProvider,
  type Trade2Client,
} from "@pob4agents/market";
import { createNetHttpClient, isOfflineEnv, type NetHttpClient } from "@pob4agents/platform";
import type { AtlasStore } from "../types.js";
import type { AtlasPriceQuote } from "./types.js";

const MAX_GAP_FILL_ITEMS = 5;

export interface FillCnTradeGapsOptions {
  readonly store: AtlasStore;
  readonly missingKeys: readonly string[];
  readonly league: string;
  readonly divineRateEx: number | null;
  readonly chaosRateEx: number | null;
  readonly authProvider?: Trade2AuthProvider | undefined;
  readonly tradeClient?: Trade2Client | undefined;
  readonly httpClient?: NetHttpClient | undefined;
  readonly cacheDir?: string | undefined;
  readonly proxy?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly offline?: boolean | undefined;
  readonly maxItems?: number | undefined;
}

export interface FillCnTradeGapsResult {
  readonly filledQuotes: Map<string, AtlasPriceQuote>;
  readonly warnings: string[];
  readonly attemptedCount: number;
}

function listingPriceToExalted(
  amount: number,
  currency: string,
  divineRateEx: number | null,
  chaosRateEx: number | null,
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cur = currency.trim().toLowerCase();
  if (cur === "exalted" || cur === "exalted_orb" || cur === "ex") {
    return amount;
  }
  if (cur === "divine" || cur === "divine_orb" || cur === "div") {
    return divineRateEx !== null && divineRateEx > 0 ? amount * divineRateEx : null;
  }
  if (cur === "chaos" || cur === "chaos_orb") {
    return chaosRateEx !== null && chaosRateEx > 0 ? amount * chaosRateEx : null;
  }
  return null;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const lo = sorted[mid - 1] ?? 0;
  const hi = sorted[mid] ?? 0;
  return (lo + hi) / 2;
}

/**
 * Query `poe.game.qq.com/api/trade2` ONLY for explicitly missing CN items when CN auth is active.
 * Respects `offline` / custom `env.POB2_OFFLINE`, forwards `proxy`/`timeoutMs`/`cacheDir`/`env`,
 * and NEVER caches live listings on disk.
 */
export async function fillCnMissingPricesViaTrade2(
  options: FillCnTradeGapsOptions,
): Promise<FillCnTradeGapsResult> {
  const filledQuotes = new Map<string, AtlasPriceQuote>();
  const warnings: string[] = [];

  const env = options.env ?? process.env;
  const offline =
    options.offline === true || isOfflineEnv(env) || options.httpClient?.offline === true;
  if (offline || options.missingKeys.length === 0) {
    return { filledQuotes, warnings, attemptedCount: 0 };
  }

  const authProvider = options.authProvider ?? createTrade2AuthProvider({ env });
  const authCtx = authProvider.getAuthContext("cn");
  if (authCtx.authTier !== "auth") {
    return { filledQuotes, warnings, attemptedCount: 0 };
  }

  const httpClient =
    options.httpClient ??
    createNetHttpClient({
      env,
      offline,
      proxy: options.proxy,
      cacheDir: options.cacheDir,
      defaultTimeoutMs: options.timeoutMs,
    });

  const client =
    options.tradeClient ??
    createTrade2Client({
      authProvider,
      httpClient,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

  const cap = Math.max(1, Math.min(MAX_GAP_FILL_ITEMS, options.maxItems ?? MAX_GAP_FILL_ITEMS));
  const candidates = options.missingKeys.slice(0, cap);
  let attemptedCount = 0;

  for (const key of candidates) {
    const meta = options.store.cxByKey.get(key);
    if (meta === undefined) continue;
    const queryTerm = meta.cn.length > 0 ? meta.cn : meta.en;
    if (queryTerm.length === 0) continue;

    attemptedCount += 1;
    const res = await client.search({
      realm: "cn",
      league: options.league,
      fetchLimit: 8,
      offline,
      queryBody: {
        query: {
          status: { option: "securable" },
          type: queryTerm,
        },
      },
    });

    if (res.tier !== "L1" || res.listings.length === 0) {
      if (res.warnings.length > 0) {
        warnings.push(...res.warnings);
      }
      continue;
    }

    const samplePrices: number[] = [];
    for (const row of res.listings) {
      if (row.priceAmount === null || row.priceCurrency === null) continue;
      const ex = listingPriceToExalted(
        row.priceAmount,
        row.priceCurrency,
        options.divineRateEx,
        options.chaosRateEx,
      );
      if (ex !== null && ex > 0) {
        samplePrices.push(ex);
      }
    }

    if (samplePrices.length === 0) continue;
    const medEx = roundDecimals(median(samplePrices), 4);
    const medDiv =
      options.divineRateEx !== null && options.divineRateEx > 0
        ? roundDecimals(medEx / options.divineRateEx, 6)
        : 0;

    filledQuotes.set(key, {
      key,
      en: meta.en,
      ...(meta.cn.length > 0 ? { cn: meta.cn } : {}),
      exalted: medEx,
      divine: medDiv,
      source: "cn_trade2_live",
      thinBookWarning: samplePrices.length < 3,
      lowConfidence: samplePrices.length < 3,
    });
  }

  return { filledQuotes, warnings, attemptedCount };
}
