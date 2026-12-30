// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, ownValue } from "@pob4agents/core";
import type {
  Trade2Currency,
  Trade2QueryBody,
  Trade2Realm,
  Trade2StatFilter,
  Trade2StatGroup,
} from "@pob4agents/schema";
import { applyTradeFilters, buildTrade2Shortlink, lockSecurableQuery } from "./securable.js";

/**
 * Critical PoE2 Trade2 stat_id domain distinction:
 * - Amulet instillation: `enchant.stat_2954116742|<hash>`
 * - Megalomaniac unique jewel: `explicit.stat_2954116742|<hash>` (NEVER `enchant`!)
 * All literal `|` composite stat_ids MUST be preserved intact.
 */
export const MEGALOMANIAC_ALLOCATES_PREFIX = "explicit.stat_2954116742|" as const;
export const AMULET_ANOINT_PREFIX = "enchant.stat_2954116742|" as const;
export const FROM_NOTHING_KEYSTONE_PREFIX = "explicit.stat_2422708892|" as const;
export const CONTROLLED_METAMORPHOSIS_RING_PREFIX = "explicit.stat_3642528642|" as const;
export const TIMELOST_RADIUS_PREFIX = "explicit.stat_3891355829|" as const;
export const TIMELESS_CONQUEROR_PREFIX = "explicit.stat_3418580811|" as const;

export const TIMELESS_R01_DISCLOSURE =
  "R-01: Trade search queries official conqueror/seed filters only and does not replace offline 60-socket seed hunting; single-build conquered notables and desecrated overrides are evaluated live in-engine via Zero-LUT TinyMT32 (see red_text_probe for unparsed Tribute threshold mods)." as const;

export const OFFICIAL_TRADE2_STAT_ID_RE =
  /^(?:(?:explicit|implicit|enchant|rune|fractured|desecrated|sanctified|crafted|sanctum)\.stat_\d+(?:\|\d+)?|pseudo\.pseudo_[a-z0-9_]+|explicit\.forgemarked\|\d+|sanctum\.sanctum_effect_\d+|skill\.(?:stat_\d+(?:\|\d+)?|(?!stat_|synthetic|placeholder|fake|dummy)[a-z][a-z0-9_]{3,63}))$/;

export const TIMELESS_CONQUEROR_OPTIONS = {
  // Kalguur (Heroic Tragedy)
  Vorana: 21,
  Medved: 22,
  Olroth: 23,
  // Abyssals (Undying Hate)
  Amanamu: 24,
  Kulemak: 25,
  Kurgal: 26,
  Tecrod: 27,
  Ulaman: 28,
} as const;

export type TimelessConqueror = keyof typeof TIMELESS_CONQUEROR_OPTIONS;

export type SpecialJewelKind =
  | "megalomaniac"
  | "from_nothing"
  | "controlled_metamorphosis"
  | "time_lost"
  | "timeless"
  | "unique_jewel";

