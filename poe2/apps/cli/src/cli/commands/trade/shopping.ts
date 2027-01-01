// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fetchCnPoeCurrencyBook } from "@pob4agents/atlas";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  readOptionalNumber,
  readStringOr,
} from "@pob4agents/core";
import { SQUIRE_ANTI_PRUNING_ADVISORY } from "@pob4agents/game-data";
import { buildSupportMetaLookup, getGameDataStore } from "@pob4agents/game-store";
import {
  fetchPoeNinjaUniquePrices,
  inferUniqueOverviewCategoryForSlot,
  lookupUniquePriceEx,
} from "@pob4agents/market";
import {
  type AppraiseReportResult,
  buildAppraiseReport,
  buildShoppingList,
  type CxPriceBook,
  DEFAULT_CHAOS_RATE_EX,
  DEFAULT_DIVINE_RATE_EX,
  extractCleanUniqueName,
  type GradDimEntry,
  resolveCxCanonicalKey,
  type ShoppingGemInput,
  type ShoppingItemInput,
  type ShoppingListInput,
  type ShoppingListResult,
  type TradeFocusMode,
} from "@pob4agents/market/pure";
import { createNetHttpClient } from "@pob4agents/platform";
import { loadRuneInstillCatalog, parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseFloatFlag, parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import {
  isEffectiveOffline,
  parseTrade2CurrencyFlag,
  parseTrade2RealmFlag,
  resolveCliCxPriceBook,
  resolveDefaultLeagueForRealm,
} from "./helpers.js";
import {
  extractDaemonBuildContext,
  extractLoadBearingBySlot,
  parseItemDefencesFromMetaAndRaw,
  parseLoadBearingEntry,
  parseOfflineBuildContextDoc,
} from "./shopping_context.js";
import { hasSquireInDaemonTradeResponses, hasSquireInOfflineBuildDoc } from "./squire_guard.js";

function parseFocusMode(raw: string | undefined): TradeFocusMode {
  const low = (raw ?? "balanced").trim().toLowerCase();
  if (low === "dps" || low === "balanced" || low === "ehp") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --focus '${echoArg(raw ?? "")}' (expected dps|balanced|ehp).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function normalizeItemRarity(raw: string): ShoppingItemInput["rarity"] {
  const low = raw.trim().toLowerCase();
  if (low === "unique") return "Unique";
  if (low === "rare") return "Rare";
  if (low === "magic") return "Magic";
  return "Normal";
}

function parseGradientsMap(raw: unknown): Record<string, GradDimEntry> {
  const out: Record<string, GradDimEntry> = {};
  if (!isRecord(raw)) {
    return out;
  }
  for (const [key, val] of Object.entries(raw)) {
    if (!isRecord(val)) continue;
    const relDps = readOptionalNumber(val, "relDpsPerUnit") ?? 0;
    const relEhp = readOptionalNumber(val, "relEhpPerUnit") ?? 0;
    out[key] = {
      relDpsPerUnit: relDps,
      relEhpPerUnit: relEhp,
      dStatPerUnit: readOptionalNumber(val, "dStatPerUnit"),
      dDpsPerUnit: readOptionalNumber(val, "dDpsPerUnit"),
      dEhpPerUnit: readOptionalNumber(val, "dEhpPerUnit"),
      scorePerUnit: readOptionalNumber(val, "scorePerUnit"),
    };
  }
  return out;
}

function parseOfflineItems(rawList: unknown): ShoppingItemInput[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const out: ShoppingItemInput[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const slot = readStringOr(entry, "slot").trim();
    if (slot.length === 0) continue;
    const rawText = readStringOr(entry, "rawText", readStringOr(entry, "raw", ""));
    const defencesSource = isRecord(entry.currentEquipmentDefences)
      ? entry.currentEquipmentDefences
      : entry;
    const currentEquipmentDefences = parseItemDefencesFromMetaAndRaw(defencesSource, rawText);
    const loadBearing = parseLoadBearingEntry(
      isRecord(entry.loadBearing) ? { slot, ...entry.loadBearing } : undefined,
    );
    out.push({
      slot,
      name: readStringOr(entry, "name", slot),
      baseType: readStringOr(entry, "baseType", readStringOr(entry, "baseName", "")),
      rarity: normalizeItemRarity(readStringOr(entry, "rarity", "Rare")),
      rawText,
      category: readStringOr(entry, "category") || undefined,
      levelReq: readOptionalNumber(entry, "levelReq"),
      ...(currentEquipmentDefences !== undefined ? { currentEquipmentDefences } : {}),
      ...(loadBearing !== undefined ? { loadBearing } : {}),
      cachedPriceEx: readOptionalNumber(entry, "cachedPriceEx"),
    });
  }
  return out;
}

function loadLineageGemNames(ctx: CliCommandContext): ReadonlySet<string> {
  const names = new Set<string>();
  try {
    const store = getGameDataStore({
      assetsDir: ctx.options.assetsDir,
      env: ctx.env,
    });
    const lookup = buildSupportMetaLookup(store);
    for (const [key, entry] of lookup.entries()) {
      if (entry.isLineage) {
        names.add(key);
      }
    }
  } catch {
    // Optional lineage catalog enrichment.
  }
  return names;
}

async function resolveShoppingPriceBook(
  ctx: CliCommandContext,
  league: string,
  realm: ShoppingListInput["realm"],
): Promise<CxPriceBook> {
  if (realm !== "cn") {
    return resolveCliCxPriceBook(ctx, league, realm);
  }
  const offline = isEffectiveOffline(ctx);
  const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  const client =
    ctx.options.httpTransport !== undefined
      ? createNetHttpClient({
          env: ctx.env,
          offline,
          cacheDir,
          transport: ctx.options.httpTransport,
        })
      : undefined;
  const cnBook = await fetchCnPoeCurrencyBook({
    offline,
    env: ctx.env,
    cacheDir,
    timeoutMs: 5_000,
    ...(client !== undefined ? { client } : {}),
  });
  if (cnBook.quotesByKey.size <= 1) {
    return {
      league,
      divineRateEx: cnBook.divineRateEx ?? DEFAULT_DIVINE_RATE_EX,
      chaosRateEx: cnBook.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX,
      pricesByKey: {},
      quotesByKey: {},
      sourceSummary: "offline_baseline",
      stale: false,
      hoursAggregated: [],
      warnings: cnBook.warnings,
    };
  }
  const pricesByKey: Record<string, number> = {};
  for (const [rawKey, q] of cnBook.quotesByKey.entries()) {
    if (!Number.isFinite(q.exalted) || q.exalted <= 0) continue;
    pricesByKey[rawKey] = q.exalted;
    pricesByKey[resolveCxCanonicalKey(rawKey)] = q.exalted;
    if (q.en !== undefined && q.en.trim().length > 0) {
      pricesByKey[resolveCxCanonicalKey(q.en)] = q.exalted;
    }
  }
  return {
    league,
    divineRateEx: cnBook.divineRateEx ?? DEFAULT_DIVINE_RATE_EX,
    chaosRateEx: cnBook.chaosRateEx ?? DEFAULT_CHAOS_RATE_EX,
    pricesByKey,
    quotesByKey: {},
    sourceSummary: "poecurrency_cn",
    stale: false,
    hoursAggregated: [cnBook.hourBucketTs],
    warnings: cnBook.warnings,
  };
}

function parseOfflineGems(
  rawList: unknown,
  lineageGemNames: ReadonlySet<string>,
): ShoppingGemInput[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const out: ShoppingGemInput[] = [];
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const name = readStringOr(entry, "name").trim();
    if (name.length === 0) continue;
    const skillId = readStringOr(entry, "skillId", "").trim();
    const isLineage =
      entry.isLineage === true ||
      lineageGemNames.has(name.toLowerCase()) ||
      (skillId.length > 0 && lineageGemNames.has(skillId.toLowerCase()));
    out.push({
      name,
      isSupport: entry.isSupport === true,
      level: Math.max(1, Math.trunc(readOptionalNumber(entry, "level") ?? 1)),
      levelReq: readOptionalNumber(entry, "levelReq"),
      quality: readOptionalNumber(entry, "quality"),
      isLineage,
    });
  }
  return out;
}

async function enrichItemsWithL0UniquePrices(
  ctx: CliCommandContext,
  realm: ShoppingListInput["realm"],
  league: string,
  items: readonly ShoppingItemInput[],
  priceBook: ShoppingListInput["priceBook"],
): Promise<readonly ShoppingItemInput[]> {
  if (realm !== "intl" || isEffectiveOffline(ctx)) {
    return items;
  }
  const unpricedUniques = items.filter(
    (it) => it.rarity === "Unique" && (it.cachedPriceEx === undefined || it.cachedPriceEx <= 0),
  );
  if (unpricedUniques.length === 0) {
    return items;
  }
  const categories = unpricedUniques.map((it) => inferUniqueOverviewCategoryForSlot(it.slot));
  const envCacheDir = ctx.env.POB2_CACHE_DIR?.trim();
  const cacheDir =
    envCacheDir !== undefined && envCacheDir.length > 0
      ? envCacheDir
      : path.join(ctx.runtimeDir, "cache");
  const uniquePrices = await fetchPoeNinjaUniquePrices({
    league,
    categories,
    cacheDir,
    env: ctx.env,
    offline: false,
    timeoutMs: 5_000,
    divineRateEx: priceBook?.divineRateEx,
    chaosRateEx: priceBook?.chaosRateEx,
  });
  if (uniquePrices.size === 0) {
    return items;
  }
  return items.map((it) => {
    if (it.rarity !== "Unique" || (it.cachedPriceEx !== undefined && it.cachedPriceEx > 0)) {
      return it;
    }
    const cleanName = extractCleanUniqueName(it);
    const priceEx = lookupUniquePriceEx(uniquePrices, cleanName, it.baseType);
    if (priceEx === undefined) {
      return it;
    }
    return {
      ...it,
      name: cleanName,
      cachedPriceEx: priceEx,
      cachedPriceSource: "poe_ninja_l0" as const,
    };
  });
}

function collectDaemonShoppingItems(
  itemsRes: Readonly<Record<string, unknown>>,
  loadBearingBySlot: ReadonlyMap<string, ReturnType<typeof parseLoadBearingEntry>>,
): ShoppingItemInput[] {
  const byId = new Map<number, Record<string, unknown>>();
  if (Array.isArray(itemsRes.items)) {
    for (const it of itemsRes.items) {
      if (!isRecord(it)) continue;
      const id = readOptionalNumber(it, "id");
      if (id !== undefined) {
        byId.set(Math.trunc(id), it);
      }
    }
  }
  const items: ShoppingItemInput[] = [];
  if (Array.isArray(itemsRes.slots)) {
    for (const sl of itemsRes.slots) {
      if (!isRecord(sl)) continue;
      const slotName = readStringOr(sl, "name", readStringOr(sl, "slot", "")).trim();
      const selId =
        readOptionalNumber(sl, "selItemId") ??
        readOptionalNumber(sl, "selectedId") ??
        readOptionalNumber(sl, "itemId") ??
        0;
      const meta = byId.get(Math.trunc(selId));
      if (slotName.length === 0 || meta === undefined) continue;
      const rawText = readStringOr(meta, "raw", "");
      const baseType = readStringOr(meta, "baseName", "");
      const rarity = normalizeItemRarity(readStringOr(meta, "rarity", "Rare"));
      const rawName = readStringOr(meta, "name", baseType || slotName);
      const title = readStringOr(meta, "title", "") || undefined;
      const cleanName = extractCleanUniqueName({
        name: rawName,
        title,
        baseType,
        rarity,
        rawText,
      });
      const currentEquipmentDefences = parseItemDefencesFromMetaAndRaw(meta, rawText);
      const loadBearing = loadBearingBySlot.get(slotName.toLowerCase());
      items.push({
        slot: slotName,
        name: cleanName,
        ...(title !== undefined ? { title } : {}),
        baseType,
        rarity,
        rawText,
        levelReq: readOptionalNumber(meta, "reqLevel"),
        ...(currentEquipmentDefences !== undefined ? { currentEquipmentDefences } : {}),
        ...(loadBearing !== undefined ? { loadBearing } : {}),
      });
    }
  }
  return items;
}

function collectDaemonShoppingGems(
  skillsRes: Readonly<Record<string, unknown>>,
  lineageGemNames: ReadonlySet<string>,
): ShoppingGemInput[] {
  const gems: ShoppingGemInput[] = [];
  if (Array.isArray(skillsRes.groups)) {
    for (const grp of skillsRes.groups) {
      if (!isRecord(grp)) continue;
      const rawGems = Array.isArray(grp.gems)
        ? grp.gems
        : Array.isArray(grp.gemList)
          ? grp.gemList
          : [];
      for (const g of rawGems) {
        if (!isRecord(g)) continue;
        const name = readStringOr(g, "name", readStringOr(g, "nameSpec", "")).trim();
        if (name.length === 0) continue;
        const skillId = readStringOr(g, "skillId", "").trim();
        const tags = isRecord(g.tags) ? g.tags : undefined;
        const lowerName = name.toLowerCase();
        const strippedName = lowerName.endsWith(" support")
          ? lowerName.slice(0, -" support".length).trim()
          : lowerName;
        const isLineage =
          g.isLineage === true ||
          tags?.lineage === true ||
          lineageGemNames.has(lowerName) ||
          lineageGemNames.has(strippedName) ||
          (skillId.length > 0 && lineageGemNames.has(skillId.toLowerCase()));
        gems.push({
          name,
          isSupport: g.isSupport === true,
          level: Math.max(1, Math.trunc(readOptionalNumber(g, "level") ?? 1)),
          levelReq: readOptionalNumber(g, "levelReq"),
          quality: readOptionalNumber(g, "quality"),
          isLineage,
        });
      }
    }
  }
  return gems;
}

async function resolveShoppingListInput(
  ctx: CliCommandContext,
  parsed: ReturnType<typeof parseSubFlags>,
  options: { readonly enrichUniquePrices?: boolean | undefined } = {},
): Promise<{ readonly input: ShoppingListInput; readonly squireActive: boolean }> {
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const league = resolveDefaultLeagueForRealm(
    ctx,
    realm,
    parsed.strings.get("--league"),
    parsed.strings.get("--meta-dir"),
  );
  const currency = parseTrade2CurrencyFlag(parsed.strings.get("--currency"));
  const budget = parseFloatFlag(parsed.strings.get("--budget"), "--budget", { min: 0.01 });
  const maxLevel = parseIntFlag(parsed.strings.get("--max-level"), "--max-level", {
    min: 1,
    max: 100,
  });
  const focus = parseFocusMode(parsed.strings.get("--focus"));
  const overcapBufferPct = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });

  let socketBoundNames: ReadonlySet<string> | undefined;
  let instillRecipes: ReadonlyMap<string, readonly string[]> | undefined;
  try {
    const cat = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    socketBoundNames = cat.socketBoundNames;
    const map = new Map<string, readonly string[]>();
    for (const inst of cat.instills) {
      map.set(inst.name.toLowerCase(), inst.recipe);
    }
    instillRecipes = map;
  } catch {
    // Optional enrichment.
  }

  const lineageGemNames = loadLineageGemNames(ctx);
  const priceBook = await resolveShoppingPriceBook(ctx, league, realm);
  const buildFileRaw = parsed.strings.get("--build-file");
  if (buildFileRaw !== undefined) {
    const doc = parseJsonOrFile(buildFileRaw, ctx.cwd);
    if (!isRecord(doc)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "--build-file must be a JSON object.",
        {
          exitCode: EXIT_CODES.INVALID_ARGS,
        },
      );
    }
    const items = options.enrichUniquePrices
      ? await enrichItemsWithL0UniquePrices(
          ctx,
          realm,
          league,
          parseOfflineItems(doc.items),
          priceBook,
        )
      : parseOfflineItems(doc.items);
    const gems = parseOfflineGems(doc.gems, lineageGemNames);
    const gradients = parseGradientsMap(doc.gradients);
    return {
      squireActive: hasSquireInOfflineBuildDoc(doc, gems),
      input: {
        realm,
        league,
        items,
        gems,
        gradients,
        buildContext: parseOfflineBuildContextDoc(doc.buildContext),
        priceBook,
        socketBoundNames,
        instillRecipes,
        maxLevel,
        currency,
        budget,
        focus,
        overcapBufferPct,
      },
    };
  }

  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const daemonOpts = {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
  };
  const itemsRes = await callDaemon("items", { target, include_raw: true }, daemonOpts);
  const [skillsRes, summaryRes, auditRes, gradRes, probeRes, statsRes] = await Promise.all([
    callDaemon("skills", { target }, daemonOpts).catch(() => ({ groups: [] })),
    callDaemon("summary", { target }, daemonOpts).catch(() => ({})),
    callDaemon("audit", { target, consume_soft_banner: false }, daemonOpts).catch(() => ({})),
    callDaemon(
      "rpc",
      { target, method: "compute_grad_build", params: { includeResists: true } },
      daemonOpts,
    ).catch(() => ({ weights: {} })),
    callDaemon("rpc", { target, method: "agent_probe_build", params: {} }, daemonOpts).catch(
      () => ({}),
    ),
    callDaemon("rpc", { target, method: "get_stats", params: {} }, daemonOpts).catch(() => ({})),
  ]);

  const loadBearingBySlot = extractLoadBearingBySlot(probeRes);
  const items = collectDaemonShoppingItems(itemsRes, loadBearingBySlot);
  const gems = collectDaemonShoppingGems(skillsRes, lineageGemNames);

  const gradients = parseGradientsMap(isRecord(gradRes) ? gradRes.weights : {});
  const buildContext = extractDaemonBuildContext({
    skillsRes,
    summaryRes,
    auditRes,
    statsRes,
    probeRes,
    gradRes,
    gradients,
  });
  const finalItems = options.enrichUniquePrices
    ? await enrichItemsWithL0UniquePrices(ctx, realm, league, items, priceBook)
    : items;

  const squireActive = hasSquireInDaemonTradeResponses({ itemsRes, skillsRes, auditRes });
  return {
    squireActive,
    input: {
      realm,
      league,
      items: finalItems,
      gems,
      gradients,
      buildContext,
      priceBook,
      socketBoundNames,
      instillRecipes,
      maxLevel,
      currency,
      budget,
      focus,
      overcapBufferPct,
    },
  };
}

