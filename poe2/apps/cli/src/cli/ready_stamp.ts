// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, isRecord, readOptionalString } from "@pob4agents/core";
import type { GlobalCliFlags } from "./types.js";

export const READY_STAMP_FILENAME = ".ready-version";
const WIN32_RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const MAX_RENAME_RETRIES = 6;

const CHANGELOG_EXCLUDED_COMMANDS: ReadonlySet<string> = new Set([
  "--help",
  "-h",
  "help",
  "--version",
  "-V",
  "-v",
  "version",
  "changelog",
  "bootstrap",
  "update",
  "setup",
  "_lua-host",
  "_daemon",
  "serve",
  "stop",
  "export",
  "import",
  "save",
]);

const SKILL_SYNC_EXCLUDED_COMMANDS: ReadonlySet<string> = new Set([
  "setup",
  "update",
  "help",
  "changelog",
  "version",
  "--version",
  "-V",
  "-v",
  "--help",
  "-h",
  "_lua-host",
  "_daemon",
  "serve",
  "stop",
]);

export function resolveReadyStampPath(runtimeDir: string): string {
  return path.join(path.resolve(runtimeDir), READY_STAMP_FILENAME);
}

/**
 * Single small-file fast-path readiness probe (~0.08ms).
 * Returns `true` only when `<runtimeDir>/.ready-version` exists and its trimmed content matches
 * `version.trim()` (ensuring A -> B -> A downgrades always re-run startup checks).
 */
export function hasReadyStamp(runtimeDir: string, version: string): boolean {
  const expected = version.trim();
  if (expected.length === 0) {
    return false;
  }
  try {
    return fs.readFileSync(resolveReadyStampPath(runtimeDir), "utf8").trim() === expected;
  } catch {
    return false;
  }
}

function pauseSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // SharedArrayBuffer unavailable; fall through to immediate retry.
  }
}

/**
 * Atomically write `<runtimeDir>/.ready-version` (`wx` unique temp file + `rename` with Win32 retry).
 * Returns `false` silently when `runtimeDir` is read-only or unwritable.
 */
export function writeReadyStamp(runtimeDir: string, version: string): boolean {
  const normalized = version.trim();
  if (normalized.length === 0) {
    return false;
  }
  const targetPath = resolveReadyStampPath(runtimeDir);
  const dir = path.dirname(targetPath);
  const suffix = randomBytes(4).toString("hex");
  const tmpPath = `${targetPath}.tmp.${process.pid}.${suffix}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, `${normalized}\n`, { encoding: "utf8", flag: "wx" });
    for (let attempt = 0; attempt <= MAX_RENAME_RETRIES; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return true;
      } catch (err) {
        const code = isRecord(err) ? readOptionalString(err, "code") : undefined;
        if (
          attempt < MAX_RENAME_RETRIES &&
          code !== undefined &&
          WIN32_RENAME_RETRY_CODES.has(code)
        ) {
          pauseSyncMs(15 * (attempt + 1));
          continue;
        }
        return false;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort staging cleanup.
      }
    }
  }
}

/**
 * Remove only the single owned `<runtimeDir>/.ready-version` stamp file.
 * Never scans `runtimeDir` or deletes unrelated `.ready-*` or concurrent `.tmp.*` files.
 * Best-effort: never throws on missing or read-only directories.
 */
export function clearReadyStamp(runtimeDir: string): void {
  try {
    fs.rmSync(resolveReadyStampPath(runtimeDir), { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

function hasJsonFormatArg(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "--") break;
    const low = token.toLowerCase();
    if (low === "--format=json") return true;
    if (low === "--format" && argv[i + 1]?.toLowerCase() === "json") return true;
  }
  return false;
}

function isPureOfflineGroundCommand(effectiveCommand: string, argv: readonly string[]): boolean {
  if (effectiveCommand !== "ground") {
    return false;
  }
  for (const token of argv) {
    if (token === "--") break;
    if (token === "--verify") return false;
  }
  return true;
}

export function shouldConsiderStartupChangelog(
  effectiveCommand: string,
  flags: GlobalCliFlags,
  argv: readonly string[],
  exitCode: number,
): boolean {
  if (
    exitCode !== EXIT_CODES.OK ||
    flags.quiet ||
    flags.json ||
    flags.compact ||
    flags.outPath !== undefined
  ) {
    return false;
  }
  if (
    CHANGELOG_EXCLUDED_COMMANDS.has(effectiveCommand) ||
    isPureOfflineGroundCommand(effectiveCommand, argv)
  ) {
    return false;
  }
  return !hasJsonFormatArg(argv);
}

export function shouldConsiderStartupSkillSync(
  parsedCommand: string | undefined,
  effectiveCommand: string,
  flags: GlobalCliFlags,
  argv: readonly string[],
  exitCode: number,
): boolean {
  if (
    exitCode !== EXIT_CODES.OK ||
    parsedCommand === undefined ||
    flags.json ||
    flags.quiet ||
    flags.compact ||
    flags.outPath !== undefined ||
    flags.help ||
    flags.version
  ) {
    return false;
  }
  if (
    SKILL_SYNC_EXCLUDED_COMMANDS.has(parsedCommand) ||
    SKILL_SYNC_EXCLUDED_COMMANDS.has(effectiveCommand) ||
    isPureOfflineGroundCommand(effectiveCommand, argv)
  ) {
    return false;
  }
  return !hasJsonFormatArg(argv);
}
