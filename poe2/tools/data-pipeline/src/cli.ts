#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { DepthGuardError, PayloadSizeError } from "./guards.js";
import {
  type PipelineProfile,
  type RegenerateOptions,
  runRegeneratePipeline,
} from "./pipeline_runner.js";
import { SchemaValidationError } from "./schemas.js";
import { writeSchemaFingerprintsFile } from "./trade2/schema_fingerprints.js";

const VALID_PROFILES: ReadonlySet<string> = new Set([
  "full",
  "trade-only",
  "engine-only",
  "weights-only",
]);

type CliSubcommand = "regenerate" | "sync" | "build" | "verify" | "accept-baseline";

interface ParsedCliArgs {
  readonly help: boolean;
  readonly command: CliSubcommand;
  readonly json: boolean;
  readonly options: RegenerateOptions;
}

function defaultFixturesRoot(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i += 1) {
    const candidate = path.join(cursor, "fixtures");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");
}

function isPipelineProfile(val: string): val is PipelineProfile {
  return VALID_PROFILES.has(val);
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const fixturesRoot = defaultFixturesRoot();
  let command: CliSubcommand = "regenerate";
  let metaDir = path.join(fixturesRoot, "trade2_meta");
  let luaDataDir: string | undefined;
  let poe2RootDir: string | undefined;
  let zhDir: string | undefined;
  let trade2CnDir: string | undefined;
  let modsviewPath: string | undefined;
  let overridesPath: string | undefined;
  let factsPath: string | undefined;
  let ee2Dir: string | undefined;
  let baselineFingerprintsPath: string | undefined;
  let outDir: string | undefined;
  let poe2Patch = "1.0.0";
  let profile: PipelineProfile = "full";
  let offline = false;
  let acceptDrift = false;
  let reason: string | undefined;
  let writeGz = false;
  let emitSsot = false;
  let json = false;
  let help = false;

  let startIdx = 0;
  const first = argv[0];
  if (first === "sync" || first === "build" || first === "verify" || first === "accept-baseline") {
    command = first;
    startIdx = 1;
    if (first === "sync" || first === "build") {
      emitSsot = true;
    }
  }

  for (let i = startIdx; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      break;
    }
    if (arg === "--json") {
      json = true;
    } else if (arg === "--write-gz") {
      writeGz = true;
    } else if (arg === "--emit-ssot") {
      emitSsot = true;
    } else if (arg === "--write-ssot") {
      emitSsot = true;
      if (outDir === undefined) {
        outDir = resolveDefaultSsotDataDir();
      }
    } else if (arg === "--offline") {
      offline = true;
    } else if (arg === "--accept-drift") {
      acceptDrift = true;
    } else if (arg === "--profile" && argv[i + 1] !== undefined) {
      const next = argv[i + 1] ?? "";
      if (!isPipelineProfile(next)) {
        throw new Error(
          `Invalid --profile '${next}' (expected full|trade-only|engine-only|weights-only)`,
        );
      }
      profile = next;
      i += 1;
    } else if (arg === "--reason" && argv[i + 1] !== undefined) {
      reason = argv[i + 1];
      i += 1;
    } else if (arg === "--meta-dir" && argv[i + 1] !== undefined) {
      metaDir = argv[i + 1] ?? metaDir;
      i += 1;
    } else if (arg === "--lua-dir" && argv[i + 1] !== undefined) {
      luaDataDir = argv[i + 1];
      i += 1;
    } else if (arg === "--pob2-dir" && argv[i + 1] !== undefined) {
      poe2RootDir = argv[i + 1];
      if (luaDataDir === undefined && poe2RootDir !== undefined) {
        luaDataDir = path.join(poe2RootDir, "Data");
      }
      i += 1;
    } else if (arg === "--zh-dir" && argv[i + 1] !== undefined) {
      zhDir = argv[i + 1];
      i += 1;
    } else if (arg === "--trade2-cn-dir" && argv[i + 1] !== undefined) {
      trade2CnDir = argv[i + 1];
      i += 1;
    } else if (arg === "--modsview" && argv[i + 1] !== undefined) {
      modsviewPath = argv[i + 1];
      i += 1;
    } else if (arg === "--overrides" && argv[i + 1] !== undefined) {
      overridesPath = argv[i + 1];
      i += 1;
    } else if (arg === "--facts" && argv[i + 1] !== undefined) {
      factsPath = argv[i + 1];
      i += 1;
    } else if (arg === "--ee2-dir" && argv[i + 1] !== undefined) {
      ee2Dir = argv[i + 1];
      i += 1;
    } else if (arg === "--baseline-fp" && argv[i + 1] !== undefined) {
      baselineFingerprintsPath = argv[i + 1];
      i += 1;
    } else if ((arg === "--out" || arg === "--out-dir") && argv[i + 1] !== undefined) {
      outDir = argv[i + 1];
      i += 1;
    } else if (arg === "--patch" && argv[i + 1] !== undefined) {
      poe2Patch = argv[i + 1] ?? poe2Patch;
      i += 1;
    } else if (arg !== undefined) {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    help,
    command,
    json,
    options: {
      metaDir,
      poe2Patch,
      profile,
      offline,
      acceptDrift,
      writeGz,
      emitSsot,
      ...(reason !== undefined ? { reason } : {}),
      ...(luaDataDir !== undefined ? { luaDataDir } : {}),
      ...(poe2RootDir !== undefined ? { poe2RootDir } : {}),
      ...(zhDir !== undefined ? { zhDir } : {}),
      ...(trade2CnDir !== undefined ? { trade2CnDir } : {}),
      ...(modsviewPath !== undefined ? { modsviewPath } : {}),
      ...(overridesPath !== undefined ? { overridesPath } : {}),
      ...(factsPath !== undefined ? { factsPath } : {}),
      ...(ee2Dir !== undefined ? { ee2Dir } : {}),
      ...(baselineFingerprintsPath !== undefined ? { baselineFingerprintsPath } : {}),
      ...(outDir !== undefined ? { outDir } : {}),
    },
  };
}

