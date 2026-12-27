// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, isRecord, stripUtf8Bom } from "@pob4agents/core";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import type { GameDataStore } from "./store.js";

const MAX_ZH_TW_JSON_BYTES = 16 * 1024 * 1024;

export type ZhTwDictKind = "passives" | "gems" | "items" | "uniques";

export const DEFAULT_ZH_TW_DICT_KINDS: readonly ZhTwDictKind[] = [
  "passives",
  "gems",
  "items",
  "uniques",
];

export interface RuntimeZhTwLookup {
  readonly enToTw: ReadonlyMap<string, string>;
  readonly twToEn: ReadonlyMap<string, readonly string[]>;
  readonly foldedTwToEn: ReadonlyMap<string, readonly string[]>;
}

export interface LoadRuntimeZhTwDictOptions {
  readonly engineDir?: string | undefined;
  readonly l10nDir?: string | undefined;
  readonly kinds?: readonly ZhTwDictKind[] | undefined;
}

const EMPTY_LOOKUP: RuntimeZhTwLookup = {
  enToTw: new Map(),
  twToEn: new Map(),
  foldedTwToEn: new Map(),
};

const STORE_ZH_TW_CACHE = new WeakMap<GameDataStore, RuntimeZhTwLookup>();
const PATH_ZH_TW_CACHE = new Map<
  string,
  { readonly stamp: string; readonly lookup: RuntimeZhTwLookup }
>();

function fileStatStamp(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) {
      return "not-file";
    }
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

function appendUnique(target: Map<string, string[]>, key: string, enValue: string): void {
  const existing = target.get(key);
  if (existing === undefined) {
    target.set(key, [enValue]);
    return;
  }
  const low = enValue.toLowerCase();
  if (!existing.some((item) => item.toLowerCase() === low)) {
    existing.push(enValue);
  }
}

function readZhTwJsonFile(
  filePath: string,
  enToTw: Map<string, string>,
  twToEn: Map<string, string[]>,
  foldedTwToEn: Map<string, string[]>,
): void {
  try {
    if (!fs.existsSync(filePath)) {
      return;
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_ZH_TW_JSON_BYTES) {
      return;
    }
    const raw: unknown = JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, "utf8")));
    if (!isRecord(raw) || !isRecord(raw.entries)) {
      return;
    }
    for (const [enKey, twVal] of Object.entries(raw.entries)) {
      if (typeof twVal !== "string") {
        continue;
      }
      const cleanEn = enKey.trim();
      const cleanTw = twVal.trim();
      if (cleanEn.length === 0 || cleanTw.length === 0) {
        continue;
      }
      const enLow = cleanEn.toLowerCase();
      if (!enToTw.has(enLow)) {
        enToTw.set(enLow, cleanTw);
      }
      const twLow = cleanTw.toLowerCase();
      appendUnique(twToEn, twLow, cleanEn);
      const folded = foldHan(twLow);
      if (folded.length > 0) {
        appendUnique(foldedTwToEn, folded, cleanEn);
      }
    }
  } catch {
    // Optional runtime PobTools-zh pack: degrade cleanly on unreadable files.
  }
}

function collectCandidateRoots(options: LoadRuntimeZhTwDictOptions): readonly string[] {
  const roots: string[] = [];
  const l10nDir = options.l10nDir?.trim();
  if (l10nDir !== undefined && l10nDir.length > 0) {
    roots.push(l10nDir, path.join(l10nDir, "Data", "poe2"));
  }
  const engineDir = options.engineDir?.trim();
  if (engineDir !== undefined && engineDir.length > 0) {
    const gameDir = resolveGameDir(engineDir);
    roots.push(path.join(gameDir, "Data", "poe2"), path.join(engineDir, "Data", "poe2"));
  }
  return roots;
}

/**
 * Dynamically load locally installed PobTools-zh `Data/poe2/zh-rTW/{passives,gems,items,uniques}.json`
 * when present at runtime (zero bundled assets, strict realm isolation from `zh-CN` SSOT).
 */
export function loadRuntimeZhTwDict(options: LoadRuntimeZhTwDictOptions): RuntimeZhTwLookup {
  const roots = collectCandidateRoots(options);
  if (roots.length === 0) {
    return EMPTY_LOOKUP;
  }
  const kinds = options.kinds ?? DEFAULT_ZH_TW_DICT_KINDS;
  const filePaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const root of roots) {
    for (const kind of kinds) {
      const fp = path.join(root, "zh-rTW", `${kind}.json`);
      if (!seenPaths.has(fp)) {
        seenPaths.add(fp);
        filePaths.push(fp);
      }
    }
  }
  const cacheKey = filePaths.join("|");
  const stamp = filePaths.map(fileStatStamp).join("|");
  const cached = PATH_ZH_TW_CACHE.get(cacheKey);
  if (cached !== undefined && cached.stamp === stamp) {
    return cached.lookup;
  }

  const enToTw = new Map<string, string>();
  const twToEn = new Map<string, string[]>();
  const foldedTwToEn = new Map<string, string[]>();
  for (const fp of filePaths) {
    readZhTwJsonFile(fp, enToTw, twToEn, foldedTwToEn);
  }
  const lookup: RuntimeZhTwLookup =
    enToTw.size > 0 ? { enToTw, twToEn, foldedTwToEn } : EMPTY_LOOKUP;
  PATH_ZH_TW_CACHE.set(cacheKey, { stamp, lookup });
  return lookup;
}

export function getStoreRuntimeZhTwLookup(store: GameDataStore): RuntimeZhTwLookup {
  const cached = STORE_ZH_TW_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const lookup = loadRuntimeZhTwDict({
    engineDir: store.engineDir,
    l10nDir: store.l10nDir,
    kinds: DEFAULT_ZH_TW_DICT_KINDS,
  });
  STORE_ZH_TW_CACHE.set(store, lookup);
  return lookup;
}

/**
 * Resolve a Traditional Chinese (`zh-rTW`) query to canonical English names via exact lookup
 * (with `foldHan` exact fallback). Returns `[]` when no runtime `zh-rTW` pack is installed or matched.
 */
export function resolveRuntimeZhTwToEn(
  lookup: RuntimeZhTwLookup,
  rawQuery: string,
): readonly string[] {
  const clean = rawQuery.trim().toLowerCase();
  if (clean.length === 0 || lookup.twToEn.size === 0) {
    return [];
  }
  const exact = lookup.twToEn.get(clean);
  if (exact !== undefined && exact.length > 0) {
    return exact;
  }
  const folded = foldHan(clean);
  if (folded.length > 0) {
    const foldedExact = lookup.foldedTwToEn.get(folded);
    if (foldedExact !== undefined && foldedExact.length > 0) {
      return foldedExact;
    }
  }
  return [];
}
