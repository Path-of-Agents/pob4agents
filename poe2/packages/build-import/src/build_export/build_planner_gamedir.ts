// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  stripUtf8Bom,
  trimOuterChars,
  trimTrailingChars,
} from "@pob4agents/core";
import { atomicWriteFile } from "@pob4agents/platform";
import type {
  KnownFolderExecResult,
  KnownFolderExecRunner,
  ResolvedGameBuildsDir,
  ResolveGameBuildsDirOptions,
  WriteGameBuildDirOptions,
  WriteGameBuildDirResult,
} from "./build_planner_types.js";

/** Windows `FOLDERID_Documents` GUID (`SHGetKnownFolderPath`), OneDrive-safe. */
export const WINDOWS_FOLDERID_DOCUMENTS_GUID = "FDD39AD0-238F-46AF-ADB4-6C85480369C7" as const;

const POE2_STEAM_APP_IDS = ["2694490", "2315204395"] as const;
const DEFAULT_KNOWN_FOLDER_TIMEOUT_MS = 8_000;
const MAX_FILENAME_STEM_CODEPOINTS = 80;
const DEFAULT_BUILD_FILENAME_STEM = "poe2_build" as const;

const WINDOWS_RESERVED_BASENAMES: ReadonlySet<string> = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const WINDOWS_DRIVE_OR_UNC_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/**
 * PowerShell script invoking Win32 `shell32.dll!SHGetKnownFolderPath(FOLDERID_Documents)`
 * with UTF-8 stdout encoding and a Constrained Language Mode fallback to `MyDocuments`.
 */
export function buildWindowsKnownFolderPowershellCommand(): string {
  return [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)",
    "try {",
    "  $sig='[DllImport(\"shell32.dll\")] public static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid rfid, uint dwFlags, IntPtr hToken, out IntPtr ppszPath);'",
    "  $kf=Add-Type -MemberDefinition $sig -Name 'Pob2KnownFolder' -Namespace 'Win32' -PassThru",
    `  $guid=[Guid]::new('${WINDOWS_FOLDERID_DOCUMENTS_GUID}')`,
    "  $ptr=[IntPtr]::Zero",
    "  $hr=$kf::SHGetKnownFolderPath($guid, 0, [IntPtr]::Zero, [ref]$ptr)",
    "  if ($hr -eq 0 -and $ptr -ne [IntPtr]::Zero) {",
    "    try { [Console]::Out.Write([System.Runtime.InteropServices.Marshal]::PtrToStringUni($ptr)) }",
    "    finally { [System.Runtime.InteropServices.Marshal]::FreeCoTaskMem($ptr) }",
    "    exit 0",
    "  }",
    "} catch {}",
    "[Console]::Out.Write([Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments))",
  ].join("; ");
}