function exitCodeForError(err: unknown): number {
  return err instanceof DepthGuardError ||
    err instanceof PayloadSizeError ||
    err instanceof SchemaValidationError
    ? 2
    : 1;
}

function runAcceptBaseline(parsed: ParsedCliArgs): number {
  const baselinePath = parsed.options.baselineFingerprintsPath;
  const reason = parsed.options.reason ?? "";
  if (baselinePath === undefined) {
    console.error("accept-baseline requires --baseline-fp <file>");
    return 1;
  }
  if (reason.trim().length === 0) {
    console.error("accept-baseline requires a non-empty --reason <text>");
    return 1;
  }

  const { baselineFingerprintsPath: _ignored, outDir: _ignoredOut, ...rest } = parsed.options;
  const res = runRegeneratePipeline({
    ...rest,
    acceptDrift: true,
    reason,
  });
  if (res.gateSeverity === "BLOCK_FATAL") {
    console.error(`accept-baseline BLOCK_FATAL: ${res.fatalReasons.join("; ")}`);
    return 2;
  }
  const absBaseline = path.resolve(baselinePath);
  fs.mkdirSync(path.dirname(absBaseline), { recursive: true });
  writeSchemaFingerprintsFile(absBaseline, res.fingerprints);
  if (parsed.json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          command: "accept-baseline",
          baselinePath: absBaseline,
          overallHash: res.fingerprints.overallHash,
          reason,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `ACCEPTED BASELINE: hash=${res.fingerprints.overallHash.slice(0, 12)} reason="${reason}"`,
    );
  }
  return 0;
}

export function runRegenerateCli(argv: readonly string[]): number {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`data-pipeline argument error: ${msg}`);
    return 1;
  }

  if (parsed.help) {
    console.log(
      [
        "Usage: regenerate [sync|build|verify|accept-baseline] [options]",
        "  --profile <full|trade-only|engine-only|weights-only>",
        "  --offline",
        "  --meta-dir <dir> --lua-dir <dir> --pob2-dir <dir> --zh-dir <dir> --trade2-cn-dir <dir>",
        "    (--trade2-cn-dir expects intl_{static,items,stats}.json and cn_{static,items,stats}.json)",
        "  --modsview <file> --overrides <file> --facts <file> --ee2-dir <dir>",
        "  --baseline-fp <file> --out-dir <dir> --patch <ver>",
        "  --accept-drift --reason <text> [--write-gz] [--emit-ssot] [--write-ssot (default: poe2/assets/data)] [--json]",
      ].join("\n"),
    );
    return 0;
  }

  try {
    if (parsed.command === "accept-baseline") {
      return runAcceptBaseline(parsed);
    }

    const res = runRegeneratePipeline(parsed.options);
    if (parsed.json) {
      console.log(
        JSON.stringify(
          {
            ok: res.ok,
            gateSeverity: res.gateSeverity,
            exitCode: res.exitCode,
            profile: res.profile,
            overallHash: res.fingerprints.overallHash,
            tableCount: Object.keys(res.fingerprints.tables).length,
            missingTranslations: res.statMap.missingTranslations.length,
            breakingViolations: res.fingerprintCheck?.breakingViolations ?? [],
            fatalReasons: res.fatalReasons,
            driftWarnings: res.driftWarnings,
            totalBundleBytes: res.manifest?.total_disk_bytes ?? null,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `POE2 DATA PIPELINE [${res.profile}]: gate=${res.gateSeverity} hash=${res.fingerprints.overallHash.slice(0, 12)} tables=${Object.keys(res.fingerprints.tables).length} missingL10n=${res.statMap.missingTranslations.length}`,
      );
    }
    return res.exitCode;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`data-pipeline error: ${msg}`);
    return exitCodeForError(err);
  }
}

const isMainEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  process.exitCode = runRegenerateCli(process.argv.slice(2));
}
