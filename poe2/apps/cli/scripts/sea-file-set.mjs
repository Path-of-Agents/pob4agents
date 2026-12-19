// SPDX-License-Identifier: GPL-3.0-only
// The files of a shipped pob2 directory, described once. The set is computed from the lists that
// already define its parts: assets/manifest.json (the Lua and data files), sea-assets.json (the
// skill files, and which asset directory is staged under which name) and the fixed members below.
// build-sea.mjs builds to it and release-tools.mjs packs and verifies against it, in both
// directions: a file nobody listed does not ship, and a listed file does not go missing.
//
// Two things change the set, and a target must state both:
//   windows       the executable is pob2.exe instead of pob2, and koffi.node sits beside it: only
//                 Windows hosts the engine in-process, loading lua51.dll through that FFI addon.
//   posixRuntime  the pinned LuaJIT runtime sits in runtime/bin. Every macOS and Linux release
//                 archive has it; a local build has it only when it was given a runtime.
// A target may also name `poe2Root`, the checkout whose lists are read; the default is this one.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectZipEntries, listTarMembers, pathEscapes } from "./release-pack.mjs";

const POE2_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MANIFEST_REL = "assets/manifest.json";
const SEA_ASSETS_REL = "apps/cli/sea-assets.json";

// The list ships inside the directory it describes and names itself, so whoever holds a
// directory against it needs no exception.
export const SEA_FILE_LIST_NAME = "sea-files.txt";

// Where a build writes unless it is told otherwise, and the one directory it may empty whatever
// it holds. It is stated here and not handed in, so no caller can make another directory its own.
export const SEA_DEFAULT_DIR = path.join(POE2_ROOT, "apps", "cli", "dist", "sea");
// What a build writes beside the file set and removes again; one that fails leaves them behind.
export const SEA_BUILD_SCRATCH = Object.freeze({
  bundle: "cli.cjs",
  blob: "sea-prep.blob",
  config: "sea-config.json",
});

const STAGED_ASSETS_DIR = "assets";
const STAGED_SSOT_DIR = "assets/ssot";
const FIXED_FILES = [
  "cpu_worker.cjs",
  "LICENSE",
  "ATTRIBUTION.md",
  `${STAGED_ASSETS_DIR}/CHANGELOG.md`,
  SEA_FILE_LIST_NAME,
];
const WINDOWS_FILES = ["pob2.exe", "koffi.node"];
const RUNTIME_EXECUTABLES = ["runtime/bin/luajit", "runtime/bin/lua-utf8.so"];
const RUNTIME_FILES = [...RUNTIME_EXECUTABLES, "runtime/bin/runtime.stamp"];

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readList(poe2Root, rel) {
  const parsed = JSON.parse(fs.readFileSync(path.join(poe2Root, ...rel.split("/")), "utf8"));
  if (!isRecord(parsed)) {
    throw new Error(`${rel} must hold a JSON object`);
  }
  return parsed;
}

// A listed path becomes a path inside the shipped directory, so it must not be able to leave it.
function isInsidePath(rel) {
  return (
    typeof rel === "string" &&
    !rel.includes("\\") &&
    !pathEscapes(rel) &&
    rel.split("/").every((part) => part.length > 0 && part !== "." && part !== "..")
  );
}

function checkTarget(target) {
  if (
    !isRecord(target) ||
    typeof target.windows !== "boolean" ||
    typeof target.posixRuntime !== "boolean"
  ) {
    throw new TypeError("A pob2 file set needs both windows and posixRuntime, as booleans");
  }
}

function skillFiles(seaAssets) {
  if (!Array.isArray(seaAssets.skills)) {
    throw new Error(`${SEA_ASSETS_REL} lacks a "skills" list`);
  }
  return seaAssets.skills.map((rel) => {
    if (!isInsidePath(rel)) {
      throw new Error(`${SEA_ASSETS_REL}: ${JSON.stringify(rel)} is not a path inside pob2`);
    }
    return `${STAGED_ASSETS_DIR}/${rel}`;
  });
}

// sea-assets.json names each staged group and the asset directory it is copied from
// ("lua": "assets/lua"), and the manifest lists the files of those directories. A manifest file
// outside every group would be indexed and never shipped, so it is refused, and so is a group
// this cannot read: skipping it would drop its files from the set without a word.
function ssotFiles(manifest, seaAssets) {
  const groups = isRecord(seaAssets.ssot) ? Object.entries(seaAssets.ssot) : [];
  for (const [name, dir] of groups) {
    if (!isInsidePath(name) || name.includes("/") || !isInsidePath(dir)) {
      throw new Error(
        `${SEA_ASSETS_REL}: "ssot" must map a name to an asset directory, got ${JSON.stringify({ [name]: dir })}`,
      );
    }
  }
  if (typeof manifest.assetRoot !== "string" || !Array.isArray(manifest.files)) {
    throw new Error(`${MANIFEST_REL} lacks "assetRoot" or a "files" list`);
  }
  return manifest.files.map((entry) => {
    const file = isRecord(entry) ? entry.file : undefined;
    if (!isInsidePath(file)) {
      throw new Error(`${MANIFEST_REL}: ${JSON.stringify(file)} is not a path inside pob2`);
    }
    const source = `${manifest.assetRoot}/${file}`;
    const group = groups.find(([, dir]) => source.startsWith(`${dir}/`));
    if (!group) {
      throw new Error(
        `${MANIFEST_REL} lists ${file}, which no "ssot" directory of ${SEA_ASSETS_REL} stages`,
      );
    }
    return `${STAGED_SSOT_DIR}/${group[0]}/${source.slice(group[1].length + 1)}`;
  });
}