function defaultKnownFolderRunner(timeoutMs: number): KnownFolderExecRunner {
  return (command: string, args: readonly string[]): KnownFolderExecResult => {
    const res = spawnSync(command, [...args], {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let errorCode: string | undefined;
    if (res.error !== undefined && typeof res.error === "object" && res.error !== null) {
      const rawCode = Reflect.get(res.error, "code");
      if (typeof rawCode === "string") {
        errorCode = rawCode;
      }
    }
    return {
      status: res.status,
      stdout: typeof res.stdout === "string" ? res.stdout : "",
      stderr: typeof res.stderr === "string" ? res.stderr : "",
      errorCode,
    };
  };
}

function cleanResolvedDirString(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const cleaned = stripUtf8Bom(raw)
    .replace(/[\r\n]+/g, "")
    .trim();
  if (cleaned.length === 0 || cleaned.includes("\0")) {
    return null;
  }
  return cleaned;
}

function joinPlatformSegments(baseDir: string, ...segments: readonly string[]): string {
  if (WINDOWS_DRIVE_OR_UNC_RE.test(baseDir)) {
    return path.win32.join(baseDir, ...segments);
  }
  return path.join(baseDir, ...segments);
}

/**
 * Sanitize an arbitrary build display name into a safe cross-platform `<stem>.build` filename:
 * removes path separators, traversal, control chars, Windows-forbidden chars, trailing dots/spaces,
 * and Windows reserved device names (`CON`, `NUL`, `COM1`, `LPT1`, ...).
 */
export function sanitizeBuildPlannerFilename(rawName: string): string {
  let stem = stripUtf8Bom(rawName).trim();
  // Strip any directory components if a path-like string was supplied.
  stem = stem.replace(/[\\/]+/g, "_");
  while (stem.toLowerCase().endsWith(".build")) {
    stem = stem.slice(0, -".build".length).trim();
  }

  let sanitized = "";
  for (let i = 0; i < stem.length; i += 1) {
    const ch = stem[i] ?? "";
    const code = stem.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      ch === "<" ||
      ch === ">" ||
      ch === ":" ||
      ch === '"' ||
      ch === "/" ||
      ch === "\\" ||
      ch === "|" ||
      ch === "?" ||
      ch === "*"
    ) {
      sanitized += "_";
    } else {
      sanitized += ch;
    }
  }

  sanitized = trimTrailingChars(sanitized.replace(/\s+/g, " "), " .")
    .replace(/\.{2,}/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[ ._-]+/, "");
  sanitized = trimOuterChars(sanitized, " ._");

  const codePoints = Array.from(sanitized);
  if (codePoints.length > MAX_FILENAME_STEM_CODEPOINTS) {
    sanitized = trimTrailingChars(
      codePoints.slice(0, MAX_FILENAME_STEM_CODEPOINTS).join(""),
      " ._",
    );
  }

  if (sanitized.length === 0) {
    sanitized = DEFAULT_BUILD_FILENAME_STEM;
  }

  const baseBeforeDot = (sanitized.split(".")[0] ?? sanitized).toLowerCase();
  if (WINDOWS_RESERVED_BASENAMES.has(baseBeforeDot)) {
    sanitized = `build_${sanitized}`;
  }

  return `${sanitized}.build`;
}

/**
 * Invariant (6): resolve the Path of Exile 2 in-game `BuildPlanner` directory:
 * - Windows: Win32 `SHGetKnownFolderPath(FOLDERID_Documents)` (OneDrive-safe) via injectable
 *   Win32/PowerShell seam -> `<Documents>\My Games\Path of Exile 2\BuildPlanner`.
 * - Linux / SteamOS: Steam Proton prefix `.../compatdata/{2694490,2315204395}/pfx/drive_c/users/steamuser/Documents/My Games/Path of Exile 2/BuildPlanner`.
 * - macOS: `~/Library/Application Support/Path of Exile 2/BuildPlanner` (or `~/Documents/My Games/Path of Exile 2/BuildPlanner` if present).
 */
export function resolvePoe2GameBuildsDir(
  options: ResolveGameBuildsDirOptions = {},
): ResolvedGameBuildsDir {
  const plat = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const existsFn = options.existsSync ?? fs.existsSync;
  const warnings: string[] = [];

  if (plat === "win32") {
    if (options.resolveWindowsDocumentsDir !== undefined) {
      const fromSeam = cleanResolvedDirString(options.resolveWindowsDocumentsDir());
      if (fromSeam !== null) {
        return {
          dir: joinPlatformSegments(fromSeam, "My Games", "Path of Exile 2", "BuildPlanner"),
          method: "win32_known_folder_seam",
          warnings,
        };
      }
      warnings.push(
        "Injected Windows FOLDERID_Documents resolver returned empty; falling back to environment heuristics.",
      );
    } else {
      const timeoutMs = options.timeoutMs ?? DEFAULT_KNOWN_FOLDER_TIMEOUT_MS;
      const runner = options.knownFolderRunner ?? defaultKnownFolderRunner(timeoutMs);
      const psScript = buildWindowsKnownFolderPowershellCommand();
      const execRes = runner("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        psScript,
      ]);
      const resolvedDocs = execRes.status === 0 ? cleanResolvedDirString(execRes.stdout) : null;
      if (resolvedDocs !== null) {
        return {
          dir: joinPlatformSegments(resolvedDocs, "My Games", "Path of Exile 2", "BuildPlanner"),
          method: "win32_shgetknownfolderpath",
          warnings,
        };
      }
      const errDetail = execRes.errorCode ?? `exit=${String(execRes.status)}`;
      warnings.push(
        `Windows SHGetKnownFolderPath(FOLDERID_Documents) query failed (${errDetail}); falling back to environment paths.`,
      );
    }

    const oneDriveRoot = cleanResolvedDirString(env.OneDrive ?? env.OneDriveConsumer);
    if (oneDriveRoot !== null) {
      const oneDriveDocs = joinPlatformSegments(oneDriveRoot, "Documents");
      if (existsFn(oneDriveDocs)) {
        return {
          dir: joinPlatformSegments(oneDriveDocs, "My Games", "Path of Exile 2", "BuildPlanner"),
          method: "win32_onedrive_env_fallback",
          warnings,
        };
      }
    }

    const userProfile = cleanResolvedDirString(env.USERPROFILE) ?? home;
    return {
      dir: joinPlatformSegments(
        userProfile,
        "Documents",
        "My Games",
        "Path of Exile 2",
        "BuildPlanner",
      ),
      method: "win32_userprofile_fallback",
      warnings,
    };
  }

  if (plat === "darwin") {
    const docsCandidate = path.join(
      home,
      "Documents",
      "My Games",
      "Path of Exile 2",
      "BuildPlanner",
    );
    const appSupportCandidate = path.join(
      home,
      "Library",
      "Application Support",
      "Path of Exile 2",
      "BuildPlanner",
    );
    if (existsFn(docsCandidate) && !existsFn(appSupportCandidate)) {
      return { dir: docsCandidate, method: "darwin_documents", warnings };
    }
    return { dir: appSupportCandidate, method: "darwin_app_support", warnings };
  }

  // Linux / SteamOS Proton: check real PoE2 Steam AppID (2694490) and GGG doc AppID (2315204395).
  const xdgData = cleanResolvedDirString(env.XDG_DATA_HOME) ?? path.join(home, ".local", "share");
  const steamRoots = [path.join(xdgData, "Steam"), path.join(home, ".steam", "steam")];
  const protonCandidates: { readonly compatPrefix: string; readonly buildPlannerDir: string }[] =
    [];
  for (const appId of POE2_STEAM_APP_IDS) {
    for (const steamRoot of steamRoots) {
      const compatPrefix = path.join(steamRoot, "steamapps", "compatdata", appId, "pfx");
      const buildPlannerDir = path.join(
        compatPrefix,
        "drive_c",
        "users",
        "steamuser",
        "Documents",
        "My Games",
        "Path of Exile 2",
        "BuildPlanner",
      );
      protonCandidates.push({ compatPrefix, buildPlannerDir });
    }
  }
  const existingBuildDir = protonCandidates.find((c) => existsFn(c.buildPlannerDir));
  const existingPrefix = existingBuildDir ?? protonCandidates.find((c) => existsFn(c.compatPrefix));
  const chosenDir = existingPrefix?.buildPlannerDir ?? protonCandidates[0]?.buildPlannerDir ?? "";
  return { dir: chosenDir, method: "linux_steam_proton", warnings };
}

