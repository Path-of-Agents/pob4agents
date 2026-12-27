// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { AppError, EXIT_CODES, echoArg, GAME_ID, isRecord } from "@pob4agents/core";
import {
  type DataQueryKind,
  getDataQueryMaxLimit,
  getGameDataStore,
  queryGameData,
  querySupportsForward,
  querySupportsReverse,
} from "@pob4agents/game-store";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import type { Trade2Realm } from "@pob4agents/schema";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { parseIntFlag, parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import { parseTrade2RealmFlag } from "../realm_flag.js";
import type { CliCommandContext } from "../types.js";
import { readBatchQueriesPayload } from "./data_batch_io.js";
import {
  isPositiveNumericTreeQuery,
  MAX_DATA_BATCH_QUERIES,
  type ParsedBatchQueryEntry,
  validateBatchQueryItem,
} from "./data_batch_validate.js";
import { formatDataItemLines } from "./data_format.js";

const DEFAULT_BATCH_LIMIT = 3;
const FULL_BATCH_LIMIT = 20;
const DEFAULT_SUPPORTS_BATCH_LIMIT = 8;
const FULL_SUPPORTS_BATCH_LIMIT = 25;
const MAX_BATCH_MD_CHARS = 14_000;

function compactStandardResult(
  res: ReturnType<typeof queryGameData>,
  extra?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    ...(extra ?? {}),
    query: res.query,
    count: res.count,
    ...(res.totalMatched !== undefined ? { totalMatched: res.totalMatched } : {}),
    ...(res.cnStatus !== undefined ? { cnStatus: res.cnStatus } : {}),
    ...(res.resolvedClass !== undefined ? { resolvedClass: res.resolvedClass } : {}),
    ...(res.missingNodeIds !== undefined ? { missingNodeIds: res.missingNodeIds } : {}),
    ...(res.filteredUnobtainableCount !== undefined
      ? { filteredUnobtainableCount: res.filteredUnobtainableCount }
      : {}),
    ...(res.staleBaseWarning !== undefined ? { staleBaseWarning: res.staleBaseWarning } : {}),
    ...(res.r05Disclosure !== undefined ? { r05Disclosure: res.r05Disclosure } : {}),
    items: res.items,
    ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
  };
}

function appendMarkdownItemsCapped(
  lines: string[],
  kind: DataQueryKind,
  items: readonly Readonly<Record<string, unknown>>[],
  state: { chars: number; truncated: boolean },
): void {
  for (const item of items) {
    const itemLines = formatDataItemLines(kind, item);
    const delta = itemLines.reduce((sum, ln) => sum + ln.length + 1, 0);
    if (state.chars + delta > MAX_BATCH_MD_CHARS) {
      state.truncated = true;
      return;
    }
    lines.push(...itemLines);
    state.chars += delta;
  }
}

function appendRawLinesCapped(
  lines: string[],
  itemLines: readonly string[],
  state: { chars: number; truncated: boolean },
): void {
  for (const ln of itemLines) {
    const delta = ln.length + 1;
    if (state.chars + delta > MAX_BATCH_MD_CHARS) {
      state.truncated = true;
      return;
    }
    lines.push(ln);
    state.chars += delta;
  }
}

