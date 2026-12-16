// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  isRecord,
  normalizePoe2EquipmentSlot,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import {
  applyTradeFilters,
  buildBasicSecurableQuery,
  type EvaluatedCandidateItem,
  extractWeightedBodyFromPobQuery,
  lockSecurableQuery,
  recommendForSlot,
} from "@pob4agents/importers";
import { TRADE2_LOCKED_STATUS, type Trade2QueryBody } from "@pob4agents/schema";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { fetchLiveSlotRedTextGateWarning, isNoBuildError } from "../live_build.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  parseOptionalTrade2CurrencyFlag,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "./helpers.js";

export async function handleTradeRecommend(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--slot",
        "--realm",
        "--league",
        "--stat",
        "--ehp-weight",
        "--budget",
        "--currency",
        "--fetch",
        "--limit",
        "--query",
        "--target",
        "--meta-dir",
      ],
    },
    "trade recommend",
  );
  const session = createCliTrade2Session(ctx);
  const rawSlot = parsed.strings.get("--slot");
  if (rawSlot === undefined || rawSlot.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade recommend requires --slot <SLOT>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "trade recommend" });
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseOptionalTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const statName = parsed.strings.get("--stat");
  const ehpWeight =
    parseFloatFlag(parsed.strings.get("--ehp-weight"), "--ehp-weight", {
      min: 0,
      fallback: 0.5,
    }) ?? 0.5;
  const fetchLimit =
    parseIntFlag(parsed.strings.get("--fetch"), "--fetch", { min: 1, max: 50, fallback: 20 }) ?? 20;
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 20, fallback: 5 }) ?? 5;
  const explicitTarget = parsed.strings.get("--target");
  const target = resolveTargetSlot(explicitTarget, ctx.env);

  const queryRaw = parsed.strings.get("--query");
  let baseQuery: Trade2QueryBody;
  let daemonAvailable = false;

  if (queryRaw !== undefined) {
    baseQuery = lockSecurableQuery(parseJsonOrFile(queryRaw, ctx.cwd));
  } else if (readDaemonState(ctx.runtimeDir) !== null) {
    try {
      const gen = await callDaemon(
        "rpc",
        {
          target,
          method: "trade_generate_query",
          params: { slotName: canonSlot, league, stat: statName, ehpWeight },
          ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        },
        {
          runtimeDir: ctx.runtimeDir,
          env: ctx.env,
          platform: ctx.options.platform,
          autoStart: false,
          timeoutMs: 120_000,
        },
      );
      const qJson = readStringOr(gen, "queryJson");
      if (qJson.length > 0) {
        const parsedQuery: unknown = JSON.parse(qJson);
        baseQuery = extractWeightedBodyFromPobQuery(parsedQuery, { maxFilters: 35 });
        daemonAvailable = true;
      } else {
        baseQuery = buildBasicSecurableQuery({ slot: canonSlot });
        daemonAvailable = false;
      }
    } catch (err) {
      if (explicitTarget !== undefined && isNoBuildError(err)) {
        throw err;
      }
      baseQuery = buildBasicSecurableQuery({ slot: canonSlot });
    }
  } else {
    baseQuery = buildBasicSecurableQuery({ slot: canonSlot });
  }

  const finalQuery = applyTradeFilters(baseQuery, { budget, currency });
  const evaluateItems = daemonAvailable
    ? async (
        items: ReadonlyArray<{ readonly id: string; readonly itemText: string }>,
      ): Promise<readonly EvaluatedCandidateItem[]> => {
        const res = await callDaemon(
          "rpc",
          {
            target,
            method: "trade_eval_items",
            params: { slotName: canonSlot, stat: statName, ehpWeight, items },
          },
          {
            runtimeDir: ctx.runtimeDir,
            env: ctx.env,
            platform: ctx.options.platform,
            autoStart: false,
            timeoutMs: 120_000,
          },
        );
        const rows = Array.isArray(res.results) ? res.results : [];
        return rows.map((r, idx): EvaluatedCandidateItem => {
          const rec = isRecord(r) ? r : {};
          return {
            id: readStringOr(rec, "id") || items[idx]?.id || String(idx),
            valid: rec.valid === true,
            reason: readStringOr(rec, "reason"),
            scoreDelta: readOptionalNumber(rec, "scoreDelta") ?? 0,
            dpsPct: readOptionalNumber(rec, "dpsPct") ?? null,
            ehpPct: readOptionalNumber(rec, "ehpPct") ?? null,
          };
        });
      }
    : undefined;

  const priceBook = await resolveCliCxPriceBook(ctx, league);
  const rec = await recommendForSlot({
    slot: canonSlot,
    realm,
    league,
    queryBody: finalQuery,
    fetchLimit,
    limit,
    offline: session.offline,
    priceBook,
    client: session.client,
    ...(evaluateItems !== undefined ? { evaluateItems } : {}),
  });
  const safeWarnings = collectRedactedTradeWarnings(session, rec.warnings, {
    authFallback: rec.authFallback,
    degradedReason: rec.degradedReason,
  });
  const redTextGateWarning = await fetchLiveSlotRedTextGateWarning(ctx, target);
  if (redTextGateWarning !== null && !safeWarnings.includes(redTextGateWarning)) {
    safeWarnings.push(redTextGateWarning);
  }
  const payload = {
    ...rec,
    cxSource: priceBook.sourceSummary,
    statusOption: TRADE2_LOCKED_STATUS,
    warnings: safeWarnings,
  };
  const queriedAt = new Date().toISOString();
  const md = [
    `### PoE2 Trade2 Upgrades — ${rec.slot} (${rec.tier} | realm=${rec.realm} | authTier=${rec.authTier})`,
    `- Total: ${rec.total ?? "N/A"} | Evaluated: ${rec.evaluated} | Upgrades: ${rec.upgrades}`,
    `- URL: ${rec.searchUrl ?? rec.tradeUrl}`,
    `- Snapshot: ${queriedAt} (live point-in-time; do not cache or reuse)`,
    ...safeWarnings.map((w) => `- [warning] ${w}`),
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}
