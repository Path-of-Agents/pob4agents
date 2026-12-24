// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isPrototypePollutionKey } from "@pob4agents/core";
import { type RuneInstillCatalogDoc, RuneInstillCatalogDocSchema } from "../common/schemas.js";
import { sanitizeDiagnosticText } from "../common/text_security.js";
import {
  isDntItem,
  MAX_PAYLOAD_BYTES,
  parseJsonSafely,
  TOTAL_BUNDLE_BUDGET_BYTES,
} from "../guards.js";
import { parseModRunesLua } from "../lua/parsers.js";
import { parseWithSchema } from "../schemas.js";
import type { PreviousInstillRecord } from "../trade2/cn_instill_alignment.js";
import { isRecord } from "../types.js";
import { resolveDefaultSsotDataDir } from "./emit_ssot.js";
import { REPOE2_BASE_URL } from "./ingress_external.js";
import { readGzJsonFile, stageAndWriteSsotAssets } from "./ssot_staging.js";

export const SOUL_CORE_METADATA_PREFIX = "Metadata/Items/SoulCores/" as const;
export const REPOE2_BASE_ITEMS_URL = `${REPOE2_BASE_URL}/base_items.min.json` as const;
const REPOE2_SOURCE_TAG = "RePoE2 base_items.min.json";

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

