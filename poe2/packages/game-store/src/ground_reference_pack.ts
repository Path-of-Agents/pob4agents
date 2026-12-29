// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, isRecord, normalizeLookupKey } from "@pob4agents/core";
import {
  type Poe2GroundReferencePack,
  Poe2GroundReferencePackSchema,
  type Poe2ReferenceEntry,
} from "@pob4agents/schema";
import { readCachedJsonFileSync } from "./gz_json_cache.js";
import type { GameDataStore } from "./store.js";
import { getStoreRuntimeZhTwLookup, resolveRuntimeZhTwToEn } from "./zh_tw_runtime.js";

const PACK_FILE = "ground-reference-pack.json.gz";
const MAX_PACK_DISK_BYTES = 2 * 1024 * 1024;
const MAX_PACK_RAW_BYTES = 16 * 1024 * 1024;

interface PackIndex {
  readonly patch: string;
  readonly exact: ReadonlyMap<string, readonly Poe2ReferenceEntry[]>;
  readonly folded: ReadonlyMap<string, readonly Poe2ReferenceEntry[]>;
}

// The shared gzip reader invalidates by path/mtime/size and clearGzJsonCache(). A new
// parsed object produces a new index; the old one can be collected.
const INDEX_BY_JSON = new WeakMap<object, PackIndex | null>();

function addKey(
  map: Map<string, Poe2ReferenceEntry[]>,
  key: string,
  entry: Poe2ReferenceEntry,
): void {
  if (key.length === 0) return;
  const entries = map.get(key);
  if (entries === undefined) map.set(key, [entry]);
  else if (!entries.includes(entry)) entries.push(entry);
}

function buildPackIndex(pack: Poe2GroundReferencePack): PackIndex {
  const exact = new Map<string, Poe2ReferenceEntry[]>();
  const folded = new Map<string, Poe2ReferenceEntry[]>();
  for (const entry of pack.entries) {
    for (const raw of [
      entry.name,
      entry.nameZh ?? "",
      entry.slug,
      entry.entityId ?? "",
      ...(entry.aliases ?? []),
    ]) {
      const key = normalizeLookupKey(raw);
      addKey(exact, key, entry);
      addKey(folded, foldHan(key), entry);
    }
  }
  return { patch: pack.patch, exact, folded };
}

function loadPack(runtimeDir: string | undefined): PackIndex | null {
  if (runtimeDir === undefined || runtimeDir.trim().length === 0) return null;
  try {
    const file = path.join(runtimeDir, PACK_FILE);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_PACK_DISK_BYTES) return null;
    const raw = readCachedJsonFileSync(file, { maxOutputLength: MAX_PACK_RAW_BYTES });
    if (!isRecord(raw)) return null;
    const prior = INDEX_BY_JSON.get(raw);
    if (prior !== undefined) return prior;
    const parsed = Poe2GroundReferencePackSchema.safeParse(raw);
    const index = parsed.success ? buildPackIndex(parsed.data) : null;
    INDEX_BY_JSON.set(raw, index);
    return index;
  } catch {
    // Optional local extension: missing, corrupt or oversized data never breaks core ground.
    return null;
  }
}

function patchFamily(patch: string): string {
  return patch.split(".").slice(0, 2).join(".");
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function lookupIndexEntries(
  index: PackIndex,
  rawQuery: string,
  category: string | undefined,
): readonly Poe2ReferenceEntry[] {
  const key = normalizeLookupKey(rawQuery);
  if (key.length === 0) return [];
  const exact = index.exact.get(key) ?? [];
  const folded = index.folded.get(foldHan(key)) ?? [];
  const combined: Poe2ReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [...exact, ...folded]) {
    if (category && entry.kind !== category) continue;
    const slugKey = entry.slug.toLowerCase();
    if (!seen.has(slugKey)) {
      seen.add(slugKey);
      combined.push(entry);
    }
  }
  return combined;
}

/** Exact-only extension so additional catalogue identities do not swamp core semantic search. */
function queryGroundReferencePack(
  index: PackIndex,
  query: string,
  extraQueries: readonly string[],
  options: {
    readonly category?: string | null | undefined;
    readonly limit: number;
  },
): readonly Poe2ReferenceEntry[] {
  const category = options.category?.trim().toLowerCase();
  const direct = lookupIndexEntries(index, query, category);
  if (direct.length > 0 || extraQueries.length === 0) {
    return direct.slice(0, options.limit);
  }
  const combined: Poe2ReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const candidate of extraQueries) {
    for (const entry of lookupIndexEntries(index, candidate, category)) {
      const slugKey = entry.slug.toLowerCase();
      if (!seen.has(slugKey)) {
        seen.add(slugKey);
        combined.push(entry);
        if (combined.length >= options.limit) return combined;
      }
    }
  }
  return combined;
}

/** Keep exact core answers ahead of an optional reference, then retain the original ranked results. */
function prioritizeGroundPackMatches(
  queries: readonly string[],
  core: readonly Poe2ReferenceEntry[],
  pack: readonly Poe2ReferenceEntry[],
): readonly Poe2ReferenceEntry[] {
  if (pack.length === 0) return core;
  const keys = new Set(
    queries.map((q) => foldHan(normalizeLookupKey(q))).filter((k) => k.length > 0),
  );
  const exactCore = core.filter((entry) =>
    [
      entry.name,
      entry.nameZh ?? "",
      entry.slug,
      entry.entityId ?? "",
      ...(entry.aliases ?? []),
    ].some((name) => {
      const k = foldHan(normalizeLookupKey(name));
      return k.length > 0 && keys.has(k);
    }),
  );
  return [...exactCore, ...pack, ...core];
}

/** Merge the optional pack into an already-ranked core list, keeping its reference limit. */
export function mergeGroundPackMatches(
  store: GameDataStore,
  query: string,
  options: {
    readonly runtimeDir?: string | undefined;
    readonly patch: string;
    readonly category?: string | null | undefined;
    readonly limit: number;
  },
  core: readonly Poe2ReferenceEntry[],
): readonly Poe2ReferenceEntry[] {
  const index = loadPack(options.runtimeDir ?? store.runtimeDir);
  if (index === null || patchFamily(index.patch) !== patchFamily(options.patch)) return core;
  const extraQueries = CJK_CHAR_RE.test(query)
    ? resolveRuntimeZhTwToEn(getStoreRuntimeZhTwLookup(store), query)
    : [];
  const pack = queryGroundReferencePack(index, query, extraQueries, options);
  if (pack.length === 0) return core;
  const result: Poe2ReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const entry of prioritizeGroundPackMatches([query, ...extraQueries], core, pack)) {
    const key = entry.slug.toLowerCase();
    if (!seen.has(key) && result.length < options.limit) {
      seen.add(key);
      result.push(entry);
    }
  }
  return result;
}
