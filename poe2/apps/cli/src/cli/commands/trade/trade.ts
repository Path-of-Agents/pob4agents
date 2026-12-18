// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  normalizePoe2EquipmentSlot,
} from "@pob4agents/core";
import {
  applyTradeFilters,
  buildBasicSecurableQuery,
  buildKnownRageUniqueTradeWarning,
  buildTrade2Shortlink,
  filterDarknessConflictingTradeQuery,
  lockSecurableQuery,
  parseItemTextToSecurableQuery,
  priceSingleItem,
} from "@pob4agents/importers";
import { TRADE2_LOCKED_STATUS, type Trade2QueryBody } from "@pob4agents/schema";
import { inspectTablet, parseRealm } from "@pob4agents/solvers";
import { loadTrade2MetaBundle, parseJsonOrFile } from "../../../assets/data_loader.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { looksLikeTabletItemText } from "../craft/item.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  localizeCliTrade2Query,
  parseOptionalTrade2CurrencyFlag,
  parseTrade2CurrencyFlag,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "./helpers.js";
import { handleTradeRecommend } from "./recommend.js";
import { handleTradeAppraise, handleTradeShoppingList } from "./shopping.js";
import { detectLiveDarknessTradeContext, resolveSlotSecurableQuery } from "./slot_query.js";
import { applyCliStatFilters, handleTradeStats, loadCliTrade2MetaBundle } from "./stats.js";