function executeSupportsBatchEntry(
  ctx: CliCommandContext,
  entry: ParsedBatchQueryEntry,
  effectiveAssetsDir: string | undefined,
  engineDir: string,
): {
  readonly payload: Record<string, unknown>;
  readonly header: string;
  readonly itemLines: readonly string[];
  readonly count: number;
} {
  const sOpts = entry.supportsOpts ?? {};
  if (sOpts.by !== undefined) {
    const rev = querySupportsReverse(sOpts.by, {
      assetsDir: effectiveAssetsDir,
      engineDir,
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      skill: sOpts.skill,
      includeUnobtainable: entry.includeUnobtainable,
      realm: entry.realm,
      limit: entry.limit,
    });
    const itemLines: string[] = [];
    if (rev.targetSkill !== undefined) {
      for (const p of rev.targetSkill.parts) {
        const status = p.supported ? "SUPPORTED" : `REJECTED (${p.reason ?? "unknown"})`;
        itemLines.push(`- #${p.partIndex} **${p.name}**: ${status}`);
      }
    } else if (rev.items.length === 0) {
      itemLines.push("- (no supported active skills)");
    } else {
      for (const item of rev.items) {
        itemLines.push(`- **${item.name}**${item.zhCn ? ` (${item.zhCn})` : ""}`);
      }
    }
    return {
      count: rev.count,
      header: `\n#### #${entry.index + 1} \`supports\` (by=\`${echoArg(sOpts.by)}\`, count=${rev.count}/${rev.totalCount})`,
      itemLines,
      payload: {
        index: entry.index,
        domain: "supports",
        mode: "reverse",
        query: sOpts.by,
        realm: entry.realm,
        support: {
          name: rev.support.name,
          localizedName: rev.support.localizedName,
          tier: rev.support.tier,
          isLineage: rev.support.isLineage,
        },
        ...(rev.targetSkill !== undefined ? { targetSkill: rev.targetSkill } : {}),
        count: rev.count,
        totalCount: rev.totalCount,
        items: rev.items,
        ...(rev.warnings.length > 0 ? { warnings: rev.warnings } : {}),
      },
    };
  }
  const fwd = querySupportsForward(entry.query, {
    assetsDir: effectiveAssetsDir,
    engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    part: sOpts.part,
    onlyPart: sOpts.onlyPart,
    allParts: sOpts.allParts,
    excludePart: sOpts.excludePart,
    requireType: sOpts.requireType,
    onlyRequire: sOpts.onlyRequire,
    lineage: sOpts.lineage,
    tier: sOpts.tier,
    family: sOpts.family,
    withSupports: sOpts.withSupports,
    includeUnobtainable: entry.includeUnobtainable,
    realm: entry.realm,
    limit: entry.limit,
  });
  const itemLines: string[] =
    fwd.items.length === 0
      ? ["- (no matching supports)"]
      : fwd.items.map((sup) => {
          const badge = sup.isLineage ? "Lineage" : sup.tier !== undefined ? `T${sup.tier}` : "T?";
          const zh = sup.zhCn && sup.zhCn !== sup.name ? ` (${sup.zhCn})` : "";
          return `- **${sup.name}**${zh} [${badge}]`;
        });
  return {
    count: fwd.count,
    header: `\n#### #${entry.index + 1} \`supports\` (skill=\`${echoArg(fwd.skill.name)}\`, count=${fwd.count}/${fwd.totalCount})`,
    itemLines,
    payload: {
      index: entry.index,
      domain: "supports",
      mode: "forward",
      query: entry.query,
      realm: entry.realm,
      skill: {
        name: fwd.skill.name,
        localizedName: fwd.skill.localizedName,
        partCount: fwd.skill.partCount,
      },
      count: fwd.count,
      totalCount: fwd.totalCount,
      allPartsCount: fwd.allPartsCount,
      items: fwd.items,
      ...(fwd.warnings.length > 0 ? { warnings: fwd.warnings } : {}),
    },
  };
}

