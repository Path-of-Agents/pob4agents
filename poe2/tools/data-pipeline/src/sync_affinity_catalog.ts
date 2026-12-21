#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AFFINITY_CATALOG_FILE,
  buildAffinityCatalogFromSources,
  PipelineAffinityCatalogSchema,
  verifyAffinityCatalogOffline,
  writeAffinityCatalogAndTradeMeta,
} from "./assets/affinity_catalog.js";
import {
  crossCheckAffinityCatalogWithLua,
  reconcileAffinityCatalogWithLua,
  resolveAffinitiesLuaPath,
} from "./assets/affinity_lua.js";
import { syncAssetsManifestForDataDir } from "./assets/assets_manifest.js";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { writeGzipAtomic } from "./assets/gzip_io.js";
import { readGzJsonFile } from "./assets/ssot_staging.js";
import { resolveDefaultTrade2MetaDir } from "./assets/trade2_meta_dirs.js";
import { sanitizeDiagnosticText } from "./common/text_security.js";
import { parseJsonSafely } from "./guards.js";
import { fetchHtmlWithProxy, sanitizeUrlForDiagnostic } from "./poe2db/http_client.js";
import { parseWithSchema } from "./schemas.js";

const LIVE_FETCH_MAX_BYTES = 16 * 1024 * 1024;
const LIVE_FETCH_CONNECT_TIMEOUT_MS = 15_000;
const LIVE_FETCH_BODY_TIMEOUT_MS = 30_000;

const LIVE_URLS = {
  intlStats: "https://www.pathofexile.com/api/trade2/data/stats",
  cnStats: "https://poe.game.qq.com/api/trade2/data/stats",
  twStats: "https://pathofexile.tw/api/trade2/data/stats",
  poe2dbUs: "https://poe2db.tw/us/Pale_Sovereigns_Demand",
  poe2dbCn: "https://poe2db.tw/cn/Pale_Sovereigns_Demand",
  poe2dbTw: "https://poe2db.tw/tw/Pale_Sovereigns_Demand",
} as const;

export interface SyncAffinityCliArgs {
  readonly help: boolean;
  readonly check: boolean;
  readonly live: boolean;
  readonly fromDir: string | undefined;
  readonly affinitiesLuaPath: string | undefined;
  readonly write: boolean;
  readonly json: boolean;
  readonly patch: string;
  readonly proxyUrl: string | undefined;
  readonly assetsDataDir: string;
  readonly trade2MetaDir: string;
}

export function parseSyncAffinityArgs(argv: readonly string[]): SyncAffinityCliArgs {
  let help = false;
  let check = false;
  let live = false;
  let fromDir: string | undefined;
  let affinitiesLuaPath: string | undefined;
  let write = false;
  let json = false;
  let patch = "1.0.0";
  let proxyUrl: string | undefined;
  let assetsDataDir = resolveDefaultSsotDataDir();
  let trade2MetaDir = resolveDefaultTrade2MetaDir();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--check") check = true;
    else if (arg === "--live") live = true;
    else if (arg === "--write") write = true;
    else if (arg === "--dry-run") write = false;
    else if (arg === "--json") json = true;
    else if (arg === "--from-dir") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-")) throw new Error("--from-dir requires a path");
      fromDir = path.resolve(next);
    } else if (arg === "--affinities-lua") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-"))
        throw new Error("--affinities-lua requires a path");
      affinitiesLuaPath = path.resolve(next);
    } else if (arg === "--patch") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-")) throw new Error("--patch requires a version");
      patch = next.trim();
    } else if (arg === "--proxy") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-")) throw new Error("--proxy requires a URL");
      proxyUrl = next.trim();
    } else if (arg === "--assets-dir") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-"))
        throw new Error("--assets-dir requires a path");
      assetsDataDir = path.resolve(next);
    } else if (arg === "--meta-dir") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-")) throw new Error("--meta-dir requires a path");
      trade2MetaDir = path.resolve(next);
    } else {
      throw new Error(`Unknown argument: ${sanitizeDiagnosticText(arg, 64)}`);
    }
  }
  return {
    help,
    check,
    live,
    fromDir,
    affinitiesLuaPath,
    write,
    json,
    patch,
    proxyUrl,
    assetsDataDir,
    trade2MetaDir,
  };
}

