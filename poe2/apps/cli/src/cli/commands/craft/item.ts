// SPDX-License-Identifier: GPL-3.0-only
import { auditBuildAffinities } from "@pob4agents/analyzer";
import {
  type AffinityCatalogIndex,
  AppError,
  EXIT_CODES,
  echoArg,
  GAME_ID,
  isRecord,
  isUnknownArray,
  normalizePoe2EquipmentSlot,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { type CraftDataStore, inspectBasePool, inspectItemText } from "@pob4agents/craft";
import { lockSecurableQuery, priceSingleItem, queryGameData } from "@pob4agents/importers";
import type { AffinityAuditResult } from "@pob4agents/schema";
import { parseRealm } from "@pob4agents/solvers";
import {
  loadAffinityCatalogAsset,
  loadCraftEngine,
  loadRuneInstillCatalog,
  loadTrade2MetaBundle,
} from "../../../assets/data_loader.js";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { pickLocalizedField, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import {
  collectRedactedTradeWarnings,
  createCliTrade2Session,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
} from "../trade/helpers.js";
import {
  formatBasePoolMarkdown,
  formatInspectMarkdown,
  serializeInspectionReport,
} from "./format.js";
import { inspectTabletWithCraftPool } from "./tablet.js";

const TABLET_CLASS_OR_BASE_RE =
  /^(?:Item Class\s*:\s*[^\r\n]*Tablet|物\s*品\s*(?:类\s*别|類\s*別|种\s*类|種\s*類)\s*[:：]\s*[^\r\n]*(?:石板|碑牌)|[^\r\n]*\b(?:Precursor\s+)?Tablet\s*$|[^\r\n]*(?:裂隙|驱灵仪式|惊悸迷雾|先祖秘藏|深渊|首领|霸主|神庙|辐照|照耀|祭祀|譫妄|探險|裂痕|頭目|總督|神廟|神殿)(?:先驱)?(?:石板|碑牌)\s*$)/im;

export function looksLikeTabletItemText(rawText: string): boolean {
  const head = rawText.split(/\r?\n/).slice(0, 8).join("\n");
  return TABLET_CLASS_OR_BASE_RE.test(head);
}

async function delegateToTabletInspect(
  ctx: CliCommandContext,
  rawText: string,
  parsed: ReturnType<typeof parseSubFlags>,
): Promise<number> {
  const explicitRealmRaw = parsed.strings.get("--realm");
  const realmRes = parseRealm(explicitRealmRaw ?? "intl");
  if (!realmRes.ok) {
    throw realmRes.error;
  }
  const metaBundle = loadTrade2MetaBundle(realmRes.value, {
    metaDir: parsed.strings.get("--meta-dir") ?? ctx.options.metaDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const inspected = inspectTabletWithCraftPool(
    ctx,
    rawText,
    metaBundle.targetMeta,
    explicitRealmRaw !== undefined ? realmRes.value : undefined,
  );

  const payload: Record<string, unknown> = {
    delegatedTo: "tablet inspect",
    realm: inspected.realm,
    baseType: inspected.baseType,
    canonicalBase: inspected.canonicalBase,
    rarity: inspected.rarity,
    uniqueName: inspected.uniqueName,
    usesRemaining: inspected.usesRemaining,
    maxUses: inspected.maxUses,
    corrupted: inspected.corrupted,
    cannotUseStandardVaalOrb: inspected.cannotUseStandardVaalOrb,
    prefixCount: inspected.prefixCount,
    suffixCount: inspected.suffixCount,
    openSlots: inspected.openSlots,
    unclassifiedModCount: inspected.unclassifiedModCount,
    overflowModCount: inspected.overflowModCount,
    mods: inspected.mods,
    synergyTags: inspected.synergyTags,
    verdict: inspected.verdict,
    weightDisclosure: inspected.weightDisclosure,
    queryPayload: inspected.queryPayload,
    tradeUrl: inspected.tradeUrl,
    ...(inspected.reverseRollAudit !== null
      ? { reverseRollAudit: inspected.reverseRollAudit }
      : {}),
  };

  let priceWarnings: string[] = [];
  if (parsed.booleans.get("--price") === true) {
    const session = createCliTrade2Session(ctx);
    const priceBook = await resolveCliCxPriceBook(ctx, metaBundle.targetMeta.league);
    const priced = await priceSingleItem({
      realm: inspected.realm,
      league: metaBundle.targetMeta.league,
      queryBody: lockSecurableQuery(inspected.queryPayload),
      currency: "exalted",
      offline: session.offline,
      priceBook,
      client: session.client,
    });
    priceWarnings = collectRedactedTradeWarnings(session, [], {
      authFallback: priced.authFallback,
      degradedReason: priced.degradedReason,
      note: priced.note,
    });
    payload.price = {
      ...priced,
      ...(priced.note !== undefined ? { note: session.authProvider.redact(priced.note) } : {}),
    };
    if (priceWarnings.length > 0) {
      payload.warnings = priceWarnings;
    }
  }

  const allWarnings = [...inspected.warnings, ...priceWarnings];
  if (allWarnings.length > 0) {
    payload.warnings = allWarnings;
  }

  const md = [
    `### PoE2 Item Inspect -> Delegated to Tablet Inspector (${inspected.canonicalBase})`,
    `- Verdict: \`${inspected.verdict}\` | Uses: ${inspected.usesRemaining}/${inspected.maxUses} | Trade2 (securable): ${inspected.tradeUrl}`,
    `- ${inspected.weightDisclosure}`,
    ...allWarnings.map((w) => `- [warning] ${w}`),
  ].join("\n");
  return emitCommandOutput(ctx, payload, md);
}

function formatLiveUniquesMarkdown(
  res: Readonly<Record<string, unknown>>,
  canonSlot: string,
  lang: string,
): string {
  const results: readonly unknown[] = isUnknownArray(res.results) ? res.results : [];
  const lines = [
    `### PoE2 Live Unique Ranking — ${canonSlot} (stat=${readStringOr(res, "stat", "CombinedDPS")}, top ${results.length})`,
  ];
  for (const row of results.slice(0, 15)) {
    if (!isRecord(row)) continue;
    const uName = pickLocalizedField(row, ["nameZh"], ["name"], lang, "?");
    const uBase = pickLocalizedField(row, ["baseNameZh"], ["baseName"], lang, "");
    lines.push(`- ${uName} (${uBase}) | dStat=${readNumberOr(row, "deltaStatPct", 0).toFixed(2)}%`);
  }
  return lines.join("\n");
}

function formatAblationMarkdown(res: Readonly<Record<string, unknown>>, lang = "en"): string {
  const rows: readonly unknown[] = isUnknownArray(res.ablations) ? res.ablations : [];
  const itemName = pickLocalizedField(res, ["itemNameZh"], ["itemName"], lang);
  const lines = [
    `### PoE2 Affix Ablation (#37) — [${readStringOr(res, "slot")}] ${itemName}`,
    `- Mode: \`${readStringOr(res, "evaluationMode")}\` | Baseline DPS=${readNumberOr(res, "baselineDps", 0).toFixed(1)} | EHP=${readNumberOr(res, "baselineEhp", 0).toFixed(1)} | Affixes=${rows.length}`,
  ];
  for (const row of rows.slice(0, 12)) {
    if (!isRecord(row)) continue;
    const lb = row.isLoadBearing === true ? " [LOAD-BEARING]" : "";
    lines.push(
      `- #${readNumberOr(row, "rank", 0)} (${readStringOr(row, "section")}) ${readStringOr(row, "affixLine")} -> dDPS ${readNumberOr(row, "marginalDpsPct", 0).toFixed(2)}% | dEHP ${readNumberOr(row, "marginalEhpPct", 0).toFixed(2)}%${lb}`,
    );
  }
  return lines.join("\n");
}

async function computeLiveBuildAffinityAudit(
  ctx: CliCommandContext,
  target: string,
  craftStore: CraftDataStore,
  affinityCatalog: AffinityCatalogIndex | undefined,
): Promise<AffinityAuditResult | null> {
  if (affinityCatalog === undefined) {
    return null;
  }
  try {
    const rpcOpts = { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform };
    const allItemsRes = await callDaemon("items", { target, include_raw: true }, rpcOpts);
    const slots = isUnknownArray(allItemsRes.slots) ? allItemsRes.slots : [];
    const items = isUnknownArray(allItemsRes.items) ? allItemsRes.items : [];
    const byId = new Map<number, Readonly<Record<string, unknown>>>();
    for (const it of items) {
      if (!isRecord(it)) continue;
      const id = Math.trunc(readNumberOr(it, "id", 0));
      if (id > 0) byId.set(id, it);
    }
    const equippedItems: Array<{
      readonly slotName: string;
      readonly itemName: string;
      readonly baseName: string;
      readonly nameZh?: string | undefined;
      readonly rarity: string;
      readonly type: string;
      readonly rawText: string;
      readonly shown?: boolean | undefined;
    }> = [];
    for (const sl of slots) {
      if (!isRecord(sl) || sl.inactive === true || sl.shown === false) continue;
      const slotName = readStringOr(sl, "name").trim();
      const selId = Math.trunc(
        readNumberOr(sl, "selItemId", 0) ||
          readNumberOr(sl, "selectedId", 0) ||
          readNumberOr(sl, "itemId", 0),
      );
      if (slotName.length === 0 || selId <= 0) continue;
      const meta = byId.get(selId);
      if (meta === undefined) continue;
      const nameZh = readStringOr(meta, "nameZh").trim() || undefined;
      const shown = typeof sl.shown === "boolean" ? sl.shown : undefined;
      equippedItems.push({
        slotName,
        itemName: readStringOr(meta, "name") || readStringOr(meta, "baseName") || `Item #${selId}`,
        baseName: readStringOr(meta, "baseName"),
        ...(nameZh !== undefined ? { nameZh } : {}),
        rarity: readStringOr(meta, "rarity"),
        type: readStringOr(meta, "type"),
        rawText: readStringOr(meta, "raw"),
        ...(shown !== undefined ? { shown } : {}),
      });
    }
    let skillGroups: readonly Readonly<Record<string, unknown>>[] | undefined;
    try {
      const skRes = await callDaemon("skills", { target }, rpcOpts);
      if (isUnknownArray(skRes.groups)) {
        skillGroups = skRes.groups.filter((g): g is Record<string, unknown> => isRecord(g));
      }
    } catch {
      skillGroups = undefined;
    }
    let treePayload: Readonly<Record<string, unknown>> | undefined;
    try {
      treePayload = await callDaemon("tree", { target }, rpcOpts);
    } catch {
      treePayload = undefined;
    }
    return auditBuildAffinities({
      equippedItems,
      skillGroups,
      treePayload,
      affinityCatalog,
      craftStore,
    });
  } catch {
    return null;
  }
}

async function handleItemInspect(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--clipboard", "--ablate", "--no-implicits", "--price"],
      strings: [
        "--slot",
        "--text",
        "--file",
        "--base",
        "--ilvl",
        "--target",
        "--realm",
        "--meta-dir",
      ],
    },
    "item inspect",
  );

  const slotArg = parsed.positionals[0];
  const slotOpt = parsed.strings.get("--slot");
  const rawSlot = slotOpt ?? slotArg;
  const textOpt = parsed.strings.get("--text");
  const fileOpt = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const baseOverride = parsed.strings.get("--base");
  const ilvlOverride = parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100 });
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const doAblate = parsed.booleans.get("--ablate") === true;

  if (doAblate) {
    if (rawSlot === undefined || rawSlot.trim().length === 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`item inspect --ablate` requires --slot <SLOT> (or positional SLOT).",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "item inspect --ablate" });
    let rawItemText: string | undefined;
    if (textOpt !== undefined || fileOpt !== undefined || useClipboard) {
      rawItemText = resolveCliInput({
        inline: textOpt,
        filePath: fileOpt,
        useClipboard,
        cwd: ctx.cwd,
        io: ctx.io,
        platform: ctx.options.platform,
        clipboardRunner: ctx.options.clipboardRunner,
      }).content;
    }
    const ablateRes = await callDaemon(
      "item_ablate",
      {
        target,
        slot: canonSlot,
        ...(rawItemText !== undefined ? { raw_item_text: rawItemText } : {}),
        include_implicits: parsed.booleans.get("--no-implicits") !== true,
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 90_000,
      },
    );
    return emitCommandOutput(
      ctx,
      ablateRes,
      formatAblationMarkdown(ablateRes, resolveDisplayLang(ctx)),
    );
  }

  let rawText: string;
  let canonSlot: string | undefined;
  let fallbackBase: string | undefined;

  if (textOpt !== undefined || fileOpt !== undefined || useClipboard) {
    rawText = resolveCliInput({
      inline: textOpt,
      filePath: fileOpt,
      useClipboard,
      cwd: ctx.cwd,
      io: ctx.io,
      platform: ctx.options.platform,
      clipboardRunner: ctx.options.clipboardRunner,
    }).content;

    if (looksLikeTabletItemText(rawText)) {
      return delegateToTabletInspect(ctx, rawText, parsed);
    }
  } else if (rawSlot !== undefined && rawSlot.trim().length > 0) {
    canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "item inspect" });
    const loaded = await callDaemon(
      "items",
      { target, slot: canonSlot, include_raw: true },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
    const itemsList: readonly unknown[] = isUnknownArray(loaded.items) ? loaded.items : [];
    const firstMeta = isRecord(itemsList[0]) ? itemsList[0] : {};
    const rawVal = readStringOr(loaded, "raw") || readStringOr(firstMeta, "raw");
    if (rawVal.trim().length === 0) {
      throw new AppError(
        "POE2-INVALID-SLOT",
        "InvalidSlot",
        `Slot '${canonSlot}' is empty in build slot '${target}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    rawText = rawVal;
    fallbackBase = readStringOr(firstMeta, "baseName") || undefined;
  } else if (baseOverride !== undefined) {
    const engine = loadCraftEngine({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const baseReport = inspectBasePool(baseOverride, engine, {
      ...(ilvlOverride !== undefined ? { ilvl: ilvlOverride } : {}),
    });
    return emitCommandOutput(ctx, { ...baseReport }, formatBasePoolMarkdown(baseReport));
  } else {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "item inspect requires --slot <SLOT>, --text <txt>, --file <path>, --clipboard, or --base <Base>.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  let socketBoundRuneNames: ReadonlySet<string> | undefined;
  try {
    socketBoundRuneNames = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    }).socketBoundNames;
  } catch {
    socketBoundRuneNames = undefined;
  }
  let affinityCatalog: AffinityCatalogIndex | undefined;
  try {
    affinityCatalog = loadAffinityCatalogAsset({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
  } catch {
    affinityCatalog = undefined;
  }
  let rep: ReturnType<typeof inspectItemText>;
  try {
    rep = inspectItemText(rawText, engine, {
      ...(baseOverride !== undefined ? { baseOverride } : {}),
      ...(ilvlOverride !== undefined ? { ilvlOverride } : {}),
      ...(socketBoundRuneNames !== undefined ? { socketBoundRuneNames } : {}),
      ...(affinityCatalog !== undefined ? { affinityCatalog } : {}),
    });
  } catch (err) {
    if (baseOverride === undefined && fallbackBase !== undefined) {
      rep = inspectItemText(rawText, engine, {
        baseOverride: fallbackBase,
        ...(ilvlOverride !== undefined ? { ilvlOverride } : {}),
        ...(socketBoundRuneNames !== undefined ? { socketBoundRuneNames } : {}),
        ...(affinityCatalog !== undefined ? { affinityCatalog } : {}),
      });
    } else {
      throw err;
    }
  }

  const liveAffinityAudit =
    canonSlot !== undefined && rep.affinities.length > 0
      ? await computeLiveBuildAffinityAudit(ctx, target, engine.store, affinityCatalog)
      : null;

  const payload: Record<string, unknown> = {
    ...serializeInspectionReport(rep),
    ...(canonSlot !== undefined ? { slot: canonSlot, targetSlot: target } : {}),
    ...(liveAffinityAudit !== null ? { affinityAudit: liveAffinityAudit } : {}),
  };
  return emitCommandOutput(ctx, payload, formatInspectMarkdown(rep, liveAffinityAudit));
}

async function handleItemDb(ctx: CliCommandContext, args: readonly string[]): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--no-sanctified", "--offline-catalog"],
      strings: [
        "--slot",
        "--search",
        "--sort",
        "--stat",
        "--limit",
        "--top",
        "--realm",
        "--target",
      ],
    },
    "item db",
  );
  const rawSlot = parsed.strings.get("--slot");
  const searchQuery = parsed.strings.get("--search") ?? parsed.positionals.join(" ").trim();
  const limit =
    parseIntFlag(parsed.strings.get("--limit") ?? parsed.strings.get("--top"), "--limit", {
      min: 1,
      max: 100,
      fallback: 15,
    }) ?? 15;
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const forceOffline = parsed.booleans.get("--offline-catalog") === true || ctx.flags.offline;

  const canTryLive =
    rawSlot !== undefined &&
    rawSlot.trim().length > 0 &&
    searchQuery.length === 0 &&
    !forceOffline &&
    readDaemonState(ctx.runtimeDir) !== null;

  if (canTryLive && rawSlot !== undefined) {
    const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "item db" });
    const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
    const sortStat = parsed.strings.get("--sort") ?? parsed.strings.get("--stat");
    const res = await callDaemon(
      "uniques",
      {
        target,
        slot: canonSlot,
        ...(sortStat !== undefined ? { stat: sortStat } : {}),
        top: limit,
        eval_sanctified: parsed.booleans.get("--no-sanctified") !== true,
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 90_000,
      },
    );
    return emitCommandOutput(
      ctx,
      res,
      formatLiveUniquesMarkdown(res, canonSlot, resolveDisplayLang(ctx)),
    );
  }

  if (
    rawSlot !== undefined &&
    rawSlot.trim().length > 0 &&
    !forceOffline &&
    searchQuery.length === 0
  ) {
    // Explicit live slot ranking requested with no running daemon -> auto-start daemon or error cleanly.
    const canonSlot = normalizePoe2EquipmentSlot(rawSlot, { command: "item db" });
    const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
    const sortStat = parsed.strings.get("--sort") ?? parsed.strings.get("--stat");
    const res = await callDaemon(
      "uniques",
      {
        target,
        slot: canonSlot,
        ...(sortStat !== undefined ? { stat: sortStat } : {}),
        top: limit,
        eval_sanctified: parsed.booleans.get("--no-sanctified") !== true,
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 90_000,
      },
    );
    return emitCommandOutput(
      ctx,
      res,
      formatLiveUniquesMarkdown(res, canonSlot, resolveDisplayLang(ctx)),
    );
  }

  const effectiveQuery = searchQuery.length > 0 ? searchQuery : (rawSlot ?? "");
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });
  const catalogRes = queryGameData("unique", effectiveQuery, {
    assetsDir: effectiveAssetsDir,
    realm,
    limit,
  });
  const payload = {
    ok: true,
    game: GAME_ID,
    mode: "offline_catalog",
    realm,
    query: effectiveQuery,
    ...(rawSlot !== undefined ? { slot: rawSlot } : {}),
    count: catalogRes.count,
    results: catalogRes.items,
    warnings: catalogRes.warnings,
  };
  const lang = resolveDisplayLang(ctx);
  const lines = [
    `### PoE2 Unique Catalog Search (query=\`${echoArg(effectiveQuery) || "*"}\`, realm=${realm}, matches=${catalogRes.count})`,
  ];
  for (const item of catalogRes.items.slice(0, 15)) {
    const uName = pickLocalizedField(item, ["nameZh"], ["name"], lang, "?");
    const uBase = pickLocalizedField(item, ["baseNameZh"], ["baseType", "baseName"], lang, "");
    lines.push(`- ${uName} (${uBase})`);
  }
  return emitCommandOutput(ctx, payload, lines.join("\n"));
}

async function handleItemGroup(ctx: CliCommandContext): Promise<number> {
  const sub = ctx.subArgs[0];
  const rest = ctx.subArgs.slice(1);
  switch (sub) {
    case "inspect":
      return handleItemInspect(ctx, rest);
    case "db":
      return handleItemDb(ctx, rest);
    default:
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        sub === undefined
          ? "Missing item subcommand. Expected one of: inspect, db."
          : `Unknown item subcommand '${echoArg(sub)}'. Expected one of: inspect, db.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
  }
}

export function registerItemCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "item",
    summary:
      "Inspect PoE2 items (--slot/--text/--file/--clipboard, #37 --ablate, auto tablet delegation) & unique ranking/catalog (item db).",
    usage: "<inspect|db> [options]",
    subcommands: [
      {
        name: "inspect",
        usage:
          "[SLOT] [--slot <S> | --text <T> | --file <F> | --clipboard] [--ablate] [--price] [--target main]",
        summary:
          "Inspect item affixes/legality, run #37 marginal affix ablation, or auto-delegate Map Device Tablets.",
      },
      {
        name: "db",
        usage: "[--slot <S>] [--search <query>] [--sort <stat>] [--limit 15] [--offline-catalog]",
        summary: "Rank PoE2 uniques against loaded build slot or search offline unique catalog.",
      },
    ],
    handler: handleItemGroup,
  });
}
