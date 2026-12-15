// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { loadHanFoldMap, loadPobToolsZhDir, type PobToolsZhPack } from "../common/pobtools_zh.js";
import {
  CraftL10nDocSchema,
  EnBasesDocSchema,
  type ModsviewWeightsDoc,
  ModsviewWeightsDocSchema,
  RuneInstillCatalogDocSchema,
  WegameCnStatPatchDocSchema,
  WegameRunesGemsDocSchema,
} from "../common/schemas.js";
import { parseJsonSafely, TOTAL_BUNDLE_BUDGET_BYTES } from "../guards.js";
import { parseBasesLua, parseUniquesLua } from "../lua/parsers.js";
import { parseGeneratedUniquesLua } from "../lua/parsers_extended.js";
import { type Pob2BaseItem, parseWithSchema } from "../schemas.js";
import { syncAssetsManifestForDataDir } from "./assets_manifest.js";
import {
  assertSafeOutDir,
  collectModsviewTemplateKeys,
  deterministicGzip,
  isCraftStatTemplate,
  writeGzipAtomic,
} from "./emit_ssot.js";
import {
  absorbRuneInstillCatalog,
  absorbTwUniquesNonRegressively,
  absorbWegameRunesGems,
  type CatalogAbsorbStats,
  isSafeCjkTranslation,
  type PatchUniquesAbsorbStats,
  sortRecordEntries,
  type WegameAbsorbStats,
} from "./zh_pack_merge.js";

export interface AbsorbPobToolsZhOptions {
  readonly assetsDataDir: string;
  readonly zhDir: string;
  readonly pob2Dir?: string | undefined;
  readonly patch?: string | undefined;
  readonly write?: boolean | undefined;
  readonly bundleBudgetBytes?: number | undefined;
}

export interface AbsorbPobToolsZhReport {
  readonly patch: string;
  readonly wroteFiles: boolean;
  readonly enBases: {
    readonly before: number;
    readonly after: number;
    readonly added: readonly string[];
  };
  readonly craftL10n: {
    readonly zhToBaseBefore: number;
    readonly zhToBaseAfter: number;
    readonly addedZhToBase: number;
    readonly zhStatTemplatesBefore: number;
    readonly zhStatTemplatesAfter: number;
    readonly addedZhStatTemplates: number;
  };
  readonly wegameRunesGems: WegameAbsorbStats;
  readonly runeInstillCatalog: CatalogAbsorbStats;
  readonly wegameCnStatPatch: PatchUniquesAbsorbStats;
  readonly totalAssetsDataBytes: number;
  readonly budgetBytes: number;
  readonly writtenFiles: readonly string[];
}

function readGzJson(filePath: string): unknown {
  const text = gunzipSync(fs.readFileSync(filePath)).toString("utf8");
  return parseJsonSafely(text, filePath);
}

function readLuaDirSorted(
  dirPath: string,
): Array<{ readonly name: string; readonly text: string }> {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".lua"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      name: entry.name,
      text: fs.readFileSync(path.join(dirPath, entry.name), "utf8"),
    }));
}

function loadPob2BasesAndUniques(pob2Dir: string | undefined): {
  readonly bases: readonly Pob2BaseItem[];
  readonly uniqueNames: ReadonlySet<string>;
} {
  if (pob2Dir === undefined || pob2Dir.trim().length === 0) {
    return { bases: [], uniqueNames: new Set() };
  }
  const absRoot = path.resolve(pob2Dir);
  const dataDir =
    path.basename(absRoot).toLowerCase() === "data" ? absRoot : path.join(absRoot, "Data");
  if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
    throw new Error(`--pob2-dir Data directory does not exist: '${dataDir}'`);
  }

  const bases: Pob2BaseItem[] = [];
  for (const file of readLuaDirSorted(path.join(dataDir, "Bases"))) {
    bases.push(...parseBasesLua(file.text));
  }

  const uniqueNames = new Set<string>();
  for (const file of readLuaDirSorted(path.join(dataDir, "Uniques"))) {
    const classHint = path.basename(file.name, path.extname(file.name));
    for (const u of parseUniquesLua(file.text, classHint)) {
      const clean = u.name.trim();
      if (clean.length > 0) uniqueNames.add(clean);
    }
  }
  const generatedPath = path.join(dataDir, "Uniques", "Special", "Generated.lua");
  if (fs.existsSync(generatedPath) && fs.statSync(generatedPath).isFile()) {
    for (const u of parseGeneratedUniquesLua(fs.readFileSync(generatedPath, "utf8"))) {
      const clean = u.name.trim();
      if (clean.length > 0) uniqueNames.add(clean);
    }
  }
  return { bases, uniqueNames };
}

