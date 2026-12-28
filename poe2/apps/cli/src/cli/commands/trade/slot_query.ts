// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord, isUnknownArray, readStringOr } from "@pob4agents/core";
import {
  detectDarknessBuildState,
  detectUniqueOnlyVerisiumBase,
  extractActiveDarknessItemsFromListing,
  extractAllocatedNodeIdsFromTree,
  extractAllocatedPassiveTextsFromTree,
  extractDarknessSkillsFromGroups,
  formatUniqueOnlyBaseMessage,
  SQUIRE_ANTI_PRUNING_ADVISORY,
} from "@pob4agents/game-data";
import { getGameDataStore, resolvePassiveNodesByIds } from "@pob4agents/game-store";
import { type LoadedTrade2MetaBundle, validateTrade2QueryStatIds } from "@pob4agents/market";
import {
  buildBasicSecurableQuery,
  buildKnownRageUniqueTradeWarning,
  extractCleanUniqueName,
  extractExactOptionStatFiltersFromItemRaw,
  extractWeightedBodyFromPobQuery,
  filterDarknessConflictingTradeQuery,
  lockSecurableQuery,
  mergeStatFiltersIntoQuery,
  parseItemTextToSecurableQuery,
  type Trade2StatCatalog,
} from "@pob4agents/market/pure";
import type { Trade2QueryBody } from "@pob4agents/schema";
import { parseJsonOrFile } from "../../../assets/data_loader.js";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import type { CliCommandContext } from "../../types.js";
import {
  type createCliTrade2Session,
  isDaemonUnreachableError,
  type parseTrade2RealmFlag,
  sanitizeTradeErrorDetail,
} from "./helpers.js";
import { buildCategoryAsTypeWarning, resolveTrade2CategoryFlag } from "./search_format.js";
import { hasSquireInDaemonTradeResponses } from "./squire_guard.js";
import {
  applyCliStatFilters,
  loadCliTrade2MetaBundle,
  type ResolvedCliStatMapping,
} from "./stats.js";

export interface LiveDarknessTradeContext {
  readonly active: boolean;
  readonly currentStr: number | null;
  readonly squireActive?: boolean | undefined;
}

/**
 * Lightweight read-only probe of whether the loaded daemon build actively uses 1.0 Darkness
 * or Knight `Esteemed Mentor` (`Summon Squire`).
 * Checks skills -> tree (IDs + cached tree stats) -> active equipped items.
 * Returns `{ active: false, currentStr: null, squireActive: false }` silently when offline or no build is loaded.
 */
