#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCookbookAsset, checkCookbookDrift } from "./compiler.js";

interface CookbookCliArgs {
  readonly mode: "build" | "check";
  readonly entriesDir?: string | undefined;
  readonly outPath?: string | undefined;
  readonly syncManifest: boolean;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): CookbookCliArgs {
  let mode: "build" | "check" = "check";
  let entriesDir: string | undefined;
  let outPath: string | undefined;
  let syncManifest = true;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--build") {
      mode = "build";
    } else if (arg === "--check") {
      mode = "check";
    } else if (arg === "--no-sync-manifest") {
      syncManifest = false;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--entries-dir") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing path after --entries-dir");
      }
      entriesDir = path.resolve(next);
      i += 1;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing path after --out");
      }
      outPath = path.resolve(next);
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown cookbook CLI argument: ${arg}`);
    }
  }

  return { mode, entriesDir, outPath, syncManifest, json };
}

export function runCookbookCli(argv: readonly string[]): number {
  let args: CookbookCliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (args.mode === "build") {
    try {
      const res = buildCookbookAsset({
        entriesDir: args.entriesDir,
        outPath: args.outPath,
        syncManifest: args.syncManifest,
      });
      if (args.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `COOKBOOK BUILD OK: ${res.fileCount} files -> ${res.outPath} (${res.diskBytes} B gz / ${res.uncompressedBytes} B raw, sha256=${res.sha256.slice(0, 12)})`,
        );
      }
      return 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }

  const report = checkCookbookDrift({
    entriesDir: args.entriesDir,
    outPath: args.outPath,
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `COOKBOOK CHECK OK: ${report.fileCount} entries (active=${report.counts.active}, needsReverify=${report.counts.needsReverify}, archived=${report.counts.upstreamFixed + report.counts.retired}), ${report.diskBytes} B gz, zero drift.`,
    );
  } else {
    for (const v of report.violations) {
      console.error(`FAIL [cookbook] ${v.file} (${v.slug}): ${v.message}`);
    }
    if (report.missingOutput) {
      console.error(
        "FAIL [cookbook] Missing compiled artifact assets/data/mechanics_cookbook.json.gz. Run `pnpm cookbook:build`.",
      );
    } else if (report.drifted) {
      console.error(
        "FAIL [cookbook] Committed assets/data/mechanics_cookbook.json.gz drifted from cookbook/entries/*.md. Run `pnpm cookbook:build`.",
      );
    }
  }
  return report.ok ? 0 : 1;
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  process.exitCode = runCookbookCli(process.argv.slice(2));
}
