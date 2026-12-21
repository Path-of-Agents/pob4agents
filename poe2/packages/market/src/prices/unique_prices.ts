// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  roundDecimals as roundTo,
  trimTrailingChars,
} from "@pob4agents/core";
import { createNetHttpClient, isOfflineEnv, type NetHttpClient } from "@pob4agents/platform";
import { DEFAULT_CHAOS_RATE_EX, DEFAULT_DIVINE_RATE_EX } from "./cx_tables.js";

export const POE_NINJA_UNIQUE_OVERVIEW_URL =
  "https://poe.ninja/poe2/api/economy/stash/current/item/overview" as const;

export const UNIQUE_PRICE_CACHE_TTL_MS = 60 * 60 * 1000;
const DEFAULT_UNIQUE_TIMEOUT_MS = 5_000;

export type PoeNinjaUniqueCategory =
  | "UniqueWeapons"
  | "UniqueArmours"
  | "UniqueAccessories"
  | "UniqueFlasks"
  | "UniqueCharms"
  | "UniqueJewels";

interface ParsedUniqueQuote {
  readonly priceEx: number;
  readonly listingCount: number;
  readonly corrupted: boolean;
}

export function inferUniqueOverviewCategoryForSlot(slot: string): PoeNinjaUniqueCategory {
  const low = slot.trim().toLowerCase();
  if (low.includes("weapon")) {
    return "UniqueWeapons";
  }
  if (
    low.includes("amulet") ||
    low.includes("ring") ||
    low.includes("belt") ||
    low.includes("trinket")
  ) {
    return "UniqueAccessories";
  }
  if (low.includes("flask")) {
    return "UniqueFlasks";
  }
  if (low.includes("charm")) {
    return "UniqueCharms";
  }
  if (low.includes("jewel") || low.includes("abyssal")) {
    return "UniqueJewels";
  }
  return "UniqueArmours";
}

function isBetterUniqueQuote(cand: ParsedUniqueQuote, prev: ParsedUniqueQuote): boolean {
  if (cand.corrupted !== prev.corrupted) {
    return !cand.corrupted;
  }
  return cand.listingCount > prev.listingCount;
}

/**
 * Pure parser for `poe.ninja/poe2/api/economy/stash/current/item/overview` unique payloads.
 * Populates both `name|baseType` (exact base tier) and `name` (fallback) keys in Exalted Orbs.
 */
export function parsePoeNinjaUniqueOverviewPayload(
  payload: unknown,
  options: {
    readonly divineRateEx?: number | undefined;
    readonly chaosRateEx?: number | undefined;
  } = {},
): ReadonlyMap<string, number> {
  const bestByKey = new Map<string, ParsedUniqueQuote>();
  if (!isRecord(payload) || !isUnknownArray(payload.lines)) {
    return new Map();
  }

  const core = isRecord(payload.core) ? payload.core : {};
  const rates = isRecord(core.rates) ? core.rates : {};
  const primaryId = (readOptionalString(core, "primary") ?? "divine").trim().toLowerCase();
  const explicitExRate = readOptionalNumber(rates, "exalted");
  let exPerPrimary: number;
  if (primaryId === "exalted") {
    exPerPrimary = 1.0;
  } else if (explicitExRate !== undefined && explicitExRate > 0) {
    exPerPrimary = explicitExRate;
  } else if (primaryId === "chaos") {
    exPerPrimary = options.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX;
  } else {
    exPerPrimary = options.divineRateEx ?? DEFAULT_DIVINE_RATE_EX;
  }

  const recordQuote = (key: string, cand: ParsedUniqueQuote): void => {
    const prev = bestByKey.get(key);
    if (prev === undefined || isBetterUniqueQuote(cand, prev)) {
      bestByKey.set(key, cand);
    }
  };

  for (const row of payload.lines) {
    if (!isRecord(row)) {
      continue;
    }
    const name = (readOptionalString(row, "name") ?? "").trim();
    const baseType = (readOptionalString(row, "baseType") ?? "").trim();
    const primaryVal = readOptionalNumber(row, "primaryValue");
    if (name.length === 0 || primaryVal === undefined || primaryVal <= 0) {
      continue;
    }
    const listingCount = readOptionalNumber(row, "listingCount") ?? 0;
    const corrupted = readOptionalBoolean(row, "corrupted") === true;
    const priceEx = roundTo(primaryVal * exPerPrimary, 2);
    if (!Number.isFinite(priceEx) || priceEx <= 0) {
      continue;
    }
    const cand: ParsedUniqueQuote = { priceEx, listingCount, corrupted };
    const lowName = name.toLowerCase();
    if (baseType.length > 0) {
      recordQuote(`${lowName}|${baseType.toLowerCase()}`, cand);
    }
    recordQuote(lowName, cand);
  }

  const out = new Map<string, number>();
  for (const [k, q] of bestByKey.entries()) {
    out.set(k, q.priceEx);
  }
  return out;
}

