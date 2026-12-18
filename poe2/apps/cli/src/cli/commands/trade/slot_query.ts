// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  type DarknessPassiveTextInput,
  type DarknessSkillInput,
  detectDarknessBuildState,
  EXIT_CODES,
  isRecord,
  isUnknownArray,
  readStringOr,
} from "@pob4agents/core";
import {
  buildBasicSecurableQuery,
  buildKnownRageUniqueTradeWarning,
  extractCleanUniqueName,
  extractExactOptionStatFiltersFromItemRaw,
  extractWeightedBodyFromPobQuery,
  filterDarknessConflictingTradeQuery,
  mergeStatFiltersIntoQuery,
  parseItemTextToSecurableQuery,
  type Trade2StatCatalog,
} from "@pob4agents/importers";
import type { Trade2QueryBody } from "@pob4agents/schema";
import { callDaemon, readDaemonState } from "../../../daemon/index.js";
import type { CliCommandContext } from "../../types.js";
import { isDaemonUnreachableError, sanitizeTradeErrorDetail } from "./helpers.js";

export interface LiveDarknessTradeContext {
  readonly active: boolean;
  readonly currentStr: number | null;
}

/**
 * Lightweight read-only probe of whether the loaded daemon build actively uses 1.0 Darkness.
 * Returns `{ active: false, currentStr: null }` silently when offline or no build is loaded.
 */
export async function detectLiveDarknessTradeContext(
  ctx: CliCommandContext,
  target: string,
): Promise<LiveDarknessTradeContext> {
  if (readDaemonState(ctx.runtimeDir) === null) {
    return { active: false, currentStr: null };
  }
  const daemonOpts = {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
    autoStart: false,
    timeoutMs: 15_000,
  };
  let active = false;
  try {
    const skillsRes = await callDaemon("skills", { target }, daemonOpts);
    const groups = isUnknownArray(skillsRes.groups)
      ? skillsRes.groups.filter((g): g is Record<string, unknown> => isRecord(g))
      : [];
    const enabledSkills: DarknessSkillInput[] = [];
    for (const grp of groups) {
      if (grp.enabled === false) continue;
      const rawGems = isUnknownArray(grp.gems)
        ? grp.gems
        : isUnknownArray(grp.gemList)
          ? grp.gemList
          : [];
      for (const rawGem of rawGems) {
        if (!isRecord(rawGem) || rawGem.enabled === false) continue;
        const name = (readStringOr(rawGem, "nameSpec") || readStringOr(rawGem, "name")).trim();
        const skillId = readStringOr(rawGem, "skillId").trim();
        const gemId = readStringOr(rawGem, "gemId").trim();
        if (name.length > 0 || skillId.length > 0 || gemId.length > 0) {
          enabledSkills.push({
            ...(name.length > 0 ? { name } : {}),
            ...(skillId.length > 0 ? { skillId } : {}),
            ...(gemId.length > 0 ? { gemId } : {}),
            isSupport: rawGem.support === true,
          });
        }
      }
    }
    active = detectDarknessBuildState({ enabledSkills }).active;
  } catch {
    return { active: false, currentStr: null };
  }

  if (!active) {
    try {
      const treeRes = await callDaemon("tree", { target }, daemonOpts);
      const allocatedNodeIds = isUnknownArray(treeRes.allocatedNodes)
        ? treeRes.allocatedNodes
            .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
            .map((n) => Math.trunc(n))
        : [];
      const allocatedNodeTexts: DarknessPassiveTextInput[] = isUnknownArray(treeRes.nodes)
        ? treeRes.nodes
            .filter((n): n is Record<string, unknown> => isRecord(n) && n.allocated !== false)
            .map((n) => {
              const id = typeof n.id === "number" && Number.isFinite(n.id) ? Math.trunc(n.id) : 0;
              const name = readStringOr(n, "name") || readStringOr(n, "dn");
              const stats = isUnknownArray(n.stats)
                ? n.stats.filter((s): s is string => typeof s === "string")
                : [];
              return {
                ...(id > 0 ? { id } : {}),
                ...(name.length > 0 ? { name } : {}),
                stats,
              };
            })
        : [];
      active = detectDarknessBuildState({ allocatedNodeIds, allocatedNodeTexts }).active;
    } catch {
      active = false;
    }
  }

  if (!active) {
    return { active: false, currentStr: null };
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
  return { active: true, currentStr };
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
      if (options.darknessCtx?.active === true) {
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