function assertNonEmptyZhPack(zhDir: string, zhPack: PobToolsZhPack): void {
  const total =
    Object.keys(zhPack.cnItems).length +
    Object.keys(zhPack.twItems).length +
    Object.keys(zhPack.cnGems).length +
    Object.keys(zhPack.twGems).length +
    Object.keys(zhPack.cnStats).length +
    Object.keys(zhPack.twStats).length;
  if (total === 0) {
    throw new Error(`No PobTools-zh entries found under '${path.resolve(zhDir)}'`);
  }
}

function computeTotalDataDirBytes(
  absDataDir: string,
  stagedSizes: ReadonlyMap<string, number>,
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const entry of fs.readdirSync(absDataDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    seen.add(entry.name);
    total += stagedSizes.get(entry.name) ?? fs.statSync(path.join(absDataDir, entry.name)).size;
  }
  for (const [name, size] of stagedSizes) {
    if (!seen.has(name)) total += size;
  }
  return total;
}

/**
 * Non-regressively absorbs a `PobTools-zh` PoE2 pack (and optional PoB2 `Data/{Bases,Uniques}`
 * additions) into existing SSOT `assets/data/*.json.gz` files:
 * - Never overwrites existing non-empty valid translations.
 * - Rejects PoE1 support gem suffixes (`（辅）`/`辅助`) and any candidate that would introduce
 *   a new same-`isSupport` Han-folded gem collision.
 * - Enforces the fail-closed 2.00 MiB total `assets/data` SEA budget before touching disk.
 */
