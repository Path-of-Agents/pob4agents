// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RedTextGateSlotState } from "@pob4agents/analyzer";
import { atomicWriteFile } from "@pob4agents/platform";
import { z } from "zod";
import { McpGuardError } from "../security.js";
import { normalizeRuntimeCacheVersion, type RuntimeCacheVersion } from "./cache_version.js";

export const MAX_BUILD_XML_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_LOCK_QUEUE_DEPTH = 16 as const;

export interface CachedBuildRecord {
  readonly userId: string;
  readonly buildId: string;
  readonly engineVersion: string;
  readonly treeVersion: string;
  readonly revision: number;
  readonly contentHash: string;
  readonly code: string;
  readonly xml: string;
  readonly buildInfo: Readonly<Record<string, unknown>>;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly xmlBytes: number;
  readonly recordBytes: number;
  readonly createdAtMs: number;
  lastAccessMs: number;
  readonly redTextState: RedTextGateSlotState;
}

export interface PutCachedBuildInput {
  readonly userId: string;
  readonly buildId?: string | undefined;
  readonly expectedRevision?: number | undefined;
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
  readonly maxLockQueueDepth?: number | undefined;
  readonly engineVersion?: string | undefined;
  readonly treeVersion?: string | undefined;
}

export interface BuildCacheStats {
  readonly entries: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
}

// Keep z.object (non-strict) so builds persisted by a newer version with additive fields
// remain readable on rollback instead of being purged during disk hydration.
export const PersistedBuildFileSchema = z.object({
  version: z.literal(1),
  engineVersion: z.string().trim().min(1),
  treeVersion: z.string().trim().min(1),
  userId: z.string().min(1),
  buildId: z.string().min(1),
  revision: z.number().int().min(1).optional().default(1),
  code: z.string().min(1),
  xml: z.string().min(1),
  buildInfo: z.record(z.string(), z.unknown()),
  sourceKind: z.string(),
  sourceLabel: z.string(),
  xmlBytes: z.number().finite().min(0).max(MAX_BUILD_XML_BYTES),
  createdAtMs: z.number().finite(),
  lastAccessMs: z.number().finite(),
});

type PersistedBuildFile = z.output<typeof PersistedBuildFileSchema>;

function sha256Digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function tenantKey(userId: string, buildId: string): string {
  return `${userId}\0${buildId}`;
}

function safeDiskFileName(userId: string, buildId: string): string {
  return `${sha256Digest(`${userId}\0${buildId}`)}.json`;
}

function safeUnlink(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Ignore missing/locked cleanup failures.
  }
}

function parsePersistedFile(raw: unknown): PersistedBuildFile | null {
  const checked = PersistedBuildFileSchema.safeParse(raw);
  return checked.success ? checked.data : null;
}

/**
 * Multi-tenant build cache persisted under `<dataDir>/builds/` with strict `(userId, buildId)`
 * isolation, 2 MiB XML limit, TTL expiration, and dual-bound (count + bytes) LRU eviction.
 */
export class BuildCacheStore {
  readonly maxBuildXmlBytes = MAX_BUILD_XML_BYTES;
  readonly cacheVersion: RuntimeCacheVersion;
  private readonly buildsDir: string;
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly ttlMs: number;
  private readonly maxLockQueueDepth: number;
  private readonly entries = new Map<string, CachedBuildRecord>();
  private readonly buildLocks = new Map<string, Promise<void>>();
  private readonly buildLockDepths = new Map<string, number>();
  private totalBytes = 0;

