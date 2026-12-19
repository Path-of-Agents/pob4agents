// SPDX-License-Identifier: GPL-3.0-only

import crypto from "node:crypto";
import path from "node:path";
import { isRecord, ownValue, readStringArray } from "@pob4agents/core";
import { atomicWriteFile, readJsonRecord } from "@pob4agents/platform";
import {
  isSafeManagedRelPath,
  normalizeRelPathKey,
  SKILL_MANAGED_MANIFEST_FILENAME,
  type SkillSyncFileEntry,
} from "./skill_sync_guards.js";

const SKILL_MANAGED_MANIFEST_SCHEMA_VERSION = 1;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** What `.pob2-skill-manifest.json` says pob2 wrote into a skill folder. */
export interface SkillManifest {
  /** The managed files, spelled as the manifest spells them. */
  readonly files: readonly string[];
  /**
   * The SHA-256 of each file as pob2 last wrote it, keyed by `normalizeRelPathKey`. A manifest
   * written before #359 records none.
   */
  readonly sha256: ReadonlyMap<string, string>;
}

export function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function isManagedRelPath(relPath: string): boolean {
  return isSafeManagedRelPath(relPath) && relPath.toLowerCase().endsWith(".md");
}

/** A file pob2 still owns but did not write this run, with the hash it recorded before. */
export interface RetainedSkillFile {
  readonly relPath: string;
  readonly sha256: string | undefined;
}

/**
 * Records the files pob2 just wrote and the hash of each, so a later run can tell a file pob2
 * wrote from one the user changed, plus `retained`: retired files it had to leave, so a later
 * run takes them out. The schema version stays 1: the hashes are an extra field that older
 * readers ignore.
 */
export function writeManagedSkillManifest(
  targetDir: string,
  files: readonly SkillSyncFileEntry[],
  retained: readonly RetainedSkillFile[] = [],
): void {
  const hashes = new Map<string, string | undefined>();
  const entries = [
    ...files.map((file) => ({ relPath: file.relPath, sha256: sha256Hex(file.content) })),
    ...retained,
  ];
  for (const entry of entries) {
    const relPath = entry.relPath.replaceAll("\\", "/");
    if (isManagedRelPath(relPath) && !hashes.has(relPath)) {
      hashes.set(relPath, entry.sha256);
    }
  }
  const relPaths = [...hashes.keys()].sort((a, b) => a.localeCompare(b));
  const recorded: Record<string, string> = {};
  for (const relPath of relPaths) {
    const hash = hashes.get(relPath);
    if (hash !== undefined) {
      recorded[relPath] = hash;
    }
  }
  const payload = {
    schemaVersion: SKILL_MANAGED_MANIFEST_SCHEMA_VERSION,
    files: relPaths,
    sha256: recorded,
  };
  const manifestPath = path.join(targetDir, SKILL_MANAGED_MANIFEST_FILENAME);
  atomicWriteFile(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, {
    guardRuntimePermission: false,
  });
}

/** The folder's manifest, or `null` when it has none pob2 can read. */
export function readSkillManifest(
  targetDir: string,
  platform: NodeJS.Platform,
): SkillManifest | null {
  const record = readJsonRecord(path.join(targetDir, SKILL_MANAGED_MANIFEST_FILENAME));
  if (
    record === null ||
    record.schemaVersion !== SKILL_MANAGED_MANIFEST_SCHEMA_VERSION ||
    !Array.isArray(record.files)
  ) {
    return null;
  }
  const files = readStringArray(record, "files").filter(isManagedRelPath);
  const sha256 = new Map<string, string>();
  const recorded = record.sha256;
  if (isRecord(recorded)) {
    for (const relPath of files) {
      const hash = ownValue(recorded, relPath);
      if (typeof hash === "string" && SHA256_HEX.test(hash)) {
        sha256.set(normalizeRelPathKey(relPath, platform), hash);
      }
    }
  }
  return { files, sha256 };
}
