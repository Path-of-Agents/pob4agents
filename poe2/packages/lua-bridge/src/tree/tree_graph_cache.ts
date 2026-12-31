// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import zlib from "node:zlib";
import {
  isRecord,
  isTruthyEnv,
  PACKAGE_VERSION,
  POB2_ENV_KEYS,
  readOptionalString,
} from "@pob4agents/core";
import {
  extractLuaTableBody,
  findEntwinedRealitiesNativeStats,
  forEachLuaIdBlock,
  parseLuaIntTable,
  resolveEntwinedRealitiesRadius,
} from "@pob4agents/game-data";
import { resolveCacheDir } from "@pob4agents/platform";
import { buildTreeGraphFromParsedParts, clearTreeGraphCache, type TreeGraphData } from "./graph.js";
import { readTreeLuaNodes, type TreeLuaNode } from "./nodes.js";
import {
  parseClassSpecsFromLua,
  parseJewelSlotsFromLua,
  type RuntimeClassEntry,
} from "./runtime.js";

const TREE_CACHE_SCHEMA_VERSION = 3 as const;
const MAX_TREE_LUA_BYTES = 32 * 1024 * 1024;
const MAX_MEMORY_ENTRIES = 4;
const WIN32_RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EBUSY", "EPERM", "EACCES"]);
const MAX_RENAME_RETRIES = 4;

const RE_COORD_X = /(?:\[\s*"x"\s*\]|\bx\b)\s*=\s*(-?\d+(?:\.\d+)?)/;
const RE_COORD_Y = /(?:\[\s*"y"\s*\]|\by\b)\s*=\s*(-?\d+(?:\.\d+)?)/;

export interface ParsedTreeGroupCoord {
  readonly x: number;
  readonly y: number;
}

export interface ParsedTreeBundle {
  readonly schemaVersion: typeof TREE_CACHE_SCHEMA_VERSION;
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
  readonly filePath: string;
  readonly sha256Prefix: string;
  readonly nodes: readonly TreeLuaNode[];
  readonly jewelSlots: ReadonlyMap<number, number>;
  readonly classSpecs: readonly RuntimeClassEntry[];
  readonly graph: TreeGraphData;
  readonly groupCoords: ReadonlyMap<number, ParsedTreeGroupCoord>;
  readonly orbitRadii: ReadonlyMap<number, number>;
  readonly skillsPerOrbit: ReadonlyMap<number, number>;
  readonly constantsLuaSnippet: string | null;
}

interface SerializedTreeBundlePayload {
  readonly schemaVersion: typeof TREE_CACHE_SCHEMA_VERSION;
  readonly treeVersion: string;
  readonly sha256Prefix: string;
  readonly nodes: readonly TreeLuaNode[];
  readonly jewelSlots: ReadonlyMap<number, number>;
  readonly classSpecs: readonly RuntimeClassEntry[];
  readonly graph: TreeGraphData;
  readonly groupCoords: ReadonlyMap<number, ParsedTreeGroupCoord>;
  readonly orbitRadii: ReadonlyMap<number, number>;
  readonly skillsPerOrbit: ReadonlyMap<number, number>;
  readonly constantsLuaSnippet: string | null;
}

export interface TreeGraphCacheLocationOptions {
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly cliVersion?: string | undefined;
  readonly v8Version?: string | undefined;
}

export interface LoadParsedTreeResult {
  readonly bundle: ParsedTreeBundle;
  readonly cacheStatus: "memory" | "disk_hit" | "disk_written" | "disk_unwritable";
  readonly cachePath: string;
}

interface MemoryCacheEntry {
  readonly size: number;
  readonly sha256Prefix: string;
  readonly bundle: ParsedTreeBundle;
  readonly cachePath: string;
}

const parsedTreeMemoryCache = new Map<string, MemoryCacheEntry>();
const treeMemoryCacheClearListeners: Array<() => void> = [];

/** Register a module-local tree cache clear hook invoked by `clearTreeGraphMemoryCache()`. */
export function registerTreeMemoryCacheClearListener(listener: () => void): void {
  treeMemoryCacheClearListeners.push(listener);
}

function sanitizeKeySegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_");
  return cleaned.length > 0 ? cleaned : "unknown";
}

