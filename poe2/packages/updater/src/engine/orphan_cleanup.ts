// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { SEED_POE2_SUBDIRS, UPSTREAM_PIN_FILENAME } from "../constants.js";
import { diffPobManifest, type PobManifest } from "./manifest.js";

export interface SafeManagedPathCheck {
  readonly safe: boolean;
  readonly fullPath: string;
  readonly lstat: fs.Stats | null;
}

export interface ManagedBoundaryPreflightCheck {
  readonly safe: boolean;
  readonly fullPath: string;
  readonly exists: boolean;
  readonly lstat: fs.Stats | null;
  readonly reason?: string | undefined;
}

export function safeRealpath(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function normalizeForRootCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Returns true iff `targetReal` lies strictly inside `rootReal` (not equal to `rootReal`,
 * not escaping via `..`, and case-insensitive on Windows).
 */
export function isStrictlyInsideRealRoot(rootReal: string, targetReal: string): boolean {
  const cmpRoot = normalizeForRootCompare(rootReal);
  const cmpTarget = normalizeForRootCompare(targetReal);
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isInsideOrEqualRealRoot(rootReal: string, targetReal: string): boolean {
  const cmpRoot = normalizeForRootCompare(rootReal);
  const cmpTarget = normalizeForRootCompare(targetReal);
  if (cmpRoot === cmpTarget) {
    return true;
  }
  const rel = path.relative(cmpRoot, cmpTarget);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isEnoentError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

function isUnsafeRelativeDeletePath(relPosix: string): boolean {
  if (relPosix.length === 0 || relPosix.includes("\0")) {
    return true;
  }
  if (relPosix.startsWith("/") || path.isAbsolute(relPosix) || /^[A-Za-z]:/.test(relPosix)) {
    return true;
  }
  const segments = relPosix.split("/");
  return segments.some((seg) => seg.length === 0 || seg === "." || seg === "..");
}

/**
 * Segment-by-segment boundary preflight for write (`allowMissing: true`) or delete
 * (`allowMissing: true` when already absent is a no-op) targets under `rootReal`.
 * Rejects unsafe paths, symlinks/junctions on any existing ancestor or target,
 * non-directory existing ancestors, and any realpath escaping `rootReal`.
 */
export function verifyTargetWithinManagedRoot(
  rootDir: string,
  rootReal: string,
  relPath: string,
  options: { readonly forbidDirectoryTarget?: boolean | undefined } = {},
): ManagedBoundaryPreflightCheck {
  const resolvedRoot = path.resolve(rootDir);
  const relPosix = relPath.replaceAll("\\", "/");
  if (isUnsafeRelativeDeletePath(relPosix)) {
    return {
      safe: false,
      fullPath: resolvedRoot,
      exists: false,
      lstat: null,
      reason: `unsafe relative path '${relPath}'`,
    };
  }
  const segments = relPosix.split("/");
  const expectedFullPath = path.join(resolvedRoot, ...segments);
  if (!isStrictlyInsideRealRoot(resolvedRoot, expectedFullPath)) {
    return {
      safe: false,
      fullPath: expectedFullPath,
      exists: false,
      lstat: null,
      reason: `target escapes managed root '${relPath}'`,
    };
  }

  let cur = resolvedRoot;
  let deepestExisting = resolvedRoot;
  let finalStat: fs.Stats | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === undefined) {
      return {
        safe: false,
        fullPath: cur,
        exists: false,
        lstat: null,
        reason: `invalid path segment in '${relPath}'`,
      };
    }
    cur = path.join(cur, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (isEnoentError(err)) {
        const deepestReal = safeRealpath(deepestExisting);
        if (deepestReal === null || !isInsideOrEqualRealRoot(rootReal, deepestReal)) {
          return {
            safe: false,
            fullPath: expectedFullPath,
            exists: false,
            lstat: null,
            reason: `ancestor realpath escapes managed root for '${relPath}'`,
          };
        }
        return { safe: true, fullPath: expectedFullPath, exists: false, lstat: null };
      }
      return {
        safe: false,
        fullPath: cur,
        exists: false,
        lstat: null,
        reason: `cannot inspect managed path '${relPath}'`,
      };
    }
    if (st.isSymbolicLink()) {
      return {
        safe: false,
        fullPath: cur,
        exists: true,
        lstat: st,
        reason: `path traverses symlink or junction at '${relPath}'`,
      };
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !st.isDirectory()) {
      return {
        safe: false,
        fullPath: cur,
        exists: true,
        lstat: st,
        reason: `non-directory ancestor along '${relPath}'`,
      };
    }
    if (isLast && options.forbidDirectoryTarget === true && st.isDirectory()) {
      return {
        safe: false,
        fullPath: cur,
        exists: true,
        lstat: st,
        reason: `destination '${relPath}' is a directory`,
      };
    }
    deepestExisting = cur;
    finalStat = st;
  }

  const targetReal = safeRealpath(cur);
  if (targetReal === null || !isStrictlyInsideRealRoot(rootReal, targetReal)) {
    return {
      safe: false,
      fullPath: cur,
      exists: true,
      lstat: finalStat,
      reason: `resolved realpath escapes managed root for '${relPath}'`,
    };
  }
  return { safe: true, fullPath: cur, exists: true, lstat: finalStat };
}

/**
 * Verifies that an existing `relPath` resolves strictly inside `rootReal` without crossing
 * any symlink or Windows NTFS directory junction along any path component.
 */
export function verifyPathWithinManagedRoot(
  rootDir: string,
  rootReal: string,
  relPath: string,
): SafeManagedPathCheck {
  const checked = verifyTargetWithinManagedRoot(rootDir, rootReal, relPath);
  return {
    safe: checked.safe && checked.exists,
    fullPath: checked.fullPath,
    lstat: checked.lstat,
  };
}

/**
 * Unified, symlink/junction-safe orphan collector for all engine replacement/upgrade paths
 * (`gitcode_bundle`, `github_bootstrap`, and offline `--from-dir` seed).
 *
 * Combines:
 * 1. Manifest diff (`diffToDelete` or old `PoE2/manifest.xml` vs `newManifest`);
 * 2. Managed `PoE2/{Classes,Data,Modules,lua,TreeData}` directory scan against the keep set;
 * 3. Stale `PoE2/.pob2_upstream_pin.json` removal when not present in the new staged set.
 *
 * Every candidate path and every traversed managed directory is validated via `lstatSync`
 * (rejecting symlinks/junctions) and `realpathSync` containment under `engDir`.
 */
export function collectManagedOrphanRelPaths(params: {
  readonly engDir: string;
  readonly staged: ReadonlyMap<string, string>;
  readonly newManifest?: PobManifest | null | undefined;
  readonly diffToDelete?: readonly string[] | undefined;
  readonly includeWin32Runtime: boolean;
}): string[] {
  const engRoot = path.resolve(params.engDir);
  const engReal = safeRealpath(engRoot);
  if (engReal === null) {
    return [];
  }
  const poe2Check = verifyPathWithinManagedRoot(engRoot, engReal, "PoE2");
  if (!poe2Check.safe || poe2Check.lstat === null || !poe2Check.lstat.isDirectory()) {
    return [];
  }
  const poe2Dir = poe2Check.fullPath;
  const poe2Real = safeRealpath(poe2Dir);
  if (poe2Real === null || !isStrictlyInsideRealRoot(engReal, poe2Real)) {
    return [];
  }

  const keepLower = new Set<string>();
  for (const rel of params.staged.keys()) {
    keepLower.add(rel.replaceAll("\\", "/").toLowerCase());
  }
  if (params.newManifest !== undefined && params.newManifest !== null) {
    keepLower.add("poe2/manifest.xml");
    for (const entry of Object.values(params.newManifest.files)) {
      const posix = path.posix.join("PoE2", entry.localRel.replaceAll("\\", "/"));
      keepLower.add(posix.toLowerCase());
    }
  }

  const deleted = new Map<string, string>();
  const addVerifiedCandidate = (relPath: string): void => {
    const posix = relPath.replaceAll("\\", "/");
    const key = posix.toLowerCase();
    if (keepLower.has(key) || deleted.has(key)) {
      return;
    }
    const check = verifyPathWithinManagedRoot(engRoot, engReal, posix);
    if (check.safe && check.lstat?.isFile()) {
      deleted.set(key, posix);
    }
  };

  // 1. Old PoE2/manifest.xml diff (explicit diffToDelete or computed against newManifest).
  const manifestToDelete =
    params.diffToDelete !== undefined
      ? params.diffToDelete
      : params.newManifest !== undefined && params.newManifest !== null
        ? diffPobManifest(poe2Dir, params.newManifest, {
            verifyLocalSha1: false,
            slim: true,
            includeWin32Runtime: params.includeWin32Runtime,
            gameSubdir: "PoE2",
          }).toDelete
        : [];
  for (const rel of manifestToDelete) {
    addVerifiedCandidate(rel);
  }

  // 2. Managed PoE2 subdirectories diff (catches orphans when old manifest.xml is missing/corrupt).
  for (const subdir of SEED_POE2_SUBDIRS) {
    const subRel = path.posix.join("PoE2", subdir);
    const subCheck = verifyPathWithinManagedRoot(engRoot, engReal, subRel);
    if (!subCheck.safe || subCheck.lstat === null || !subCheck.lstat.isDirectory()) {
      continue;
    }
    const stack: Array<{ readonly dirPath: string; readonly relPosix: string }> = [
      { dirPath: subCheck.fullPath, relPosix: subRel },
    ];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        continue;
      }
      const curReal = safeRealpath(current.dirPath);
      if (curReal === null || !isStrictlyInsideRealRoot(poe2Real, curReal)) {
        continue;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(current.dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          continue;
        }
        const childRel = path.posix.join(current.relPosix, entry.name);
        const childCheck = verifyPathWithinManagedRoot(engRoot, engReal, childRel);
        if (!childCheck.safe || childCheck.lstat === null) {
          continue;
        }
        if (childCheck.lstat.isDirectory()) {
          stack.push({ dirPath: childCheck.fullPath, relPosix: childRel });
        } else if (childCheck.lstat.isFile()) {
          addVerifiedCandidate(childRel);
        }
      }
    }
  }

  // 3. Remove stale .pob2_upstream_pin.json when the new install does not stage a pin file.
  addVerifiedCandidate(path.posix.join("PoE2", UPSTREAM_PIN_FILENAME));

  return [...deleted.values()].sort();
}
