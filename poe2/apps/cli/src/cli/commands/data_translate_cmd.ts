// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  exportTranslateCatalog,
  getGameDataStore,
  parseTranslateDomains,
  queryGameData,
  queryTranslateBatch,
} from "@pob4agents/game-store";
import { resolveEngineRoot } from "@pob4agents/lua-bridge";
import { resolveEffectiveAssetsDir } from "../../assets/ssot_assets.js";
import { parseIntFlag, parseSubFlags } from "../args.js";
import { emitCommandOutput } from "../output.js";
import { parseTrade2RealmFlag } from "../realm_flag.js";
import type { CliCommandContext } from "../types.js";
import { formatDataItemLines, formatFilteredUnobtainableGemsLines } from "./data_format.js";

export function handleDataTranslate(ctx: CliCommandContext): number {
  const parsed = parseSubFlags(
    ctx.subArgs.slice(1),
    {
      positionals: Number.POSITIVE_INFINITY,
      booleans: ["--include-unobtainable", "--export", "--include-stats"],
      strings: ["--realm", "--limit", "--engine-dir"],
      multiples: ["--domain", "--query"],
      aliases: { "-q": "--query" },
    },
    "data translate",
  );

  const isExport = parsed.booleans.get("--export") === true;
  const includeStats = parsed.booleans.get("--include-stats") === true;
  const includeUnobtainable = parsed.booleans.get("--include-unobtainable") === true;
  const domainArgs = parsed.multiples.get("--domain");
  const domains =
    domainArgs !== undefined && domainArgs.length > 0
      ? parseTranslateDomains(domainArgs)
      : undefined;
  const batchQueries = parsed.multiples.get("--query") ?? [];
  const hasBatchQueries = batchQueries.length > 0;
  const query = parsed.positionals.join(" ").trim();
  const hasPositional = query.length > 0;

  if (hasPositional && hasBatchQueries) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot mix positional query arguments with '-q'/'--query'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: 'Use either `pob2 data translate "<term>"` or repeatable `pob2 data translate -q "<t1>" -q "<t2>"`.',
      },
    );
  }
  if (isExport && (hasPositional || hasBatchQueries)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--export' cannot be combined with a query string or '-q'/'--query'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Run `pob2 data translate --export --json` (optionally with `--domain` or `--include-stats`).",
      },
    );
  }
  if (includeStats && !isExport) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--include-stats' is only valid with '--export'.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Use `--domain stat` for stat template queries, or `--export --include-stats --json` for export.",
      },
    );
  }

  const realm = parseTrade2RealmFlag(parsed.strings.get("--realm"));
  const limit =
    parseIntFlag(parsed.strings.get("--limit"), "--limit", { min: 1, max: 100, fallback: 20 }) ??
    20;
  const engineDirRaw = parsed.strings.get("--engine-dir");
  const engineDir =
    engineDirRaw !== undefined
      ? path.resolve(ctx.cwd, engineDirRaw)
      : resolveEngineRoot(ctx.runtimeDir, { env: ctx.env, platform: ctx.options.platform });
  const effectiveAssetsDir = resolveEffectiveAssetsDir({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const store = getGameDataStore({
    assetsDir: effectiveAssetsDir,
    engineDir,
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
  });

  if (isExport) {
    const exported = exportTranslateCatalog(store, {
      domains,
      includeStats,
      includeUnobtainable,
    });
    const mdLines = [
      `### PoE2 Terminology Export (schemaVersion=${exported.schemaVersion}, domains=${exported.domains.join(",")}, count=${exported.count})`,
      `- includeStats=${exported.includeStats} | includeUnobtainable=${exported.includeUnobtainable}`,
      "- Use `--json` to consume the full canonical `EN -> { en, cn, tw, domain, obtainable, officialAliases }` map.",
    ];
    return emitCommandOutput(ctx, { ...exported }, mdLines.join("\n"));
  }

  if (hasBatchQueries) {
    const batchRes = queryTranslateBatch(store, batchQueries, realm, limit, {
      domains,
      includeUnobtainable,
    });
    const domainTag = domains !== undefined ? `, domain=${domains.join(",")}` : "";
    const lines = [
      `### PoE2 Offline Data — \`translate\` batch (queries=${batchRes.queries.length}, realm=${realm}${domainTag}, total=${batchRes.totalCount})`,
    ];
    for (const entry of batchRes.results) {
      lines.push(
        `\n#### \`${echoArg(entry.query)}\` (count=${entry.count}, cnStatus=${entry.cnStatus})`,
      );
      if (entry.items.length === 0) {
        lines.push(
          realm === "cn"
            ? `- [NO_CN] 未找到「${echoArg(entry.query)}」的国服官译，请保留英文原名，严禁意译或混用台服词。`
            : `- No translation match found for \`${echoArg(entry.query)}\`.`,
        );
      } else {
        for (const item of entry.items) {
          lines.push(...formatDataItemLines("translate", item));
        }
      }
      if (entry.filteredUnobtainableCount !== undefined && entry.filteredUnobtainableCount > 0) {
        lines.push(
          ...formatFilteredUnobtainableGemsLines(
            entry.filteredUnobtainableCount,
            entry.filteredUnobtainable ?? [],
          ),
        );
      }
    }
    return emitCommandOutput(ctx, { ...batchRes }, lines.join("\n"));
  }

  const res = queryGameData("translate", query, {
    store,
    realm,
    limit,
    includeUnobtainable,
    ...(domains !== undefined ? { translateDomains: domains } : {}),
  });
  const countLabel =
    res.totalMatched !== undefined && res.totalMatched > res.count
      ? `${res.count}/${res.totalMatched}`
      : String(res.count);
  const domainTag = domains !== undefined ? `, domain=${domains.join(",")}` : "";
  const lines = [
    `### PoE2 Offline Data — \`translate\` (query=\`${echoArg(res.query) || "*"}\`, realm=${res.realm}${domainTag}, count=${countLabel})`,
  ];
  if (res.items.length === 0) {
    lines.push(
      realm === "cn"
        ? `- [NO_CN] 未找到「${echoArg(res.query)}」的国服官译，请保留英文原名，严禁意译或混用台服词。`
        : `- No translation match found for \`${echoArg(res.query)}\`.`,
    );
  } else {
    for (const item of res.items) {
      lines.push(...formatDataItemLines("translate", item));
    }
  }
  if (res.filteredUnobtainableCount !== undefined && res.filteredUnobtainableCount > 0) {
    lines.push(
      ...formatFilteredUnobtainableGemsLines(
        res.filteredUnobtainableCount,
        res.filteredUnobtainable ?? [],
      ),
    );
  }
  return emitCommandOutput(ctx, { ...res }, lines.join("\n"));
}