export async function handleDataMultiDomainBatch(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 0,
      booleans: ["--full"],
      strings: ["--queries", "--realm", "--limit", "--engine-dir", "--spectres-lua"],
    },
    "data",
  );
  const queriesRaw = parsed.strings.get("--queries");
  if (queriesRaw === undefined || queriesRaw.trim().length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Missing data subcommand or '--queries <json|@file|->'. Expected one of: gem, unique, mod, base, rune, companion, translate, tree, supports.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const full = parsed.booleans.get("--full") === true;
  const defaultRealm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const spectresRaw = parsed.strings.get("--spectres-lua");
  const engineDir =
    engineDirRaw !== undefined
      ? path.resolve(ctx.cwd, engineDirRaw)
      : resolveEngineRoot(ctx.runtimeDir, { env: ctx.env, platform: ctx.options.platform });
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const rawPayload = await readBatchQueriesPayload(queriesRaw, ctx);
  if (!Array.isArray(rawPayload)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--queries' expects a JSON array of query objects.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: 'Example: `pob2 data --queries \'[{"domain":"gem","query":"Arc"},{"domain":"unique","query":"Blueflame"}]\' --json`',
      },
    );
  }
  if (rawPayload.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--queries' array must contain at least 1 query object.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (rawPayload.length > MAX_DATA_BATCH_QUERIES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '--queries' accepts at most ${MAX_DATA_BATCH_QUERIES} queries per call (got ${rawPayload.length}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const store = getGameDataStore({
    assetsDir: effectiveAssetsDir,
    engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    ...(spectresRaw !== undefined ? { spectresLuaPath: path.resolve(ctx.cwd, spectresRaw) } : {}),
  });
  const runeMaxLimit = getDataQueryMaxLimit("rune", store);
  const allRuneBatch = rawPayload.every(
    (item) =>
      isRecord(item) &&
      typeof item.domain === "string" &&
      item.domain.trim().toLowerCase() === "rune",
  );
  const explicitLimit = parseIntFlag(parsed.strings.get("--limit"), "--limit", {
    min: 1,
    max: allRuneBatch ? runeMaxLimit : 100,
  });
  const defaultLimit = explicitLimit ?? (full ? FULL_BATCH_LIMIT : DEFAULT_BATCH_LIMIT);
  const defaultSupportsLimit =
    explicitLimit ?? (full ? FULL_SUPPORTS_BATCH_LIMIT : DEFAULT_SUPPORTS_BATCH_LIMIT);

  const entries = rawPayload.map((item, idx) =>
    validateBatchQueryItem(item, idx, {
      defaultRealm,
      defaultLimit,
      defaultSupportsLimit,
      runeMaxLimit,
    }),
  );

  const results: Record<string, unknown>[] = [];
  let totalCount = 0;
  const mdLines = [`### PoE2 Offline Data Batch (queries=${entries.length}, full=${full})`];
  const mdState = { chars: mdLines[0]?.length ?? 0, truncated: false };

  for (const entry of entries) {
    if (entry.domain === "supports") {
      const supRes = executeSupportsBatchEntry(ctx, entry, effectiveAssetsDir, engineDir);
      totalCount += supRes.count;
      results.push(supRes.payload);
      mdLines.push(supRes.header);
      mdState.chars += supRes.header.length + 1;
      if (!mdState.truncated) {
        appendRawLinesCapped(mdLines, supRes.itemLines, mdState);
      }
      continue;
    }

    const res = queryGameData(entry.domain, entry.query, {
      store,
      realm: entry.realm,
      limit: entry.limit,
      tameableOnly: entry.tameable,
      maxSpirit: entry.maxSpirit,
      includeUnobtainable: entry.includeUnobtainable,
      ...(entry.translateDomains !== undefined ? { translateDomains: entry.translateDomains } : {}),
      ...(entry.treeClass !== undefined ? { treeClass: entry.treeClass } : {}),
      ...(entry.treeNodeIds !== undefined && entry.treeNodeIds.length > 0
        ? {
            treeNodeIds: entry.treeNodeIds,
            includeNeighbors: entry.includeNeighbors,
            preferBundledTree: engineDirRaw === undefined,
          }
        : entry.includeNeighbors === true
          ? { includeNeighbors: true, preferBundledTree: engineDirRaw === undefined }
          : {}),
    });
    totalCount += res.count;
    results.push(
      compactStandardResult(res, {
        index: entry.index,
        domain: entry.domain,
        realm: entry.realm,
      }),
    );
    const header = `\n#### #${entry.index + 1} \`${entry.domain}\` (query=\`${echoArg(entry.query) || "*"}\`, realm=${entry.realm}, count=${res.count})`;
    mdLines.push(header);
    mdState.chars += header.length + 1;
    if (!mdState.truncated) {
      appendMarkdownItemsCapped(mdLines, entry.domain, res.items, mdState);
    }
  }

  if (mdState.truncated) {
    mdLines.push(
      "\n- ... omitted additional items from Markdown batch output (use `--json`, narrow queries, or pass `--limit`).",
    );
  }

  const payload = {
    ok: true,
    game: GAME_ID,
    batch: true,
    mode: "multi_domain",
    queryCount: results.length,
    totalCount,
    results,
  };
  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}