export interface SpecialJewelQueryResult {
  readonly jewelKind: SpecialJewelKind;
  readonly queryPayload: Trade2QueryBody;
  readonly tradeUrl: string;
  readonly r01Disclosure?: string | undefined;
  readonly fellBackToUniqueNameOnly?: boolean | undefined;
  readonly droppedStatIds?: readonly string[] | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface SpecialJewelCommonOptions {
  readonly realm: Trade2Realm;
  readonly league: string;
  readonly localizedUniqueName?: string | undefined;
  readonly localizedBaseType?: string | undefined;
  readonly budget?: number | undefined;
  readonly currency?: Trade2Currency | undefined;
  readonly maxLevel?: number | undefined;
  /** Optional active Trade2 stats catalog IDs for 1.0 stat-ID drift validation. */
  readonly knownStatIds?: ReadonlySet<string> | undefined;
}

export interface SpecialJewelTradeFilterInput {
  readonly id: string;
  readonly label?: string | undefined;
  readonly value?:
    | {
        readonly min?: number | undefined;
        readonly max?: number | undefined;
        readonly option?: string | number | undefined;
      }
    | undefined;
}

export interface SpecialJewelTradeDescriptor {
  readonly jewelFamily?: string | undefined;
  readonly uniqueName?: string | undefined;
  readonly baseType?: string | undefined;
  readonly statDomain?: "explicit" | undefined;
  readonly statMatchMode?: "and" | "count" | undefined;
  readonly statFilters: readonly SpecialJewelTradeFilterInput[];
  readonly minMatch?: number | undefined;
  readonly socketNodeId?: number | null | undefined;
  readonly anchorName?: string | undefined;
}

export function isValidOfficialTrade2StatId(statId: string): boolean {
  return OFFICIAL_TRADE2_STAT_ID_RE.test(statId.trim());
}

export function isKnownTrade2StatId(
  statId: string,
  knownStatIds?: ReadonlySet<string> | undefined,
): boolean {
  const trimmed = statId.trim();
  if (!isValidOfficialTrade2StatId(trimmed)) {
    return false;
  }
  if (knownStatIds === undefined || knownStatIds.size === 0) {
    return true;
  }
  if (knownStatIds.has(trimmed)) {
    return true;
  }
  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx > 0) {
    return knownStatIds.has(trimmed.slice(0, pipeIdx));
  }
  return false;
}

function finalizeJewelQuery(
  kind: SpecialJewelKind,
  rawBody: Trade2QueryBody,
  options: SpecialJewelCommonOptions,
  extra?: {
    readonly r01Disclosure?: string | undefined;
    readonly fellBackToUniqueNameOnly?: boolean | undefined;
    readonly droppedStatIds?: readonly string[] | undefined;
    readonly warnings?: readonly string[] | undefined;
  },
): SpecialJewelQueryResult {
  const filtered = applyTradeFilters(rawBody, {
    budget: options.budget,
    currency: options.currency,
    maxLevel: options.maxLevel,
    collapse: true,
  });
  const built = buildTrade2Shortlink(options.realm, options.league, filtered, {
    format: "gzip_path",
  });
  return {
    jewelKind: kind,
    queryPayload: built.queryPayload,
    tradeUrl: built.url,
    ...(extra?.r01Disclosure !== undefined ? { r01Disclosure: extra.r01Disclosure } : {}),
    ...(extra?.fellBackToUniqueNameOnly === true ? { fellBackToUniqueNameOnly: true } : {}),
    ...(extra?.droppedStatIds !== undefined && extra.droppedStatIds.length > 0
      ? { droppedStatIds: extra.droppedStatIds }
      : {}),
    ...(extra?.warnings !== undefined && extra.warnings.length > 0
      ? { warnings: extra.warnings }
      : {}),
  };
}

/**
 * 1.0 stat-ID drift fallback: produces a clean unique-name-only `securable` query/shortlink
 * (`name: uniqueName`, `status.option = "securable"`, zero brittle stat filters) with a drift warning.
 */
export function buildUniqueNameOnlyJewelFallback(
  uniqueName: string | undefined,
  baseType: string | undefined,
  options: SpecialJewelCommonOptions,
  driftWarning: string,
  extra?: {
    readonly jewelKind?: SpecialJewelKind | undefined;
    readonly droppedStatIds?: readonly string[] | undefined;
    readonly r01Disclosure?: string | undefined;
  },
): SpecialJewelQueryResult {
  const name = (options.localizedUniqueName ?? uniqueName ?? "").trim();
  const type = (options.localizedBaseType ?? baseType ?? "").trim();
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      ...(name.length > 0 ? { name } : {}),
      ...(type.length > 0 ? { type } : {}),
      stats: [],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery(extra?.jewelKind ?? "unique_jewel", body, options, {
    fellBackToUniqueNameOnly: true,
    droppedStatIds: extra?.droppedStatIds,
    r01Disclosure: extra?.r01Disclosure,
    warnings: [driftWarning],
  });
}