export function absorbPobToolsZhPack(options: AbsorbPobToolsZhOptions): AbsorbPobToolsZhReport {
  const absDataDir = path.resolve(options.assetsDataDir);
  assertSafeOutDir(absDataDir);
  const patch = options.patch ?? "1.0.0";
  const write = options.write === true;
  const budgetBytes = options.bundleBudgetBytes ?? TOTAL_BUNDLE_BUDGET_BYTES;

  const zhPack = loadPobToolsZhDir(options.zhDir);
  assertNonEmptyZhPack(options.zhDir, zhPack);
  const { bases: pob2Bases, uniqueNames: pob2UniqueNames } = loadPob2BasesAndUniques(
    options.pob2Dir,
  );

  const enBasesPath = path.join(absDataDir, "poe2_en_bases.json.gz");
  const craftPath = path.join(absDataDir, "poe2_craft_l10n.json.gz");
  const catalogPath = path.join(absDataDir, "rune_instill_catalog.json.gz");
  const wegameRgPath = path.join(absDataDir, "wegame_runes_gems.json.gz");
  const statPatchPath = path.join(absDataDir, "wegame_cn_stat_patch.json.gz");
  const modsviewPath = path.join(absDataDir, "modsview_weights.json.gz");

  const curEnBases = parseWithSchema(EnBasesDocSchema, readGzJson(enBasesPath), enBasesPath);
  const curCraft = parseWithSchema(CraftL10nDocSchema, readGzJson(craftPath), craftPath);
  const curCatalog = parseWithSchema(
    RuneInstillCatalogDocSchema,
    readGzJson(catalogPath),
    catalogPath,
  );
  const curWegame = parseWithSchema(
    WegameRunesGemsDocSchema,
    readGzJson(wegameRgPath),
    wegameRgPath,
  );
  const curPatch = parseWithSchema(
    WegameCnStatPatchDocSchema,
    readGzJson(statPatchPath),
    statPatchPath,
  );
  const modsviewDoc: ModsviewWeightsDoc | null = fs.existsSync(modsviewPath)
    ? parseWithSchema(ModsviewWeightsDocSchema, readGzJson(modsviewPath), modsviewPath)
    : null;
  const modsviewKeys = collectModsviewTemplateKeys(modsviewDoc);
  const hanFoldMap = loadHanFoldMap(absDataDir);

  const enBasesMap = new Map<string, string>(Object.entries(curEnBases));
  const enBasesBefore = enBasesMap.size;
  const addedBases: string[] = [];
  for (const base of pob2Bases) {
    if (!enBasesMap.has(base.name)) {
      enBasesMap.set(base.name, base.baseSlug);
      addedBases.push(base.name);
    }
  }
  addedBases.sort();
  const nextEnBases = parseWithSchema(
    EnBasesDocSchema,
    sortRecordEntries(enBasesMap),
    "poe2_en_bases.json",
  );
  const sortedBaseNames = Object.keys(nextEnBases).sort();

  const zhToBaseMap = new Map<string, string>(Object.entries(curCraft.zh_to_base));
  const zhToBaseBefore = zhToBaseMap.size;
  for (const enName of sortedBaseNames) {
    const candidates = [
      Object.hasOwn(zhPack.cnItems, enName) ? zhPack.cnItems[enName]?.trim() : undefined,
      Object.hasOwn(zhPack.twItems, enName) ? zhPack.twItems[enName]?.trim() : undefined,
    ];
    for (const cand of candidates) {
      if (cand !== undefined && isSafeCjkTranslation(cand) && !zhToBaseMap.has(cand)) {
        zhToBaseMap.set(cand, enName);
      }
    }
  }

  const zhStatTemplatesMap = new Map<string, string>(Object.entries(curCraft.zh_stat_templates));
  const zhStatTemplatesBefore = zhStatTemplatesMap.size;
  for (const [en, zhText] of [
    ...Object.entries(zhPack.cnStats),
    ...Object.entries(zhPack.twStats),
  ]) {
    if (!isCraftStatTemplate(en, modsviewKeys)) continue;
    const cleanZh = zhText.trim();
    if (isSafeCjkTranslation(cleanZh) && !zhStatTemplatesMap.has(cleanZh)) {
      zhStatTemplatesMap.set(cleanZh, en);
    }
  }

  const nextCraft = parseWithSchema(
    CraftL10nDocSchema,
    {
      ...curCraft,
      version: patch,
      base_to_slug: { ...nextEnBases },
      zh_to_base: sortRecordEntries(zhToBaseMap),
      zh_stat_templates: sortRecordEntries(zhStatTemplatesMap),
    },
    "poe2_craft_l10n.json",
  );

  const wegameRes = absorbWegameRunesGems(curWegame, sortedBaseNames, zhPack, hanFoldMap, patch);
  const catalogRes = absorbRuneInstillCatalog(curCatalog, wegameRes.doc, zhPack, patch);
  const patchRes = absorbTwUniquesNonRegressively(curPatch, zhPack, pob2UniqueNames, patch);

  const stagedPayloads = [
    { fileName: "poe2_en_bases.json.gz", destPath: enBasesPath, payload: nextEnBases },
    { fileName: "poe2_craft_l10n.json.gz", destPath: craftPath, payload: nextCraft },
    { fileName: "rune_instill_catalog.json.gz", destPath: catalogPath, payload: catalogRes.doc },
    { fileName: "wegame_runes_gems.json.gz", destPath: wegameRgPath, payload: wegameRes.doc },
    { fileName: "wegame_cn_stat_patch.json.gz", destPath: statPatchPath, payload: patchRes.doc },
  ] as const;

  const stagedSizes = new Map<string, number>();
  for (const item of stagedPayloads) {
    stagedSizes.set(item.fileName, deterministicGzip(item.payload).gzBuffer.byteLength);
  }
  const totalAssetsDataBytes = computeTotalDataDirBytes(absDataDir, stagedSizes);
  if (totalAssetsDataBytes > budgetBytes) {
    throw new Error(
      `BLOCK_FATAL: Absorbed assets/data total (${totalAssetsDataBytes} B) exceeds 2.00 MiB SEA budget (${budgetBytes} B).`,
    );
  }

  const writtenFiles: string[] = [];
  if (write) {
    for (const item of stagedPayloads) {
      writeGzipAtomic(item.destPath, item.payload);
      writtenFiles.push(item.destPath);
    }
    const manifestSync = syncAssetsManifestForDataDir(absDataDir);
    if (manifestSync !== null) {
      writtenFiles.push(manifestSync.manifestPath);
    }
  }

  return {
    patch,
    wroteFiles: write,
    enBases: { before: enBasesBefore, after: enBasesMap.size, added: addedBases },
    craftL10n: {
      zhToBaseBefore,
      zhToBaseAfter: zhToBaseMap.size,
      addedZhToBase: zhToBaseMap.size - zhToBaseBefore,
      zhStatTemplatesBefore,
      zhStatTemplatesAfter: zhStatTemplatesMap.size,
      addedZhStatTemplates: zhStatTemplatesMap.size - zhStatTemplatesBefore,
    },
    wegameRunesGems: wegameRes.stats,
    runeInstillCatalog: catalogRes.stats,
    wegameCnStatPatch: patchRes.stats,
    totalAssetsDataBytes,
    budgetBytes,
    writtenFiles,
  };
}
