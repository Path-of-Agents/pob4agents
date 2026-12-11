// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isSea } from "node:sea";
import { ENGINE_SUBDIR } from "@pob4agents/core";

export function resolveRealExecPath(execPath: string = process.execPath): string {
  const resolved = path.resolve(execPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function isRunningAsSea(): boolean {
  try {
    if (isSea()) {
      return true;
    }
  } catch {
    // Fallback to executable basename check if node:sea is unavailable.
  }
  const base = path.basename(process.execPath).toLowerCase();
  return base !== "node.exe" && base !== "node";
}

function getDefaultSearchAnchors(): string[] {
  const anchors: string[] = [];
  const realExecDir = path.dirname(resolveRealExecPath());
  if (isRunningAsSea()) {
    anchors.push(realExecDir);
  } else {
    const scriptArg = process.argv[1];
    if (scriptArg) {
      anchors.push(path.dirname(path.resolve(scriptArg)));
    }
    anchors.push(realExecDir);
  }
  anchors.push(process.cwd());
  return anchors;
}

export function findUpDir(
  relCheckPath: string,
  extraAnchors: readonly string[] = [],
  maxDepth = 10,
): string | undefined {
  const seen = new Set<string>();
  const anchors = [...extraAnchors, ...getDefaultSearchAnchors()];
  for (const anchor of anchors) {
    let cur = path.resolve(anchor);
    for (let depth = 0; depth < maxDepth; depth += 1) {
      if (seen.has(cur)) {
        break;
      }
      seen.add(cur);
      if (fs.existsSync(path.join(cur, relCheckPath))) {
        return cur;
      }
      const parent = path.dirname(cur);
      if (parent === cur) {
        break;
      }
      cur = parent;
    }
  }
  return undefined;
}

export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function isFileSafe(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirSafe(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function resolveGameDir(engineDir: string): string {
  const eng = path.resolve(engineDir);
  const sub = path.join(eng, ENGINE_SUBDIR);
  if (isDirSafe(sub)) {
    return sub;
  }
  if (isFileSafe(path.join(eng, "Launch.lua")) && isFileSafe(path.join(eng, "GameVersions.lua"))) {
    return eng;
  }
  return sub;
}
