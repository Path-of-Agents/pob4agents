// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

interface CachedJsonEntry {
  readonly size: number;
  readonly mtimeMs: number;
  readonly data: unknown;
}

const GZ_JSON_CACHE = new Map<string, CachedJsonEntry>();
let gunzipSyncCounter = 0;

/**
 * Shared process-wide mtime/size-validated JSON/gzipped-JSON reader so multiple callers
 * (e.g. `GameDataStore`, `affinity_catalog`, CLI `glossary_footer`) never repeat synchronous
 * `gunzipSync` + `JSON.parse` on the same SSOT asset file within one process.
 */
export function readCachedJsonFileSync(
  filePath: string,
  options?: { readonly maxOutputLength?: number | undefined },
): unknown {
  const resolved = path.resolve(filePath);
  const st = fs.statSync(resolved);
  const cached = GZ_JSON_CACHE.get(resolved);
  if (cached !== undefined && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    return cached.data;
  }
  const buf = fs.readFileSync(resolved);
  let text: string;
  if (resolved.endsWith(".gz")) {
    gunzipSyncCounter += 1;
    text =
      options?.maxOutputLength !== undefined
        ? zlib.gunzipSync(buf, { maxOutputLength: options.maxOutputLength }).toString("utf8")
        : zlib.gunzipSync(buf).toString("utf8");
  } else {
    text = buf.toString("utf8");
  }
  const parsed: unknown = JSON.parse(text);
  GZ_JSON_CACHE.set(resolved, { size: st.size, mtimeMs: st.mtimeMs, data: parsed });
  return parsed;
}

export function getCachedGzReadCount(): number {
  return gunzipSyncCounter;
}
