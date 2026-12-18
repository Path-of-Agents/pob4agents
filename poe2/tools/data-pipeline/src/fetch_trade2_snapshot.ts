#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath } from "node:url";
import { syncAssetsManifestForDataSubdir } from "./assets/assets_manifest.js";
import {
  resolveDefaultTrade2MetaDir,
  resolveTrade2DriftDirFor,
} from "./assets/trade2_meta_dirs.js";
import { fetchTrade2Snapshot } from "./trade2/snapshot.js";

interface FetchCliArgs {
  readonly metaDir: string;
  readonly driftDir: string;
  readonly help: boolean;
}

function parseArgs(argv: readonly string[]): FetchCliArgs {
  let metaDir = resolveDefaultTrade2MetaDir();
  let driftDir = "";
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --out");
      }
      metaDir = path.resolve(next);
      i += 1;
    } else if (arg === "--drift-out") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing directory path after --drift-out");
      }
      driftDir = path.resolve(next);
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    metaDir,
    driftDir: driftDir.length > 0 ? driftDir : resolveTrade2DriftDirFor(metaDir),
    help,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: fetch-trade2-snapshot [--out <meta-dir>] [--drift-out <drift-dir>] [--help]",
    );
    return;
  }
  const summary = await fetchTrade2Snapshot(args.metaDir, args.driftDir);
  // The default snapshots are indexed runtime assets; a custom --out is not, and syncs nothing.
  const manifestSync = syncAssetsManifestForDataSubdir(args.metaDir);
  console.log(
    JSON.stringify(
      { summary, ...(manifestSync !== null ? { assetsManifest: manifestSync.manifestPath } : {}) },
      null,
      2,
    ),
  );
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(msg);
    process.exitCode = 1;
  });
}