export function lookupUniquePriceEx(
  uniquePrices: ReadonlyMap<string, number> | undefined,
  name: string,
  baseType = "",
): number | undefined {
  if (uniquePrices === undefined || uniquePrices.size === 0) {
    return undefined;
  }
  const lowName = name.trim().toLowerCase();
  if (lowName.length === 0) {
    return undefined;
  }
  const lowBase = baseType.trim().toLowerCase();
  if (lowBase.length > 0) {
    const exact = uniquePrices.get(`${lowName}|${lowBase}`);
    if (exact !== undefined && exact > 0) {
      return exact;
    }
  }
  const byName = uniquePrices.get(lowName);
  return byName !== undefined && byName > 0 ? byName : undefined;
}

export interface FetchPoeNinjaUniquePricesOptions {
  readonly league: string;
  readonly categories: readonly PoeNinjaUniqueCategory[];
  readonly client?: NetHttpClient | undefined;
  readonly baseUrl?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly proxy?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly divineRateEx?: number | undefined;
  readonly chaosRateEx?: number | undefined;
  readonly nowMs?: number | undefined;
}

/**
 * L0 zero-search-quota unique price lookup via `poe.ninja/poe2` public economy overview.
 * Strictly `0` `/api/trade2/search` calls, 1h disk cache, proxy-aware, never throws.
 */
export async function fetchPoeNinjaUniquePrices(
  options: FetchPoeNinjaUniquePricesOptions,
): Promise<ReadonlyMap<string, number>> {
  const uniqueCats = [...new Set(options.categories)];
  if (uniqueCats.length === 0) {
    return new Map();
  }
  const offline = options.offline === true || isOfflineEnv(options.env);
  const client =
    options.client ??
    createNetHttpClient({
      cacheDir: options.cacheDir,
      offline,
      env: options.env,
      proxy: options.proxy,
    });
  if (offline || client.offline) {
    // Still allow fresh/cached disk hits without outbound network traffic.
  }

  const baseUrl = trimTrailingChars(options.baseUrl ?? POE_NINJA_UNIQUE_OVERVIEW_URL, "/");
  const sep = baseUrl.includes("?") ? "&" : "?";
  const leagueName = options.league.trim() || "Standard";
  const leagueSlug = leagueName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const timeoutMs = options.timeoutMs ?? DEFAULT_UNIQUE_TIMEOUT_MS;
  const merged = new Map<string, number>();

  await Promise.all(
    uniqueCats.map(async (cat) => {
      const url = `${baseUrl}${sep}league=${encodeURIComponent(leagueName)}&type=${encodeURIComponent(cat)}`;
      try {
        const res = await client.getCachedJson({
          url,
          cacheKey: `poe_ninja_poe2_uniques_${leagueSlug}_${cat.toLowerCase()}`,
          ttlMs: UNIQUE_PRICE_CACHE_TTL_MS,
          gzipCache: true,
          timeoutMs,
          nowMs: options.nowMs,
        });
        const parsed = parsePoeNinjaUniqueOverviewPayload(res.data, {
          divineRateEx: options.divineRateEx,
          chaosRateEx: options.chaosRateEx,
        });
        for (const [k, v] of parsed.entries()) {
          if (!merged.has(k)) {
            merged.set(k, v);
          }
        }
      } catch {
        // Graceful L0 fallback: leave unpriced uniques with 1-click securable L0 links.
      }
    }),
  );

  return merged;
}