export async function detectLiveDarknessTradeContext(
  ctx: CliCommandContext,
  target: string,
): Promise<LiveDarknessTradeContext> {
  if (readDaemonState(ctx.runtimeDir) === null) {
    return { active: false, currentStr: null, squireActive: false };
  }
  const daemonOpts = {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
    autoStart: false,
    timeoutMs: 15_000,
  };
  let active = false;
  let squireActive = false;
  try {
    const skillsRes = await callDaemon("skills", { target }, daemonOpts);
    if (hasSquireInDaemonTradeResponses({ skillsRes })) {
      squireActive = true;
    }
    const groups = isUnknownArray(skillsRes.groups)
      ? skillsRes.groups.filter((g): g is Record<string, unknown> => isRecord(g))
      : [];
    const enabledSkills = extractDarknessSkillsFromGroups(groups);
    active = detectDarknessBuildState({ enabledSkills }).active;
  } catch {
    return { active: false, currentStr: null, squireActive: false };
  }

  if (!active) {
    try {
      const treeRes = await callDaemon("tree", { target, full: true }, daemonOpts);
      if (!squireActive && hasSquireInDaemonTradeResponses({ treeRes })) {
        squireActive = true;
      }
      const allocatedNodeIds = extractAllocatedNodeIdsFromTree(treeRes);
      const inlineTexts = extractAllocatedPassiveTextsFromTree(treeRes);
      let allocatedNodeTexts = inlineTexts;
      if (allocatedNodeIds.length > 0 && inlineTexts.length === 0) {
        try {
          const store = getGameDataStore({
            engineDir: ctx.env.POB2_ENGINE_DIR,
            assetsDir: resolveEffectiveAssetsDir({
              assetsDir: ctx.options.assetsDir,
              cwd: ctx.cwd,
              env: ctx.env,
            }),
          });
          allocatedNodeTexts = [...resolvePassiveNodesByIds(store, allocatedNodeIds)];
        } catch {
          allocatedNodeTexts = inlineTexts;
        }
      }
      active = detectDarknessBuildState({ allocatedNodeIds, allocatedNodeTexts }).active;
    } catch {
      active = false;
    }
  }

  if (!active) {
    try {
      const itemsRes = await callDaemon("items", { target, include_raw: true }, daemonOpts);
      if (!squireActive && hasSquireInDaemonTradeResponses({ itemsRes })) {
        squireActive = true;
      }
      const equippedItems = extractActiveDarknessItemsFromListing(itemsRes);
      if (equippedItems.length > 0) {
        active = detectDarknessBuildState({ equippedItems }).active;
      }
    } catch {
      active = false;
    }
  }

  if (!active) {
    return { active: false, currentStr: null, squireActive };
  }

  let currentStr: number | null = null;
  try {
    const sumRes = await callDaemon("summary", { target, full: true }, daemonOpts);
    const coreStats = isRecord(sumRes.coreStats) ? sumRes.coreStats : null;
    const rawStr = coreStats?.Str;
    if (typeof rawStr === "number" && Number.isFinite(rawStr)) {
      currentStr = Math.round(rawStr);
    }
  } catch {
    currentStr = null;
  }
  return { active: true, currentStr, squireActive };
}