async function handleTradeLink(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--no-check", "--no-slot-mods", "--include-rage"],
      multiples: ["--stat-filter"],
      strings: [
        "--slot",
        "--realm",
        "--league",
        "--stat",
        "--stat-group",
        "--stat-min-match",
        "--ehp-weight",
        "--budget",
        "--currency",
        "--max-filters",
        "--min-weight",
        "--max-level",
        "--type",
        "--name",
        "--query",
        "--target",
        "--meta-dir",
      ],
    },
    "trade link",
  );
  const session = createCliTrade2Session(ctx);
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseOptionalTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const maxFilters =
    parseIntFlag(parsed.strings.get("--max-filters"), "--max-filters", {
      min: 1,
      max: 35,
      fallback: 20,
    }) ?? 20;
  const minWeight = parseFloatFlag(parsed.strings.get("--min-weight"), "--min-weight", { min: 0 });
  const ehpWeight =
    parseFloatFlag(parsed.strings.get("--ehp-weight"), "--ehp-weight", {
      min: 0,
      fallback: 0.5,
    }) ?? 0.5;
  const maxLevel = parseIntFlag(parsed.strings.get("--max-level"), "--max-level", {
    min: 1,
    max: 100,
  });

  const rawSlot = parsed.strings.get("--slot");
  const canonSlot =
    rawSlot !== undefined && rawSlot.trim().length > 0
      ? normalizePoe2EquipmentSlot(rawSlot, { command: "trade link" })
      : undefined;
  const queryRaw = parsed.strings.get("--query");
  const typeRaw = parsed.strings.get("--type");
  const nameRaw = parsed.strings.get("--name");
  const rawStatFilters = parsed.multiples.get("--stat-filter") ?? [];
  const metaDir = parsed.strings.get("--meta-dir");
  const includeSlotMods = parsed.booleans.get("--no-slot-mods") !== true;
  const includeRage = parsed.booleans.get("--include-rage") === true;

  if (
    canonSlot === undefined &&
    queryRaw === undefined &&
    typeRaw === undefined &&
    nameRaw === undefined &&
    rawStatFilters.length === 0
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade link requires --slot <SLOT>, --type <Base>, --name <Unique>, --query <json|@file>, or --stat-filter <spec>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let body: Trade2QueryBody;
  let weights: readonly unknown[] = [];
  let statName: string | undefined = parsed.strings.get("--stat");
  let equippedItem: string | null = null;
  const warnings: string[] = [];

  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const darknessCtx = await detectLiveDarknessTradeContext(ctx, target);

  if (queryRaw !== undefined) {
    const rawLocked = lockSecurableQuery(parseJsonOrFile(queryRaw, ctx.cwd));
    if (darknessCtx.active) {
      const guarded = filterDarknessConflictingTradeQuery(rawLocked, [], { includeRage });
      body = guarded.query;
      warnings.push(...guarded.warnings);
    } else {
      body = rawLocked;
    }
  } else if (canonSlot !== undefined && typeRaw === undefined && nameRaw === undefined) {
    const resolved = await resolveSlotSecurableQuery(ctx, {
      canonSlot,
      league,
      target,
      statName,
      ehpWeight,
      maxFilters,
      minWeight,
      includeSlotMods,
      includeRage,
      darknessCtx,
      loadStatCatalog: async () =>
        (await loadCliTrade2MetaBundle(ctx, session, realm, metaDir)).statCatalog,
    });
    body = resolved.body;
    weights = resolved.weights;
    statName = resolved.statName;
    equippedItem = resolved.equippedItem;
    warnings.push(...resolved.warnings);
  } else {
    body = buildBasicSecurableQuery({ slot: canonSlot, type: typeRaw, name: nameRaw });
    if (darknessCtx.active) {
      const uniqueWarn = buildKnownRageUniqueTradeWarning(nameRaw, darknessCtx.currentStr);
      if (uniqueWarn !== null) {
        warnings.push(uniqueWarn);
      }
    }
  }

  const withStats = await applyCliStatFilters(ctx, session, body, {
    realm,
    rawStatFilters,
    rawStatGroup: parsed.strings.get("--stat-group"),
    rawStatMinMatch: parsed.strings.get("--stat-min-match"),
    explicitMetaDir: metaDir,
  });
  const filtered = applyTradeFilters(withStats, { budget, currency, maxLevel });
  const localized = await localizeCliTrade2Query(ctx, session, realm, filtered, metaDir);
  warnings.push(...localized.warnings);
  const link = buildTrade2Shortlink(realm, league, localized.query);
  const authTier = session.client.getAuthTier(realm);

  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    tier: "L0",
    realm,
    league,
    authTier,
    statusOption: TRADE2_LOCKED_STATUS,
    ...(canonSlot !== undefined ? { slot: canonSlot } : {}),
    ...(statName !== undefined ? { stat: statName } : {}),
    ehpWeight,
    equippedItem,
    minWeight: minWeight ?? null,
    weights,
    format: link.format,
    url: link.url,
    tradeUrl: link.url,
    body: link.queryPayload,
    queryPayload: link.queryPayload,
    warnings,
  };
  const md = [
    `### PoE2 Instant Buyout Trade2 Link (${realm} | ${league} | status=securable)`,
    ...(canonSlot !== undefined ? [`- Slot: ${canonSlot} | authTier=\`${authTier}\``] : []),
    `- URL: ${link.url}`,
    ...warnings.map((w) => `- [warning] ${w}`),
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}

