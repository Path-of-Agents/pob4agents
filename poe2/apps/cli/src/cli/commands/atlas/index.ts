// SPDX-License-Identifier: GPL-3.0-only
import {
  buildPoe2dbAtlasUrl,
  collectChoicePriceKeys,
  loadAtlasStore,
  queryAtlasNodes,
  rankAtlasChoices,
  resolveAtlasPriceBook,
  solveAtlasShortestPath,
  validateAtlasPointCaps,
  validateGenesisPointCaps,
} from "@pob4agents/atlas";
import { echoArg } from "@pob4agents/core";
import {
  createNetHttpClient,
  isOfflineEnv,
  resolveCacheDir,
  resolveProxy,
  validateProxyUrl,
} from "@pob4agents/platform";
import { parseIntFlag, parseSubFlags, requireNonBlankFlag } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { registerCommandFromSpec } from "../command_specs.js";
import {
  formatAtlasChoicesText,
  formatAtlasInspectNodeText,
  formatAtlasInspectSearchText,
  formatAtlasInspectUrlText,
  formatAtlasRouteText,
  type InspectNodeEnrichment,
} from "./format.js";
import {
  atlasArgsError,
  decodeAtlasUrlOrThrow,
  looksLikeUrl,
  parseAtlasAllocatedFlag,
  parseAtlasRealm,
  parseAtlasRouteTree,
  parseAtlasSubtree,
  parseAtlasTreeFilter,
  parseFromAllocations,
  parsePositiveFloatFlag,
  parsePriceOverrides,
  resolveAtlasLang,
  resolveTreeNodeToken,
  splitTargetTokens,
} from "./parse.js";

function loadStoreForCtx(ctx: CliCommandContext) {
  return loadAtlasStore({
    assetsDir: ctx.options.assetsDir,
    env: ctx.env,
  });
}

function formatIgnoredAtlasAllocatedWarning(
  lang: ReturnType<typeof resolveAtlasLang>,
  targetLabel: string,
): string {
  return lang === "en"
    ? `--atlas-allocated only affects Genesis tree point caps and was ignored for ${targetLabel}.`
    : `--atlas-allocated 仅用于创生之树（genesis）动态点数上限计算，当前 ${targetLabel} 已忽略该参数。`;
}