export interface DataSubcommandBatchOptions {
  readonly kind: DataQueryKind;
  readonly rawQueries: readonly string[];
  readonly realm: Trade2Realm;
  readonly explicitLimit: number | undefined;
  readonly full: boolean;
  readonly effectiveAssetsDir: string | undefined;
  readonly engineDir: string;
  readonly spectresLuaPath: string | undefined;
  readonly tameableOnly: boolean;
  readonly maxSpirit: number | undefined;
  readonly includeUnobtainable: boolean;
  readonly treeClass: string | undefined;
  readonly includeNeighbors: boolean;
  readonly preferBundledTree: boolean;
}

export function handleDataSubcommandBatch(
  ctx: CliCommandContext,
  options: DataSubcommandBatchOptions,
): number {
  const queries = options.rawQueries.map((q) => q.trim());
  if (queries.length === 0 || queries.some((q) => q.length === 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '-q'/'--query' on 'data ${options.kind}' requires non-empty query terms.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (queries.length > MAX_DATA_BATCH_QUERIES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `'data ${options.kind}' accepts at most ${MAX_DATA_BATCH_QUERIES} '-q'/'--query' terms per call (got ${queries.length}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (options.kind === "tree" && options.includeNeighbors) {
    const invalidTerm = queries.find((term) => !isPositiveNumericTreeQuery(term));
    if (invalidTerm !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '--neighbors' with 'data tree -q' requires every '-q' term to be a positive numeric node ID (got '${echoArg(invalidTerm)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
  }

  const limit = options.explicitLimit ?? (options.full ? FULL_BATCH_LIMIT : DEFAULT_BATCH_LIMIT);
  const store = getGameDataStore({
    assetsDir: options.effectiveAssetsDir,
    engineDir: options.engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    ...(options.spectresLuaPath !== undefined ? { spectresLuaPath: options.spectresLuaPath } : {}),
  });

  const results: Record<string, unknown>[] = [];
  let totalCount = 0;
  const mdLines = [
    `### PoE2 Offline Data — \`${options.kind}\` batch (queries=${queries.length}, realm=${options.realm}, limit=${limit})`,
  ];
  const mdState = { chars: mdLines[0]?.length ?? 0, truncated: false };

  for (const term of queries) {
    const res = queryGameData(options.kind, term, {
      store,
      realm: options.realm,
      limit,
      tameableOnly: options.tameableOnly,
      maxSpirit: options.maxSpirit,
      includeUnobtainable: options.includeUnobtainable,
      ...(options.treeClass !== undefined ? { treeClass: options.treeClass } : {}),
      ...(options.includeNeighbors
        ? { includeNeighbors: true, preferBundledTree: options.preferBundledTree }
        : {}),
    });
    totalCount += res.count;
    results.push(compactStandardResult(res));
    const countLabel =
      res.totalMatched !== undefined && res.totalMatched > res.count
        ? `${res.count}/${res.totalMatched}`
        : String(res.count);
    const header = `\n#### \`${echoArg(term)}\` (count=${countLabel})`;
    mdLines.push(header);
    mdState.chars += header.length + 1;
    if (!mdState.truncated) {
      appendMarkdownItemsCapped(mdLines, options.kind, res.items, mdState);
    }
  }

  if (mdState.truncated) {
    mdLines.push(
      "\n- ... omitted additional items from Markdown batch output (use `--json`, narrow queries, or pass `--limit`).",
    );
  }

  const payload = {
    ok: true,
    game: GAME_ID,
    kind: options.kind,
    batch: true,
    realm: options.realm,
    queryCount: results.length,
    totalCount,
    results,
  };
  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}

export interface DataSupportsBatchOptions {
  readonly rawQueries: readonly string[];
  readonly effectiveAssetsDir: string | undefined;
  readonly engineDir: string;
  readonly realm: Trade2Realm;
  readonly explicitLimit: number | undefined;
  readonly full: boolean;
  readonly part?: string | undefined;
  readonly onlyPart?: string | undefined;
  readonly allParts: boolean;
  readonly excludePart?: string | undefined;
  readonly requireType?: string | undefined;
  readonly onlyRequire?: string | undefined;
  readonly lineage?: boolean | undefined;
  readonly tier?: number | undefined;
  readonly family?: string | undefined;
  readonly withSupports?: readonly string[] | undefined;
  readonly includeUnobtainable: boolean;
}

export function handleDataSupportsBatch(
  ctx: CliCommandContext,
  options: DataSupportsBatchOptions,
): number {
  const queries = options.rawQueries.map((q) => q.trim());
  if (queries.length === 0 || queries.some((q) => q.length === 0)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '-q'/'--query' on 'data supports' requires non-empty active skill names.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (queries.length > MAX_DATA_BATCH_QUERIES) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `'data supports' accepts at most ${MAX_DATA_BATCH_QUERIES} '-q'/'--query' terms per call (got ${queries.length}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const limit =
    options.explicitLimit ??
    (options.full ? FULL_SUPPORTS_BATCH_LIMIT : DEFAULT_SUPPORTS_BATCH_LIMIT);
  const results: Record<string, unknown>[] = [];
  let totalCount = 0;
  const mdLines = [
    `### PoE2 Offline Supports Batch (queries=${queries.length}, realm=${options.realm}, limit=${limit})`,
  ];

  for (const term of queries) {
    const fwd = querySupportsForward(term, {
      assetsDir: options.effectiveAssetsDir,
      engineDir: options.engineDir,
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      part: options.part,
      onlyPart: options.onlyPart,
      allParts: options.allParts,
      excludePart: options.excludePart,
      requireType: options.requireType,
      onlyRequire: options.onlyRequire,
      lineage: options.lineage,
      tier: options.tier,
      family: options.family,
      withSupports: options.withSupports,
      includeUnobtainable: options.includeUnobtainable,
      realm: options.realm,
      limit,
    });
    totalCount += fwd.count;
    results.push({
      query: term,
      skill: {
        name: fwd.skill.name,
        localizedName: fwd.skill.localizedName,
        partCount: fwd.skill.partCount,
      },
      count: fwd.count,
      totalCount: fwd.totalCount,
      allPartsCount: fwd.allPartsCount,
      items: fwd.items,
      ...(fwd.warnings.length > 0 ? { warnings: fwd.warnings } : {}),
    });
    mdLines.push(
      `\n#### \`${echoArg(fwd.skill.name)}\` (showing ${fwd.count}/${fwd.totalCount}, allParts=${fwd.allPartsCount})`,
    );
    for (const sup of fwd.items.slice(0, 10)) {
      mdLines.push(`- **${sup.name}**${sup.zhCn ? ` (${sup.zhCn})` : ""}`);
    }
  }

  const payload = {
    ok: true,
    game: GAME_ID,
    kind: "supports",
    batch: true,
    realm: options.realm,
    queryCount: results.length,
    totalCount,
    results,
  };
  return emitCommandOutput(ctx, payload, mdLines.join("\n"));
}
