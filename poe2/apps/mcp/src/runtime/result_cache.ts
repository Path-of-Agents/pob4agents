// SPDX-License-Identifier: GPL-3.0-only
import { isRecord } from "@pob4agents/core";
import {
  MCP_RESULT_PAYLOAD_SCHEMA_VERSION,
  normalizeRuntimeCacheVersion,
  type RuntimeCacheVersion,
} from "./cache_version.js";

export const DEFAULT_RESULT_CACHE_MAX_ENTRIES = 128 as const;
export const DEFAULT_RESULT_CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
export const DEFAULT_RESULT_CACHE_TTL_MS = 30 * 60 * 1000;

export interface ResultCacheKeyInput {
  readonly userId: string;
  readonly buildId: string;
  readonly revision: number;
  readonly contentHash: string;
  readonly toolName: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly engineVersion?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly payloadVersion?: string | undefined;
}

export interface ReadOnlyResultCacheOptions {
  readonly maxEntries?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly engineVersion?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly payloadVersion?: string | undefined;
}

export interface ReadOnlyResultCacheStats {
  readonly entries: number;
  readonly totalBytes: number;
  readonly inflight: number;
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
}

interface ResultCacheEntry {
  readonly value: Record<string, unknown>;
  readonly bytes: number;
  readonly expiresAtMs: number;
}

function canonicalizeJsonValueInner(value: unknown, seen: WeakSet<object>): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '"[Circular]"';
    }
    seen.add(value);
    try {
      const items: string[] = [];
      for (const item of value) {
        items.push(item === undefined ? "null" : canonicalizeJsonValueInner(item, seen));
      }
      return `[${items.join(",")}]`;
    } finally {
      seen.delete(value);
    }
  }
  if (isRecord(value)) {
    if (seen.has(value)) {
      return '"[Circular]"';
    }
    seen.add(value);
    try {
      const keys = Object.keys(value).sort();
      const pairs: string[] = [];
      for (const key of keys) {
        const prop = value[key];
        if (prop === undefined) {
          continue;
        }
        pairs.push(`${JSON.stringify(key)}:${canonicalizeJsonValueInner(prop, seen)}`);
      }
      return `{${pairs.join(",")}}`;
    } finally {
      seen.delete(value);
    }
  }
  return "null";
}

/**
 * Deterministically serialize any JSON-compatible value with sorted object keys,
 * omitted `undefined` object properties, and cycle guards, avoiding prototype-chain lookups.
 */
export function canonicalizeJsonValue(value: unknown): string {
  return canonicalizeJsonValueInner(value, new WeakSet<object>());
}

export function buildResultCacheKey(input: ResultCacheKeyInput): string {
  const version = normalizeRuntimeCacheVersion({
    engineVersion: input.engineVersion,
    treeVersion: input.treeVersion,
  });
  const payloadVersion = input.payloadVersion?.trim() || MCP_RESULT_PAYLOAD_SCHEMA_VERSION;
  return JSON.stringify([
    payloadVersion,
    version.engineVersion,
    version.treeVersion,
    input.userId.trim(),
    input.buildId.trim(),
    input.revision,
    input.contentHash,
    input.toolName,
    canonicalizeJsonValue(input.params),
  ]);
}

/**
 * Bounded tenant-isolated LRU + TTL memoization cache with in-flight singleflight deduplication
 * for read-only MCP tool payloads (`poe2_inspect_build`, `poe2_diagnose_build`).
 *
 * - Uses `Map` (immune to prototype-chain pollution).
 * - Never caches failed/rejected results; always cleans `inflight` in `finally`.
 * - Returns isolated `structuredClone` copies so callers cannot mutate cached objects.
 */
export class ReadOnlyResultCache {
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, ResultCacheEntry>();
  private readonly inflight = new Map<string, Promise<Record<string, unknown>>>();
  private readonly payloadVersion: string;
  private currentVersion: RuntimeCacheVersion;
  private totalBytes = 0;
  private clearEpoch = 0;

  constructor(options: ReadOnlyResultCacheOptions = {}) {
    this.maxEntries = Math.max(
      1,
      Math.trunc(options.maxEntries ?? DEFAULT_RESULT_CACHE_MAX_ENTRIES),
    );
    this.maxTotalBytes = Math.max(
      1024,
      Math.trunc(options.maxTotalBytes ?? DEFAULT_RESULT_CACHE_MAX_TOTAL_BYTES),
    );
    this.ttlMs = Math.max(1, Math.trunc(options.ttlMs ?? DEFAULT_RESULT_CACHE_TTL_MS));
    this.now = options.now ?? (() => Date.now());
    this.payloadVersion = options.payloadVersion?.trim() || MCP_RESULT_PAYLOAD_SCHEMA_VERSION;
    this.currentVersion = normalizeRuntimeCacheVersion({
      engineVersion: options.engineVersion,
      treeVersion: options.treeVersion,
    });
  }