function handleAtlasInspect(ctx: CliCommandContext, subArgs: readonly string[]): number {
  const parsed = parseSubFlags(
    subArgs,
    {
      strings: ["--tree", "--lang", "--limit", "--atlas-allocated"],
      positionals: Number.POSITIVE_INFINITY,
    },
    "atlas inspect",
  );
  const rawQuery = parsed.positionals.join(" ").trim();
  if (rawQuery.length === 0) {
    throw atlasArgsError(
      "Missing query, node ID, subtree name, or poe2db URL for 'atlas inspect'.",
      "Example: pob2 atlas inspect 49430  or  pob2 atlas inspect 沼泽专精",
    );
  }
  const treeFilter = parseAtlasTreeFilter(parsed.strings.get("--tree"));
  const lang = resolveAtlasLang(parsed.strings.get("--lang"), ctx);
  const limit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: 565,
    fallback: 20,
  });
  const store = loadStoreForCtx(ctx);
  const atlasAllocatedIds = parseAtlasAllocatedFlag(store, parsed.strings.get("--atlas-allocated"));

  // 1. poe2db Atlas/Genesis share URL decode + cap validation
  if (looksLikeUrl(rawQuery)) {
    const decoded = decodeAtlasUrlOrThrow(rawQuery);
    const caps =
      decoded.treeType === "atlas"
        ? validateAtlasPointCaps(store.atlas, decoded.nodeIds)
        : validateGenesisPointCaps(store.genesis, decoded.nodeIds, atlasAllocatedIds);
    const warnings: string[] = [];
    if (decoded.treeType !== "genesis" && atlasAllocatedIds.length > 0) {
      warnings.push(formatIgnoredAtlasAllocatedWarning(lang, `tree '${decoded.treeType}' URL`));
    }
    const variantsObj: Record<string, number> = {};
    for (const [k, v] of decoded.variantSelections.entries()) {
      variantsObj[String(k)] = v;
    }
    const payload = {
      subcommand: "inspect",
      mode: "url",
      treeType: decoded.treeType,
      version: decoded.version,
      nodeIds: decoded.nodeIds,
      variantSelections: variantsObj,
      ...(decoded.treeType === "genesis" && atlasAllocatedIds.length > 0
        ? { atlasAllocatedNodeIds: atlasAllocatedIds }
        : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      caps,
    };
    const md = formatAtlasInspectUrlText({
      treeType: decoded.treeType,
      nodeIds: decoded.nodeIds,
      variantSelections: decoded.variantSelections,
      caps,
      store,
      lang,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
    return emitCommandOutput(ctx, payload, md);
  }

  // 2. Tree / subtree / branch / master name overview or node search
  const lowQuery = rawQuery.toLowerCase();
  const effectiveTree =
    treeFilter !== "all"
      ? treeFilter
      : lowQuery === "atlas"
        ? "atlas"
        : lowQuery === "genesis"
          ? "genesis"
          : lowQuery === "masters"
            ? "masters"
            : "all";
  const isTreeOverview =
    lowQuery === effectiveTree &&
    (lowQuery === "atlas" || lowQuery === "genesis" || lowQuery === "masters");
  const effectiveQuery = isTreeOverview ? "" : rawQuery;
  const matches = queryAtlasNodes(store, effectiveQuery, {
    tree: effectiveTree,
    limit,
  });
  const inspectWarnings: string[] =
    atlasAllocatedIds.length > 0
      ? [
          formatIgnoredAtlasAllocatedWarning(
            lang,
            effectiveTree === "genesis"
              ? "non-URL genesis node/search inspect"
              : `non-genesis inspect (tree='${effectiveTree}')`,
          ),
        ]
      : [];

  // 3. Detailed single-node view when exact ID/name or single hit
  const exactSingle =
    matches.length === 1
      ? matches[0]
      : matches[0] !== undefined &&
          (matches[0].id === rawQuery ||
            matches[0].nameEn.toLowerCase() === lowQuery ||
            matches[0].nameCn === rawQuery)
        ? matches[0]
        : undefined;

  if (exactSingle !== undefined) {
    const enrichment: InspectNodeEnrichment = buildInspectEnrichment(store, exactSingle);
    const payload = {
      subcommand: "inspect",
      mode: "node",
      query: rawQuery,
      node: exactSingle,
      ...enrichment,
      ...(inspectWarnings.length > 0 ? { warnings: inspectWarnings } : {}),
      matchCount: matches.length,
    };
    return emitCommandOutput(
      ctx,
      payload,
      formatAtlasInspectNodeText(exactSingle, enrichment, lang, inspectWarnings),
    );
  }

  const payload = {
    subcommand: "inspect",
    mode: "search",
    query: rawQuery,
    tree: effectiveTree,
    count: matches.length,
    ...(inspectWarnings.length > 0 ? { warnings: inspectWarnings } : {}),
    matches,
  };
  return emitCommandOutput(
    ctx,
    payload,
    formatAtlasInspectSearchText(rawQuery, matches, lang, inspectWarnings),
  );
}

function buildInspectEnrichment(
  store: ReturnType<typeof loadAtlasStore>,
  match: ReturnType<typeof queryAtlasNodes>[number],
): InspectNodeEnrichment {
  if (match.numericId === undefined || match.tree === "masters") {
    return {};
  }
  const bundle = match.tree === "atlas" ? store.atlas : store.genesis;
  const node =
    match.tree === "atlas"
      ? store.atlasById.get(match.numericId)
      : store.genesisById.get(match.numericId);
  if (node === undefined) return {};

  const route = solveAtlasShortestPath({
    tree: match.tree,
    bundle,
    targetNodeIds: [match.numericId],
  });
  const neighbors = node.adj
    .map((nid) => (match.tree === "atlas" ? store.atlasById.get(nid) : store.genesisById.get(nid)))
    .filter((n): n is NonNullable<typeof n> => n !== undefined)
    .map((n) => ({ id: n.id, nameEn: n.nameEn, nameCn: n.nameCn }));

  const variants =
    match.tree === "atlas" ? store.atlasById.get(match.numericId)?.variants : undefined;
  return {
    shortestPointsFromRoot: route.addedPoints,
    neighbors,
    ...(variants !== undefined ? { variants } : {}),
  };
}

async function handleAtlasChoices(
  ctx: CliCommandContext,
  subArgs: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    subArgs,
    {
      booleans: ["--offline", "--all"],
      strings: ["--subtree", "--realm", "--proxy", "--timeout", "--div-rate", "--lang", "--league"],
      multiples: ["--price"],
      positionals: 0,
    },
    "atlas choices",
  );

  const subtree = parseAtlasSubtree(parsed.strings.get("--subtree"));
  const realm = parseAtlasRealm(parsed.strings.get("--realm"));
  const lang = resolveAtlasLang(parsed.strings.get("--lang"), ctx);
  const offline =
    ctx.flags.offline || parsed.booleans.get("--offline") === true || isOfflineEnv(ctx.env);
  const proxy = offline ? undefined : requireNonBlankFlag(parsed.strings.get("--proxy"), "--proxy");
  if (!offline) {
    const effectiveProxy = resolveProxy(proxy, ctx.env);
    if (effectiveProxy !== null) {
      try {
        validateProxyUrl(effectiveProxy);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw atlasArgsError(msg);
      }
    }
  }
  const timeoutMs = parseIntFlag(parsed.strings.get("--timeout"), "--timeout", {
    min: 100,
    max: 120_000,
  });
  const divRateOverride = parsePositiveFloatFlag(parsed.strings.get("--div-rate"), "--div-rate");
  const priceOverridesMap = parsePriceOverrides(parsed.multiples.get("--price") ?? []);
  const includeStructural = parsed.booleans.get("--all") === true;
  const league = requireNonBlankFlag(parsed.strings.get("--league"), "--league");

  const store = loadStoreForCtx(ctx);
  const cacheDir = resolveCacheDir(ctx.runtimeDir, ctx.env);
  const injectedClient =
    ctx.options.httpTransport !== undefined
      ? createNetHttpClient({
          cacheDir,
          offline,
          env: ctx.env,
          proxy,
          defaultTimeoutMs: timeoutMs,
          transport: ctx.options.httpTransport,
        })
      : undefined;

  const priceBook = await resolveAtlasPriceBook({
    store,
    realm,
    league,
    requestedKeys: collectChoicePriceKeys(),
    overrides:
      priceOverridesMap.size > 0 || divRateOverride !== undefined
        ? {
            ...(priceOverridesMap.size > 0 ? { pricesEx: priceOverridesMap } : {}),
            ...(divRateOverride !== undefined ? { divineRateEx: divRateOverride } : {}),
          }
        : undefined,
    client: injectedClient,
    cacheDir,
    offline,
    env: { ...ctx.env },
    proxy,
    timeoutMs,
  });

  const ranked = rankAtlasChoices(store, priceBook, {
    subtree,
    includeStructural,
  });

  const payload = {
    subcommand: "choices",
    realm: ranked.realm,
    league: ranked.league,
    subtree,
    offline,
    divineRateEx: priceBook.divineRateEx,
    chaosRateEx: priceBook.chaosRateEx,
    priceSource: priceBook.sourceSummary,
    cacheHit: priceBook.cacheHit,
    totalVariantNodesInAtlas: ranked.totalVariantNodesInAtlas,
    economicNodesCount: ranked.economicNodesCount,
    missingKeys: ranked.missingKeys,
    warnings: ranked.warnings,
    nodes: ranked.nodes,
  };
  return emitCommandOutput(
    ctx,
    payload,
    formatAtlasChoicesText(ranked, priceBook.divineRateEx, lang),
  );
}

function handleAtlasRoute(ctx: CliCommandContext, subArgs: readonly string[]): number {
  const parsed = parseSubFlags(
    subArgs,
    {
      strings: ["--tree", "--from", "--budget", "--lang", "--atlas-allocated"],
      positionals: Number.POSITIVE_INFINITY,
    },
    "atlas route",
  );
  const tokens = splitTargetTokens(parsed.positionals);
  if (tokens.length === 0) {
    throw atlasArgsError(
      "Missing target node ID(s) or name(s) for 'atlas route'.",
      "Example: pob2 atlas route 49430 717 --budget 20",
    );
  }
  const tree = parseAtlasRouteTree(parsed.strings.get("--tree"));
  const lang = resolveAtlasLang(parsed.strings.get("--lang"), ctx);
  const budget = parseIntFlag(parsed.strings.get("--budget"), "--budget", {
    min: 0,
    max: 500,
  });

  const store = loadStoreForCtx(ctx);
  const atlasAllocatedIds = parseAtlasAllocatedFlag(store, parsed.strings.get("--atlas-allocated"));
  const fromAlloc = parseFromAllocations(store, tree, parsed.strings.get("--from"));

  const targetNodeIds: number[] = [];
  const unresolvedTargets: string[] = [];
  for (const tok of tokens) {
    const res = resolveTreeNodeToken(store, tree, tok);
    if (res.ok) {
      targetNodeIds.push(res.nodeId);
    } else {
      unresolvedTargets.push(res.token);
    }
  }
  if (unresolvedTargets.length > 0) {
    throw atlasArgsError(
      `Unknown target node(s) on '${tree}' tree: ${unresolvedTargets.map(echoArg).join(", ")}.`,
    );
  }

  const bundle = tree === "atlas" ? store.atlas : store.genesis;
  const route = solveAtlasShortestPath({
    tree,
    bundle,
    targetNodeIds,
    allocatedNodeIds: fromAlloc.allocatedNodeIds,
    budget,
  });
  const caps =
    tree === "atlas"
      ? validateAtlasPointCaps(store.atlas, route.finalNodeIds)
      : validateGenesisPointCaps(store.genesis, route.finalNodeIds, atlasAllocatedIds);

  const shareUrl =
    route.finalNodeIds.length <= 255
      ? buildPoe2dbAtlasUrl(
          tree,
          {
            nodeIds: route.finalNodeIds,
            variantSelections: fromAlloc.variantSelections,
          },
          lang,
        )
      : null;

  const addedNodes = route.addedNodeIds.map((nid) => {
    const n = tree === "atlas" ? store.atlasById.get(nid) : store.genesisById.get(nid);
    return {
      id: nid,
      nameEn: n?.nameEn ?? "",
      nameCn: n?.nameCn ?? "",
      group:
        tree === "atlas"
          ? (store.atlasById.get(nid)?.subtree ?? "")
          : (store.genesisById.get(nid)?.branch ?? ""),
    };
  });

  const routeWarnings: string[] =
    tree !== "genesis" && atlasAllocatedIds.length > 0
      ? [formatIgnoredAtlasAllocatedWarning(lang, `tree '${tree}' route`)]
      : [];

  const payload = {
    subcommand: "route",
    tree,
    targetNodeIds,
    addedNodeIds: route.addedNodeIds,
    addedNodes,
    finalNodeIds: route.finalNodeIds,
    addedPoints: route.addedPoints,
    ...(route.budget !== undefined ? { budget: route.budget } : {}),
    ...(route.remainingBudget !== undefined ? { remainingBudget: route.remainingBudget } : {}),
    withinBudget: route.withinBudget,
    unreachableTargets: route.unreachableTargets,
    byGroup: route.byGroup,
    ...(tree === "genesis" && atlasAllocatedIds.length > 0
      ? { atlasAllocatedNodeIds: atlasAllocatedIds }
      : {}),
    ...(routeWarnings.length > 0 ? { warnings: routeWarnings } : {}),
    caps,
    shareUrl,
  };
  return emitCommandOutput(
    ctx,
    payload,
    formatAtlasRouteText({
      route,
      caps,
      shareUrl,
      store,
      lang,
      ...(routeWarnings.length > 0 ? { warnings: routeWarnings } : {}),
    }),
  );
}

async function handleAtlasCommand(ctx: CliCommandContext): Promise<number> {
  const [sub, ...rest] = ctx.subArgs;
  if (sub === undefined || sub.trim().length === 0) {
    throw atlasArgsError(
      "Missing subcommand for 'atlas'. Expected one of: inspect, choices, route.",
      "Run 'pob2 help atlas' to see subcommands.",
    );
  }
  const norm = sub.trim().toLowerCase();
  if (norm === "inspect") {
    return handleAtlasInspect(ctx, rest);
  }
  if (norm === "choices") {
    return handleAtlasChoices(ctx, rest);
  }
  if (norm === "route") {
    return handleAtlasRoute(ctx, rest);
  }
  throw atlasArgsError(
    `Unknown 'atlas' subcommand '${echoArg(sub)}'. Expected one of: inspect, choices, route.`,
    "Run 'pob2 help atlas' to see supported subcommands.",
  );
}

export function registerAtlasCommands(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "atlas", handleAtlasCommand);
}