  constructor(options: BuildCacheStoreOptions) {
    this.buildsDir = path.join(path.resolve(options.dataDir), "builds");
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries));
    this.maxTotalBytes = Math.max(1024, Math.trunc(options.maxTotalBytes));
    this.ttlMs = Math.max(1000, Math.trunc(options.ttlMs));
    this.maxLockQueueDepth = Math.max(
      0,
      Math.trunc(options.maxLockQueueDepth ?? DEFAULT_MAX_LOCK_QUEUE_DEPTH),
    );
    this.cacheVersion = normalizeRuntimeCacheVersion({
      engineVersion: options.engineVersion,
      treeVersion: options.treeVersion,
    });
    this.hydrateFromDisk(Date.now());
  }

  private diskPath(userId: string, buildId: string): string {
    return path.join(this.buildsDir, safeDiskFileName(userId, buildId));
  }

  private hydrateFromDisk(nowMs: number): void {
    if (!fs.existsSync(this.buildsDir)) {
      return;
    }
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(this.buildsDir, { withFileTypes: true });
    } catch {
      return;
    }
    const loaded: CachedBuildRecord[] = [];
    for (const entry of dirEntries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const absPath = path.join(this.buildsDir, entry.name);
      try {
        const rawText = fs.readFileSync(absPath, "utf8");
        const recordBytes = Buffer.byteLength(rawText, "utf8");
        const parsed: unknown = JSON.parse(rawText);
        const doc = parsePersistedFile(parsed);
        const actualXmlBytes = doc !== null ? Buffer.byteLength(doc.xml, "utf8") : -1;
        if (
          doc === null ||
          doc.engineVersion !== this.cacheVersion.engineVersion ||
          doc.treeVersion !== this.cacheVersion.treeVersion ||
          actualXmlBytes > MAX_BUILD_XML_BYTES ||
          recordBytes > this.maxTotalBytes ||
          nowMs - doc.lastAccessMs > this.ttlMs
        ) {
          safeUnlink(absPath);
          continue;
        }
        loaded.push({
          userId: doc.userId,
          buildId: doc.buildId,
          engineVersion: doc.engineVersion,
          treeVersion: doc.treeVersion,
          revision: doc.revision,
          contentHash: sha256Digest(doc.xml),
          code: doc.code,
          xml: doc.xml,
          buildInfo: doc.buildInfo,
          sourceKind: doc.sourceKind,
          sourceLabel: doc.sourceLabel,
          xmlBytes: actualXmlBytes,
          recordBytes,
          createdAtMs: doc.createdAtMs,
          lastAccessMs: doc.lastAccessMs,
          redTextState: { rev: doc.revision },
        });
      } catch {
        safeUnlink(absPath);
      }
    }
    loaded.sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    for (const rec of loaded) {
      this.entries.set(tenantKey(rec.userId, rec.buildId), rec);
      this.totalBytes += rec.recordBytes;
    }
    this.evictIfNeeded();
  }

  private removeRecord(key: string, rec: CachedBuildRecord): void {
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - rec.recordBytes);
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

  /**
   * Serialize operations targeting the same `(userId, buildId)` with a bounded per-build wait
   * queue (`maxLockQueueDepth`) so concurrent commits, exports, and reads observe the latest
   * committed revision without lost updates or unbounded queue bypass of engine pool limits.
   */
  async withBuildLock<T>(userId: string, buildId: string, fn: () => Promise<T>): Promise<T> {
    const key = tenantKey(userId.trim(), buildId.trim());
    const currentDepth = this.buildLockDepths.get(key) ?? 0;
    if (currentDepth >= 1 + this.maxLockQueueDepth) {
      throw new McpGuardError(
        "POE2-POOL-BUSY",
        `Too many concurrent requests queued for this build (queued=${Math.max(0, currentDepth - 1)}/${this.maxLockQueueDepth}); retry shortly.`,
      );
    }
    this.buildLockDepths.set(key, currentDepth + 1);

    const prev = this.buildLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    this.buildLocks.set(key, tail);
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.buildLocks.get(key) === tail) {
        this.buildLocks.delete(key);
      }
      const remaining = (this.buildLockDepths.get(key) ?? 1) - 1;
      if (remaining <= 0) {
        this.buildLockDepths.delete(key);
      } else {
        this.buildLockDepths.set(key, remaining);
      }
    }
  }

  put(input: PutCachedBuildInput): CachedBuildRecord {
    const nowMs = input.nowMs ?? Date.now();
    this.purgeExpired(nowMs);

    const userId = input.userId.trim();
    if (userId.length === 0 || userId.includes("\0")) {
      throw new McpGuardError("POE2-INVALID-ARGS", "Authenticated userId is required.");
    }
    const customBuildId = input.buildId?.trim();
    if (input.buildId !== undefined && (!customBuildId || customBuildId.includes("\0"))) {
      throw new McpGuardError("POE2-INVALID-ARGS", "buildId must be a non-empty string.");
    }
    const xmlBytes = Buffer.byteLength(input.xml, "utf8");
    if (xmlBytes > MAX_BUILD_XML_BYTES) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Build XML exceeds the ${MAX_BUILD_XML_BYTES} byte limit.`,
      );
    }

    const buildId = customBuildId ?? `bld_${randomBytes(8).toString("hex")}`;
    const key = tenantKey(userId, buildId);
    const existing = this.entries.get(key);
    if (input.expectedRevision !== undefined) {
      if (existing === undefined) {
        throw new McpGuardError(
          "POE2-BUILD-NOT-FOUND",
          "Build not found or expired before commit could be written back.",
        );
      }
      if (existing.revision !== input.expectedRevision) {
        throw new McpGuardError(
          "POE2-INVALID-ARGS",
          `Concurrent modification detected for build '${buildId}' (expected revision ${input.expectedRevision}, found ${existing.revision}).`,
        );
      }
    }
    const revision = existing !== undefined ? existing.revision + 1 : 1;
    const createdAtMs = existing !== undefined ? existing.createdAtMs : nowMs;
    const contentHash = sha256Digest(input.xml);
    const persisted: PersistedBuildFile = {
      version: 1,
      engineVersion: this.cacheVersion.engineVersion,
      treeVersion: this.cacheVersion.treeVersion,
      userId,
      buildId,
      revision,
      code: input.code,
      xml: input.xml,
      buildInfo: { ...input.buildInfo },
      sourceKind: input.sourceKind,
      sourceLabel: input.sourceLabel,
      xmlBytes,
      createdAtMs,
      lastAccessMs: nowMs,
    };
    const serialized = JSON.stringify(persisted);
    const recordBytes = Buffer.byteLength(serialized, "utf8");
    if (recordBytes > this.maxTotalBytes) {
      throw new McpGuardError(
        "POE2-INVALID-ARGS",
        `Build cache record (${recordBytes} bytes) exceeds cache capacity (${this.maxTotalBytes} bytes).`,
      );
    }

    const record: CachedBuildRecord = {
      userId,
      buildId,
      engineVersion: persisted.engineVersion,
      treeVersion: persisted.treeVersion,
      revision,
      contentHash,
      code: persisted.code,
      xml: persisted.xml,
      buildInfo: persisted.buildInfo,
      sourceKind: persisted.sourceKind,
      sourceLabel: persisted.sourceLabel,
      xmlBytes,
      recordBytes,
      createdAtMs,
      lastAccessMs: nowMs,
      redTextState: { rev: revision },
    };

    atomicWriteFile(this.diskPath(userId, buildId), serialized, {
      guardRuntimePermission: false,
    });

    if (existing !== undefined) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - existing.recordBytes);
    }
    this.entries.set(key, record);
    this.totalBytes += recordBytes;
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
