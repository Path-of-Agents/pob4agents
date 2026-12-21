// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalNumber } from "@pob4agents/core";
import { type SearchSpecialJewelsResult, searchSpecialJewelsLive } from "@pob4agents/market";
import type {
  SpecialJewelTradeDescriptor,
  SpecialJewelTradeFilterInput,
} from "@pob4agents/market/pure";
import { TRADE2_LOCKED_STATUS, type Trade2Currency, type Trade2Realm } from "@pob4agents/schema";
import { loadTrade2MetaBundle } from "../../../assets/data_loader.js";
import type { CliCommandContext } from "../../types.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  resolveCliCxPriceBook,
} from "../trade/helpers.js";

function readOptionalStr(obj: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const v = obj[key];
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function parseStatFilters(raw: unknown): SpecialJewelTradeFilterInput[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: SpecialJewelTradeFilterInput[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = readOptionalStr(item, "id");
    if (id === undefined) continue;
    const label = readOptionalStr(item, "label");
    let valueObj:
      | {
          readonly min?: number | undefined;
          readonly max?: number | undefined;
          readonly option?: string | number | undefined;
        }
      | undefined;
    if (isRecord(item.value)) {
      const min = readOptionalNumber(item.value, "min");
      const max = readOptionalNumber(item.value, "max");
      const optRaw = item.value.option;
      const option =
        typeof optRaw === "string" || (typeof optRaw === "number" && Number.isFinite(optRaw))
          ? optRaw
          : undefined;
      if (min !== undefined || max !== undefined || option !== undefined) {
        valueObj = {
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(option !== undefined ? { option } : {}),
        };
      }
    }
    out.push({
      id,
      ...(label !== undefined ? { label } : {}),
      ...(valueObj !== undefined ? { value: valueObj } : {}),
    });
  }
  return out;
}

function parseDescriptorRecord(
  rec: Readonly<Record<string, unknown>>,
  fallbackMeta?: Readonly<Record<string, unknown>>,
): SpecialJewelTradeDescriptor | null {
  const uniqueName = readOptionalStr(rec, "uniqueName");
  const baseType = readOptionalStr(rec, "baseType");
  const statFilters = parseStatFilters(rec.statFilters);
  if (uniqueName === undefined && baseType === undefined && statFilters.length === 0) {
    return null;
  }
  const jewelFamily =
    readOptionalStr(rec, "jewelFamily") ??
    (fallbackMeta !== undefined ? readOptionalStr(fallbackMeta, "jewelFamily") : undefined);
  const anchorName =
    readOptionalStr(rec, "anchorName") ??
    (fallbackMeta !== undefined ? readOptionalStr(fallbackMeta, "anchorName") : undefined);
  const sockVal =
    readOptionalNumber(rec, "socketNodeId") ??
    (fallbackMeta !== undefined ? readOptionalNumber(fallbackMeta, "socketNodeId") : undefined);
  const minMatch = readOptionalNumber(rec, "minMatch");
  return {
    ...(jewelFamily !== undefined ? { jewelFamily } : {}),
    ...(uniqueName !== undefined ? { uniqueName } : {}),
    ...(baseType !== undefined ? { baseType } : {}),
    statDomain: "explicit",
    statFilters,
    ...(minMatch !== undefined ? { minMatch: Math.trunc(minMatch) } : {}),
    ...(sockVal !== undefined ? { socketNodeId: Math.trunc(sockVal) } : { socketNodeId: null }),
    ...(anchorName !== undefined ? { anchorName } : {}),
  };
}

export function extractJewelTradeDescriptors(
  radarRes: Readonly<Record<string, unknown>>,
  maxCount = 8,
): SpecialJewelTradeDescriptor[] {
  const out: SpecialJewelTradeDescriptor[] = [];
  if (Array.isArray(radarRes.tradeDescriptors)) {
    for (const rawDesc of radarRes.tradeDescriptors) {
      if (!isRecord(rawDesc)) continue;
      const parsed = parseDescriptorRecord(rawDesc);
      if (parsed !== null) {
        out.push(parsed);
      }
      if (out.length >= maxCount) {
        return out;
      }
    }
  }
  if (out.length > 0) {
    return out;
  }
  if (Array.isArray(radarRes.candidates)) {
    for (const cand of radarRes.candidates) {
      if (!isRecord(cand) || !isRecord(cand.tradeQuery)) continue;
      const parsed = parseDescriptorRecord(cand.tradeQuery, cand);
      if (parsed !== null) {
        out.push(parsed);
      }
      if (out.length >= maxCount) {
        break;
      }
    }
  }
  return out;
}

export interface RunJewelRadarTradeOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly budget?: number | undefined;
  readonly currency?: Trade2Currency | undefined;
  readonly fetchLimit?: number | undefined;
  readonly maxDescriptors?: number | undefined;
  readonly metaDir?: string | undefined;
}

