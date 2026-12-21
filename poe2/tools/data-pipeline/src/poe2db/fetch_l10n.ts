#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { syncAssetsManifestForDataDir } from "../assets/assets_manifest.js";
import { resolveDefaultSsotDataDir } from "../assets/emit_ssot.js";
import { deterministicGzip, writeGzipAtomic } from "../assets/gzip_io.js";
import {
  computeTotalDataDirBytes,
  DATA_BUDGET_SCOPE,
  readGzJsonFile,
} from "../assets/ssot_staging.js";
import { loadDefaultHanFoldMap, loadHanFoldMap } from "../common/pobtools_zh.js";
import {
  CraftL10nDocSchema,
  EnBasesDocSchema,
  RuneInstillCatalogDocSchema,
  WegameCnStatPatchDocSchema,
  WegameRunesGemsDocSchema,
} from "../common/schemas.js";
import { TOTAL_BUNDLE_BUDGET_BYTES } from "../guards.js";
import {
  assertMinimumEntries,
  extractPoe2dbEntityMap,
  extractPoe2dbPageTitleZh,
  extractPoe2dbSingleItemTitleZh,
  mergeEntityMaps,
  normalizePoe2dbSlugKey,
  type Poe2dbEntityKind,
  sanitizeDiagnosticText,
} from "./html_parser.js";
import {
  type FetchHtmlOptions,
  type FetchHtmlResult,
  fetchHtmlWithProxy,
  InvalidArgsError,
} from "./http_client.js";
import {
  applyPoe2dbOverlayToReferenceBundle,
  applyPoe2dbOverlayToWegameRunesGems,
  Poe2ReferenceBundleDocSchema,
  type ReferenceOverlayStats,
  resolvePoe2dbSinglePageSlug,
  stripUniqueSlugPrefix,
  type WegameOverlayStats,
} from "./l10n_overlay.js";
import {
  appendMissingTreeNodesToReferenceBundle,
  applyPoe2dbOverlayToCraftAndPatch,
  applyPoe2dbOverlayToInstillCatalog,
  type CraftAndPatchOverlayStats,
  findBasesMissingCn,
  type InstillOverlayStats,
  resolvePoe2dbBaseCategorySlug,
  toPoe2dbPageSlug,
} from "./ssot_l10n_overlay.js";

export const POE2DB_BASE_URL = "https://poe2db.tw";
const MAX_SINGLE_PAGE_FALLBACKS = 20;
// Pinned verbatim in offline SEA E2E `ground-*` goldens (`kw_spirit-influenced`,
// `kw_spirit_of_the_owl`) and locked `game-store` reference tests (`kw_crimson_assault`,
// `kw_hollow_palm_technique`); remove once goldens and locked tests are refreshed together.
const GOLDEN_LOCKED_REFERENCE_SLUGS: ReadonlySet<string> = new Set([
  "kw_spirit-influenced",
  "kw_spirit_of_the_owl",
  "kw_crimson_assault",
  "kw_hollow_palm_technique",
]);

interface PageSpec {
  readonly locale: "cn" | "tw";
  readonly slug: string;
  readonly kind: Poe2dbEntityKind;
  readonly minEntries: number;
}

const INDEX_PAGES: readonly PageSpec[] = [
  { locale: "cn", slug: "Skill_Gems", kind: "gem", minEntries: 200 },
  { locale: "cn", slug: "Support_Gems", kind: "gem", minEntries: 300 },
  { locale: "cn", slug: "Spirit_Gems", kind: "gem", minEntries: 30 },
  { locale: "cn", slug: "Gem", kind: "gem", minEntries: 500 },
  { locale: "cn", slug: "Augment", kind: "augment", minEntries: 100 },
  { locale: "cn", slug: "Rune", kind: "augment", minEntries: 50 },
  { locale: "cn", slug: "Soul_Core", kind: "augment", minEntries: 20 },
  { locale: "cn", slug: "Idol", kind: "augment", minEntries: 10 },
  { locale: "cn", slug: "Ascendancy_class", kind: "passive", minEntries: 200 },
  { locale: "cn", slug: "Keystone", kind: "passive", minEntries: 30 },
  { locale: "cn", slug: "Unique_item", kind: "unique", minEntries: 400 },
  { locale: "cn", slug: "Keywords", kind: "keyword", minEntries: 800 },
  { locale: "tw", slug: "Skill_Gems", kind: "gem", minEntries: 200 },
  { locale: "tw", slug: "Support_Gems", kind: "gem", minEntries: 300 },
  { locale: "tw", slug: "Spirit_Gems", kind: "gem", minEntries: 30 },
  { locale: "tw", slug: "Gem", kind: "gem", minEntries: 500 },
  { locale: "tw", slug: "Augment", kind: "augment", minEntries: 100 },
  { locale: "tw", slug: "Rune", kind: "augment", minEntries: 50 },
  { locale: "tw", slug: "Soul_Core", kind: "augment", minEntries: 20 },
  { locale: "tw", slug: "Idol", kind: "augment", minEntries: 10 },
] as const;

