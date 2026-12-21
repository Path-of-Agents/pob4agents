// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, GAME_ID } from "@pob4agents/core";
import {
  type LoadedTrade2MetaBundle,
  loadTrade2MetaBundle as loadLiveTrade2MetaBundle,
  validateTrade2QueryStatIds,
} from "@pob4agents/market";
import {
  isExplicitStatFilterSpec,
  type MergeableStatGroupType,
  mergeStatFiltersIntoQuery,
  parseStatFilterSpec,
  searchTrade2StatCatalog,
  TRADE2_STAT_GROUP_TYPES,
  type Trade2StatCatalog,
  type Trade2StatCatalogEntry,
} from "@pob4agents/market/pure";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import { resolveEffectiveAssetsDir } from "../../../assets/ssot_assets.js";
import { parseIntFlag, parseSubFlags } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import { type CliTrade2Session, createCliTrade2Session, parseTrade2RealmFlag } from "./helpers.js";

const STAT_GROUP_TYPE_SET: ReadonlySet<string> = new Set(TRADE2_STAT_GROUP_TYPES);

export async function loadCliTrade2MetaBundle(
  ctx: CliCommandContext,
  session: CliTrade2Session,
  realm: Trade2Realm,
  explicitMetaDir?: string | undefined,
): Promise<LoadedTrade2MetaBundle> {
  const fixtureDir = explicitMetaDir?.trim() || ctx.options.metaDir?.trim() || undefined;
  return loadLiveTrade2MetaBundle(realm, {
    fixtureDir,
    assetsDir: resolveEffectiveAssetsDir({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    }),
    cwd: ctx.cwd,
    cacheDir: session.cacheDir,
    offline: session.offline,
    client: session.httpClient,
    env: ctx.env,
  });
}

function parseStatGroupFlag(raw: string | undefined): MergeableStatGroupType | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (low === "and" || low === "count" || low === "not") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --stat-group '${echoArg(raw)}' (expected and|count|not).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