/**
 * Resolve the PoE2 in-game `BuildPlanner` directory and write a `.build` JSON file atomically
 * with strict filename sanitization and path containment checks.
 */
export function writeBuildPlannerFileToGameDir(
  jsonContent: string,
  defaultFilename: string,
  options: WriteGameBuildDirOptions = {},
): WriteGameBuildDirResult {
  const resolvedDir = resolvePoe2GameBuildsDir(options);
  const filename = sanitizeBuildPlannerFilename(options.filename ?? defaultFilename);
  const targetDir = path.resolve(resolvedDir.dir);
  const targetPath = path.resolve(targetDir, filename);

  // Defense-in-depth containment check: targetPath must stay directly inside targetDir.
  if (path.dirname(targetPath) !== targetDir || path.basename(targetPath) !== filename) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Refusing to write .build file outside BuildPlanner directory: '${filename}'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const normalizedContent = jsonContent.endsWith("\n") ? jsonContent : `${jsonContent}\n`;
  atomicWriteFile(targetPath, normalizedContent, {
    ensureTrailingNewline: true,
    guardRuntimePermission: false,
  });

  return {
    dir: targetDir,
    filePath: targetPath,
    filename,
    method: resolvedDir.method,
    bytesWritten: Buffer.byteLength(normalizedContent, "utf8"),
    warnings: resolvedDir.warnings,
  };
}