function foldDiacriticsLower(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function isValidSoulCoreMetadataKey(key: string): boolean {
  if (!key.startsWith(SOUL_CORE_METADATA_PREFIX)) {
    return false;
  }
  if (isPrototypePollutionKey(key) || hasControlChar(key)) {
    return false;
  }
  const tail = key.slice(SOUL_CORE_METADATA_PREFIX.length);
  return tail.length > 0 && !tail.includes("/") && !tail.includes("\\") && tail.trim() === tail;
}

export interface DiacriticCanonicalization {
  readonly metadataId: string;
  readonly rawName: string;
  readonly canonicalName: string;
}

export interface ExtractSoulCoreMetadataResult {
  readonly soulCoreMetadataToEn: Readonly<Record<string, string>>;
  readonly totalExtracted: number;
  readonly canonicalizedDiacritics: readonly DiacriticCanonicalization[];
  readonly unmatchedMetadata: ReadonlyArray<{ readonly metadataId: string; readonly name: string }>;
  readonly missingRuneNames: readonly string[];
  readonly dntSkipped: number;
}

/**
 * Extracts `Metadata/Items/SoulCores/* -> canonical PoB2 English Name` from official GGG game-data
 * export (`RePoE2 base_items.min.json`) and cross-validates every entry against PoB2
 * `Data/ModRunes.lua` / `rune_instill_catalog.json.gz` rune names.
 */
export function extractSoulCoreMetadataMap(
  rawBaseItems: unknown,
  canonicalRuneNames: ReadonlySet<string>,
): ExtractSoulCoreMetadataResult {
  if (!isRecord(rawBaseItems)) {
    throw new Error("RePoE2 base_items payload must be a JSON object.");
  }

  const foldedToCanonical = new Map<string, string>();
  for (const name of canonicalRuneNames) {
    const folded = foldDiacriticsLower(name);
    if (!foldedToCanonical.has(folded)) {
      foldedToCanonical.set(folded, name);
    }
  }

  const extracted = new Map<string, string>();
  const coveredCanonical = new Set<string>();
  const canonicalizedDiacritics: DiacriticCanonicalization[] = [];
  const unmatchedMetadata: Array<{ readonly metadataId: string; readonly name: string }> = [];
  let dntSkipped = 0;

  for (const [metadataId, entry] of Object.entries(rawBaseItems)) {
    if (!isValidSoulCoreMetadataKey(metadataId)) {
      continue;
    }
    if (!isRecord(entry)) {
      continue;
    }
    const rawName = typeof entry.name === "string" ? entry.name.trim() : "";
    const releaseState = typeof entry.release_state === "string" ? entry.release_state : undefined;
    if (
      rawName.length === 0 ||
      hasControlChar(rawName) ||
      isDntItem({ name: rawName, release_state: releaseState })
    ) {
      dntSkipped += 1;
      continue;
    }

    if (canonicalRuneNames.size === 0) {
      extracted.set(metadataId, rawName);
      continue;
    }

    if (canonicalRuneNames.has(rawName)) {
      extracted.set(metadataId, rawName);
      coveredCanonical.add(rawName);
      continue;
    }

    const foldedMatch = foldedToCanonical.get(foldDiacriticsLower(rawName));
    if (foldedMatch !== undefined) {
      extracted.set(metadataId, foldedMatch);
      coveredCanonical.add(foldedMatch);
      canonicalizedDiacritics.push({
        metadataId,
        rawName,
        canonicalName: foldedMatch,
      });
      continue;
    }

    unmatchedMetadata.push({ metadataId, name: rawName });
  }

  const sortedEntries = [...extracted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const missingRuneNames = [...canonicalRuneNames]
    .filter((name) => !coveredCanonical.has(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return {
    soulCoreMetadataToEn: Object.fromEntries(sortedEntries),
    totalExtracted: sortedEntries.length,
    canonicalizedDiacritics,
    unmatchedMetadata,
    missingRuneNames,
    dntSkipped,
  };
}

export interface VerifySoulCoreCatalogResult {
  readonly ok: boolean;
  readonly entryCount: number;
  readonly runeCount: number;
  readonly violations: readonly string[];
}

/**
 * Offline integrity & drift check for `soul_core_metadata_to_en` inside `rune_instill_catalog.json.gz`.
 */
export function verifySoulCoreMetadataCatalog(
  catalog: RuneInstillCatalogDoc,
): VerifySoulCoreCatalogResult {
  const violations: string[] = [];
  const runeNames = new Set(catalog.runes.map((r) => r.name));
  const map = catalog.soul_core_metadata_to_en;
  if (map === undefined) {
    return {
      ok: false,
      entryCount: 0,
      runeCount: runeNames.size,
      violations: ["rune_instill_catalog.json.gz is missing 'soul_core_metadata_to_en'."],
    };
  }

  const keys = Object.keys(map);
  const coveredRunes = new Set<string>();
  let prevKey = "";
  for (const key of keys) {
    if (prevKey.length > 0 && prevKey > key) {
      violations.push(
        `soul_core_metadata_to_en keys are not deterministically sorted near '${key}'.`,
      );
      break;
    }
    prevKey = key;
    if (!isValidSoulCoreMetadataKey(key)) {
      violations.push(`Invalid SoulCore metadata key: '${sanitizeDiagnosticText(key, 96)}'`);
      continue;
    }
    const target = map[key];
    if (typeof target !== "string" || target.trim().length === 0 || hasControlChar(target)) {
      violations.push(`Invalid SoulCore target name for '${sanitizeDiagnosticText(key, 96)}'`);
      continue;
    }
    if (!runeNames.has(target)) {
      violations.push(
        `SoulCore target '${sanitizeDiagnosticText(target, 64)}' (from '${key}') is not in catalog runes[].`,
      );
      continue;
    }
    coveredRunes.add(target);
  }

  const missingRunes = [...runeNames].filter((name) => !coveredRunes.has(name)).sort();
  if (missingRunes.length > 0) {
    violations.push(
      `soul_core_metadata_to_en is missing ${missingRunes.length} catalog rune(s): ${missingRunes.slice(0, 5).join(", ")}`,
    );
  }

  return {
    ok: violations.length === 0,
    entryCount: keys.length,
    runeCount: runeNames.size,
    violations,
  };
}

/**
 * Reads any existing `soul_core_metadata_to_en` map from `rune_instill_catalog.json.gz`
 * in `outDir` (or the default SSOT data dir) so `regenerate --emit-ssot` preserves it losslessly.
 */
export interface ExistingCatalogState {
  readonly soulCoreMetadataToEn: Readonly<Record<string, string>> | null;
  readonly previousInstills: readonly PreviousInstillRecord[] | null;
}

/**
 * Reads any existing `soul_core_metadata_to_en` and `instills` from `rune_instill_catalog.json.gz`
 * in `outDir` (or the default SSOT data dir) so `regenerate` preserves SoulCore maps, migrates
 * verified instill CN names by English entity, and clears stale reused node IDs.
 */
export function loadExistingCatalogState(
  outDir?: string,
  defaultDirOverride?: string,
): ExistingCatalogState {
  const dirs: string[] = [];
  if (outDir !== undefined) dirs.push(path.resolve(outDir));
  if (defaultDirOverride !== undefined) {
    dirs.push(path.resolve(defaultDirOverride));
  } else {
    try {
      dirs.push(resolveDefaultSsotDataDir());
    } catch {
      // Ignore outside repo checkout.
    }
  }
  let soulCoreMetadataToEn: Readonly<Record<string, string>> | null = null;
  let previousInstills: readonly PreviousInstillRecord[] | null = null;
  for (const dir of dirs) {
    const catalogPath = path.join(dir, "rune_instill_catalog.json.gz");
    if (!fs.existsSync(catalogPath)) continue;
    try {
      const parsed = RuneInstillCatalogDocSchema.safeParse(
        readGzJsonFile(catalogPath, "rune_instill_catalog.json.gz"),
      );
      if (!parsed.success) continue;
      if (soulCoreMetadataToEn === null) {
        const sc = parsed.data.soul_core_metadata_to_en;
        if (sc !== undefined && Object.keys(sc).length > 0) {
          soulCoreMetadataToEn = sc;
        }
      }
      if (previousInstills === null && parsed.data.instills.length > 0) {
        previousInstills = parsed.data.instills.map((ins) => ({
          nodeId: ins.node_id,
          name: ins.name,
          zhCn: ins.zh_cn,
        }));
      }
      if (soulCoreMetadataToEn !== null && previousInstills !== null) {
        break;
      }
    } catch {
      // Fall through to next candidate directory.
    }
  }
  return { soulCoreMetadataToEn, previousInstills };
}

export function loadExistingSoulCoreMetadata(
  outDir?: string,
): Readonly<Record<string, string>> | null {
  return loadExistingCatalogState(outDir).soulCoreMetadataToEn;
}

export interface SyncSoulCoreMetadataOptions {
  readonly assetsDataDir: string;
  readonly repoe2FilePath?: string | undefined;
  readonly repoe2BaseItems?: unknown;
  readonly pob2Dir?: string | undefined;
  readonly write?: boolean | undefined;
  readonly allowPartial?: boolean | undefined;
  readonly bundleBudgetBytes?: number | undefined;
  readonly url?: string | undefined;
  readonly fetcher?:
    | ((
        url: string,
      ) => Promise<{ readonly ok: boolean; readonly status: number; readonly text: string }>)
    | undefined;
}

export interface SyncSoulCoreMetadataReport {
  readonly wroteFiles: boolean;
  readonly source: "injected" | "local_file" | "live_repoe2";
  readonly catalogRuneCount: number;
  readonly pob2ModRunesCount: number | null;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly canonicalizedDiacritics: readonly DiacriticCanonicalization[];
  readonly unmatchedMetadataCount: number;
  readonly missingRuneNames: readonly string[];
  readonly dntSkipped: number;
  readonly totalAssetsDataBytes: number;
  readonly budgetBytes: number;
  readonly writtenFiles: readonly string[];
}

async function defaultFetchText(
  url: string,
): Promise<{ readonly ok: boolean; readonly status: number; readonly text: string }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { "User-Agent": "pob4agents-data-pipeline/0.1" },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

function readPob2ModRunesNames(pob2Dir: string): Set<string> {
  const absRoot = path.resolve(pob2Dir);
  const modRunesPath =
    path.basename(absRoot).toLowerCase() === "data"
      ? path.join(absRoot, "ModRunes.lua")
      : path.join(absRoot, "Data", "ModRunes.lua");
  if (!fs.existsSync(modRunesPath) || !fs.statSync(modRunesPath).isFile()) {
    throw new Error(`PoB2 ModRunes.lua not found at '${modRunesPath}'.`);
  }
  const parsed = parseModRunesLua(fs.readFileSync(modRunesPath, "utf8"));
  return new Set(parsed.map((r) => r.name));
}

export async function syncSoulCoreMetadataToCatalog(
  options: SyncSoulCoreMetadataOptions,
): Promise<SyncSoulCoreMetadataReport> {
  const absDataDir = path.resolve(options.assetsDataDir);

  const catalogPath = path.join(absDataDir, "rune_instill_catalog.json.gz");
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`rune_instill_catalog.json.gz not found at '${catalogPath}'.`);
  }
  const curCatalog = parseWithSchema(
    RuneInstillCatalogDocSchema,
    readGzJsonFile(catalogPath, "rune_instill_catalog.json.gz"),
    "rune_instill_catalog.json.gz",
  );

  const catalogRuneNames = new Set(curCatalog.runes.map((r) => r.name));
  let pob2ModRunesCount: number | null = null;
  if (options.pob2Dir !== undefined && options.pob2Dir.trim().length > 0) {
    const pob2Names = readPob2ModRunesNames(options.pob2Dir);
    pob2ModRunesCount = pob2Names.size;
    for (const name of pob2Names) {
      if (!catalogRuneNames.has(name)) {
        throw new Error(
          `PoB2 Data/ModRunes.lua contains rune '${sanitizeDiagnosticText(name, 64)}' absent from rune_instill_catalog.json.gz.`,
        );
      }
    }
  }

  let rawBaseItems: unknown;
  let source: "injected" | "local_file" | "live_repoe2";
  if (options.repoe2BaseItems !== undefined) {
    rawBaseItems = options.repoe2BaseItems;
    source = "injected";
  } else if (options.repoe2FilePath !== undefined && options.repoe2FilePath.trim().length > 0) {
    const absFile = path.resolve(options.repoe2FilePath);
    const text = fs.readFileSync(absFile, "utf8");
    rawBaseItems = parseJsonSafely(text, absFile, MAX_PAYLOAD_BYTES);
    source = "local_file";
  } else {
    const targetUrl = options.url ?? REPOE2_BASE_ITEMS_URL;
    const fetcher = options.fetcher ?? defaultFetchText;
    const res = await fetcher(targetUrl);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch RePoE2 base_items from '${sanitizeDiagnosticText(targetUrl, 120)}': HTTP ${res.status}`,
      );
    }
    rawBaseItems = parseJsonSafely(res.text, targetUrl, MAX_PAYLOAD_BYTES);
    source = "live_repoe2";
  }

  const extracted = extractSoulCoreMetadataMap(rawBaseItems, catalogRuneNames);
  if (options.allowPartial !== true && extracted.missingRuneNames.length > 0) {
    throw new Error(
      `BLOCK_FATAL: SoulCore metadata extraction missed ${extracted.missingRuneNames.length} rune(s) from catalog: ${extracted.missingRuneNames.slice(0, 8).join(", ")}`,
    );
  }
  if (extracted.totalExtracted === 0) {
    throw new Error("BLOCK_FATAL: SoulCore metadata extraction produced 0 entries.");
  }

  const nextSource = curCatalog.source.includes(REPOE2_SOURCE_TAG)
    ? curCatalog.source
    : `${curCatalog.source}; ${REPOE2_SOURCE_TAG}`;

  const nextCatalog = parseWithSchema(
    RuneInstillCatalogDocSchema,
    {
      ...curCatalog,
      source: nextSource,
      soul_core_metadata_to_en: extracted.soulCoreMetadataToEn,
    },
    "rune_instill_catalog.json",
  );

  const verified = verifySoulCoreMetadataCatalog(nextCatalog);
  if (options.allowPartial !== true && !verified.ok) {
    throw new Error(`BLOCK_FATAL: SoulCore verification failed: ${verified.violations.join("; ")}`);
  }

  const budgetBytes = options.bundleBudgetBytes ?? TOTAL_BUNDLE_BUDGET_BYTES;
  const write = options.write === true;
  const { totalAssetsDataBytes, writtenFiles } = stageAndWriteSsotAssets({
    absDataDir,
    stagedPayloads: [
      {
        fileName: "rune_instill_catalog.json.gz",
        destPath: catalogPath,
        payload: nextCatalog,
      },
    ],
    budgetBytes,
    write,
    budgetLabel: "sync-soul-cores",
  });

  return {
    wroteFiles: write,
    source,
    catalogRuneCount: catalogRuneNames.size,
    pob2ModRunesCount,
    beforeCount: Object.keys(curCatalog.soul_core_metadata_to_en ?? {}).length,
    afterCount: extracted.totalExtracted,
    canonicalizedDiacritics: extracted.canonicalizedDiacritics,
    unmatchedMetadataCount: extracted.unmatchedMetadata.length,
    missingRuneNames: extracted.missingRuneNames,
    dntSkipped: extracted.dntSkipped,
    totalAssetsDataBytes,
    budgetBytes,
    writtenFiles,
  };
}
