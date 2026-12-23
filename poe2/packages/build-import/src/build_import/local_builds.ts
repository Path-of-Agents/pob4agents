// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AppError,
  EXIT_CODES,
  echoPath,
  MAX_SHARE_XML_BYTES,
  POB2_ENV_KEYS,
  xmlToShareCode,
} from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import { migrateLegacyQuestRewardsXml } from "./legacy_quest_migrate.js";

export interface LocalBuildEntry {
  readonly name: string;
  readonly relativePath: string;
  readonly filePath: string;
  readonly folder: string;
  readonly game: "poe2" | "poe1" | "unknown";
  readonly className: string | null;
  readonly ascendClassName: string | null;
  readonly level: number | null;
  readonly treeVersion: string | null;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

export interface ScanLocalBuildsOptions {
  readonly buildsDirs?: readonly string[] | undefined;
  readonly disableLocalBuilds?: boolean | undefined;
  readonly includePoe1Entries?: boolean | undefined;
  readonly maxDepth?: number | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly homeDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

export interface ScanLocalBuildsResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly searchedDirs: readonly string[];
  readonly existingDirs: readonly string[];
  readonly count: number;
  readonly skippedPoe1Count: number;
  readonly builds: readonly LocalBuildEntry[];
}

export interface ImportedLocalBuild {
  readonly entry: LocalBuildEntry;
  readonly xml: string;
  readonly code: string;
  readonly warnings: readonly string[];
}

const ROOT_TAG_RE = /<\s*(PathOfBuilding2?)\b/;
const BUILD_TAG_RE = /<\s*Build\b([^>]*)>/i;
const ATTR_LEVEL_RE = /\blevel\s*=\s*["'](\d+)["']/i;
const ATTR_CLASS_RE = /\bclassName\s*=\s*["']([^"']*)["']/i;
const ATTR_ASC_RE = /\bascendClassName\s*=\s*["']([^"']*)["']/i;
const ATTR_TREE_VER_RE = /\btreeVersion\s*=\s*["']([^"']+)["']/i;

/**
 * `#32` Discover standard desktop PoB2 `Builds/` directories (zero auth, zero OAuth).
 */
export function discoverLocalPob2BuildDirs(
  options: {
    readonly buildsDirs?: readonly string[] | undefined;
    readonly disableLocalBuilds?: boolean | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
    readonly homeDir?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): readonly string[] {
  if (options.disableLocalBuilds === true) {
    return [];
  }
  if (options.buildsDirs !== undefined) {
    return [...new Set(options.buildsDirs.map((d) => path.resolve(d)))];
  }
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const plat = options.platform ?? process.platform;
  const candidates: string[] = [];

  const envDir = (env[POB2_ENV_KEYS.BUILDS_DIR] ?? "").trim();
  if (envDir.length > 0) {
    candidates.push(path.resolve(envDir));
  }

  if (plat === "win32") {
    const userProfile = (env.USERPROFILE ?? "").trim() || home;
    candidates.push(path.join(userProfile, "Documents", "Path of Building (PoE2)", "Builds"));
    candidates.push(
      path.join(userProfile, "OneDrive", "Documents", "Path of Building (PoE2)", "Builds"),
    );
  } else if (plat === "darwin") {
    candidates.push(path.join(home, "Documents", "Path of Building (PoE2)", "Builds"));
    candidates.push(
      path.join(home, "Library", "Application Support", "Path of Building (PoE2)", "Builds"),
    );
  } else {
    const xdgData = (env.XDG_DATA_HOME ?? "").trim() || path.join(home, ".local", "share");
    candidates.push(path.join(xdgData, "Path of Building (PoE2)", "Builds"));
    candidates.push(path.join(home, "Documents", "Path of Building (PoE2)", "Builds"));
  }

  return [...new Set(candidates)];
}

function parseXmlHeaderMetadata(headText: string): {
  readonly game: "poe2" | "poe1" | "unknown";
  readonly className: string | null;
  readonly ascendClassName: string | null;
  readonly level: number | null;
  readonly treeVersion: string | null;
} {
  const rootMatch = ROOT_TAG_RE.exec(headText);
  const rootTag = rootMatch?.[1] ?? "";
  const game: "poe2" | "poe1" | "unknown" =
    rootTag === "PathOfBuilding2" ? "poe2" : rootTag === "PathOfBuilding" ? "poe1" : "unknown";

  const buildAttrs = BUILD_TAG_RE.exec(headText)?.[1] ?? "";
  const levelStr = ATTR_LEVEL_RE.exec(buildAttrs)?.[1];
  const level = levelStr !== undefined ? Number.parseInt(levelStr, 10) : null;
  const className = ATTR_CLASS_RE.exec(buildAttrs)?.[1]?.trim() || null;
  const ascendClassName = ATTR_ASC_RE.exec(buildAttrs)?.[1]?.trim() || null;
  const treeVersion = ATTR_TREE_VER_RE.exec(headText)?.[1]?.trim() || null;

  return { game, className, ascendClassName, level, treeVersion };
}

function readHeadUtf8(filePath: string, maxBytes = 8192): string {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function walkXmlFiles(
  rootDir: string,
  currentDir: string,
  depth: number,
  maxDepth: number,
  out: string[],
): void {
  if (depth > maxDepth) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkXmlFiles(rootDir, full, depth + 1, maxDepth, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".xml")) {
      out.push(full);
    }
  }
}

/**
 * `#32` Zero-auth scanner for local desktop Path of Building (PoE2) `Builds/*.xml`.
 * Sorted by most recently modified first.
 */
export function scanLocalPob2Builds(options: ScanLocalBuildsOptions = {}): ScanLocalBuildsResult {
  const searchedDirs = discoverLocalPob2BuildDirs(options);
  const existingDirs: string[] = [];
  const builds: LocalBuildEntry[] = [];
  const maxDepth = Math.max(0, Math.min(8, options.maxDepth ?? 4));
  let skippedPoe1Count = 0;

  for (const dir of searchedDirs) {
    if (!fs.existsSync(dir)) {
      continue;
    }
    try {
      if (!fs.statSync(dir).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }
    existingDirs.push(dir);
    const files: string[] = [];
    walkXmlFiles(dir, dir, 0, maxDepth, files);

    for (const filePath of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (stat.size <= 0 || stat.size > MAX_SHARE_XML_BYTES) {
        continue;
      }
      let head: string;
      try {
        head = readHeadUtf8(filePath);
      } catch {
        continue;
      }
      const meta = parseXmlHeaderMetadata(head);
      if (meta.game === "poe1") {
        skippedPoe1Count += 1;
        if (options.includePoe1Entries !== true) {
          continue;
        }
      } else if (meta.game !== "poe2") {
        continue;
      }

      const rel = path.relative(dir, filePath).split(path.sep).join("/");
      const folder = path.dirname(rel) === "." ? "" : path.dirname(rel);
      const name = path.basename(filePath, path.extname(filePath));
      builds.push({
        name,
        relativePath: rel,
        filePath,
        folder,
        game: meta.game,
        className: meta.className,
        ascendClassName: meta.ascendClassName,
        level: meta.level,
        treeVersion: meta.treeVersion,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  builds.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  return {
    ok: true,
    game: "poe2",
    searchedDirs,
    existingDirs,
    count: builds.length,
    skippedPoe1Count,
    builds,
  };
}

/**
 * `#32` Import a local PoB2 `Builds/*.xml` file by exact path or build name query.
 * Rejects PoE1 `<PathOfBuilding>` XML with `POE2-CROSS-GAME-BLOCK` (exit 1).
 */
export function importLocalPob2Build(
  fileOrName: string,
  options: ScanLocalBuildsOptions = {},
): ImportedLocalBuild {
  if (options.disableLocalBuilds === true) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      "Local PoB2 build file access is disabled.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const raw = fileOrName.trim();
  if (raw.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Provide a local build file path or name.",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }

  let targetPath: string | null = null;
  let matchedEntry: LocalBuildEntry | null = null;

  if (fs.existsSync(raw) && fs.statSync(raw).isFile()) {
    targetPath = path.resolve(raw);
  } else {
    const scan = scanLocalPob2Builds({ ...options, includePoe1Entries: true });
    const low = raw.toLowerCase();
    const hit =
      scan.builds.find((b) => b.name.toLowerCase() === low) ??
      scan.builds.find((b) => b.relativePath.toLowerCase() === low) ??
      scan.builds.find((b) => b.name.toLowerCase().includes(low));
    if (hit !== undefined) {
      targetPath = hit.filePath;
      matchedEntry = hit;
    }
  }

  if (targetPath === null) {
    throw new AppError(
      "POE2-IMPORT-ERROR",
      "ImportError",
      `Local PoB2 build '${echoPath(raw)}' not found in desktop Builds directories.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const stat = fs.statSync(targetPath);
  if (stat.size > MAX_SHARE_XML_BYTES) {
    throw new AppError(
      "POE2-ZIP-BOMB",
      "SecurityBlock",
      `Local build '${path.basename(targetPath)}' exceeds ${Math.floor(MAX_SHARE_XML_BYTES / (1024 * 1024))} MiB limit.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const rawXml = fs.readFileSync(targetPath, "utf8");
  validateBuildXml(rawXml, { expectedGame: "poe2", sourceHint: path.basename(targetPath) });
  const migrated = migrateLegacyQuestRewardsXml(rawXml);
  const xml = migrated.xml;

  const meta = parseXmlHeaderMetadata(xml.slice(0, 8192));
  const entry: LocalBuildEntry = matchedEntry ?? {
    name: path.basename(targetPath, path.extname(targetPath)),
    relativePath: path.basename(targetPath),
    filePath: targetPath,
    folder: "",
    game: meta.game,
    className: meta.className,
    ascendClassName: meta.ascendClassName,
    level: meta.level,
    treeVersion: meta.treeVersion,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };

  return { entry, xml, code: xmlToShareCode(xml), warnings: migrated.warnings };
}