function formatShoppingListMarkdown(res: ShoppingListResult): string {
  const lines = [
    `### PoE2 L0 Instant-Buyout Shopping List (${res.realm} | ${res.league} | 0 Search API calls | securable)`,
    `- Items: ${res.items.length} | Consumables: ${res.consumables.length} | Economy: \`${res.economyBasis}\``,
  ];
  for (const item of res.items.slice(0, 20)) {
    lines.push(`- [${item.slot}] ${item.name} (${item.queryKind}) -> ${item.tradeUrl}`);
  }
  for (const c of res.consumables.slice(0, 15)) {
    lines.push(
      `- [Consumable:${c.kind}] ${c.name} x${c.quantity} (~${c.totalPriceEx ?? "?"} Ex) -> ${c.tradeUrl}`,
    );
  }
  for (const ls of res.lineageSupports ?? []) {
    lines.push(`- [LineageSupport] ${ls.name} (Lv${ls.level}/${ls.quality}%) -> ${ls.tradeUrl}`);
  }
  for (const w of res.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

function formatAppraiseMarkdown(res: AppraiseReportResult): string {
  const lines = [
    `### PoE2 L0 Build Appraisal (${res.realm} | ${res.league} | 0 Search API calls | ${res.displayCurrency})`,
    `- Consumables total: **${res.consumablesTotalEx} Ex** (${res.consumablesTotalDisplay} ${res.displayCurrency})`,
    `- Known uniques total: **${res.uniquesKnownTotalEx} Ex** (${res.uniquesKnownTotalDisplay} ${res.displayCurrency}) | Priced uniques: ${res.pricedUniqueSlots.length} | Unpriced uniques: ${res.unpricedUniqueSlots.length} | Rare slot links: ${res.rareSlotLinks.length}`,
    `- Pricing note: ${res.uniquePricingNote}`,
  ];
  for (const ls of res.lineageSupports ?? []) {
    lines.push(`- [LineageSupport] ${ls.name} (drop-only) -> ${ls.tradeUrl}`);
  }
  for (const w of res.warnings) {
    lines.push(`- [warning] ${w}`);
  }
  return lines.join("\n");
}

export async function handleTradeShoppingList(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--realm",
        "--league",
        "--currency",
        "--budget",
        "--max-level",
        "--focus",
        "--overcap",
        "--build-file",
        "--target",
        "--meta-dir",
      ],
    },
    "trade shopping-list",
  );
  const { input, squireActive } = await resolveShoppingListInput(ctx, parsed);
  const rawReport = buildShoppingList(input);
  const report: ShoppingListResult =
    squireActive && !rawReport.warnings.includes(SQUIRE_ANTI_PRUNING_ADVISORY)
      ? { ...rawReport, warnings: [...rawReport.warnings, SQUIRE_ANTI_PRUNING_ADVISORY] }
      : rawReport;
  return emitCommandOutput(ctx, { ...report }, formatShoppingListMarkdown(report));
}

export async function handleTradeAppraise(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      strings: [
        "--realm",
        "--league",
        "--currency",
        "--budget",
        "--max-level",
        "--focus",
        "--overcap",
        "--build-file",
        "--target",
        "--meta-dir",
      ],
    },
    "trade appraise",
  );
  const { input } = await resolveShoppingListInput(ctx, parsed, { enrichUniquePrices: true });
  const report = buildAppraiseReport(input);
  return emitCommandOutput(ctx, { ...report }, formatAppraiseMarkdown(report));
}