export type HtmlFetcher = (url: string, options?: FetchHtmlOptions) => Promise<FetchHtmlResult>;

export interface SyncPoe2dbL10nOptions {
  readonly dataDir: string;
  readonly baseUrl?: string | undefined;
  readonly proxyUrl?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly budgetBytes?: number | undefined;
  readonly fetchHtml?: HtmlFetcher | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export interface SyncPoe2dbL10nResult {
  readonly dryRun: boolean;
  readonly dataDir: string;
  readonly wegame: WegameOverlayStats;
  readonly reference: ReferenceOverlayStats;
  readonly addedTreeReferenceEntries: number;
  readonly craftAndPatch?: CraftAndPatchOverlayStats | undefined;
  readonly instills?: InstillOverlayStats | undefined;
  readonly singlePageFallbacksFetched: number;
  readonly totalDataDirBytes: number;
  readonly budgetBytes: number;
  readonly writtenFiles: readonly string[];
}

function isExpectedLocaleFinalUrl(finalUrl: string, locale: "cn" | "tw"): boolean {
  try {
    return new URL(finalUrl).pathname.toLowerCase().startsWith(`/${locale}/`);
  } catch {
    return false;
  }
}

async function fetchCnSinglePageTitle(
  fetchHtml: HtmlFetcher,
  baseUrl: string,
  pageSlug: string,
  fetchOpts: FetchHtmlOptions,
): Promise<string | null> {
  const res = await fetchHtml(`${baseUrl}/cn/${encodeURIComponent(pageSlug)}`, fetchOpts);
  if (res.status !== 200 || !isExpectedLocaleFinalUrl(res.finalUrl, "cn")) {
    return null;
  }
  return extractPoe2dbSingleItemTitleZh(res.html) ?? extractPoe2dbPageTitleZh(res.html);
}

async function fetchRequiredPage(
  fetchHtml: HtmlFetcher,
  baseUrl: string,
  spec: PageSpec,
  fetchOpts: FetchHtmlOptions,
): Promise<ReadonlyMap<string, string>> {
  const url = `${baseUrl}/${spec.locale}/${spec.slug}`;
  const res = await fetchHtml(url, fetchOpts);
  if (res.status !== 200) {
    throw new Error(
      `PoE2DB fetch failed for '${spec.locale}/${spec.slug}': unexpected HTTP ${res.status}.`,
    );
  }
  if (!isExpectedLocaleFinalUrl(res.finalUrl, spec.locale)) {
    throw new Error(
      `PoE2DB fetch failed for '${spec.locale}/${spec.slug}': redirected outside /${spec.locale}/ (${sanitizeDiagnosticText(res.finalUrl, 120)}).`,
    );
  }
  const map = extractPoe2dbEntityMap(res.html, spec.kind);
  assertMinimumEntries(map, spec.minEntries, `${spec.locale}/${spec.slug}`);
  return map;
}

interface StagedGzOutput {
  readonly fileName: string;
  readonly destPath: string;
  readonly payload: unknown;
}

async function syncSiblingSsotL10n(params: {
  readonly absDataDir: string;
  readonly baseUrl: string;
  readonly fetchHtml: HtmlFetcher;
  readonly fetchOpts: FetchHtmlOptions;
  readonly uniqueCn: ReadonlyMap<string, string>;
  readonly hanFoldMap: ReadonlyMap<string, string>;
}): Promise<{
  readonly outputs: StagedGzOutput[];
  readonly craftAndPatch?: CraftAndPatchOverlayStats | undefined;
  readonly instills?: InstillOverlayStats | undefined;
}> {
  const { absDataDir, baseUrl, fetchHtml, fetchOpts, uniqueCn, hanFoldMap } = params;
  const outputs: StagedGzOutput[] = [];
  const enBasesPath = path.join(absDataDir, "poe2_en_bases.json.gz");
  const craftPath = path.join(absDataDir, "poe2_craft_l10n.json.gz");
  const statPatchPath = path.join(absDataDir, "wegame_cn_stat_patch.json.gz");
  const catalogPath = path.join(absDataDir, "rune_instill_catalog.json.gz");

  let craftAndPatch: CraftAndPatchOverlayStats | undefined;
  if (fs.existsSync(enBasesPath) && fs.existsSync(craftPath) && fs.existsSync(statPatchPath)) {
    const enBases = EnBasesDocSchema.parse(readGzJsonFile(enBasesPath, path.basename(enBasesPath)));
    const curCraft = CraftL10nDocSchema.parse(readGzJsonFile(craftPath, path.basename(craftPath)));
    const curPatch = WegameCnStatPatchDocSchema.parse(
      readGzJsonFile(statPatchPath, path.basename(statPatchPath)),
    );
    const missingBases = findBasesMissingCn(enBases, curCraft, curPatch, hanFoldMap);
    const baseCnMap = new Map<string, string>();
    const categorySlugs = new Set<string>();
    for (const item of missingBases) {
      const catSlug = resolvePoe2dbBaseCategorySlug(item.slug);
      if (catSlug !== null) categorySlugs.add(catSlug);
    }
    const catSlugList = [...categorySlugs].sort();
    for (let i = 0; i < catSlugList.length; i += 8) {
      const batch = catSlugList.slice(i, i + 8);
      const batchResults = await Promise.all(
        batch.map(async (catSlug) => {
          const res = await fetchHtml(`${baseUrl}/cn/${encodeURIComponent(catSlug)}`, fetchOpts);
          if (res.status !== 200 || !isExpectedLocaleFinalUrl(res.finalUrl, "cn")) {
            return new Map<string, string>();
          }
          return extractPoe2dbEntityMap(res.html, "base");
        }),
      );
      for (const map of batchResults) {
        for (const [k, v] of map) {
          if (!baseCnMap.has(k)) baseCnMap.set(k, v);
        }
      }
    }
    for (const item of missingBases) {
      const key = normalizePoe2dbSlugKey(item.base);
      if (baseCnMap.has(key)) continue;
      const pageSlug = toPoe2dbPageSlug(item.base);
      if (pageSlug.length === 0) continue;
      const titleZh = await fetchCnSinglePageTitle(fetchHtml, baseUrl, pageSlug, fetchOpts);
      if (titleZh !== null) {
        baseCnMap.set(key, titleZh);
      }
    }
    const cpRes = applyPoe2dbOverlayToCraftAndPatch({
      enBases,
      craft: curCraft,
      patch: curPatch,
      baseCnBySlugKey: baseCnMap,
      uniqueCnBySlugKey: uniqueCn,
      hanFoldMap,
      absDataDir,
    });
    craftAndPatch = cpRes.stats;
    if (cpRes.stats.basesFilledCn > 0) {
      outputs.push({
        fileName: "poe2_craft_l10n.json.gz",
        destPath: craftPath,
        payload: cpRes.craft,
      });
    }
    if (cpRes.stats.basesFilledCn > 0 || cpRes.stats.uniquesAddedCn > 0) {
      outputs.push({
        fileName: "wegame_cn_stat_patch.json.gz",
        destPath: statPatchPath,
        payload: cpRes.patch,
      });
    }
  }

  let instills: InstillOverlayStats | undefined;
  if (fs.existsSync(catalogPath)) {
    const curCatalog = RuneInstillCatalogDocSchema.parse(
      readGzJsonFile(catalogPath, path.basename(catalogPath)),
    );
    const instillCnMap = new Map<string, string>();
    for (const ins of curCatalog.instills) {
      if (ins.zh_cn.trim().length > 0) continue;
      const pageSlug = toPoe2dbPageSlug(ins.name);
      if (pageSlug.length === 0) continue;
      const titleZh = await fetchCnSinglePageTitle(fetchHtml, baseUrl, pageSlug, fetchOpts);
      if (titleZh !== null) {
        instillCnMap.set(normalizePoe2dbSlugKey(ins.name), titleZh);
      }
    }
    const insRes = applyPoe2dbOverlayToInstillCatalog(curCatalog, instillCnMap, hanFoldMap);
    instills = insRes.stats;
    if (insRes.stats.instillsFilledCn > 0) {
      outputs.push({
        fileName: "rune_instill_catalog.json.gz",
        destPath: catalogPath,
        payload: insRes.catalog,
      });
    }
  }

  return {
    outputs,
    ...(craftAndPatch !== undefined ? { craftAndPatch } : {}),
    ...(instills !== undefined ? { instills } : {}),
  };
}

/**
 * Fetches PoE2 1.0 CN/TW entity names from `poe2db.tw` to repair missing or cross-script-
 * contaminated localizations across `wegame_runes_gems.json.gz`, `poe2db_reference.json.gz`,
 * and (when present) sibling SSOT base/unique/instill catalogs.
 */
export async function syncPoe2dbL10n(
  options: SyncPoe2dbL10nOptions,
): Promise<SyncPoe2dbL10nResult> {
  const absDataDir = path.resolve(options.dataDir);
  const baseUrl = (options.baseUrl ?? POE2DB_BASE_URL).replace(/\/+$/, "");
  const dryRun = options.dryRun === true;
  const budgetBytes = options.budgetBytes ?? TOTAL_BUNDLE_BUDGET_BYTES;
  const fetchHtml = options.fetchHtml ?? fetchHtmlWithProxy;
  const fetchOpts: FetchHtmlOptions = {
    ...(options.proxyUrl !== undefined ? { proxyUrl: options.proxyUrl } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  };

  const wegamePath = path.join(absDataDir, "wegame_runes_gems.json.gz");
  const refPath = path.join(absDataDir, "poe2db_reference.json.gz");
  const existingWegame = WegameRunesGemsDocSchema.parse(
    readGzJsonFile(wegamePath, path.basename(wegamePath)),
  );
  const existingRef = Poe2ReferenceBundleDocSchema.parse(
    readGzJsonFile(refPath, path.basename(refPath)),
  );

  const pageMaps = new Map<string, ReadonlyMap<string, string>>();
  const fetchedResults = await Promise.all(
    INDEX_PAGES.map(async (spec) => {
      const map = await fetchRequiredPage(fetchHtml, baseUrl, spec, fetchOpts);
      return [`${spec.locale}/${spec.slug}`, map] as const;
    }),
  );
  for (const [key, map] of fetchedResults) {
    pageMaps.set(key, map);
  }

  const getMap = (key: string): ReadonlyMap<string, string> => pageMaps.get(key) ?? new Map();

  const gemsCn = mergeEntityMaps(
    getMap("cn/Skill_Gems"),
    getMap("cn/Support_Gems"),
    getMap("cn/Spirit_Gems"),
    getMap("cn/Gem"),
  );
  const gemsTw = mergeEntityMaps(
    getMap("tw/Skill_Gems"),
    getMap("tw/Support_Gems"),
    getMap("tw/Spirit_Gems"),
    getMap("tw/Gem"),
  );
  const runesCn = mergeEntityMaps(
    getMap("cn/Augment"),
    getMap("cn/Rune"),
    getMap("cn/Soul_Core"),
    getMap("cn/Idol"),
  );
  const runesTw = mergeEntityMaps(
    getMap("tw/Augment"),
    getMap("tw/Rune"),
    getMap("tw/Soul_Core"),
    getMap("tw/Idol"),
  );
  const ascendancyCn = getMap("cn/Ascendancy_class");
  const keystoneCn = getMap("cn/Keystone");
  const uniqueCn = getMap("cn/Unique_item");
  const keywordCn = getMap("cn/Keywords");

  const hanFoldMap = fs.existsSync(path.join(absDataDir, "han_fold.json"))
    ? loadHanFoldMap(absDataDir)
    : loadDefaultHanFoldMap();
  const wegameOverlayRes = applyPoe2dbOverlayToWegameRunesGems(existingWegame, {
    gemsCn,
    gemsTw,
    runesCn,
    runesTw,
    hanFoldMap,
  });

  const baseFallbackCn = mergeEntityMaps(gemsCn, runesCn, keystoneCn);
  const singlePageFallbackMap = new Map<string, string>();
  let singlePageFallbacksFetched = 0;

  for (const entry of existingRef.entries) {
    if (entry.kind !== "unique") {
      continue;
    }
    if (entry.nameZh !== undefined && entry.nameZh.trim().length > 0) {
      continue;
    }
    const nameKey = normalizePoe2dbSlugKey(entry.name);
    const slugKey = normalizePoe2dbSlugKey(stripUniqueSlugPrefix(entry.slug));
    if (
      uniqueCn.has(nameKey) ||
      uniqueCn.has(slugKey) ||
      baseFallbackCn.has(nameKey) ||
      baseFallbackCn.has(slugKey)
    ) {
      continue;
    }
    if (singlePageFallbacksFetched >= MAX_SINGLE_PAGE_FALLBACKS) {
      break;
    }
    singlePageFallbacksFetched += 1;
    const pageSlug = resolvePoe2dbSinglePageSlug(entry);
    const titleZh = await fetchCnSinglePageTitle(fetchHtml, baseUrl, pageSlug, fetchOpts);
    if (titleZh !== null) {
      singlePageFallbackMap.set(slugKey, titleZh);
    }
  }

  const refOverlayRes = applyPoe2dbOverlayToReferenceBundle(existingRef, {
    keywordCn,
    ascendancyCn,
    keystoneCn,
    uniqueCn,
    fallbackCn: mergeEntityMaps(baseFallbackCn, singlePageFallbackMap),
    hanFoldMap,
    preserveSlugs: GOLDEN_LOCKED_REFERENCE_SLUGS,
  });
  const treeRefRes = appendMissingTreeNodesToReferenceBundle(
    refOverlayRes.bundle,
    absDataDir,
    ascendancyCn,
    keystoneCn,
    hanFoldMap,
  );

  const siblingRes = await syncSiblingSsotL10n({
    absDataDir,
    baseUrl,
    fetchHtml,
    fetchOpts,
    uniqueCn,
    hanFoldMap,
  });

  const stagedOutputs: StagedGzOutput[] = [
    { fileName: "wegame_runes_gems.json.gz", destPath: wegamePath, payload: wegameOverlayRes.doc },
    { fileName: "poe2db_reference.json.gz", destPath: refPath, payload: treeRefRes.bundle },
    ...siblingRes.outputs,
  ];
  const craftAndPatchStats = siblingRes.craftAndPatch;
  const instillStats = siblingRes.instills;

  // Fail-closed 2.00 MiB total assets/data budget verification BEFORE touching disk.
  const overrides = new Map<string, number>();
  for (const out of stagedOutputs) {
    overrides.set(out.fileName, deterministicGzip(out.payload).gzBuffer.byteLength);
  }
  const totalDataDirBytes = computeTotalDataDirBytes(absDataDir, overrides);
  if (totalDataDirBytes > budgetBytes) {
    throw new Error(
      `BLOCK_FATAL: assets/data total size ${totalDataDirBytes} bytes exceeds hard budget ${budgetBytes} bytes (2.00 MiB). The total counts ${DATA_BUDGET_SCOPE}.`,
    );
  }

  const writtenFiles: string[] = [];
  if (!dryRun) {
    for (const out of stagedOutputs) {
      writeGzipAtomic(out.destPath, out.payload);
      writtenFiles.push(out.destPath);
    }

    const syncedManifest = syncAssetsManifestForDataDir(absDataDir);
    if (syncedManifest !== null) {
      writtenFiles.push(syncedManifest.manifestPath);
    }
  }

  return {
    dryRun,
    dataDir: absDataDir,
    wegame: wegameOverlayRes.stats,
    reference: refOverlayRes.stats,
    addedTreeReferenceEntries: treeRefRes.addedCount,
    ...(craftAndPatchStats !== undefined ? { craftAndPatch: craftAndPatchStats } : {}),
    ...(instillStats !== undefined ? { instills: instillStats } : {}),
    singlePageFallbacksFetched,
    totalDataDirBytes,
    budgetBytes,
    writtenFiles,
  };
}

export interface ParsedSyncPoe2dbCliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly dataDir: string;
  readonly proxyUrl?: string | undefined;
}

export function parseSyncPoe2dbCliArgs(argv: readonly string[]): ParsedSyncPoe2dbCliArgs {
  let help = false;
  let json = false;
  let dryRun = false;
  let dataDir: string | undefined;
  let proxyUrl: string | undefined;
  const seenFlags = new Set<string>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--json") {
      if (seenFlags.has("--json")) {
        throw new InvalidArgsError("Duplicate flag: --json");
      }
      seenFlags.add("--json");
      json = true;
    } else if (arg === "--dry-run") {
      if (seenFlags.has("--dry-run")) {
        throw new InvalidArgsError("Duplicate flag: --dry-run");
      }
      seenFlags.add("--dry-run");
      dryRun = true;
    } else if (arg === "--data-dir") {
      if (seenFlags.has("--data-dir")) {
        throw new InvalidArgsError("Duplicate flag: --data-dir");
      }
      seenFlags.add("--data-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new InvalidArgsError("--data-dir requires a directory path value.");
      }
      dataDir = val;
      i += 1;
    } else if (arg === "--proxy") {
      if (seenFlags.has("--proxy")) {
        throw new InvalidArgsError("Duplicate flag: --proxy");
      }
      seenFlags.add("--proxy");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new InvalidArgsError("--proxy requires a proxy URL value.");
      }
      proxyUrl = val;
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new InvalidArgsError(`Unknown flag: ${sanitizeDiagnosticText(arg, 64)}`);
    } else {
      throw new InvalidArgsError(
        `Unexpected positional argument: ${sanitizeDiagnosticText(arg, 64)}`,
      );
    }
  }

  return {
    help,
    json,
    dryRun,
    dataDir: dataDir ?? resolveDefaultSsotDataDir(),
    ...(proxyUrl !== undefined ? { proxyUrl } : {}),
  };
}