function classifyJewelKind(descriptor: SpecialJewelTradeDescriptor): SpecialJewelKind {
  const fam = `${descriptor.jewelFamily ?? ""} ${descriptor.uniqueName ?? ""}`.toLowerCase();
  if (fam.includes("megalomaniac") || fam.includes("妄想症")) return "megalomaniac";
  if (fam.includes("from nothing") || fam.includes("无中生有")) return "from_nothing";
  if (fam.includes("controlled metamorphosis")) return "controlled_metamorphosis";
  if (fam.includes("time-lost") || fam.includes("timelost")) return "time_lost";
  if (
    fam.includes("timeless") ||
    fam.includes("heroic tragedy") ||
    fam.includes("undying hate") ||
    fam.includes("英雄的悲歌") ||
    fam.includes("英雄悲劇") ||
    fam.includes("永生之恨") ||
    fam.includes("不朽恨意") ||
    descriptor.statFilters.some((f) => f.id.trim().startsWith(TIMELESS_CONQUEROR_PREFIX))
  ) {
    return "timeless";
  }
  return "unique_jewel";
}

/**
 * Normalize & validate a generic `SpecialJewelTradeDescriptor` (structurally compatible with
 * `analyzer`'s `JewelTradeQueryDescriptor`) into a locked `securable` Trade2 query/shortlink.
 * - Enforces `explicit.stat_2954116742|<hash>` on Megalomaniac (never `enchant`).
 * - Filters out synthetic placeholder IDs and validates against `options.knownStatIds` when provided.
 * - Automatically falls back to unique-name-only `securable` query/shortlink on 1.0 stat-ID drift.
 */
export function buildQueryFromSpecialJewelDescriptor(
  descriptor: SpecialJewelTradeDescriptor,
  options: SpecialJewelCommonOptions,
): SpecialJewelQueryResult {
  const kind = classifyJewelKind(descriptor);
  const warnings: string[] = [];
  const droppedStatIds: string[] = [];
  const validFilters: Trade2StatFilter[] = [];

  for (const rawFilter of descriptor.statFilters) {
    let id = rawFilter.id.trim();
    if (id.length === 0) {
      continue;
    }
    // Megalomaniac domain invariant: ALWAYS `explicit.stat_2954116742|`, NEVER `enchant`.
    if (kind === "megalomaniac" && id.startsWith(AMULET_ANOINT_PREFIX)) {
      id = `${MEGALOMANIAC_ALLOCATES_PREFIX}${id.slice(AMULET_ANOINT_PREFIX.length)}`;
    }
    if (!isKnownTrade2StatId(id, options.knownStatIds)) {
      droppedStatIds.push(rawFilter.id);
      continue;
    }
    validFilters.push({
      id,
      ...(rawFilter.value !== undefined ? { value: rawFilter.value } : {}),
    });
  }

  const defaultUniqueName =
    kind === "megalomaniac"
      ? options.realm === "cn"
        ? "妄想症"
        : "Megalomaniac"
      : kind === "from_nothing"
        ? options.realm === "cn"
          ? "无中生有"
          : "From Nothing"
        : descriptor.uniqueName;
  const resolvedName = (options.localizedUniqueName ?? defaultUniqueName ?? "").trim();
  const resolvedType = (options.localizedBaseType ?? descriptor.baseType ?? "").trim();

  const r01Disclosure = kind === "timeless" ? TIMELESS_R01_DISCLOSURE : undefined;

  if (validFilters.length === 0) {
    const label = resolvedName || resolvedType || descriptor.jewelFamily || "special jewel";
    const driftMsg =
      droppedStatIds.length > 0
        ? `[1.0-stat-drift] Unavailable or unverified stat_id(s) for ${label} (${droppedStatIds.slice(0, 3).join(", ")}); fell back to unique-name-only securable shortlink.`
        : `No verified stat filters provided for ${label}; using unique-name-only securable shortlink.`;
    return buildUniqueNameOnlyJewelFallback(resolvedName, resolvedType, options, driftMsg, {
      jewelKind: kind,
      droppedStatIds,
      r01Disclosure,
    });
  }

  if (droppedStatIds.length > 0) {
    warnings.push(
      `[1.0-stat-drift] Omitted ${droppedStatIds.length} unavailable/unverified stat_id(s): ${droppedStatIds.slice(0, 3).join(", ")}.`,
    );
  }

  const useCount =
    descriptor.statMatchMode === "count" ||
    (kind === "megalomaniac" && descriptor.statMatchMode !== "and");
  const statGroup: Trade2StatGroup = useCount
    ? {
        type: "count",
        value: {
          min: Math.max(
            1,
            Math.min(descriptor.minMatch ?? (kind === "megalomaniac" ? 2 : 1), validFilters.length),
          ),
        },
        filters: validFilters,
      }
    : { type: "and", filters: validFilters };

  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      ...(resolvedName.length > 0 ? { name: resolvedName } : {}),
      ...(resolvedType.length > 0 ? { type: resolvedType } : {}),
      stats: [statGroup],
    },
    sort: { price: "asc" },
  });

  return finalizeJewelQuery(kind, body, options, {
    r01Disclosure,
    droppedStatIds,
    warnings,
  });
}

