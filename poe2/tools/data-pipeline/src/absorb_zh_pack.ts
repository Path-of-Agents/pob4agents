#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { absorbPobToolsZhPack } from "./assets/zh_pack_absorb.js";
import { sanitizeDiagnosticText } from "./poe2db/html_parser.js";

export interface AbsorbZhPackCliArgs {
  readonly help: boolean;
  readonly zhDir: string | undefined;
  readonly pob2Dir: string | undefined;
  readonly assetsDataDir: string;
  readonly patch: string;
  readonly write: boolean;
  readonly json: boolean;
}

export function parseAbsorbZhPackArgs(argv: readonly string[]): AbsorbZhPackCliArgs {
  let help = false;
  let zhDir: string | undefined;
  let pob2Dir: string | undefined;
  let assetsDataDir = resolveDefaultSsotDataDir();
  let patch = "1.0.0";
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
    if (arg === "--write") {
      markOnce("--write");
      write = true;
    } else if (arg === "--dry-run") {
      markOnce("--dry-run");
      write = false;
    } else if (arg === "--json") {
      markOnce("--json");
      json = true;
    } else if (arg === "--zh-dir") {
      markOnce("--zh-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--zh-dir requires a directory path value.");
      }
      zhDir = val;
      i += 1;
    } else if (arg === "--pob2-dir") {
      markOnce("--pob2-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--pob2-dir requires a directory path value.");
      }
      pob2Dir = val;
      i += 1;
    } else if (arg === "--assets-dir") {
      markOnce("--assets-dir");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--assets-dir requires a directory path value.");
      }
      assetsDataDir = path.resolve(val);
      i += 1;
    } else if (arg === "--patch") {
      markOnce("--patch");
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("-")) {
        throw new Error("--patch requires a version value.");
      }
      patch = val;
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${sanitizeDiagnosticText(arg, 64)}`);
    } else {
      throw new Error(`Unexpected positional argument: ${sanitizeDiagnosticText(arg, 64)}`);
    }
  }

  return { help, zhDir, pob2Dir, assetsDataDir, patch, write, json };
}

export function runAbsorbZhPackCli(argv: readonly string[]): number {
  let args: AbsorbZhPackCliArgs;
  try {
    args = parseAbsorbZhPackArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`absorb-zh-pack argument error: ${sanitizeDiagnosticText(msg, 240)}`);
    return 1;
  }

  if (args.help) {
    console.log(
      [
        "Usage: absorb-zh-pack --zh-dir <dir> [--pob2-dir <dir>] [--assets-dir <dir>] [--patch <ver>] [--write | --dry-run] [--json]",
        "  Non-regressively absorbs PobTools-zh entries into SSOT assets/data/*.json.gz with",
        "  PoE1 suffix and Han-folded gem collision guards, then syncs assets/manifest.json.",
      ].join("\n"),
    );
    return 0;
  }

  if (args.zhDir === undefined) {
    console.error("absorb-zh-pack argument error: --zh-dir <dir> is required.");
    return 1;
  }

  try {
    const report = absorbPobToolsZhPack({
      assetsDataDir: args.assetsDataDir,
      zhDir: args.zhDir,
      pob2Dir: args.pob2Dir,
      patch: args.patch,
      write: args.write,
    });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        [
          `POBTOOLS-ZH ABSORB [${report.wroteFiles ? "WRITE" : "DRY-RUN"}] patch=${report.patch}`,
          `  bases:    ${report.enBases.before}->${report.enBases.after} (+${report.enBases.added.length})`,
          `  craft:    zh_to_base ${report.craftL10n.zhToBaseBefore}->${report.craftL10n.zhToBaseAfter} (+${report.craftL10n.addedZhToBase}), zh_stat_templates ${report.craftL10n.zhStatTemplatesBefore}->${report.craftL10n.zhStatTemplatesAfter} (+${report.craftL10n.addedZhStatTemplates})`,
          `  wegame:   gemsCN empty ${report.wegameRunesGems.gemsEmptyCnBefore}->${report.wegameRunesGems.gemsEmptyCnAfter} (+${report.wegameRunesGems.gemsFilledCn}), gemsTW empty ${report.wegameRunesGems.gemsEmptyTwBefore}->${report.wegameRunesGems.gemsEmptyTwAfter} (+${report.wegameRunesGems.gemsFilledTw}), collisions ${report.wegameRunesGems.foldedCollisionsBefore}->${report.wegameRunesGems.foldedCollisionsAfter}`,
          `  catalog:  runesTW ${report.runeInstillCatalog.runesTwBefore}->${report.runeInstillCatalog.runesTwAfter}, runesCN ${report.runeInstillCatalog.runesCnBefore}->${report.runeInstillCatalog.runesCnAfter}, spiritCN ${report.runeInstillCatalog.spiritSupportsCnBefore}->${report.runeInstillCatalog.spiritSupportsCnAfter}`,
          `  uniques:  zh_to_unique ${report.wegameCnStatPatch.zhToUniqueBefore}->${report.wegameCnStatPatch.zhToUniqueAfter} (+${report.wegameCnStatPatch.addedTwUniques}, skipped=${report.wegameCnStatPatch.skippedConflictOrAmbiguous})`,
          `  bundle:   ${report.totalAssetsDataBytes}/${report.budgetBytes} B`,
        ].join("\n"),
      );
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`absorb-zh-pack error: ${sanitizeDiagnosticText(msg, 240)}`);
    return 2;
  }
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  process.exitCode = runAbsorbZhPackCli(process.argv.slice(2));
}