export interface ResolveSlotQueryOptions {
  readonly canonSlot: string;
  readonly league: string;
  readonly target: string;
  readonly statName?: string | undefined;
  readonly ehpWeight: number;
  readonly maxFilters: number;
  readonly minWeight?: number | undefined;
  readonly includeSlotMods?: boolean | undefined;
  readonly includeRage?: boolean | undefined;
  readonly darknessCtx?: LiveDarknessTradeContext | undefined;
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
      const uniqueWarnings: string[] = [];
      if (options.darknessCtx?.active === true && options.includeRage !== true) {
        const rageUniqueWarn = buildKnownRageUniqueTradeWarning(
          uniqueHit.equippedItem,
          options.darknessCtx.currentStr,
        );
        if (rageUniqueWarn !== null) {
          uniqueWarnings.push(rageUniqueWarn);
        }
        const filteredUnique = filterDarknessConflictingTradeQuery(uniqueBody, [], {
          includeRage: options.includeRage,
        });
        uniqueBody = filteredUnique.query;
        uniqueWarnings.push(...filteredUnique.warnings);
      }
      return {
        body: uniqueBody,
        weights: [],
        statName: options.statName,
        equippedItem: uniqueHit.equippedItem,
        warnings: uniqueWarnings,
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
    const rawBody = extractWeightedBodyFromPobQuery(parsedQuery, {
      maxFilters: options.maxFilters,
      minWeight: options.minWeight,
    });
    const rawWeights = isUnknownArray(gen.filters) ? gen.filters.slice(0, options.maxFilters) : [];
    const guarded =
      options.darknessCtx?.active === true
        ? filterDarknessConflictingTradeQuery(rawBody, rawWeights, {
            includeRage: options.includeRage,
          })
        : { query: rawBody, filters: rawWeights, warnings: [] };
    return {
      body: guarded.query,
      weights: guarded.filters,
      statName: readStringOr(gen, "stat") || options.statName,
      equippedItem: readStringOr(gen, "equippedItem") || null,
      warnings: [...guarded.warnings],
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

export interface ResolvedTradeBaseWithDarkness {
  readonly query: Trade2QueryBody;
  readonly weights: readonly unknown[];
  readonly statName: string | undefined;
  readonly equippedItem: string | null;
  readonly resolvedStats: readonly ResolvedCliStatMapping[];
  readonly warnings: readonly string[];
}

function resolveQueryStatLabelFilters(
  queryBody: Trade2QueryBody,
  catalog: Trade2StatCatalog | null,
): readonly { readonly id: string; readonly label: string }[] {
  if (catalog === null || !Array.isArray(queryBody.query.stats)) {
    return [];
  }
  const out: Array<{ readonly id: string; readonly label: string }> = [];
  const seen = new Set<string>();
  for (const grp of queryBody.query.stats) {
    if (!isRecord(grp) || !Array.isArray(grp.filters)) {
      continue;
    }
    for (const f of grp.filters) {
      if (!isRecord(f)) {
        continue;
      }
      const id = readStringOr(f, "id").trim();
      if (id.length === 0 || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const entry = catalog.byId.get(id);
      const label = (entry?.intlText || entry?.text || "").trim();
      if (label.length > 0) {
        out.push({ id, label });
      }
    }
  }
  return out;
}

function mergeCategoryIntoQuery(queryBody: Trade2QueryBody, category: string): Trade2QueryBody {
  const locked = lockSecurableQuery(queryBody);
  const filters: Record<string, unknown> = isRecord(locked.query.filters)
    ? { ...locked.query.filters }
    : {};
  const typeFilters: Record<string, unknown> = isRecord(filters.type_filters)
    ? { ...filters.type_filters }
    : {};
  const inner: Record<string, unknown> = isRecord(typeFilters.filters)
    ? { ...typeFilters.filters }
    : {};
  inner.category = { option: category };
  typeFilters.filters = inner;
  filters.type_filters = typeFilters;
  return lockSecurableQuery({
    ...locked,
    query: { ...locked.query, filters },
  });
}

export async function resolveTradeQueryWithDarknessGuard(
  ctx: CliCommandContext,
  session: ReturnType<typeof createCliTrade2Session>,
  options: {
    readonly realm: ReturnType<typeof parseTrade2RealmFlag>;
    readonly league: string;
    readonly target: string;
    readonly metaDir: string | undefined;
    readonly queryRaw: string | undefined;
    readonly canonSlot: string | undefined;
    readonly categoryRaw?: string | undefined;
    readonly typeRaw: string | undefined;
    readonly nameRaw: string | undefined;
    readonly statName: string | undefined;
    readonly ehpWeight: number;
    readonly maxFilters: number;
    readonly minWeight: number | undefined;
    readonly includeSlotMods: boolean;
    readonly includeRage: boolean;
    readonly rawStatFilters: readonly string[];
    readonly rawStatGroup: string | undefined;
    readonly rawStatMinMatch: string | undefined;
  },
): Promise<ResolvedTradeBaseWithDarkness> {
  const warnings: string[] = [];
  let weights: readonly unknown[] = [];
  let statName = options.statName;
  let equippedItem: string | null = null;
  const resolvedCategory = resolveTrade2CategoryFlag(options.categoryRaw);
  const darknessCtx: LiveDarknessTradeContext = options.includeRage
    ? { active: false, currentStr: null, squireActive: false }
    : await detectLiveDarknessTradeContext(ctx, options.target);
  if (darknessCtx.squireActive === true) {
    warnings.push(SQUIRE_ANTI_PRUNING_ADVISORY);
  }

  let cachedBundle: LoadedTrade2MetaBundle | null | undefined;
  const loadBundleSafe = async (): Promise<LoadedTrade2MetaBundle | null> => {
    if (cachedBundle !== undefined) {
      return cachedBundle;
    }
    try {
      cachedBundle = await loadCliTrade2MetaBundle(ctx, session, options.realm, options.metaDir);
    } catch {
      cachedBundle = null;
    }
    return cachedBundle;
  };
  const loadCatalogSafe = async (): Promise<Trade2StatCatalog | null> =>
    (await loadBundleSafe())?.statCatalog ?? null;

  let baseQuery: Trade2QueryBody;
  if (options.queryRaw !== undefined) {
    let rawLocked = lockSecurableQuery(parseJsonOrFile(options.queryRaw, ctx.cwd));
    if (resolvedCategory !== undefined) {
      rawLocked = mergeCategoryIntoQuery(rawLocked, resolvedCategory);
    }
    if (
      !session.offline &&
      options.metaDir === undefined &&
      (rawLocked.query.stats ?? []).some((g) => g.filters.length > 0)
    ) {
      const bundle = await loadBundleSafe();
      if (bundle !== null && (bundle.source === "live" || bundle.source === "cache")) {
        validateTrade2QueryStatIds(rawLocked, bundle, "fail");
      }
    }
    if (darknessCtx.active) {
      const labelFilters = resolveQueryStatLabelFilters(rawLocked, await loadCatalogSafe());
      const guarded = filterDarknessConflictingTradeQuery(rawLocked, labelFilters, {
        includeRage: options.includeRage,
      });
      baseQuery = guarded.query;
      warnings.push(...guarded.warnings);
    } else {
      baseQuery = rawLocked;
    }
  } else if (
    options.canonSlot !== undefined &&
    resolvedCategory === undefined &&
    options.typeRaw === undefined &&
    options.nameRaw === undefined
  ) {
    const resolved = await resolveSlotSecurableQuery(ctx, {
      canonSlot: options.canonSlot,
      league: options.league,
      target: options.target,
      statName,
      ehpWeight: options.ehpWeight,
      maxFilters: options.maxFilters,
      minWeight: options.minWeight,
      includeSlotMods: options.includeSlotMods,
      includeRage: options.includeRage,
      darknessCtx,
      loadStatCatalog: async () =>
        (await loadCliTrade2MetaBundle(ctx, session, options.realm, options.metaDir)).statCatalog,
    });
    baseQuery = resolved.body;
    weights = resolved.weights;
    statName = resolved.statName;
    equippedItem = resolved.equippedItem;
    warnings.push(...resolved.warnings);
  } else {
    baseQuery = buildBasicSecurableQuery({
      slot: options.canonSlot,
      category: resolvedCategory,
      type: options.typeRaw,
      name: options.nameRaw,
    });
    if (
      options.typeRaw !== undefined &&
      (options.nameRaw === undefined || options.nameRaw.trim().length === 0)
    ) {
      const catHint = buildCategoryAsTypeWarning(options.typeRaw);
      if (catHint !== null) {
        warnings.push(catHint);
      }
      const uniqueOnlyHit = detectUniqueOnlyVerisiumBase(options.typeRaw);
      if (uniqueOnlyHit !== null) {
        warnings.push(formatUniqueOnlyBaseMessage(uniqueOnlyHit));
      }
    }
    if (darknessCtx.active) {
      const uniqueWarn = buildKnownRageUniqueTradeWarning(options.nameRaw, darknessCtx.currentStr);
      if (uniqueWarn !== null) {
        warnings.push(uniqueWarn);
      }
    }
  }

  const appliedStats = await applyCliStatFilters(ctx, session, baseQuery, {
    realm: options.realm,
    rawStatFilters: options.rawStatFilters,
    rawStatGroup: options.rawStatGroup,
    rawStatMinMatch: options.rawStatMinMatch,
    explicitMetaDir: options.metaDir,
  });
  let withStats = appliedStats.query;
  if (options.rawStatFilters.length > 0 && darknessCtx.active) {
    const labelFilters = resolveQueryStatLabelFilters(withStats, await loadCatalogSafe());
    const guardedStats = filterDarknessConflictingTradeQuery(withStats, labelFilters, {
      includeRage: options.includeRage,
    });
    withStats = guardedStats.query;
    warnings.push(...guardedStats.warnings);
  }
  return {
    query: withStats,
    weights,
    statName,
    equippedItem,
    resolvedStats: appliedStats.resolvedStats,
    warnings,
  };
}
