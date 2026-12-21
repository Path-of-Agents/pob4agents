// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  compareSemver,
  parseSemverTuple,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { parseTreeVersionTuple, selectLatestTreeVersion } from "@pob4agents/game-data";
import { readJsonRecord } from "@pob4agents/platform";
import { POB2_MAX_SUPPORTED_ENGINE_MINOR, UPSTREAM_PIN_FILENAME } from "../constants.js";
import type { PobManifest } from "./manifest.js";

const MANIFEST_TREE_LUA_RE = /^TreeData\/(\d+_\d+(?:_[a-z0-9]+)?)\/tree\.lua$/i;

export interface UpstreamPinMetadata {
  readonly schemaVersion: number;
  readonly source: string;
  readonly upstreamRepo: string | null;
  readonly upstreamRef: string | null;
  readonly upstreamBranch: string | null;
  readonly baseManifestVersion: string | null;
  readonly latestTreeVersion: string | null;
}

export interface EngineDowngradeGuardResult {
  readonly blocked: boolean;
  readonly reason: string | null;
  readonly localTreeVersion: string | null;
  readonly remoteTreeVersion: string | null;
  readonly pin: UpstreamPinMetadata | null;
}

function readTrimmedString(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const raw = readOptionalString(record, key);
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readUpstreamPin(poe2Dir: string): UpstreamPinMetadata | null {
  const rec = readJsonRecord(path.join(path.resolve(poe2Dir), UPSTREAM_PIN_FILENAME));
  if (rec === null) {
    return null;
  }
  const source = readTrimmedString(rec, "source");
  if (source === null) {
    return null;
  }
  const schemaVersion = readOptionalNumber(rec, "schemaVersion") ?? 1;
  return {
    schemaVersion,
    source,
    upstreamRepo: readTrimmedString(rec, "upstreamRepo"),
    upstreamRef: readTrimmedString(rec, "upstreamRef"),
    upstreamBranch: readTrimmedString(rec, "upstreamBranch"),
    baseManifestVersion: readTrimmedString(rec, "baseManifestVersion"),
    latestTreeVersion: readTrimmedString(rec, "latestTreeVersion"),
  };
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/**
 * Scan `<poe2Dir>/TreeData/<ver>/tree.lua` on disk and return the highest native
 * tree version (reusing `@pob4agents/game-data` `parseTreeVersionTuple` / `selectLatestTreeVersion`),
 * or `null` if none exists.
 */
export function detectLocalLatestTreeVersion(poe2Dir: string): string | null {
  const treeRoot = path.join(path.resolve(poe2Dir), "TreeData");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(treeRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (parseTreeVersionTuple(entry.name) === null) {
      continue;
    }
    if (isNonEmptyFile(path.join(treeRoot, entry.name, "tree.lua"))) {
      found.push(entry.name);
    }
  }
  if (found.length === 0) {
    return null;
  }
  const best = selectLatestTreeVersion(found, "");
  return best.length > 0 ? best : null;
}

export function extractManifestLatestTreeVersion(manifest: PobManifest): string | null {
  const found: string[] = [];
  for (const entry of Object.values(manifest.files)) {
    const posix = entry.localRel.replaceAll("\\", "/");
    const match = MANIFEST_TREE_LUA_RE.exec(posix);
    if (match?.[1] !== undefined) {
      found.push(match[1]);
    }
  }
  if (found.length === 0) {
    return null;
  }
  const best = selectLatestTreeVersion(found, "");
  return best.length > 0 ? best : null;
}

function isTreeVersionHigher(candidate: string, baseline: string): boolean {
  const c = candidate.trim();
  const b = baseline.trim();
  if (parseTreeVersionTuple(c) === null || parseTreeVersionTuple(b) === null) {
    return false;
  }
  if (c === b) {
    return false;
  }
  return selectLatestTreeVersion([b, c], "") === c;
}

function stripBuildMetadata(version: string): string {
  const trimmed = version.trim();
  const plusIdx = trimmed.indexOf("+");
  return plusIdx >= 0 ? trimmed.slice(0, plusIdx).trim() : trimmed;
}

function compareNormalizedSemver(a: string, b: string): number | null {
  const na = stripBuildMetadata(a);
  const nb = stripBuildMetadata(b);
  if (parseSemverTuple(na) === null || parseSemverTuple(nb) === null) {
    return null;
  }
  return compareSemver(na, nb);
}

/**
 * Four-way version guard for direct GitHub `manifest.xml` updates:
 * 1. Tree era guard: blocks if local native `TreeData/<ver>/tree.lua` is newer than remote.
 * 2. Archive pin guard: blocks if local `.pob2_upstream_pin.json` (`pob4agents-archive`) has
 *    `remoteManifest.version <= pin.baseManifestVersion`.
 * 3. Strict SemVer guard: blocks if `compareSemver(remote, local) < 0`.
 * 4. Upstream ABI ceiling guard: blocks blind automatic upgrades from `master/manifest.xml`
 *    whose `(major, minor)` exceeds `POB2_MAX_SUPPORTED_ENGINE_MINOR` (e.g. `0.28.0+`), preventing
 *    older clients from pulling unadapted breaking engine ABI changes.
 * Bypassed when `force` or `explicitEngineRef` is explicitly requested by the user.
 */
export function evaluateEngineDowngradeGuard(params: {
  readonly poe2Dir: string;
  readonly localPobVersion: string | null;
  readonly remoteManifest: PobManifest;
  readonly force: boolean;
  readonly explicitEngineRef: boolean;
}): EngineDowngradeGuardResult {
  const pin = readUpstreamPin(params.poe2Dir);
  const localTreeVersion = detectLocalLatestTreeVersion(params.poe2Dir);
  const remoteTreeVersion = extractManifestLatestTreeVersion(params.remoteManifest);

  if (params.force || params.explicitEngineRef) {
    return { blocked: false, reason: null, localTreeVersion, remoteTreeVersion, pin };
  }

  if (
    localTreeVersion !== null &&
    remoteTreeVersion !== null &&
    isTreeVersionHigher(localTreeVersion, remoteTreeVersion)
  ) {
    return {
      blocked: true,
      reason: `Blocked engine downgrade: local TreeData/${localTreeVersion}/tree.lua is newer than remote ${params.remoteManifest.branch} TreeData/${remoteTreeVersion}/tree.lua (${params.remoteManifest.version}). Pass --force or --engine-ref <ref> to override.`,
      localTreeVersion,
      remoteTreeVersion,
      pin,
    };
  }

  if (pin !== null && pin.source === "pob4agents-archive" && pin.baseManifestVersion !== null) {
    const cmpPin = compareNormalizedSemver(params.remoteManifest.version, pin.baseManifestVersion);
    if (cmpPin !== null && cmpPin <= 0) {
      const refLabel = pin.upstreamRef ? pin.upstreamRef.slice(0, 12) : "pinned";
      return {
        blocked: true,
        reason: `Blocked engine downgrade: local pob4agents-archive pin (${refLabel}, base ${pin.baseManifestVersion}) is protected against remote ${params.remoteManifest.branch} (${params.remoteManifest.version}). Pass --force or --engine-ref <ref> to override.`,
        localTreeVersion,
        remoteTreeVersion,
        pin,
      };
    }
  }

  if (params.localPobVersion !== null) {
    const cmpLocal = compareNormalizedSemver(params.remoteManifest.version, params.localPobVersion);
    if (cmpLocal !== null && cmpLocal < 0) {
      return {
        blocked: true,
        reason: `Blocked engine downgrade: remote ${params.remoteManifest.branch} (${params.remoteManifest.version}) is older than local PoB2 (${params.localPobVersion}). Pass --force or --engine-ref <ref> to override.`,
        localTreeVersion,
        remoteTreeVersion,
        pin,
      };
    }
  }

  const remoteTuple = parseSemverTuple(stripBuildMetadata(params.remoteManifest.version));
  const maxTuple = parseSemverTuple(`${POB2_MAX_SUPPORTED_ENGINE_MINOR}.0`);
  if (
    remoteTuple !== null &&
    maxTuple !== null &&
    (remoteTuple[0] > maxTuple[0] ||
      (remoteTuple[0] === maxTuple[0] && remoteTuple[1] > maxTuple[1]))
  ) {
    return {
      blocked: true,
      reason: `Blocked unadapted engine upgrade: remote ${params.remoteManifest.branch} (${params.remoteManifest.version}) exceeds max supported PoB2 ABI ${POB2_MAX_SUPPORTED_ENGINE_MINOR}.x. Update pob2 CLI first, or pass --force / --engine-ref <ref> to override.`,
      localTreeVersion,
      remoteTreeVersion,
      pin,
    };
  }

  return { blocked: false, reason: null, localTreeVersion, remoteTreeVersion, pin };
}

export function buildDowngradeSnapshotFields(
  downgradeBlocked: boolean,
  downgradeReason: string | null,
): {
  readonly engineDowngradeBlocked?: boolean | undefined;
  readonly engineUpdateSkippedReason?: string | null | undefined;
} {
  return downgradeBlocked
    ? {
        engineDowngradeBlocked: true,
        engineUpdateSkippedReason: downgradeReason,
      }
    : {};
}

export function collectDeletedEngineRelPaths(params: {
  readonly needsEngineUpdate: boolean;
  readonly remoteManifest: PobManifest | null;
  readonly poe2Dir: string;
  readonly gameSubdir: string;
  readonly diffToDelete: readonly string[];
}): string[] {
  if (!params.needsEngineUpdate) {
    return [];
  }
  const deleted = [...params.diffToDelete];
  if (
    params.remoteManifest !== null &&
    fs.existsSync(path.join(params.poe2Dir, UPSTREAM_PIN_FILENAME))
  ) {
    const pinRel =
      params.gameSubdir.length > 0
        ? path.posix.join(params.gameSubdir, UPSTREAM_PIN_FILENAME)
        : UPSTREAM_PIN_FILENAME;
    if (!deleted.includes(pinRel)) {
      deleted.push(pinRel);
    }
  }
  return deleted;
}
