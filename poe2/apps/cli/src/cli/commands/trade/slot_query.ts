// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord, isUnknownArray, readStringOr } from "@pob4agents/core";
import {
  buildBasicSecurableQuery,
  extractCleanUniqueName,
  extractExactOptionStatFiltersFromItemRaw,
  extractWeightedBodyFromPobQuery,
  mergeStatFiltersIntoQuery,
  parseItemTextToSecurableQuery,
  type Trade2StatCatalog,
} from "@pob4agents/importers";
import type { Trade2QueryBody } from "@pob4agents/schema";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import type { CliCommandContext } from "../../types.js";
import { isDaemonUnreachableError, sanitizeTradeErrorDetail } from "./helpers.js";

export interface ResolveSlotQueryOptions {
  readonly canonSlot: string;
  readonly league: string;
  readonly target: string;
  readonly statName?: string | undefined;
  readonly ehpWeight: number;
  readonly maxFilters: number;
  readonly minWeight?: number | undefined;
  readonly includeSlotMods?: boolean | undefined;
  readonly loadStatCatalog?: (() => Promise<Trade2StatCatalog>) | undefined;
}

export interface ResolvedSlotQuery {
  readonly body: Trade2QueryBody;
  readonly weights: readonly unknown[];
  readonly statName?: string | undefined;
  readonly equippedItem: string | null;
  readonly warnings: readonly string[];
}

const UNIQUE_RAW_HEADER_RE = /^Rarity:\s*(?:UNIQUE|传奇|傳奇)\b/im;

function extractUniqueSlotQuery(
  itemsRes: Readonly<Record<string, unknown>>,
  canonSlot: string,
): {
  readonly body: Trade2QueryBody;
  readonly equippedItem: string | null;
  readonly rawText: string;
} | null {
  const firstItem =
    Array.isArray(itemsRes.items) && isRecord(itemsRes.items[0]) ? itemsRes.items[0] : null;
  const rawText =
    firstItem !== null
      ? readStringOr(firstItem, "raw", readStringOr(itemsRes, "raw", ""))
      : readStringOr(itemsRes, "raw", "");
  const rarity =
    firstItem !== null ? readStringOr(firstItem, "rarity", "").trim().toLowerCase() : "";
  const isUnique = rarity === "unique" || UNIQUE_RAW_HEADER_RE.test(rawText);
  if (!isUnique) {
    return null;
  }

  const rawName = firstItem !== null ? readStringOr(firstItem, "name", "").trim() : "";
  const title =
    firstItem !== null ? readStringOr(firstItem, "title", "").trim() || undefined : undefined;
  const baseName = firstItem !== null ? readStringOr(firstItem, "baseName", "").trim() : "";
  const cleanedName = extractCleanUniqueName({
    name: rawName,
    title,
    baseType: baseName,
    rarity: "Unique",
    rawText,
  });
  const parsedRaw =
    (cleanedName.length === 0 || baseName.length === 0) && rawText.trim().length > 0
      ? parseItemTextToSecurableQuery(rawText)
      : null;
  const finalName = cleanedName || parsedRaw?.query.name || undefined;
  const finalBase = baseName || parsedRaw?.query.type || undefined;
  if (finalName === undefined && finalBase === undefined) {
    return null;
  }
  return {
    body: buildBasicSecurableQuery({
      slot: canonSlot,
      name: finalName,
      type: finalBase,
    }),
    equippedItem: finalName ?? finalBase ?? null,
    rawText,
  };
}

/**
 * Resolve a `--slot <SLOT>` Trade2 query for `trade link` and `trade search`:
 * - When a daemon is running and the slot holds a Unique item, build an exact `name` + `type`
 *   securable query (ready for realm localization) without passing the unique into weighted rare
 *   generation.
 * - Otherwise, request `trade_generate_query` from the daemon and fall back gracefully to a
 *   category-locked securable query with a clear warning if unavailable.
 */
export async function resolveSlotSecurableQuery(
  ctx: CliCommandContext,
  options: ResolveSlotQueryOptions,
): Promise<ResolvedSlotQuery> {
  if (readDaemonState(ctx.runtimeDir) === null) {
    return {
      body: buildBasicSecurableQuery({ slot: options.canonSlot }),
      weights: [],
      statName: options.statName,
      equippedItem: null,
      warnings: [
        "No running PoB2 daemon; emitted offline category-locked securable query without build weights.",
      ],
    };
  }

  const daemonBaseOpts = {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
    autoStart: false,
  };

  try {
    const itemsRes = await callDaemon(
      "items",
      { target: options.target, slot: options.canonSlot, include_raw: true },
      { ...daemonBaseOpts, timeoutMs: 30_000 },
    );
    const uniqueHit = extractUniqueSlotQuery(itemsRes, options.canonSlot);
    if (uniqueHit !== null) {
      let uniqueBody = uniqueHit.body;
      if (
        options.includeSlotMods !== false &&
        uniqueHit.rawText.trim().length > 0 &&
        options.loadStatCatalog !== undefined
      ) {
        try {
          const catalog = await options.loadStatCatalog();
          const optionFilters = extractExactOptionStatFiltersFromItemRaw(
            uniqueHit.rawText,
            catalog,
          );
          if (optionFilters.length > 0) {
            uniqueBody = mergeStatFiltersIntoQuery(uniqueBody, optionFilters, {
              groupType: "and",
            });
          }
        } catch {
          // Graceful fallback to unique name+type query if Trade2 stats metadata is unavailable.
        }
      }
      return {
        body: uniqueBody,
        weights: [],
        statName: options.statName,
        equippedItem: uniqueHit.equippedItem,
        warnings: [],
      };
    }
  } catch {
    // Fall through to trade_generate_query (and its category fallback) if items inspection fails.
  }

  try {
    const gen = await callDaemon(
      "rpc",
      {
        target: options.target,
        method: "trade_generate_query",
        params: {
          slotName: options.canonSlot,
          league: options.league,
          stat: options.statName,
          ehpWeight: options.ehpWeight,
        },
        timeoutMs: 120_000,
      },
      { ...daemonBaseOpts, timeoutMs: 120_000 },
    );
    const luaErr = readStringOr(gen, "error").trim();
    if (luaErr.length > 0) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `trade_generate_query failed for slot '${options.canonSlot}': ${sanitizeTradeErrorDetail(luaErr)}`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    const qJsonStr = readStringOr(gen, "queryJson");
    if (qJsonStr.length === 0) {
      throw new AppError(
        "POE2-BRIDGE-ERROR",
        "BridgeError",
        `Daemon returned empty trade_generate_query for slot '${options.canonSlot}'.`,
        { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE },
      );
    }
    const parsedQuery: unknown = JSON.parse(qJsonStr);
    const body = extractWeightedBodyFromPobQuery(parsedQuery, {
      maxFilters: options.maxFilters,
      minWeight: options.minWeight,
    });
    return {
      body,
      weights: isUnknownArray(gen.filters) ? gen.filters.slice(0, options.maxFilters) : [],
      statName: readStringOr(gen, "stat") || options.statName,
      equippedItem: readStringOr(gen, "equippedItem") || null,
      warnings: [],
    };
  } catch (err) {
    if (isDaemonUnreachableError(err)) {
      const detail = sanitizeTradeErrorDetail(err);
      return {
        body: buildBasicSecurableQuery({ slot: options.canonSlot }),
        weights: [],
        statName: options.statName,
        equippedItem: null,
        warnings: [
          `PoB2 daemon unreachable (${detail}); emitted offline category-locked securable query without build weights.`,
        ],
      };
    }
    throw err;
  }
}
