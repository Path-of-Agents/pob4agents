#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { syncSoulCoreMetadataToCatalog } from "./assets/soul_cores_metadata.js";
import { sanitizeDiagnosticText } from "./common/text_security.js";

export interface SyncSoulCoresCliArgs {
  readonly help: boolean;
  readonly live: boolean;
  readonly repoe2File: string | undefined;
  readonly pob2Dir: string | undefined;
  readonly assetsDataDir: string;
  readonly write: boolean;
  readonly json: boolean;
}

export function parseSyncSoulCoresArgs(argv: readonly string[]): SyncSoulCoresCliArgs {
  let help = false;
  let live = false;
  let repoe2File: string | undefined;
  let pob2Dir: string | undefined;
  let assetsDataDir = resolveDefaultSsotDataDir();
  let write = false;
  let json = false;
  const seenFlags = new Set<string>();

  const markOnce = (flag: string): void => {
    if (seenFlags.has(flag)) {
      throw new Error(`Duplicate flag: ${flag}`);
    }
    seenFlags.add(flag);
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--live") {
      markOnce("--live");
      live = true;
    } else if (arg === "--write") {
      markOnce("--write");
      write = true;
    } else if (arg === "--dry-run") {
      markOnce("--dry-run");
      write = false;
    } else if (arg === "--json") {
      markOnce("--json");
      json = true;
    } else if (arg === "--repoe2-file") {
      markOnce("--repoe2-file");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--repoe2-file requires a JSON file path.");
      }
      repoe2File = path.resolve(val);
      i += 1;
    } else if (arg === "--pob2-dir") {
      markOnce("--pob2-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--pob2-dir requires a directory path.");
      }
      pob2Dir = path.resolve(val);
      i += 1;
    } else if (arg === "--assets-dir") {
      markOnce("--assets-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--assets-dir requires a directory path.");
      }
      assetsDataDir = path.resolve(val);
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${sanitizeDiagnosticText(arg, 64)}`);
    } else {
      throw new Error(`Unexpected positional argument: ${sanitizeDiagnosticText(arg, 64)}`);
    }
  }

  return { help, live, repoe2File, pob2Dir, assetsDataDir, write, json };
}

export async function runSyncSoulCoresCli(argv: readonly string[]): Promise<number> {
  let args: SyncSoulCoresCliArgs;
  try {
    args = parseSyncSoulCoresArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`sync-soul-cores argument error: ${sanitizeDiagnosticText(msg, 240)}`);
    return 1;
  }

  if (args.help) {
    console.log(
      [
        "Usage: sync-soul-cores (--live | --repoe2-file <path>) [--pob2-dir <dir>] [--assets-dir <dir>] [--write | --dry-run] [--json]",
        "  Extracts official Metadata/Items/SoulCores/* -> English Name from RePoE2 base_items.min.json,",
        "  cross-validates against PoB2 Data/ModRunes.lua and rune_instill_catalog.json.gz, and syncs assets/manifest.json.",
      ].join("\n"),
    );
    return 0;
  }

  if (!args.live && args.repoe2File === undefined) {
    console.error("sync-soul-cores argument error: specify either --live or --repoe2-file <path>.");
    return 1;
  }

  try {
    const report = await syncSoulCoreMetadataToCatalog({
      assetsDataDir: args.assetsDataDir,
      repoe2FilePath: args.repoe2File,
      pob2Dir: args.pob2Dir,
      write: args.write,
    });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        [
          `SOUL-CORES SYNC [${report.wroteFiles ? "WRITE" : "DRY-RUN"}] source=${report.source}`,
          `  entries:  ${report.beforeCount}->${report.afterCount} / ${report.catalogRuneCount} catalog runes (pob2=${report.pob2ModRunesCount ?? "n/a"})`,
          `  diacrit:  ${report.canonicalizedDiacritics.length} canonicalized, unmatched=${report.unmatchedMetadataCount}, missing=${report.missingRuneNames.length}`,
          `  bundle:   ${report.totalAssetsDataBytes}/${report.budgetBytes} B`,
        ].join("\n"),
      );
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`sync-soul-cores error: ${sanitizeDiagnosticText(msg, 240)}`);
    return 2;
  }
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  runSyncSoulCoresCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`sync-soul-cores fatal error: ${sanitizeDiagnosticText(msg, 240)}`);
      process.exitCode = 2;
    },
  );
}
