// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RedTextGateSlotState } from "@pob4agents/analyzer";
import { isRecord, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import { McpGuardError } from "../security.js";

export const MAX_BUILD_XML_BYTES = 2 * 1024 * 1024;
const WIN32_RENAME_RETRIES = 4;

export interface CachedBuildRecord {
  readonly userId: string;
  readonly buildId: string;
  readonly code: string;
  readonly xml: string;
  readonly buildInfo: Readonly<Record<string, unknown>>;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly xmlBytes: number;
  readonly createdAtMs: number;
  lastAccessMs: number;
  readonly redTextState: RedTextGateSlotState;
}

export interface PutCachedBuildInput {
  readonly userId: string;
  readonly code: string;
  readonly xml: string;
  readonly buildInfo: Readonly<Record<string, unknown>>;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly nowMs?: number | undefined;
}

export interface BuildCacheStoreOptions {
  readonly dataDir: string;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly ttlMs: number;
}

export interface BuildCacheStats {
  readonly entries: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
}

interface PersistedBuildFile {
  readonly version: 1;
  readonly userId: string;
  readonly buildId: string;
  readonly code: string;
  readonly xml: string;
  readonly buildInfo: Readonly<Record<string, unknown>>;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly xmlBytes: number;
  readonly createdAtMs: number;
  readonly lastAccessMs: number;
}

function tenantKey(userId: string, buildId: string): string {
  return `${userId}\0${buildId}`;
}

function safeDiskFileName(userId: string, buildId: string): string {
  const hash = createHash("sha256").update(`${userId}\0${buildId}`).digest("hex");
  return `${hash}.json`;
}

function atomicWriteJson(filePath: string, payload: PersistedBuildFile): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${randomBytes(6).toString("hex")}`;
  const serialized = JSON.stringify(payload);
  let moved = false;
  try {
    fs.writeFileSync(tmpPath, serialized, "utf8");
    for (let attempt = 0; attempt <= WIN32_RENAME_RETRIES; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        moved = true;
        return;
      } catch (err) {
        const code = isRecord(err) && typeof err.code === "string" ? err.code : "";
        const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES";
        if (!retryable || attempt === WIN32_RENAME_RETRIES) {
          throw err;
        }
      }
    }
  } finally {
    if (!moved) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore best-effort tmp cleanup errors.
      }
    }
  }
}

function safeUnlink(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Ignore missing/locked cleanup failures.
  }
}

function parsePersistedFile(raw: unknown): PersistedBuildFile | null {
  if (!isRecord(raw) || raw.version !== 1) {
    return null;
  }
  const userId = readOptionalString(raw, "userId");
  const buildId = readOptionalString(raw, "buildId");
  const code = readOptionalString(raw, "code");
  const xml = readOptionalString(raw, "xml");
  const sourceKind = readOptionalString(raw, "sourceKind");
  const sourceLabel = readOptionalString(raw, "sourceLabel");
  const xmlBytes = readOptionalNumber(raw, "xmlBytes");
  const createdAtMs = readOptionalNumber(raw, "createdAtMs");
  const lastAccessMs = readOptionalNumber(raw, "lastAccessMs");
  if (
    !userId ||
    !buildId ||
    !code ||
    !xml ||
    sourceKind === undefined ||
    sourceLabel === undefined ||
    xmlBytes === undefined ||
    createdAtMs === undefined ||
    lastAccessMs === undefined ||
    !isRecord(raw.buildInfo)
  ) {
    return null;
  }
  if (xmlBytes < 0 || xmlBytes > MAX_BUILD_XML_BYTES) {
    return null;
  }
  return {
    version: 1,
    userId,
    buildId,
    code,
    xml,
    buildInfo: raw.buildInfo,
    sourceKind,
    sourceLabel,
    xmlBytes,
    createdAtMs,
    lastAccessMs,
  };
}

/**
 * Multi-tenant build cache persisted under `<dataDir>/builds/` with strict `(userId, buildId)`
 * isolation, 2 MiB XML limit, TTL expiration, and dual-bound (count + bytes) LRU eviction.
 */
export class BuildCacheStore {
  private readonly buildsDir: string;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CachedBuildRecord>();
  private totalBytes = 0;

  constructor(options: BuildCacheStoreOptions) {
    this.buildsDir = path.join(path.resolve(options.dataDir), "builds");
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries));
    this.maxTotalBytes = Math.max(1024, Math.trunc(options.maxTotalBytes));
    this.ttlMs = Math.max(1000, Math.trunc(options.ttlMs));
    this.hydrateFromDisk(Date.now());
  }

  private diskPath(userId: string, buildId: string): string {
    return path.join(this.buildsDir, safeDiskFileName(userId, buildId));
  }

  private hydrateFromDisk(nowMs: number): void {
    if (!fs.existsSync(this.buildsDir)) {
      return;
    }
    const loaded: CachedBuildRecord[] = [];
    for (const entry of fs.readdirSync(this.buildsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const absPath = path.join(this.buildsDir, entry.name);
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(absPath, "utf8"));
        const doc = parsePersistedFile(parsed);
        if (doc === null || nowMs - doc.lastAccessMs > this.ttlMs) {
          safeUnlink(absPath);
          continue;
        }
        loaded.push({
          userId: doc.userId,
          buildId: doc.buildId,
          code: doc.code,
          xml: doc.xml,
          buildInfo: doc.buildInfo,
          sourceKind: doc.sourceKind,
          sourceLabel: doc.sourceLabel,
          xmlBytes: doc.xmlBytes,
          createdAtMs: doc.createdAtMs,
          lastAccessMs: doc.lastAccessMs,
          redTextState: { rev: 1 },
        });
      } catch {
        safeUnlink(absPath);
      }
    }
    loaded.sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    for (const rec of loaded) {
      this.entries.set(tenantKey(rec.userId, rec.buildId), rec);
      this.totalBytes += rec.xmlBytes;
    }
    this.evictIfNeeded();
  }

  private removeRecord(key: string, rec: CachedBuildRecord): void {
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - rec.xmlBytes);
    safeUnlink(this.diskPath(rec.userId, rec.buildId));
  }

  private evictIfNeeded(): void {
    for (const [key, rec] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxTotalBytes) {
        break;
      }
      this.removeRecord(key, rec);
    }
  }

  purgeExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, rec] of this.entries) {
      if (nowMs - rec.lastAccessMs > this.ttlMs) {
        this.removeRecord(key, rec);
        removed += 1;
      }
    }
    return removed;
  }

  put(input: PutCachedBuildInput): CachedBuildRecord {
    const nowMs = input.nowMs ?? Date.now();
    this.purgeExpired(nowMs);

    const userId = input.userId.trim();
    if (userId.length === 0) {
      throw new McpGuardError("POE2-INVALID-ARGS", "Authenticated userId is required.");
    }
    const xmlBytes = Buffer.byteLength(input.xml, "utf8");
    if (xmlBytes > MAX_BUILD_XML_BYTES) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Build XML exceeds the ${MAX_BUILD_XML_BYTES} byte limit.`,
      );
    }
    if (xmlBytes > this.maxTotalBytes) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Build XML (${xmlBytes} bytes) exceeds cache capacity (${this.maxTotalBytes} bytes).`,
      );
    }

    const buildId = `bld_${randomBytes(8).toString("hex")}`;
    const record: CachedBuildRecord = {
      userId,
      buildId,
      code: input.code,
      xml: input.xml,
      buildInfo: { ...input.buildInfo },
      sourceKind: input.sourceKind,
      sourceLabel: input.sourceLabel,
      xmlBytes,
      createdAtMs: nowMs,
      lastAccessMs: nowMs,
      redTextState: { rev: 1 },
    };

    const key = tenantKey(userId, buildId);
    atomicWriteJson(this.diskPath(userId, buildId), {
      version: 1,
      userId: record.userId,
      buildId: record.buildId,
      code: record.code,
      xml: record.xml,
      buildInfo: record.buildInfo,
      sourceKind: record.sourceKind,
      sourceLabel: record.sourceLabel,
      xmlBytes: record.xmlBytes,
      createdAtMs: record.createdAtMs,
      lastAccessMs: record.lastAccessMs,
    });

    this.entries.set(key, record);
    this.totalBytes += xmlBytes;
    this.evictIfNeeded();
    return record;
  }

  get(userId: string, buildId: string, nowMs: number = Date.now()): CachedBuildRecord {
    const cleanUser = userId.trim();
    const cleanBuild = buildId.trim();
    const key = tenantKey(cleanUser, cleanBuild);
    const rec = this.entries.get(key);
    if (rec === undefined || rec.userId !== cleanUser) {
      throw new McpGuardError("POE2-BUILD-NOT-FOUND", "Build not found or expired.");
    }
    if (nowMs - rec.lastAccessMs > this.ttlMs) {
      this.removeRecord(key, rec);
      throw new McpGuardError("POE2-BUILD-NOT-FOUND", "Build not found or expired.");
    }
    rec.lastAccessMs = nowMs;
    // Refresh LRU order in Map (delete + re-insert moves entry to MRU tail).
    this.entries.delete(key);
    this.entries.set(key, rec);
    return rec;
  }

  delete(userId: string, buildId: string): boolean {
    const key = tenantKey(userId.trim(), buildId.trim());
    const rec = this.entries.get(key);
    if (rec === undefined || rec.userId !== userId.trim()) {
      return false;
    }
    this.removeRecord(key, rec);
    return true;
  }

  stats(): BuildCacheStats {
    return {
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxTotalBytes: this.maxTotalBytes,
    };
  }
}