/** The relative POSIX path of every file in a shipped pob2 directory, sorted. */
export function expectedSeaFiles(target) {
  checkTarget(target);
  const poe2Root = target.poe2Root ?? POE2_ROOT;
  const seaAssets = readList(poe2Root, SEA_ASSETS_REL);
  const files = [
    ...(target.windows ? WINDOWS_FILES : ["pob2"]),
    ...FIXED_FILES,
    ...(target.posixRuntime ? RUNTIME_FILES : []),
    ...skillFiles(seaAssets),
    ...ssotFiles(readList(poe2Root, MANIFEST_REL), seaAssets),
  ].sort(byCodeUnit);
  const twice = files.find((rel, index) => rel === files[index + 1]);
  if (twice !== undefined) {
    throw new Error(`The pob2 file set lists ${twice} twice`);
  }
  return files;
}

/** The files a POSIX archive must mark executable; a zip carries no such mark. */
export function seaExecutables(target) {
  checkTarget(target);
  if (target.windows) {
    return [];
  }
  return ["pob2", ...(target.posixRuntime ? RUNTIME_EXECUTABLES : [])];
}

export function renderSeaFileList(files) {
  return `${files.join("\n")}\n`;
}

// Every directory a listed file sits in, at any depth.
function ancestorDirs(files) {
  const dirs = new Set();
  for (const rel of files) {
    for (let cut = rel.lastIndexOf("/"); cut > 0; cut = rel.lastIndexOf("/", cut - 1)) {
      dirs.add(rel.slice(0, cut));
    }
  }
  return dirs;
}

// Every way a tree can differ from the set. An entry is `{ name, kind }`, kind being "file",
// "dir" or anything else for what is neither (a link, a device). Directories count too: an empty
// one nobody listed would ship as well.
function fileSetDifferences(entries, expected) {
  const wantedFiles = new Set(expected);
  const wantedDirs = ancestorDirs(expected);
  const seen = new Set();
  const files = new Set();
  const differences = [];
  for (const { name, kind } of [...entries].sort((a, b) => byCodeUnit(a.name, b.name))) {
    if (seen.has(name)) {
      differences.push(`listed twice: ${name}`);
      continue;
    }
    seen.add(name);
    if (kind === "file") {
      files.add(name);
      if (!wantedFiles.has(name)) {
        differences.push(`unexpected file: ${name}`);
      }
    } else if (kind !== "dir") {
      differences.push(`not a regular file: ${name}`);
    } else if (!wantedDirs.has(name)) {
      differences.push(`unexpected directory: ${name}`);
    }
  }
  for (const rel of expected) {
    if (!files.has(rel)) {
      differences.push(`missing: ${rel}`);
    }
  }
  return differences;
}

// `descend` says which directories are walked into; one that is not is still an entry.
function dirEntries(rootDir, descend = () => true) {
  const entries = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = rel.length > 0 ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        entries.push({ name, kind: "dir" });
        if (descend(name)) {
          walk(path.join(dir, entry.name), name);
        }
      } else {
        entries.push({ name, kind: entry.isFile() ? "file" : "other" });
      }
    }
  };
  walk(rootDir, "");
  return entries;
}

/**
 * Throws unless `dir` holds exactly the file set of `target`, naming every difference. The list
 * inside it has to be that set too: an installer will trust it.
 */
export function assertSeaDir(dir, target) {
  const expected = expectedSeaFiles(target);
  const entries = dirEntries(dir);
  const differences = fileSetDifferences(entries, expected);
  const hasList = entries.some(
    (entry) => entry.name === SEA_FILE_LIST_NAME && entry.kind === "file",
  );
  if (
    hasList &&
    fs.readFileSync(path.join(dir, SEA_FILE_LIST_NAME), "utf8") !== renderSeaFileList(expected)
  ) {
    differences.push(`out of date: ${SEA_FILE_LIST_NAME}`);
  }
  if (differences.length > 0) {
    throw new Error(`${dir} is not the pob2 file set:\n  ${differences.join("\n  ")}`);
  }
}

// What keeps the text of a list from being one a build wrote, or nothing: one path a line, each
// ended by a line feed, the list itself among them. Only that form is read. Guessing at another,
// such as other line ends, would report the very files the list names as the ones it does not.
function listFormProblem(lines, unended) {
  const wrong = lines.findIndex((line) => line.includes("\r") || !isInsidePath(line));
  if (wrong >= 0) {
    const why = lines[wrong].includes("\r")
      ? "has a carriage return"
      : "is not a path inside the directory";
    return `line ${wrong + 1} (${JSON.stringify(lines[wrong])}) ${why}`;
  }
  if (unended !== "") {
    return `line ${lines.length + 1} (${JSON.stringify(unended)}) is not ended by a line feed`;
  }
  return lines.includes(SEA_FILE_LIST_NAME) ? undefined : "it does not name itself";
}

