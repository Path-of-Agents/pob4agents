// SPDX-License-Identifier: GPL-3.0-only
/**
 * `craft base-price` — what a normal (white) base costs on the live market.
 *
 * The lookup is securable-locked like every other Trade2 read, and it reports a
 * status instead of a number whenever it could not read listings: no cookie, no
 * league, offline, rate limited, or simply nothing for sale. A guessed base
 * price would silently corrupt every `craft plan --base-cost` built on top of it.
 */

import { assertRareCraftableBase } from "@pob4agents/craft";
import { priceSingleItem } from "@pob4agents/market";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import { TRADE2_LOCKED_STATUS } from "@pob4agents/schema";
import type { CliCommandContext } from "../../types.js";
import { buildNormalBaseQuery, createCliTrade2Session } from "../trade/helpers.js";

export type BasePriceStatus =
  | "ok"
  | "no-cookie"
  | "no-league"
  | "offline-blocked"
  | "rate-limited"
  | "empty"
  | "error";

export interface BasePriceReport {
  readonly status: BasePriceStatus;
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly count: number;
  readonly cheapestExalted: number | null;
  readonly medianExalted: number | null;
  readonly tradeUrl: string | null;
  readonly statusOption: typeof TRADE2_LOCKED_STATUS;
  readonly hint?: string | undefined;
  readonly degradedReason?: string | undefined;
}

export interface BasePriceOptions {
  readonly base: string;
  readonly realm: Trade2Realm;
  readonly league: string | undefined;
  readonly offline: boolean;
  readonly ctx: CliCommandContext;
}

export function statusFromDegraded(reason: string | undefined): BasePriceStatus {
  switch (reason) {
    case "missing_cookie":
      return "no-cookie";
    case "intl_session_expired":
    case "cn_session_expired":
      return "no-cookie";
    case "rate_limited":
      return "rate-limited";
    case "offline_blocked":
      return "offline-blocked";
    case "host_rejected":
    case "http_error":
      return "error";
    default:
      return "empty";
  }
}

function hintFor(status: BasePriceStatus): string | undefined {
  switch (status) {
    case "no-cookie":
      return "Set POB2_POESESSID (or POB2_CN_POESESSID for cn) in the environment, then retry.";
    case "offline-blocked":
      return "Network access is disabled; run without --offline / POB2_OFFLINE=1.";
    case "rate-limited":
      return "The trade API rate-limits this realm; wait and retry.";
    case "empty":
      return "No normal-rarity listing matched this base name in that league.";
    case "error":
      return "The trade site rejected the query; check --realm/--league and retry.";
    default:
      return undefined;
  }
}

/** Query body for normal-rarity listings of one base. */
export function basePriceQueryBody(baseName: string): Trade2QueryBody {
  assertRareCraftableBase(baseName);
  return buildNormalBaseQuery(baseName);
}

export async function runBasePriceLookup(options: BasePriceOptions): Promise<BasePriceReport> {
  assertRareCraftableBase(options.base);
  const league = (options.league ?? "").trim();
  const empty = (status: BasePriceStatus): BasePriceReport => ({
    status,
    realm: options.realm,
    league,
    count: 0,
    cheapestExalted: null,
    medianExalted: null,
    tradeUrl: null,
    statusOption: TRADE2_LOCKED_STATUS,
    ...(hintFor(status) === undefined ? {} : { hint: hintFor(status) }),
  });
  if (league.length === 0) {
    return empty("no-league");
  }
  if (options.offline) {
    return empty("offline-blocked");
  }

  try {
    const session = createCliTrade2Session(options.ctx);
    const res = await priceSingleItem({
      realm: options.realm,
      league,
      queryBody: basePriceQueryBody(options.base),
      currency: "exalted",
      offline: session.offline,
      client: session.client,
    });
    const degraded = res.degradedReason;
    if (degraded !== undefined) {
      const status = statusFromDegraded(degraded);
      return {
        ...empty(status),
        tradeUrl: res.tradeUrl,
        degradedReason: degraded,
      };
    }
    const count = res.sampleCount ?? 0;
    const cheapest = res.minPrice ?? null;
    if (count === 0 || cheapest === null) {
      return { ...empty("empty"), tradeUrl: res.tradeUrl };
    }
    return {
      status: "ok",
      realm: options.realm,
      league,
      count,
      cheapestExalted: cheapest,
      medianExalted: res.medianPrice ?? null,
      tradeUrl: res.tradeUrl,
      statusOption: TRADE2_LOCKED_STATUS,
    };
  } catch (err) {
    const status: BasePriceStatus = "error";
    return {
      ...empty(status),
      hint: `${err instanceof Error ? err.message : String(err)} — ${hintFor(status) ?? ""}`.trim(),
    };
  }
}