async function fetchText(url: string, proxyUrl?: string | undefined): Promise<string> {
  const res = await fetchHtmlWithProxy(url, {
    proxyUrl,
    connectTimeoutMs: LIVE_FETCH_CONNECT_TIMEOUT_MS,
    bodyTimeoutMs: LIVE_FETCH_BODY_TIMEOUT_MS,
    maxBytes: LIVE_FETCH_MAX_BYTES,
    userAgent: "pob4agents-data-pipeline/1.0",
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} fetching ${sanitizeUrlForDiagnostic(url)}`);
  }
  return res.html;
}

function validateExplicitAffinitiesLuaPath(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) {
      return `--affinities-lua path is not a file: ${sanitizeDiagnosticText(filePath, 160)}`;
    }
    return null;
  } catch {
    return `--affinities-lua file not found: ${sanitizeDiagnosticText(filePath, 160)}`;
  }
}

export async function runSyncAffinityCli(
  argv: readonly string[],
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): Promise<number> {
  let args: SyncAffinityCliArgs;
  try {
    args = parseSyncAffinityArgs(argv);
  } catch (err) {
    console.error(
      `sync-affinity-catalog argument error: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  if (args.help) {
    console.log(
      "Usage: sync-affinity-catalog (--check | --live | --from-dir <dir> | --affinities-lua <path>) [--write | --dry-run] [--assets-dir <dir>] [--meta-dir <dir>] [--json]",
    );
    return 0;
  }

  if (
    args.affinitiesLuaPath !== undefined &&
    !args.live &&
    args.fromDir === undefined &&
    !args.check
  ) {
    const pathErr = validateExplicitAffinitiesLuaPath(args.affinitiesLuaPath);
    if (pathErr !== null) {
      if (args.json) {
        console.log(JSON.stringify({ ok: false, error: pathErr }, null, 2));
      } else {
        console.error(`sync-affinity-catalog error: ${pathErr}`);
      }
      return 1;
    }
    const catalogPath = path.join(args.assetsDataDir, AFFINITY_CATALOG_FILE);
    const existing = parseWithSchema(
      PipelineAffinityCatalogSchema,
      readGzJsonFile(catalogPath, AFFINITY_CATALOG_FILE),
      AFFINITY_CATALOG_FILE,
    );
    const reconciled = reconcileAffinityCatalogWithLua(
      existing,
      fs.readFileSync(args.affinitiesLuaPath, "utf8"),
    );
    if (args.write) {
      writeGzipAtomic(catalogPath, reconciled.catalog);
      syncAssetsManifestForDataDir(args.assetsDataDir);
    }
    const summary = {
      mode: args.write ? "write" : "dry-run",
      updatedEffectsCount: reconciled.updatedEffectsCount,
      updatedTagsCount: reconciled.updatedTagsCount,
      skippedBlankLuaCount: reconciled.skippedBlankLuaCount,
    };
    console.log(
      args.json
        ? JSON.stringify(summary, null, 2)
        : `AFFINITY LUA SYNC OK: ${JSON.stringify(summary)}`,
    );
    return 0;
  }

  if (args.check || (!args.live && args.fromDir === undefined)) {
    let luaPath: string | null;
    if (args.affinitiesLuaPath !== undefined) {
      const pathErr = validateExplicitAffinitiesLuaPath(args.affinitiesLuaPath);
      if (pathErr !== null) {
        if (args.json) {
          console.log(JSON.stringify({ ok: false, error: pathErr }, null, 2));
        } else {
          console.error(`sync-affinity-catalog error: ${pathErr}`);
        }
        return 1;
      }
      luaPath = args.affinitiesLuaPath;
    } else {
      luaPath = resolveAffinitiesLuaPath(undefined, env);
    }
    const res = verifyAffinityCatalogOffline(args.assetsDataDir, args.trade2MetaDir);
    const luaCheck =
      luaPath !== null && res.entryCount > 0
        ? crossCheckAffinityCatalogWithLua(
            parseWithSchema(
              PipelineAffinityCatalogSchema,
              readGzJsonFile(
                path.join(args.assetsDataDir, AFFINITY_CATALOG_FILE),
                AFFINITY_CATALOG_FILE,
              ),
              AFFINITY_CATALOG_FILE,
            ),
            luaPath,
          )
        : null;
    const allOk = res.ok && (luaCheck === null || luaCheck.ok);
    if (args.json) {
      console.log(
        JSON.stringify({ ...res, ok: allOk, ...(luaCheck !== null ? { luaCheck } : {}) }, null, 2),
      );
    } else {
      console.log(
        `AFFINITY CATALOG CHECK ok=${allOk} entries=${res.entryCount} (L=${res.lesserCount}/M=${res.moderateCount}/G=${res.greaterCount}) trade2=(intl=${res.intlMatchedCount},cn=${res.cnMatchedCount},tw=${res.twMatchedCount}) assets=${res.totalAssetsDataBytes}/${res.budgetBytes}B`,
      );
      if (luaCheck !== null) {
        console.log(
          `AFFINITY LUA CROSS-CHECK ok=${luaCheck.ok} lua=${luaCheck.luaEntryCount} blankLua=${luaCheck.blankLuaSlotCount} drifts=${luaCheck.drifts.length}`,
        );
      }
      for (const v of res.violations) {
        console.error(`  violation: ${v}`);
      }
      for (const d of luaCheck?.drifts ?? []) {
        const idxSuffix = d.thresholdIndex !== undefined ? `#${d.thresholdIndex}` : "";
        console.error(
          `  lua drift [${d.kind}] ${d.nameEn}${idxSuffix}: catalog='${d.catalogValue}' vs lua='${d.luaValue}'`,
        );
      }
    }
    return allOk ? 0 : 1;
  }

  try {
    let intlStatsDoc: unknown;
    let cnStatsDoc: unknown;
    let twStatsDoc: unknown;
    let poe2dbUsHtml: string;
    let poe2dbCnHtml: string;
    let poe2dbTwHtml: string;

    const srcDir = args.fromDir;
    if (srcDir !== undefined) {
      const readJson = (name: string): unknown => {
        const fp = path.join(srcDir, name);
        return parseJsonSafely(fs.readFileSync(fp, "utf8"), fp);
      };
      intlStatsDoc = readJson("intl_stats.json");
      cnStatsDoc = readJson("cn_stats.json");
      twStatsDoc = readJson("tw_stats.json");
      poe2dbUsHtml = fs.readFileSync(path.join(srcDir, "poe2db_us_psd.html"), "utf8");
      poe2dbCnHtml = fs.readFileSync(path.join(srcDir, "poe2db_cn_psd.html"), "utf8");
      poe2dbTwHtml = fs.readFileSync(path.join(srcDir, "poe2db_tw_psd.html"), "utf8");
    } else {
      const [intlRaw, cnRaw, twRaw, usHtml, cnHtml, twHtml] = await Promise.all([
        fetchText(LIVE_URLS.intlStats, args.proxyUrl),
        fetchText(LIVE_URLS.cnStats, args.proxyUrl),
        fetchText(LIVE_URLS.twStats, args.proxyUrl),
        fetchText(LIVE_URLS.poe2dbUs, args.proxyUrl),
        fetchText(LIVE_URLS.poe2dbCn, args.proxyUrl),
        fetchText(LIVE_URLS.poe2dbTw, args.proxyUrl),
      ]);
      intlStatsDoc = parseJsonSafely(intlRaw, LIVE_URLS.intlStats);
      cnStatsDoc = parseJsonSafely(cnRaw, LIVE_URLS.cnStats);
      twStatsDoc = parseJsonSafely(twRaw, LIVE_URLS.twStats);
      poe2dbUsHtml = usHtml;
      poe2dbCnHtml = cnHtml;
      poe2dbTwHtml = twHtml;
    }

    const built = buildAffinityCatalogFromSources({
      patch: args.patch,
      intlStatsDoc,
      cnStatsDoc,
      twStatsDoc,
      poe2dbUsHtml,
      poe2dbCnHtml,
      poe2dbTwHtml,
      assetsDataDir: args.assetsDataDir,
    });

    let writeResult: ReturnType<typeof writeAffinityCatalogAndTradeMeta> | null = null;
    if (args.write) {
      writeResult = writeAffinityCatalogAndTradeMeta({
        assetsDataDir: args.assetsDataDir,
        trade2MetaDir: args.trade2MetaDir,
        ...built,
      });
    }

    const summary = {
      mode: args.write ? "write" : "dry-run",
      entries: built.catalog.entries.length,
      tradeCounts: {
        intl: built.intlEntries.length,
        cn: built.cnEntries.length,
        tw: built.twEntries.length,
      },
      ...(writeResult !== null ? { writeResult } : {}),
    };
    console.log(
      args.json ? JSON.stringify(summary, null, 2) : `AFFINITY SYNC OK: ${JSON.stringify(summary)}`,
    );
    return 0;
  } catch (err) {
    console.error(
      `sync-affinity-catalog error: ${sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 240)}`,
    );
    return 2;
  }
}

if (import.meta.main) {
  runSyncAffinityCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(
        `sync-affinity-catalog fatal: ${sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 240)}`,
      );
      process.exitCode = 2;
    },
  );
}