// Why `dir` cannot be taken for what an earlier build left, or nothing when it can: every file in
// it has to be named by the list inside it and every directory has to lead to a named file, the
// scratch files of a build that failed, at its top, aside. A build that failed leaves part of
// its list, so a named file may be missing. That a list is there proves nothing: every release
// ships one, and a release may have been unpacked beside files that have nothing to do with it.
function foreignToBuild(dir) {
  const listPath = path.join(dir, SEA_FILE_LIST_NAME);
  const list = fs.lstatSync(listPath, { throwIfNoEntry: false });
  if (!list?.isFile()) {
    return list
      ? `its ${SEA_FILE_LIST_NAME} is not a regular file`
      : `it holds no ${SEA_FILE_LIST_NAME} of an earlier build`;
  }
  const listed = fs.readFileSync(listPath, "utf8").split("\n");
  const unended = listed.pop();
  const formProblem = listFormProblem(listed, unended);
  if (formProblem !== undefined) {
    return `its ${SEA_FILE_LIST_NAME} is not in the form a build writes: ${formProblem}`;
  }
  // A directory the list does not lead into is foreign as a whole, so it is not walked: the
  // check of a home directory must not read all of it.
  const wanted = ancestorDirs(listed);
  const scratch = Object.values(SEA_BUILD_SCRATCH);
  const entries = dirEntries(dir, (name) => wanted.has(name)).filter(
    (entry) => entry.kind !== "file" || !scratch.includes(entry.name),
  );
  const foreign = fileSetDifferences(entries, listed).filter(
    (found) => !found.startsWith("missing: "),
  );
  if (foreign.length === 0) {
    return undefined;
  }
  const shown = foreign.slice(0, 8);
  if (foreign.length > shown.length) {
    shown.push(`and ${foreign.length - shown.length} more`);
  }
  return `its ${SEA_FILE_LIST_NAME} does not name what it holds:\n  ${shown.join("\n  ")}`;
}

/**
 * Empties `dir` for a build, or creates it, so nothing an earlier build left can ship with this
 * one. Only SEA_DEFAULT_DIR is emptied whatever it holds, and not when it is a link: what would
 * be emptied then is wherever the link leads. Any other directory has to hold nothing but what
 * an earlier build left (see foreignToBuild); else nothing is removed. The directory is all a
 * caller can say: which one is the build's own is not its call.
 */
export function emptySeaDir(dir) {
  const left = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  // Resolved, so that a trailing separator cannot have the link looked through.
  const resolved = path.resolve(dir);
  const owned = () => resolved === SEA_DEFAULT_DIR && !fs.lstatSync(resolved).isSymbolicLink();
  const foreign = left.length > 0 && !owned() ? foreignToBuild(dir) : undefined;
  if (foreign !== undefined) {
    throw new Error(
      `${dir} is not emptied for this build: ${foreign}\nEmpty it or name another directory.`,
    );
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const name of left) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

function archiveEntries(archivePath) {
  if (archivePath.endsWith(".zip")) {
    return inspectZipEntries(archivePath).map((entry) => {
      const isDir = entry.name.endsWith("/");
      const isLink = ((entry.externalAttr >>> 16) & 0o170000) === 0o120000;
      return {
        name: isDir ? entry.name.slice(0, -1) : entry.name,
        kind: isDir ? "dir" : isLink ? "other" : "file",
        executable: false,
      };
    });
  }
  return listTarMembers(archivePath).map((member) => {
    const isDir = member.typeflag === "5";
    const isFile = member.typeflag === "0" || member.typeflag === "\0";
    return {
      name: isDir ? member.name.replace(/\/+$/, "") : member.name,
      kind: isDir ? "dir" : isFile ? "file" : "other",
      executable: isFile && (member.mode & 0o111) !== 0,
    };
  });
}

/**
 * What is wrong with a release archive of `target`, as a list of messages. A member outside the
 * set covers the unsafe ones as well: a path that leaves the archive and a link are both refused
 * for not being listed.
 */
export function seaArchiveProblems(archivePath, target) {
  const base = path.basename(archivePath);
  const expected = expectedSeaFiles(target);
  let entries;
  try {
    entries = archiveEntries(archivePath);
  } catch (err) {
    return [err instanceof Error ? err.message : `${base}: ${String(err)}`];
  }
  const problems = fileSetDifferences(entries, expected).map((found) => `${base}: ${found}`);
  const executable = new Set(
    entries.filter((entry) => entry.executable).map((entry) => entry.name),
  );
  for (const rel of seaExecutables(target)) {
    if (!executable.has(rel)) {
      problems.push(`${base} has no executable ${rel}`);
    }
  }
  return problems;
}