/**
 * Megalomaniac query using `explicit.stat_2954116742|<hash>` (NOT `enchant`) with literal `|` preserved.
 */
export function buildMegalomaniacQuery(
  notableHashes: readonly (string | number)[],
  options: SpecialJewelCommonOptions & { readonly minMatch?: number | undefined },
): SpecialJewelQueryResult {
  const filters: Trade2StatFilter[] = notableHashes
    .map((h) => String(h).trim())
    .filter((h) => h.length > 0)
    .map((h) => ({ id: `${MEGALOMANIAC_ALLOCATES_PREFIX}${h}` }));
  if (filters.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Megalomaniac query requires at least one notable hash.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const uniqueName =
    options.localizedUniqueName ?? (options.realm === "cn" ? "妄想症" : "Megalomaniac");
  const baseType = options.localizedBaseType ?? (options.realm === "cn" ? "钻石" : "Diamond");
  const kept = filters.filter((f) => isKnownTrade2StatId(f.id, options.knownStatIds));
  if (kept.length === 0) {
    return buildUniqueNameOnlyJewelFallback(
      uniqueName,
      baseType,
      options,
      "[1.0-stat-drift] Megalomaniac stat_id not found in active Trade2 catalog; fell back to unique-name-only securable shortlink.",
      { jewelKind: "megalomaniac", droppedStatIds: filters.map((f) => f.id) },
    );
  }
  const minMatch = Math.max(1, Math.min(options.minMatch ?? 2, kept.length));
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      name: uniqueName,
      type: baseType,
      stats: [{ type: "count", value: { min: minMatch }, filters: kept }],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery("megalomaniac", body, options);
}

export function buildFromNothingQuery(
  keystoneHash: string | number,
  options: SpecialJewelCommonOptions,
): SpecialJewelQueryResult {
  const hash = String(keystoneHash).trim();
  if (hash.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "From Nothing query requires a keystone hash.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const uniqueName =
    options.localizedUniqueName ?? (options.realm === "cn" ? "无中生有" : "From Nothing");
  const baseType = options.localizedBaseType ?? (options.realm === "cn" ? "钻石" : "Diamond");
  const statId = `${FROM_NOTHING_KEYSTONE_PREFIX}${hash}`;
  if (!isKnownTrade2StatId(statId, options.knownStatIds)) {
    return buildUniqueNameOnlyJewelFallback(
      uniqueName,
      baseType,
      options,
      `[1.0-stat-drift] From Nothing stat_id '${statId}' not found in active Trade2 catalog; fell back to unique-name-only securable shortlink.`,
      { jewelKind: "from_nothing", droppedStatIds: [statId] },
    );
  }
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      name: uniqueName,
      type: baseType,
      stats: [{ type: "and", filters: [{ id: statId }] }],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery("from_nothing", body, options);
}

export function buildControlledMetamorphosisQuery(
  ringSizeOption: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8,
  options: SpecialJewelCommonOptions,
): SpecialJewelQueryResult {
  const uniqueName = options.localizedUniqueName ?? "Controlled Metamorphosis";
  const baseType = options.localizedBaseType ?? "Diamond";
  const statId = `${CONTROLLED_METAMORPHOSIS_RING_PREFIX}${ringSizeOption}`;
  if (!isKnownTrade2StatId(statId, options.knownStatIds)) {
    return buildUniqueNameOnlyJewelFallback(
      uniqueName,
      baseType,
      options,
      `[1.0-stat-drift] Controlled Metamorphosis stat_id '${statId}' not found in active Trade2 catalog; fell back to unique-name-only securable shortlink.`,
      { jewelKind: "controlled_metamorphosis", droppedStatIds: [statId] },
    );
  }
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      name: uniqueName,
      type: baseType,
      stats: [{ type: "and", filters: [{ id: statId }] }],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery("controlled_metamorphosis", body, options);
}

export function buildTimeLostJewelQuery(
  radiusTier: 1 | 2 | 3,
  extraStatIds: readonly string[],
  options: SpecialJewelCommonOptions,
): SpecialJewelQueryResult {
  const rawIds = [
    `${TIMELOST_RADIUS_PREFIX}${radiusTier}`,
    ...extraStatIds.map((s) => s.trim()).filter((s) => s.length > 0),
  ];
  const kept = rawIds
    .filter((id) => isKnownTrade2StatId(id, options.knownStatIds))
    .map((id): Trade2StatFilter => ({ id }));
  if (kept.length === 0) {
    return buildUniqueNameOnlyJewelFallback(
      options.localizedUniqueName,
      options.localizedBaseType ?? "Time-Lost Diamond",
      options,
      "[1.0-stat-drift] Time-Lost stat_id(s) not found in active Trade2 catalog; fell back to base-only securable shortlink.",
      { jewelKind: "time_lost", droppedStatIds: rawIds },
    );
  }
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      ...(options.localizedBaseType !== undefined ? { type: options.localizedBaseType } : {}),
      stats: [{ type: "and", filters: kept }],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery("time_lost", body, options);
}

/**
 * Timeless Jewel (`Heroic Tragedy` / `Undying Hate`) direct conqueror + explicit seed search.
 * Obeys `R-01`: NEVER fabricates notable seed LUTs; only queries explicit user seed or conqueror keystone.
 */
export function buildTimelessJewelQuery(
  conqueror: TimelessConqueror,
  options: SpecialJewelCommonOptions & { readonly seed?: number | undefined },
): SpecialJewelQueryResult {
  const optId = ownValue(TIMELESS_CONQUEROR_OPTIONS, conqueror);
  if (optId === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unknown Timeless Jewel conqueror '${echoArg(String(conqueror))}'. Expected one of: ${Object.keys(TIMELESS_CONQUEROR_OPTIONS).join(", ")}.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const statId = `${TIMELESS_CONQUEROR_PREFIX}${optId}`;
  const r01 = TIMELESS_R01_DISCLOSURE;
  if (!isKnownTrade2StatId(statId, options.knownStatIds)) {
    return buildUniqueNameOnlyJewelFallback(
      options.localizedUniqueName,
      options.localizedBaseType,
      options,
      `[1.0-stat-drift] Timeless stat_id '${statId}' not found in active Trade2 catalog; fell back to unique-name-only securable shortlink.`,
      { jewelKind: "timeless", droppedStatIds: [statId], r01Disclosure: r01 },
    );
  }
  const filter: Trade2StatFilter = {
    id: statId,
    ...(options.seed !== undefined && Number.isInteger(options.seed)
      ? { value: { min: options.seed, max: options.seed } }
      : {}),
  };
  const body = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      ...(options.localizedUniqueName !== undefined ? { name: options.localizedUniqueName } : {}),
      stats: [{ type: "and", filters: [filter] }],
    },
    sort: { price: "asc" },
  });
  return finalizeJewelQuery("timeless", body, options, { r01Disclosure: r01 });
}