function resolveEffectiveCacheDir(options: TreeGraphCacheLocationOptions): string {
  const explicitCache = options.cacheDir?.trim();
  if (explicitCache !== undefined && explicitCache.length > 0) {
    return path.resolve(explicitCache);
  }
  const explicitEnvCache = (options.env?.POB2_CACHE_DIR ?? "").trim();
  if (explicitEnvCache.length > 0) {
    return path.resolve(explicitEnvCache);
  }
  const explicitRuntime = options.runtimeDir?.trim();
  if (explicitRuntime !== undefined && explicitRuntime.length > 0) {
    return path.join(path.resolve(explicitRuntime), "cache");
  }
  const env = options.env ?? process.env;
  return resolveCacheDir(undefined, env);
}

/**
 * Deterministic version-keyed cache file path:
 * `<runtimeDir>/cache/tree_1_0.<CLI_VERSION>.v8-<v8Version>.<sha256Prefix>.v8`
 */
export function resolveTreeGraphCachePath(
  treeVersion: string,
  sha256Prefix: string,
  options: TreeGraphCacheLocationOptions = {},
): string {
  const cacheDir = resolveEffectiveCacheDir(options);
  const env = options.env ?? process.env;
  const previewDisabled = isTruthyEnv(env[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]);
  const safeTreeVer = sanitizeKeySegment(treeVersion);
  const erTag = previewDisabled ? ".er-off" : "";
  const safeCliVer = sanitizeKeySegment(options.cliVersion ?? PACKAGE_VERSION);
  const safeV8Ver = sanitizeKeySegment(options.v8Version ?? process.versions.v8);
  const safeHash = sanitizeKeySegment(sha256Prefix);
  return path.join(
    cacheDir,
    `tree_${safeTreeVer}${erTag}.${safeCliVer}.v8-${safeV8Ver}.${safeHash}.v8`,
  );
}

export function clearTreeGraphMemoryCache(): void {
  parsedTreeMemoryCache.clear();
  clearTreeGraphCache();
  for (const listener of treeMemoryCacheClearListeners) {
    listener();
  }
}

function pauseSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // SharedArrayBuffer unavailable; retry immediately.
  }
}