export interface JewelRadarTradeAttachment {
  readonly statusOption: typeof TRADE2_LOCKED_STATUS;
  readonly cxSource: string;
  readonly report: SearchSpecialJewelsResult;
  readonly warnings: readonly string[];
}

export function collectKnownTrade2StatIds(
  ...idCollections: readonly Iterable<string>[]
): Set<string> {
  const ids = new Set<string>();
  for (const collection of idCollections) {
    for (const id of collection) {
      ids.add(id);
      const pipeIdx = id.indexOf("|");
      if (pipeIdx > 0) {
        ids.add(id.slice(0, pipeIdx));
      }
    }
  }
  return ids;
}

export async function runJewelRadarTradeSearch(
  ctx: CliCommandContext,
  radarRes: Readonly<Record<string, unknown>>,
  options: RunJewelRadarTradeOptions,
): Promise<JewelRadarTradeAttachment> {
  const session = createCliTrade2Session(ctx);
  const priceBook = await resolveCliCxPriceBook(ctx, options.league, options.realm);
  const descriptors = extractJewelTradeDescriptors(radarRes, options.maxDescriptors ?? 8);
  let knownStatIds: ReadonlySet<string> | undefined;
  try {
    const bundle = loadTrade2MetaBundle(options.realm, {
      assetsDir: ctx.options.assetsDir,
      metaDir: options.metaDir ?? ctx.options.metaDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const ids = collectKnownTrade2StatIds(
      bundle.targetMeta.explicitById.keys(),
      bundle.intlMeta.explicitById.keys(),
    );
    if (ids.size > 0) {
      knownStatIds = ids;
    }
  } catch {
    // Optional pre-flight 1.0 stat-ID drift guard; live HTTP 400 fallback still applies.
  }
  const report = await searchSpecialJewelsLive(descriptors, {
    realm: options.realm,
    league: options.league,
    offline: session.offline,
    budget: options.budget,
    currency: options.currency,
    fetchLimit: options.fetchLimit,
    priceBook,
    knownStatIds,
    client: session.client,
  });

  const anyFallback = report.results.some((r) => r.authFallback);
  const expiredReason = report.results.find(
    (r) => r.degradedReason === "intl_session_expired" || r.degradedReason === "cn_session_expired",
  )?.degradedReason;
  const combinedRawWarnings = [...report.warnings, ...report.results.flatMap((r) => r.warnings)];
  const safeWarnings = collectRedactedTradeWarnings(session, combinedRawWarnings, {
    authFallback: anyFallback,
    degradedReason: expiredReason,
  });

  const redactedResults = report.results.map((entry) => ({
    ...entry,
    warnings: entry.warnings.map((w) => session.authProvider.redact(w)),
  }));

  return {
    statusOption: TRADE2_LOCKED_STATUS,
    cxSource: priceBook.sourceSummary,
    report: {
      ...report,
      results: redactedResults,
      warnings: safeWarnings,
    },
    warnings: safeWarnings,
  };
}

export function formatJewelRadarTradeMarkdown(att: JewelRadarTradeAttachment): string[] {
  const rep = att.report;
  const lines = [
    `\n#### Special Jewel Trade2 (realm=${rep.realm} | league=${rep.league} | authTier=${rep.authTier} | status=${att.statusOption} | searches=${rep.totalSearchesExecuted})`,
  ];
  if (rep.results.length === 0) {
    lines.push("- No special jewel trade descriptors generated.");
  }
  for (const row of rep.results.slice(0, 10)) {
    const label = row.uniqueName ?? row.jewelFamily;
    const anchor = row.anchorName ? ` [${row.anchorName}]` : "";
    const url = row.searchUrl ?? row.tradeUrl;
    lines.push(
      `- ${label}${anchor} (${row.tier}, listings=${row.listings.length}, accounts=${row.distinctAccounts}) -> ${url}`,
    );
  }
  for (const w of att.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines;
}
