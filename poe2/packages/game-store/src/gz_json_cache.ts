// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

interface CachedJsonEntry {
  readonly size: number;
  readonly mtimeMs: number;
  readonly byteLength: number;
  readonly data: unknown;
}

const MAX_GZ_JSON_CACHE_ENTRIES = 64;
const GZ_JSON_CACHE = new Map<string, CachedJsonEntry>();
let gunzipSyncCounter = 0;

function createOutputLengthError(byteLength: number, maxOutputLength: number): RangeError {
  const err = new RangeError(
    `Cannot create final Buffer. It would be larger than ${maxOutputLength} bytes (actual: ${byteLength} bytes).`,
  );
  Object.defineProperty(err, "code", { value: "ERR_BUFFER_OUT_OF_BOUNDS", enumerable: true });
  return err;
}

function deepFreezeJson(root: unknown): void {
  if (root === null || typeof root !== "object") {
    return;
  }
  const stack: object[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || Object.isFrozen(cur)) {
      continue;
    }
    Object.freeze(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        const item: unknown = cur[i];
        if (item !== null && typeof item === "object") {
          stack.push(item);
        }
      }
    } else {
      for (const val of Object.values(cur)) {
        if (val !== null && typeof val === "object") {
          stack.push(val);
        }
      }
    }
  }
}

/**
 * Shared process-wide mtime/size-validated JSON/gzipped-JSON reader so multiple callers
 * (e.g. `GameDataStore`, `affinity_catalog`, CLI `glossary_footer`) never repeat synchronous
 * `gunzipSync` + `JSON.parse` on the same SSOT asset file within one process.
 * Enforces `maxOutputLength` on both cache hits and misses and deep-freezes cached payloads.
 */
export function readCachedJsonFileSync(
  filePath: string,
  options?: { readonly maxOutputLength?: number | undefined },
): unknown {
  const resolved = path.resolve(filePath);
  const st = fs.statSync(resolved);
  const maxOutputLength = options?.maxOutputLength;
  const cached = GZ_JSON_CACHE.get(resolved);
  if (cached !== undefined && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    if (maxOutputLength !== undefined && cached.byteLength > maxOutputLength) {
      throw createOutputLengthError(cached.byteLength, maxOutputLength);
    }
    return cached.data;
  }
  const buf = fs.readFileSync(resolved);
  let rawBuf: Buffer;
  if (resolved.endsWith(".gz")) {
    gunzipSyncCounter += 1;
    rawBuf =
      maxOutputLength !== undefined
        ? zlib.gunzipSync(buf, { maxOutputLength })
        : zlib.gunzipSync(buf);
  } else {
    if (maxOutputLength !== undefined && buf.byteLength > maxOutputLength) {
      throw createOutputLengthError(buf.byteLength, maxOutputLength);
    }
    rawBuf = buf;
  }
  const parsed: unknown = JSON.parse(rawBuf.toString("utf8"));
  deepFreezeJson(parsed);
  if (!GZ_JSON_CACHE.has(resolved) && GZ_JSON_CACHE.size >= MAX_GZ_JSON_CACHE_ENTRIES) {
    const oldest = GZ_JSON_CACHE.keys().next().value;
    if (oldest !== undefined) {
      GZ_JSON_CACHE.delete(oldest);
    }
  }
  GZ_JSON_CACHE.set(resolved, {
    size: st.size,
    mtimeMs: st.mtimeMs,
    byteLength: rawBuf.byteLength,
    data: parsed,
  });
  return parsed;
}

export function clearGzJsonCache(): void {
  GZ_JSON_CACHE.clear();
}

export function getCachedGzReadCount(): number {
  return gunzipSyncCounter;
}
