// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { parseJsonSafely, TRADE2_META_DATA_SUBDIR, TRADE2_META_SNAPSHOT_FILES } from "../guards.js";
import { syncAssetsManifestForDataDir } from "./assets_manifest.js";
import { deterministicGzip, writeGzipAtomic } from "./gzip_io.js";

export interface StagedAssetWrite {
  readonly fileName: string;
  readonly destPath: string;
  readonly payload: unknown;
}

export function readGzJsonFile(filePath: string, label: string = filePath): unknown {
  const text = gunzipSync(fs.readFileSync(filePath)).toString("utf8");
  return parseJsonSafely(text, label);
}

/** The nine snapshots, as paths below the data directory: the only files the budget skips. */
const UNBUDGETED_REL_PATHS: ReadonlySet<string> = new Set(
  TRADE2_META_SNAPSHOT_FILES.map((name) => `${TRADE2_META_DATA_SUBDIR}/${name}`),
);

/** What the budget counts, worded for the over-budget messages so a failure explains itself. */
export const DATA_BUDGET_SCOPE = `every file under assets/data, at any depth, except the ${TRADE2_META_SNAPSHOT_FILES.length} Trade2 snapshots in ${TRADE2_META_DATA_SUBDIR}/`;

export interface BudgetedDataFile {
  /** Path below the data directory, with `/` separators. */
  readonly relPath: string;
  readonly size: number;
}

function collectDataFiles(absDir: string, relDir: string, out: BudgetedDataFile[]): void {
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
    const absPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      collectDataFiles(absPath, relPath, out);
    } else if (entry.isFile() && !UNBUDGETED_REL_PATHS.has(relPath)) {
      out.push({ relPath, size: fs.statSync(absPath).size });
    }
  }
}

/**
 * The files the `TOTAL_BUNDLE_BUDGET_BYTES` budget counts: every file under `assets/data`,
 * subdirectories included, except the nine Trade2 snapshots (see `guards.ts` for why, and for
 * the package-side statement of the same rule). Any other file in the snapshot directory counts.
 */
export function listBudgetedDataFiles(absDataDir: string): BudgetedDataFile[] {
  const files: BudgetedDataFile[] = [];
  collectDataFiles(absDataDir, "", files);
  return files;
}

/**
 * The size the budget is checked against: `listBudgetedDataFiles`, with each staged replacement
 * (keyed by its path below the data directory) counted at its new size.
 */
export function computeTotalDataDirBytes(
  absDataDir: string,
  stagedSizes: ReadonlyMap<string, number>,
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const file of listBudgetedDataFiles(absDataDir)) {
    seen.add(file.relPath);
    total += stagedSizes.get(file.relPath) ?? file.size;
  }
  for (const [name, size] of stagedSizes) {
    if (!seen.has(name) && !UNBUDGETED_REL_PATHS.has(name)) {
      total += size;
    }
  }
  return total;
}

export function stageAndWriteSsotAssets(params: {
  readonly absDataDir: string;
  readonly stagedPayloads: readonly StagedAssetWrite[];
  readonly budgetBytes: number;
  readonly write: boolean;
  readonly budgetLabel: string;
}): { readonly totalAssetsDataBytes: number; readonly writtenFiles: string[] } {
  const stagedSizes = new Map<string, number>();
  for (const item of params.stagedPayloads) {
    stagedSizes.set(item.fileName, deterministicGzip(item.payload).gzBuffer.byteLength);
  }
  const totalAssetsDataBytes = computeTotalDataDirBytes(params.absDataDir, stagedSizes);
  if (totalAssetsDataBytes > params.budgetBytes) {
    throw new Error(
      `BLOCK_FATAL: ${params.budgetLabel} assets/data total (${totalAssetsDataBytes} B) exceeds 2.00 MiB SEA budget (${params.budgetBytes} B). The total counts ${DATA_BUDGET_SCOPE}.`,
    );
  }

  const writtenFiles: string[] = [];
  if (params.write) {
    for (const item of params.stagedPayloads) {
      writeGzipAtomic(item.destPath, item.payload);
      writtenFiles.push(item.destPath);
    }
    const manifestSync = syncAssetsManifestForDataDir(params.absDataDir);
    if (manifestSync !== null) {
      writtenFiles.push(manifestSync.manifestPath);
    }
  }
  return { totalAssetsDataBytes, writtenFiles };
}
