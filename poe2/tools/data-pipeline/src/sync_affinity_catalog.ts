#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAffinityCatalogFromSources,
  verifyAffinityCatalogOffline,
  writeAffinityCatalogAndTradeMeta,
} from "./assets/affinity_catalog.js";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { sanitizeDiagnosticText } from "./common/text_security.js";
import { parseJsonSafely } from "./guards.js";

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
  readonly write: boolean;
  readonly json: boolean;
  readonly patch: string;
  readonly assetsDataDir: string;
  readonly trade2MetaDir: string;
}

function defaultTrade2MetaDir(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i += 1) {
    const candidate = path.join(cursor, "fixtures", "trade2_meta");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/trade2_meta");
}

export function parseSyncAffinityArgs(argv: readonly string[]): SyncAffinityCliArgs {
  let help = false;
  let check = false;
  let live = false;
  let fromDir: string | undefined;
  let write = false;
  let json = false;
  let patch = "1.0.0";
  let assetsDataDir = resolveDefaultSsotDataDir();
  let trade2MetaDir = defaultTrade2MetaDir();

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
    } else if (arg === "--patch") {
      const next = argv[++i];
      if (next === undefined || next.startsWith("-")) throw new Error("--patch requires a version");
      patch = next.trim();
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
  return { help, check, live, fromDir, write, json, patch, assetsDataDir, trade2MetaDir };
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "pob4agents-data-pipeline/1.0" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.text();
}

export async function runSyncAffinityCli(argv: readonly string[]): Promise<number> {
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
      "Usage: sync-affinity-catalog (--check | --live | --from-dir <dir>) [--write | --dry-run] [--assets-dir <dir>] [--meta-dir <dir>] [--json]",
    );
    return 0;
  }

  if (args.check || (!args.live && args.fromDir === undefined)) {
    const res = verifyAffinityCatalogOffline(args.assetsDataDir, args.trade2MetaDir);
    if (args.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `AFFINITY CATALOG CHECK ok=${res.ok} entries=${res.entryCount} (L=${res.lesserCount}/M=${res.moderateCount}/G=${res.greaterCount}) trade2=(intl=${res.intlMatchedCount},cn=${res.cnMatchedCount},tw=${res.twMatchedCount}) assets=${res.totalAssetsDataBytes}/${res.budgetBytes}B`,
      );
      for (const v of res.violations) {
        console.error(`  violation: ${v}`);
      }
    }
    return res.ok ? 0 : 1;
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
        fetchText(LIVE_URLS.intlStats),
        fetchText(LIVE_URLS.cnStats),
        fetchText(LIVE_URLS.twStats),
        fetchText(LIVE_URLS.poe2dbUs),
        fetchText(LIVE_URLS.poe2dbCn),
        fetchText(LIVE_URLS.poe2dbTw),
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

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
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