  get cacheVersion(): RuntimeCacheVersion {
    return this.currentVersion;
  }

  setCacheVersion(next: {
    readonly engineVersion?: string | undefined;
    readonly treeVersion?: string | undefined;
  }): boolean {
    const resolved = normalizeRuntimeCacheVersion({
      engineVersion: next.engineVersion ?? this.currentVersion.engineVersion,
      treeVersion: next.treeVersion ?? this.currentVersion.treeVersion,
    });
    if (
      resolved.engineVersion === this.currentVersion.engineVersion &&
      resolved.treeVersion === this.currentVersion.treeVersion
    ) {
      return false;
    }
    this.currentVersion = resolved;
    this.clear();
    return true;
  }

  private resolveKey(keyInput: ResultCacheKeyInput): string {
    const engineVersion = keyInput.engineVersion?.trim();
    const treeVersion = keyInput.treeVersion?.trim();
    const payloadVersion = keyInput.payloadVersion?.trim();
    return buildResultCacheKey({
      ...keyInput,
      payloadVersion:
        payloadVersion !== undefined && payloadVersion.length > 0
          ? payloadVersion
          : this.payloadVersion,
      engineVersion:
        engineVersion !== undefined && engineVersion.length > 0
          ? engineVersion
          : this.currentVersion.engineVersion,
      treeVersion:
        treeVersion !== undefined && treeVersion.length > 0
          ? treeVersion
          : this.currentVersion.treeVersion,
    });
  }

  private removeEntry(key: string, entry: ResultCacheEntry): void {
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
  }

  private purgeExpired(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (nowMs > entry.expiresAtMs) {
        this.removeEntry(key, entry);
      }
    }
  }

  private evictIfNeeded(): void {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxTotalBytes) {
        break;
      }
      this.removeEntry(key, entry);
    }
  }

  private putByKey(key: string, value: Record<string, unknown>): void {
    const nowMs = this.now();
    this.purgeExpired(nowMs);
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return;
    }
    if (typeof serialized !== "string") {
      return;
    }
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > this.maxTotalBytes) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.removeEntry(key, existing);
    }
    this.entries.set(key, {
      value,
      bytes,
      expiresAtMs: nowMs + this.ttlMs,
    });
    this.totalBytes += bytes;
    this.evictIfNeeded();
  }

  get(keyInput: ResultCacheKeyInput): Record<string, unknown> | null {
    const key = this.resolveKey(keyInput);
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return null;
    }
    if (this.now() > entry.expiresAtMs) {
      this.removeEntry(key, entry);
      return null;
    }
    // Refresh LRU order in Map (delete + re-insert moves entry to MRU tail).
    this.entries.delete(key);
    this.entries.set(key, entry);
    return structuredClone(entry.value);
  }

  async getOrCompute(
    keyInput: ResultCacheKeyInput,
    compute: () => Promise<Record<string, unknown>>,
    options: {
      readonly shouldCache?: ((value: Readonly<Record<string, unknown>>) => boolean) | undefined;
    } = {},
  ): Promise<Record<string, unknown>> {
    const cached = this.get(keyInput);
    if (cached !== null) {
      return cached;
    }

    const key = this.resolveKey(keyInput);
    const existing = this.inflight.get(key);
    if (existing !== undefined) {
      const shared = await existing;
      return structuredClone(shared);
    }

    const epoch = this.clearEpoch;
    let run: Promise<Record<string, unknown>> | undefined;
    let settledSynchronously = false;
    run = (async (): Promise<Record<string, unknown>> => {
      try {
        const raw = await compute();
        const snapshot = structuredClone(raw);
        if (
          this.clearEpoch === epoch &&
          (options.shouldCache === undefined || options.shouldCache(snapshot))
        ) {
          this.putByKey(key, snapshot);
        }
        return snapshot;
      } finally {
        if (run === undefined) {
          settledSynchronously = true;
        } else if (this.inflight.get(key) === run) {
          this.inflight.delete(key);
        }
      }
    })();

    if (!settledSynchronously) {
      this.inflight.set(key, run);
    }
    const result = await run;
    return structuredClone(result);
  }

  clear(): void {
    this.clearEpoch += 1;
    this.entries.clear();
    this.inflight.clear();
    this.totalBytes = 0;
  }

  stats(): ReadOnlyResultCacheStats {
    return {
      entries: this.entries.size,
      totalBytes: this.totalBytes,
      inflight: this.inflight.size,
      maxEntries: this.maxEntries,
      maxTotalBytes: this.maxTotalBytes,
    };
  }
}