async function handleTradeSearch(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--no-slot-mods", "--include-rage"],
      multiples: ["--stat-filter"],
      strings: [
        "--query",
        "--type",
        "--name",
        "--slot",
        "--realm",
        "--league",
        "--stat",
        "--stat-group",
        "--stat-min-match",
        "--ehp-weight",
        "--max-filters",
        "--min-weight",
        "--budget",
        "--currency",
        "--max-level",
        "--fetch",
        "--target",
        "--meta-dir",
      ],
    },
    "trade search",
  );
  const session = createCliTrade2Session(ctx);
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseOptionalTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const maxFilters =
    parseIntFlag(parsed.strings.get("--max-filters"), "--max-filters", {
      min: 1,
      max: 35,
      fallback: 20,
    }) ?? 20;
  const minWeight = parseFloatFlag(parsed.strings.get("--min-weight"), "--min-weight", { min: 0 });
  const ehpWeight =
    parseFloatFlag(parsed.strings.get("--ehp-weight"), "--ehp-weight", {
      min: 0,
      fallback: 0.5,
    }) ?? 0.5;
  const maxLevel = parseIntFlag(parsed.strings.get("--max-level"), "--max-level", {
    min: 1,
    max: 100,
  });
  const fetchLimit =
    parseIntFlag(parsed.strings.get("--fetch"), "--fetch", { min: 0, max: 50, fallback: 10 }) ?? 10;

  const queryRaw = parsed.strings.get("--query");
  const rawSlot = parsed.strings.get("--slot");
  const canonSlot =
    rawSlot !== undefined && rawSlot.trim().length > 0
      ? normalizePoe2EquipmentSlot(rawSlot, { command: "trade search" })
      : undefined;
  const typeRaw = parsed.strings.get("--type");
  const nameRaw = parsed.strings.get("--name");
  const rawStatFilters = parsed.multiples.get("--stat-filter") ?? [];
  const metaDir = parsed.strings.get("--meta-dir");
  const includeSlotMods = parsed.booleans.get("--no-slot-mods") !== true;
  const includeRage = parsed.booleans.get("--include-rage") === true;

  if (
    queryRaw === undefined &&
    canonSlot === undefined &&
    typeRaw === undefined &&
    nameRaw === undefined &&
    rawStatFilters.length === 0
  ) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade search requires --query <json|@file>, --type <Base>, --name <Unique>, --slot <SLOT>, or --stat-filter <spec>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  let baseQuery: Trade2QueryBody;
  const slotWarnings: string[] = [];
  const searchTarget = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const searchDarknessCtx = await detectLiveDarknessTradeContext(ctx, searchTarget);
  if (queryRaw !== undefined) {
    const rawLocked = lockSecurableQuery(parseJsonOrFile(queryRaw, ctx.cwd));
    if (searchDarknessCtx.active) {
      const guarded = filterDarknessConflictingTradeQuery(rawLocked, [], { includeRage });
      baseQuery = guarded.query;
      slotWarnings.push(...guarded.warnings);
    } else {
      baseQuery = rawLocked;
    }
  } else if (canonSlot !== undefined && typeRaw === undefined && nameRaw === undefined) {
    const resolved = await resolveSlotSecurableQuery(ctx, {
      canonSlot,
      league,
      target: searchTarget,
      statName: parsed.strings.get("--stat"),
      ehpWeight,
      maxFilters,
      minWeight,
      includeSlotMods,
      includeRage,
      darknessCtx: searchDarknessCtx,
      loadStatCatalog: async () =>
        (await loadCliTrade2MetaBundle(ctx, session, realm, metaDir)).statCatalog,
    });
    baseQuery = resolved.body;
    slotWarnings.push(...resolved.warnings);
  } else {
    baseQuery = buildBasicSecurableQuery({ slot: canonSlot, type: typeRaw, name: nameRaw });
    if (searchDarknessCtx.active) {
      const uniqueWarn = buildKnownRageUniqueTradeWarning(nameRaw, searchDarknessCtx.currentStr);
      if (uniqueWarn !== null) {
        slotWarnings.push(uniqueWarn);
      }
    }
  }
  const withStats = await applyCliStatFilters(ctx, session, baseQuery, {
    realm,
    rawStatFilters,
    rawStatGroup: parsed.strings.get("--stat-group"),
    rawStatMinMatch: parsed.strings.get("--stat-min-match"),
    explicitMetaDir: metaDir,
  });
  const filteredQuery = applyTradeFilters(withStats, { budget, currency, maxLevel });
  const localized = await localizeCliTrade2Query(ctx, session, realm, filteredQuery, metaDir);

  const priceBook = await resolveCliCxPriceBook(ctx, league);
  const res = await session.client.search({
    realm,
    league,
    queryBody: localized.query,
    fetchLimit,
    offline: session.offline,
    priceBook,
  });
  const safeWarnings = collectRedactedTradeWarnings(
    session,
    [...slotWarnings, ...localized.warnings, ...res.warnings],
    {
      authFallback: res.authFallback,
      degradedReason: res.degradedReason,
    },
  );
  const payload = {
    ...res,
    cxSource: priceBook.sourceSummary,
    warnings: safeWarnings,
  };
  const md = [
    `### PoE2 Trade2 Search (${res.tier} | realm=${res.realm} | league=${res.league} | authTier=${res.authTier})`,
    `- Total: ${res.total ?? "N/A"} | Fetched: ${res.listings.length} (${res.distinctAccounts} distinct accounts) | Fallback=${res.authFallback}`,
    `- URL: ${res.searchUrl ?? res.tradeUrl}`,
    ...safeWarnings.map((w) => `- [warning] ${w}`),
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}

