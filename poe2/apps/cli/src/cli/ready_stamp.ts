// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, isRecord, readOptionalString } from "@pob4agents/core";
import type { GlobalCliFlags } from "./types.js";

const READY_STAMP_PREFIX = ".ready-";
const WIN32_RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const MAX_RENAME_RETRIES = 4;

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

function sanitizeVersionTag(version: string): string {
  const cleaned = version.trim().replace(/[^A-Za-z0-9._-]+/g, "_");
  return cleaned.length > 0 ? cleaned : "unknown";
}

export function readyStampFilename(version: string): string {
  return `${READY_STAMP_PREFIX}${sanitizeVersionTag(version)}`;
}

export function resolveReadyStampPath(runtimeDir: string, version: string): string {
  return path.join(path.resolve(runtimeDir), readyStampFilename(version));
}

/**
 * Single `fs.statSync` fast-path readiness probe (~0.05-0.1ms).
 * Returns `true` when this CLI version has already completed startup asset/changelog/skill checks
 * for `runtimeDir`.
 */
export function hasReadyStamp(runtimeDir: string, version: string): boolean {
  try {
    return fs.statSync(resolveReadyStampPath(runtimeDir, version)).isFile();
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
 * Atomically write `<runtimeDir>/.ready-<version>` (`tmp + rename` with Win32 retry).
 * Returns `false` silently when `runtimeDir` is read-only or unwritable.
 */
export function writeReadyStamp(runtimeDir: string, version: string): boolean {
  const targetPath = resolveReadyStampPath(runtimeDir, version);
  const dir = path.dirname(targetPath);
  const suffix = randomBytes(4).toString("hex");
  const tmpPath = `${targetPath}.tmp.${process.pid}.${suffix}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, `${version.trim()}\n`, { encoding: "utf8", flag: "wx" });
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
 * Remove `.ready-<version>` (or all `.ready-*` stamps in `runtimeDir` when `version` is omitted).
 * Best-effort: never throws on missing or read-only directories.
 */
export function clearReadyStamp(runtimeDir: string, version?: string | undefined): void {
  const resolvedDir = path.resolve(runtimeDir);
  if (version !== undefined && version.trim().length > 0) {
    try {
      fs.rmSync(resolveReadyStampPath(resolvedDir, version), { force: true });
    } catch {
      // Best-effort cleanup.
    }
    return;
  }
  try {
    for (const name of fs.readdirSync(resolvedDir)) {
      if (name.startsWith(READY_STAMP_PREFIX)) {
        try {
          fs.rmSync(path.join(resolvedDir, name), { force: true });
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  } catch {
    // Missing or unreadable runtimeDir: nothing to clear.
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
  if (CHANGELOG_EXCLUDED_COMMANDS.has(effectiveCommand)) {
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
    SKILL_SYNC_EXCLUDED_COMMANDS.has(effectiveCommand)
  ) {
    return false;
  }
  return !hasJsonFormatArg(argv);
}