export async function runSyncPoe2dbCli(
  argv: readonly string[],
  fetchHtml: HtmlFetcher = fetchHtmlWithProxy,
): Promise<number> {
  let parsed: ParsedSyncPoe2dbCliArgs;
  try {
    parsed = parseSyncPoe2dbCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`sync-poe2db-l10n argument error: ${sanitizeDiagnosticText(msg, 240)}`);
    return 1;
  }

  if (parsed.help) {
    console.log(
      [
        "Usage: sync-poe2db-l10n [--data-dir <dir>] [--proxy <url>] [--dry-run] [--json]",
        "  Fills ONLY missing zh_cn/zh_tw in wegame_runes_gems.json.gz and missing nameZh",
        "  in poe2db_reference.json.gz from poe2db.tw, then syncs assets/manifest.json.",
      ].join("\n"),
    );
    return 0;
  }

  try {
    const res = await syncPoe2dbL10n({
      dataDir: parsed.dataDir,
      dryRun: parsed.dryRun,
      fetchHtml,
      ...(parsed.proxyUrl !== undefined ? { proxyUrl: parsed.proxyUrl } : {}),
    });
    if (parsed.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `POE2DB L10N SYNC (${res.dryRun ? "dry-run" : "written"}): ` +
          `gemsCN ${res.wegame.gemsBeforeEmptyCn}->${res.wegame.gemsAfterEmptyCn} (+${res.wegame.gemsFilledCn}), ` +
          `gemsTW ${res.wegame.gemsBeforeEmptyTw}->${res.wegame.gemsAfterEmptyTw} (+${res.wegame.gemsFilledTw}), ` +
          `runesCN ${res.wegame.runesBeforeEmptyCn}->${res.wegame.runesAfterEmptyCn} (+${res.wegame.runesFilledCn}), ` +
          `refMissing ${res.reference.beforeMissingZh}->${res.reference.afterMissingZh} (+${res.reference.filledZh}), ` +
          `dataBytes=${res.totalDataDirBytes}/${res.budgetBytes}`,
      );
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`sync-poe2db-l10n error: ${sanitizeDiagnosticText(msg, 240)}`);
    return err instanceof InvalidArgsError ? 1 : 2;
  }
}

if (import.meta.main) {
  runSyncPoe2dbCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`sync-poe2db-l10n fatal: ${sanitizeDiagnosticText(msg, 240)}`);
      process.exitCode = 2;
    });
}