function writeCacheFileAtomic(targetPath: string, data: Buffer): boolean {
  const dir = path.dirname(targetPath);
  const suffix = randomBytes(4).toString("hex");
  const tmpPath = `${targetPath}.tmp.${process.pid}.${suffix}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, data, { flag: "wx" });
    for (let attempt = 0; attempt <= MAX_RENAME_RETRIES; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return true;
      } catch (err) {
        const code = isRecord(err) ? readOptionalString(err, "code") : undefined;
        if (
          attempt < MAX_RENAME_RETRIES &&
          code !== undefined &&
          WIN32_RENAME_RETRY_CODES.has(code)
        ) {
          pauseSyncMs(15 * (attempt + 1));
          continue;
        }
        return false;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of staging file.
      }
    }
  }
}

function isValidSerializedTreePayload(
  raw: unknown,
  expectedTreeVersion: string,
  expectedShaPrefix: string,
): raw is SerializedTreeBundlePayload {
  if (!isRecord(raw)) {
    return false;
  }
  if (
    raw.schemaVersion !== TREE_CACHE_SCHEMA_VERSION ||
    raw.treeVersion !== expectedTreeVersion ||
    raw.sha256Prefix !== expectedShaPrefix ||
    !Array.isArray(raw.nodes) ||
    raw.nodes.length === 0 ||
    !(raw.jewelSlots instanceof Map) ||
    !Array.isArray(raw.classSpecs) ||
    !(raw.groupCoords instanceof Map) ||
    !(raw.orbitRadii instanceof Map) ||
    !(raw.skillsPerOrbit instanceof Map) ||
    (raw.constantsLuaSnippet !== null && typeof raw.constantsLuaSnippet !== "string")
  ) {
    return false;
  }
  if (!isRecord(raw.graph)) {
    return false;
  }
  const g = raw.graph;
  return (
    g.validNodeIds instanceof Set &&
    g.validNodeIds.size > 0 &&
    g.adjacency instanceof Map &&
    g.classStartByName instanceof Map &&
    g.classStartById instanceof Map &&
    g.ascendancyStartByName instanceof Map &&
    g.allAscendancyStartIds instanceof Set &&
    g.masteryNodeIds instanceof Set &&
    g.ascendancyNodeIds instanceof Set &&
    g.questRewardNodeIds instanceof Set &&
    g.onlyWeaponSetNodeIds instanceof Set &&
    g.freeAllocateNodeIds instanceof Set &&
    g.hideConnectionNodeIds instanceof Set
  );
}

function extractGroupCoords(treeLuaText: string): Map<number, ParsedTreeGroupCoord> {
  const groupsBody = extractLuaTableBody(treeLuaText, "groups", { topLevelReturn: true });
  const coords = new Map<number, ParsedTreeGroupCoord>();
  if (groupsBody === null) {
    return coords;
  }
  forEachLuaIdBlock(groupsBody, (id, block) => {
    const xm = RE_COORD_X.exec(block);
    const ym = RE_COORD_Y.exec(block);
    if (xm?.[1] !== undefined && ym?.[1] !== undefined) {
      coords.set(id, {
        x: Number.parseFloat(xm[1]),
        y: Number.parseFloat(ym[1]),
      });
    }
  });
  return coords;
}

function extractOrbitAndConstants(treeLuaText: string): {
  readonly orbitRadii: Map<number, number>;
  readonly skillsPerOrbit: Map<number, number>;
  readonly constantsLuaSnippet: string | null;
} {
  const constBody = extractLuaTableBody(treeLuaText, "constants", { topLevelReturn: true });
  if (constBody === null) {
    return {
      orbitRadii: new Map(),
      skillsPerOrbit: new Map(),
      constantsLuaSnippet: null,
    };
  }
  const radBody = extractLuaTableBody(constBody, "orbitRadii");
  const skillsBody = extractLuaTableBody(constBody, "skillsPerOrbit");
  const orbitRadii = new Map<number, number>();
  const skillsPerOrbit = new Map<number, number>();
  if (radBody !== null) {
    for (const [k, v] of parseLuaIntTable(radBody).entries()) {
      orbitRadii.set(k - 1, v);
    }
  }
  if (skillsBody !== null) {
    for (const [k, v] of parseLuaIntTable(skillsBody).entries()) {
      skillsPerOrbit.set(k - 1, v);
    }
  }
  const constantsLuaSnippet = `return { constants = { ${constBody} } }`;
  return { orbitRadii, skillsPerOrbit, constantsLuaSnippet };
}

function parseTreeLuaIntoPayload(
  luaText: string,
  treeVersion: string,
  sha256Prefix: string,
  previewDisabled: boolean,
): SerializedTreeBundlePayload | null {
  const nodes = readTreeLuaNodes(luaText);
  if (nodes.length === 0) {
    return null;
  }
  const jewelSlots = parseJewelSlotsFromLua(luaText);
  const classSpecs = parseClassSpecsFromLua(luaText);
  const groupCoords = extractGroupCoords(luaText);
  const { orbitRadii, skillsPerOrbit, constantsLuaSnippet } = extractOrbitAndConstants(luaText);
  const entwinedRealitiesRadius = resolveEntwinedRealitiesRadius({
    treeVersion,
    previewDisabled,
    nativeStats: findEntwinedRealitiesNativeStats(nodes),
  }).radius;
  const graph = buildTreeGraphFromParsedParts(nodes, classSpecs, {
    groupCoords,
    orbitRadii,
    skillsPerOrbit,
    jewelSlotIds: new Set<number>(jewelSlots.values()),
    entwinedRealitiesRadius,
  });
  return {
    schemaVersion: TREE_CACHE_SCHEMA_VERSION,
    treeVersion,
    sha256Prefix,
    nodes,
    jewelSlots,
    classSpecs,
    graph,
    groupCoords,
    orbitRadii,
    skillsPerOrbit,
    constantsLuaSnippet,
  };
}

function readDiskCachePayload(
  cachePath: string,
  treeVersion: string,
  sha256Prefix: string,
): SerializedTreeBundlePayload | null {
  try {
    const rawBuf = fs.readFileSync(cachePath);
    if (rawBuf.byteLength === 0) {
      return null;
    }
    const decoded: unknown = v8.deserialize(rawBuf);
    return isValidSerializedTreePayload(decoded, treeVersion, sha256Prefix) ? decoded : null;
  } catch {
    return null;
  }
}

function storeInMemoryCache(memKey: string, entry: MemoryCacheEntry): void {
  if (parsedTreeMemoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldest = parsedTreeMemoryCache.keys().next().value;
    if (oldest !== undefined) {
      parsedTreeMemoryCache.delete(oldest);
    }
  }
  parsedTreeMemoryCache.set(memKey, entry);
}

/**
 * Load and parse a `tree_1_0.lua.gz` or `tree.lua` file using a version-keyed `v8.serialize`
 * disk cache (`<runtimeDir>/cache/tree_1_0.<CLI_VERSION>.v8-<v8Version>.<sha256Prefix>.v8`).
 * Falls back cleanly to in-memory parsing on corrupt cache files or read-only cache directories.
 */
export function loadParsedTreeFromSource(params: {
  readonly filePath: string;
  readonly treeVersion: string;
  readonly source: "engine_tree_lua" | "bundled_tree_1_0";
  readonly gzipped: boolean;
  readonly cacheOptions?: TreeGraphCacheLocationOptions | undefined;
}): LoadParsedTreeResult | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(params.filePath);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size <= 0 || st.size > MAX_TREE_LUA_BYTES) {
    return null;
  }

  let rawFileBuf: Buffer;
  try {
    rawFileBuf = fs.readFileSync(params.filePath);
  } catch {
    return null;
  }
  if (
    params.gzipped &&
    (rawFileBuf.byteLength < 2 || rawFileBuf[0] !== 0x1f || rawFileBuf[1] !== 0x8b)
  ) {
    return null;
  }

  const sha256Prefix = createHash("sha256").update(rawFileBuf).digest("hex").slice(0, 12);
  const cacheOpts = params.cacheOptions ?? {};
  const cacheEnv = cacheOpts.env ?? process.env;
  const previewDisabled = isTruthyEnv(cacheEnv[POB2_ENV_KEYS.DISABLE_ENTWINED_REALITIES_SHIELD]);
  const memKey = `${params.filePath}::${params.source}::${params.treeVersion}::${previewDisabled ? "er-off" : "er-on"}::${resolveEffectiveCacheDir(cacheOpts)}::${cacheOpts.cliVersion ?? PACKAGE_VERSION}::${cacheOpts.v8Version ?? process.versions.v8}`;
  const memHit = parsedTreeMemoryCache.get(memKey);
  if (
    memHit !== undefined &&
    memHit.size === rawFileBuf.byteLength &&
    memHit.sha256Prefix === sha256Prefix
  ) {
    return { bundle: memHit.bundle, cacheStatus: "memory", cachePath: memHit.cachePath };
  }

  const cachePath = resolveTreeGraphCachePath(params.treeVersion, sha256Prefix, cacheOpts);

  const diskHit = readDiskCachePayload(cachePath, params.treeVersion, sha256Prefix);
  if (diskHit !== null) {
    const bundle: ParsedTreeBundle = {
      ...diskHit,
      source: params.source,
      filePath: params.filePath,
    };
    storeInMemoryCache(memKey, {
      size: rawFileBuf.byteLength,
      sha256Prefix,
      bundle,
      cachePath,
    });
    return { bundle, cacheStatus: "disk_hit", cachePath };
  }

  let luaText: string;
  try {
    luaText = params.gzipped
      ? zlib.gunzipSync(rawFileBuf, { maxOutputLength: MAX_TREE_LUA_BYTES }).toString("utf8")
      : rawFileBuf.toString("utf8");
  } catch {
    return null;
  }
  if (luaText.length === 0) {
    return null;
  }

  const parsed = parseTreeLuaIntoPayload(
    luaText,
    params.treeVersion,
    sha256Prefix,
    previewDisabled,
  );
  if (parsed === null) {
    return null;
  }

  let wrote = false;
  try {
    const encoded = v8.serialize(parsed);
    wrote = writeCacheFileAtomic(cachePath, encoded);
  } catch {
    wrote = false;
  }

  const bundle: ParsedTreeBundle = {
    ...parsed,
    source: params.source,
    filePath: params.filePath,
  };
  storeInMemoryCache(memKey, {
    size: rawFileBuf.byteLength,
    sha256Prefix,
    bundle,
    cachePath,
  });
  return {
    bundle,
    cacheStatus: wrote ? "disk_written" : "disk_unwritable",
    cachePath,
  };
}
