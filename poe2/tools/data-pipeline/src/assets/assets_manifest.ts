// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "../types.js";

export interface AssetsManifestFileEntry {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface SyncAssetsManifestResult {
  readonly manifestPath: string;
  readonly luaCount: number;
  readonly dataCount: number;
  readonly totalCount: number;
}

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function collectSubdirAssetEntries(
  assetsDir: string,
  subdir: "lua" | "data",
): AssetsManifestFileEntry[] {
  const rootDir = path.join(assetsDir, subdir);
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const rootStat = fs.lstatSync(rootDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [];
  }

  const collected: AssetsManifestFileEntry[] = [];
  function walk(absDir: string): void {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(absPath);
      } else if (stat.isFile()) {
        const buf = fs.readFileSync(absPath);
        collected.push({
          file: toPosix(path.relative(assetsDir, absPath)),
          bytes: buf.byteLength,
          sha256: createHash("sha256").update(buf).digest("hex"),
        });
      }
    }
  }

  walk(rootDir);
  collected.sort((a, b) => a.file.localeCompare(b.file));
  return collected;
}

/**
 * When data-pipeline writes SSOT bundles into `.../assets/data/` and a sibling
 * `.../assets/manifest.json` exists, refreshes `manifest.json`'s `counts` and
 * `files` (`bytes` & `sha256`) atomically so `arch-lint` never observes drift.
 */
export function syncAssetsManifestForDataDir(dataDir: string): SyncAssetsManifestResult | null {
  const absDataDir = path.resolve(dataDir);
  if (path.basename(absDataDir).toLowerCase() !== "data") {
    return null;
  }
  const assetsDir = path.dirname(absDataDir);
  const manifestPath = path.join(assetsDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  const stat = fs.lstatSync(manifestPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return null;
  }

  const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object in '${manifestPath}'`);
  }

  const luaEntries = collectSubdirAssetEntries(assetsDir, "lua");
  const dataEntries = collectSubdirAssetEntries(assetsDir, "data");
  const allEntries = [...luaEntries, ...dataEntries];

  const updated: Record<string, unknown> = {
    ...parsed,
    counts: {
      lua: luaEntries.length,
      data: dataEntries.length,
      total: allEntries.length,
    },
    files: allEntries,
  };

  const tmpPath = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, manifestPath);

  return {
    manifestPath,
    luaCount: luaEntries.length,
    dataCount: dataEntries.length,
    totalCount: allEntries.length,
  };
}

/**
 * The same refresh after a write into a directory directly inside `.../assets/data/`, such as the
 * Trade2 snapshots in `data/trade2_meta`. Null when `subdir` is anywhere else, so a caller's own
 * scratch directory is left alone.
 */
export function syncAssetsManifestForDataSubdir(subdir: string): SyncAssetsManifestResult | null {
  return syncAssetsManifestForDataDir(path.dirname(path.resolve(subdir)));
}