function parseCatalogTypeFlag(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const low = raw.trim().toLowerCase();
  if (STAT_GROUP_TYPE_SET.has(low)) {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --type '${echoArg(raw)}' (expected one of: ${TRADE2_STAT_GROUP_TYPES.join("|")}).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export interface ApplyCliStatFiltersOptions {
  readonly realm: Trade2Realm;
  readonly rawStatFilters: readonly string[];
  readonly rawStatGroup?: string | undefined;
  readonly rawStatMinMatch?: string | undefined;
  readonly explicitMetaDir?: string | undefined;
}

/**
 * Shared CLI parser/merger for repeatable `--stat-filter`, `--stat-group`, and `--stat-min-match`
 * across `trade search` and `trade link`. Lazily loads Trade2 stats metadata only when needed.
 */
export async function applyCliStatFilters(
  ctx: CliCommandContext,
  session: CliTrade2Session,
  queryBody: Trade2QueryBody,
  options: ApplyCliStatFiltersOptions,
): Promise<Trade2QueryBody> {
  const statGroup = parseStatGroupFlag(options.rawStatGroup);
  const statMinMatch = parseIntFlag(options.rawStatMinMatch, "--stat-min-match", { min: 1 });

  if (options.rawStatFilters.length === 0) {
    if (statGroup !== undefined || statMinMatch !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--stat-group' and '--stat-min-match' require at least one '--stat-filter'.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return queryBody;
  }

  let bundle: LoadedTrade2MetaBundle | undefined;
  let catalog: Trade2StatCatalog | undefined;
  const needsTextLookup = options.rawStatFilters.some((spec) => !isExplicitStatFilterSpec(spec));
  if (needsTextLookup) {
    bundle = await loadCliTrade2MetaBundle(ctx, session, options.realm, options.explicitMetaDir);
    catalog = bundle.statCatalog;
  } else if (!session.offline && options.explicitMetaDir === undefined) {
    try {
      bundle = await loadCliTrade2MetaBundle(ctx, session, options.realm, options.explicitMetaDir);
    } catch {
      bundle = undefined;
    }
  }

  const parsedFilters = options.rawStatFilters.map((spec) => parseStatFilterSpec(spec, catalog));
  const merged = mergeStatFiltersIntoQuery(queryBody, parsedFilters, {
    groupType: statGroup,
    minMatch: statMinMatch,
  });
  if (bundle !== undefined && (bundle.source === "live" || bundle.source === "cache")) {
    validateTrade2QueryStatIds(merged, bundle, "fail");
  }
  return merged;
}

function formatEntryMarkdownLine(entry: Trade2StatCatalogEntry): string {
  const textLabel =
    entry.text === entry.intlText ? entry.text : `${entry.text} (en: ${entry.intlText})`;
  const annotationTag = entry.annotation !== undefined ? ` ${entry.annotation}` : "";
  const variantsTag =
    entry.variantTypes !== undefined && entry.variantTypes.length > 1
      ? ` [variants: ${entry.variantTypes.join(", ")}]`
      : "";
  return `- \`${entry.id}\` [${entry.filterMode} | ${entry.groupType}]${annotationTag}${variantsTag} ${textLabel} — \`${JSON.stringify(entry.filter)}\``;
}

export async function handleTradeStats(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      positionals: Infinity,
      booleans: ["--compound-only", "--all-types"],
      strings: ["--realm", "--type", "--limit", "--meta-dir"],
    },
    "trade stats",
  );
  const session = createCliTrade2Session(ctx);
  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const groupType = parseCatalogTypeFlag(parsed.strings.get("--type"));
  const compoundOnly = parsed.booleans.get("--compound-only") === true;
  const allTypes = parsed.booleans.get("--all-types") === true;
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 20 }) ??
    20;
  const query = parsed.positionals.join(" ").trim();

  if (query.length === 0 && !compoundOnly && groupType === undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "trade stats requires a <query> (or --compound-only / --type <group>).",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const bundle = await loadCliTrade2MetaBundle(
    ctx,
    session,
    realm,
    parsed.strings.get("--meta-dir"),
  );
  const matches = searchTrade2StatCatalog(bundle.statCatalog, query, {
    limit: limit + 1,
    groupType,
    compoundOnly,
    foldVariants: !allTypes,
  });
  const truncated = matches.length > limit;
  const entries = matches.slice(0, limit);
  const hasFoldedEntries = entries.some(
    (e) => e.variantTypes !== undefined && e.variantTypes.length > 1,
  );

  const isFixtureSnapshot = bundle.source === "fixture";
  const warnings: string[] = [];
  if (isFixtureSnapshot) {
    warnings.push(
      "Offline bundled Trade2 stats snapshot only includes option-bearing/affinity stats; run online or with a warm cache to search general scalar stats (e.g. maximum Life, resistances).",
    );
  }
  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    realm,
    source: bundle.source,
    ...(isFixtureSnapshot ? { partialCatalog: true, warnings } : {}),
    query,
    ...(groupType !== undefined ? { groupType } : {}),
    compoundOnly,
    allTypes,
    limit,
    count: entries.length,
    truncated,
    entries,
  };
  const headerQuery = query.length > 0 ? ` | query="${query}"` : "";
  const mdLines = [
    `### PoE2 Trade2 Stats (${realm} | source=${bundle.source} | matches=${entries.length}${truncated ? "+" : ""}${headerQuery})`,
    ...(entries.length > 0
      ? entries.map(formatEntryMarkdownLine)
      : ["- No matching Trade2 stat entries found."]),
  ];
  if (hasFoldedEntries) {
    mdLines.push(
      "- Tip: identical `stat_*` variants are folded to one row (preferring `explicit`); pass `--all-types` or a prefixed stat ID (e.g. `crafted.stat_...`) to expand all prefixes.",
    );
  }
  if (isFixtureSnapshot) {
    mdLines.push(
      "- Note: Offline bundled Trade2 stats snapshot (`source=fixture`) only includes option-bearing/affinity stats; run online or with a warm cache to search general scalar stats (e.g. maximum Life, resistances).",
    );
  }
  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}
