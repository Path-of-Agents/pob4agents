// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { parseJsonSafely } from "../guards.js";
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

export function computeTotalDataDirBytes(
  absDataDir: string,
  stagedSizes: ReadonlyMap<string, number>,
): number {
  let total = 0;
  const seen = new Set<string>();
  for (const entry of fs.readdirSync(absDataDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    seen.add(entry.name);
    total += stagedSizes.get(entry.name) ?? fs.statSync(path.join(absDataDir, entry.name)).size;
  }
  for (const [name, size] of stagedSizes) {
    if (!seen.has(name)) {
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
      `BLOCK_FATAL: ${params.budgetLabel} assets/data total (${totalAssetsDataBytes} B) exceeds 2.00 MiB SEA budget (${params.budgetBytes} B).`,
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