async function handleTradePrice(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--clipboard"],
      strings: [
        "--text",
        "--file",
        "--query",
        "--type",
        "--name",
        "--realm",
        "--league",
        "--currency",
        "--fetch",
        "--meta-dir",
      ],
    },
    "trade price",
  );
  const session = createCliTrade2Session(ctx);
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const fetchLimit =
    parseIntFlag(parsed.strings.get("--fetch"), "--fetch", { min: 1, max: 10, fallback: 10 }) ?? 10;

  const textOpt = parsed.strings.get("--text") ?? parsed.positionals[0];
  const fileOpt = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const queryRaw = parsed.strings.get("--query");
  const typeRaw = parsed.strings.get("--type");
  const nameRaw = parsed.strings.get("--name");

  let queryBody: Trade2QueryBody;
  if (queryRaw !== undefined) {
    queryBody = lockSecurableQuery(parseJsonOrFile(queryRaw, ctx.cwd));
  } else if (textOpt !== undefined || fileOpt !== undefined || useClipboard) {
    const rawText = resolveCliInput({
      inline: textOpt,
      filePath: fileOpt,
      useClipboard,
      cwd: ctx.cwd,
      io: ctx.io,
      platform: ctx.options.platform,
      clipboardRunner: ctx.options.clipboardRunner,
    }).content;
    if (looksLikeTabletItemText(rawText)) {
      const rRes = parseRealm(realm);
      const bundle = loadTrade2MetaBundle(rRes.ok ? rRes.value : "intl", {
        metaDir: parsed.strings.get("--meta-dir") ?? ctx.options.metaDir,
        cwd: ctx.cwd,
        env: ctx.env,
      });
      const tab = inspectTablet({ text: rawText, targetMeta: bundle.targetMeta, realm });
      queryBody = lockSecurableQuery(tab.queryPayload);
    } else {
      queryBody = parseItemTextToSecurableQuery(rawText);
    }
  } else if (typeRaw !== undefined || nameRaw !== undefined) {
    queryBody = buildBasicSecurableQuery({ type: typeRaw, name: nameRaw });
  } else {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade price requires --text, --file, --clipboard, --query, --type, or --name.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const localized = await localizeCliTrade2Query(
    ctx,
    session,
    realm,
    queryBody,
    parsed.strings.get("--meta-dir"),
  );
  const priceBook = await resolveCliCxPriceBook(ctx, league);
  const res = await priceSingleItem({
    realm,
    league,
    queryBody: localized.query,
    currency,
    fetchLimit,
    offline: session.offline,
    priceBook,
    client: session.client,
  });
  const safeWarnings = collectRedactedTradeWarnings(session, localized.warnings, {
    authFallback: res.authFallback,
    degradedReason: res.degradedReason,
    note: res.note,
  });
  const payload = {
    ok: true,
    game: GAME_ID,
    realm,
    league,
    statusOption: TRADE2_LOCKED_STATUS,
    cxSource: priceBook.sourceSummary,
    ...res,
    ...(res.note !== undefined ? { note: session.authProvider.redact(res.note) } : {}),
    warnings: safeWarnings,
  };
  const md = [
    `### PoE2 Single-Item Securable Price (${res.tier} | realm=${realm} | authTier=${res.authTier ?? "none"})`,
    `- Median: ${res.medianPrice ?? "N/A"} | Floor: ${res.minPrice ?? "N/A"} | Samples: ${res.sampleCount ?? 0}`,
    `- URL: ${res.tradeUrl}`,
    ...safeWarnings.map((w) => `- [warning] ${w}`),
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}

async function handleTradeGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "stats":
      return handleTradeStats(ctx, rest);
    case "link":
      return handleTradeLink(ctx, rest);
    case "shopping-list":
      return handleTradeShoppingList(ctx, rest);
    case "appraise":
      return handleTradeAppraise(ctx, rest);
    case "search":
      return handleTradeSearch(ctx, rest);
    case "price":
      return handleTradePrice(ctx, rest);
    case "recommend":
      return handleTradeRecommend(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing trade subcommand. Expected one of: stats, link, shopping-list, appraise, search, price, recommend."
          : `Unknown trade subcommand '${echoArg(sub)}'. Expected one of: stats, link, shopping-list, appraise, search, price, recommend.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerTradeCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "trade",
    summary:
      "PoE2 Instant Buyout (securable-locked) Trade2 suite: stats, link, shopping-list, appraise, search, price, recommend.",
    usage: "<stats|link|shopping-list|appraise|search|price|recommend> [options]",
    subcommands: [
      {
        name: "stats",
        usage:
          "<query> [--realm intl|tw|cn] [--type explicit|implicit|enchant|...] [--compound-only] [--all-types] [--limit 20] [--meta-dir <dir>]",
        summary:
          "Search Trade2 stat IDs (scalar, stat|option compound IDs, and value.option entries).",
      },
      {
        name: "link",
        usage:
          "(--slot <S> | --type <B> | --name <U> | --query <json|@file> | --stat-filter <spec>) [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--realm intl|tw|cn] [--league <L>] [--budget <N>] [--currency any|exalted|chaos|divine]",
        summary: "Generate Instant Buyout (securable) Trade2 weighted or slot shortlink.",
      },
      {
        name: "shopping-list",
        usage:
          "[--realm intl|tw|cn] [--league <L>] [--currency exalted|chaos|divine] [--max-level N] [--build-file <json>]",
        summary:
          "Zero-quota L0 build shopping list with stripped runes/emotions (0 Search API calls).",
      },
      {
        name: "appraise",
        usage:
          "[--realm intl|tw|cn] [--league <L>] [--currency exalted|chaos|divine] [--build-file <json>]",
        summary: "Zero-quota L0 build cost appraisal (consumables + uniques + rare links).",
      },
      {
        name: "search",
        usage:
          "(--query <json|@file> | --type <B> | --name <U> | --slot <S> | --stat-filter <spec>) [--stat-filter <spec>]... [--stat-group and|count|not] [--stat-min-match N] [--no-slot-mods] [--realm intl|tw|cn] [--budget <N>] [--currency any|exalted|chaos|divine] [--target <slot>] [--fetch 10]",
        summary: "Dual-mode Auth/Guest L1 securable Trade2 search with graceful L0 degradation.",
      },
      {
        name: "price",
        usage:
          "(--text <T> | --file <F> | --clipboard | --query <json> | --type <B>) [--realm intl|tw|cn]",
        summary: "Single-item L1 securable pricing (1 Search + 1 Fetch <= 10 listings).",
      },
      {
        name: "recommend",
        usage:
          "--slot <S> [--realm intl|tw|cn] [--budget <N>] [--currency any|exalted|chaos|divine] [--fetch 20] [--limit 5] [--target main]",
        summary: "Recommend PoB2-evaluated Instant Buyout upgrades for an equipped slot.",
      },
    ],
    handler: handleTradeGroup,
  });
}
