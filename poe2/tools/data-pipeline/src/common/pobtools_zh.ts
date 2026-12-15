// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonSafely } from "../guards.js";
import { isRecord } from "../types.js";

// Compact Traditional -> Simplified fold map covering high-frequency PoE2 terms
const TRAD_CHARS =
  "靈魂核心鐵熱隔傷凍電護禦閃避風雲霧淵儀驅祭跡裂痕總督廟聖遺甕紙罐經寶爐劍錘杖弓盾鎧靴盔帶環鍊寶石輔質精屬點抗壓擊毀滅變異終結傳奇強盜試煉殘暴圍攻蒼規劃異象無常";
const SIMP_CHARS =
  "灵魂核心铁热隔伤冻电护御闪避风云雾渊仪驱祭迹裂痕总督庙圣遗瓮纸罐经宝炉剑锤杖弓盾铠靴盔带环链宝石辅质精属点抗压击毁灭变异终结传奇强盗试炼残暴围攻苍规划异象无常";

const FOLD_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const t = Array.from(TRAD_CHARS);
  const s = Array.from(SIMP_CHARS);
  const len = Math.min(t.length, s.length);
  for (let i = 0; i < len; i += 1) {
    const tc = t[i];
    const sc = s[i];
    if (tc !== undefined && sc !== undefined) {
      map.set(tc, sc);
    }
  }
  return map;
})();

export function foldHanLite(text: string): string {
  if (text.length === 0) {
    return "";
  }
  let out = "";
  for (const ch of text) {
    out += FOLD_MAP.get(ch) ?? ch;
  }
  return out;
}

const POE_HAN_OVERRIDES: Readonly<Record<string, string>> = {
  鍊: "链",
  裏: "里",
  檯: "台",
  臺: "台",
};

/**
 * Load the full `han_fold.json` traditional->simplified map from an `assets/data` directory,
 * augmented with `POE_HAN_OVERRIDES` to match `@pob4agents/core` `foldHan()`.
 */
export function loadHanFoldMap(absDataDir: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>(FOLD_MAP);
  const hanPath = path.join(absDataDir, "han_fold.json");
  if (fs.existsSync(hanPath) && fs.statSync(hanPath).isFile()) {
    const raw = parseJsonSafely(fs.readFileSync(hanPath, "utf8"), hanPath);
    if (isRecord(raw) && isRecord(raw.entries)) {
      for (const [trad, simp] of Object.entries(raw.entries)) {
        if (typeof simp === "string" && trad.length > 0 && simp.length > 0 && trad !== simp) {
          map.set(trad, simp);
        }
      }
    }
  }
  for (const [trad, simp] of Object.entries(POE_HAN_OVERRIDES)) {
    map.set(trad, simp);
  }
  return map;
}

let cachedDefaultHanFoldMap: ReadonlyMap<string, string> | null = null;

/** Cached full `han_fold.json` map from the workspace `assets/data` dir (falls back to `FOLD_MAP`). */
export function loadDefaultHanFoldMap(): ReadonlyMap<string, string> {
  if (cachedDefaultHanFoldMap !== null) {
    return cachedDefaultHanFoldMap;
  }
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const cand = path.join(cursor, "assets", "data");
    if (fs.existsSync(path.join(cand, "han_fold.json"))) {
      cachedDefaultHanFoldMap = loadHanFoldMap(cand);
      return cachedDefaultHanFoldMap;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  cachedDefaultHanFoldMap = new Map<string, string>([
    ...FOLD_MAP,
    ...Object.entries(POE_HAN_OVERRIDES),
  ]);
  return cachedDefaultHanFoldMap;
}

/** Fold Traditional Chinese characters with a full `han_fold.json` map + Roman tier normalization. */
export function foldHanForGemKey(
  text: string,
  hanFoldMap: ReadonlyMap<string, string> = loadDefaultHanFoldMap(),
): string {
  if (text.length === 0) {
    return "";
  }
  const romanNorm = text
    .replaceAll("Ⅰ", "I")
    .replaceAll("Ⅱ", "II")
    .replaceAll("Ⅲ", "III")
    .replaceAll("Ⅳ", "IV")
    .replaceAll("Ⅴ", "V")
    .trim();
  let out = "";
  for (const ch of romanNorm) {
    out += hanFoldMap.get(ch) ?? ch;
  }
  return out.trim();
}

// PoE1-inherited support gem suffixes from PobTools-zh (`元素穿透（辅）`, `腐蚀(辅)`, `元素穿透辅助`)
// do not exist in PoE2 CN/TW clients or WeGame payloads and should be rejected/repaired.
export const POE1_GEM_SUPPORT_SUFFIX_RE = /(?:[（(]\s*[辅輔]\s*[）)]|[辅輔]助)(?:\s+[IVX]+)?$/;

export function gemLookupKeys(
  isSupport: number,
  label: string,
  hanFoldMap: ReadonlyMap<string, string>,
): readonly string[] {
  const exact = label.trim();
  const folded = foldHanForGemKey(label, hanFoldMap);
  const out: string[] = [];
  if (exact.length > 0) {
    out.push(`${isSupport}::${exact}`);
  }
  if (folded.length > 0 && folded !== exact) {
    out.push(`${isSupport}::${folded}`);
  }
  return out;
}

export function registerGemOccupancy(
  occupancy: Map<string, Set<string>>,
  isSupport: number,
  skillId: string,
  label: string,
  hanFoldMap: ReadonlyMap<string, string>,
): void {
  for (const key of gemLookupKeys(isSupport, label, hanFoldMap)) {
    let owners = occupancy.get(key);
    if (owners === undefined) {
      owners = new Set<string>();
      occupancy.set(key, owners);
    }
    owners.add(skillId);
  }
}

export function collidesWithOtherSkill(
  occupancy: ReadonlyMap<string, ReadonlySet<string>>,
  isSupport: number,
  skillId: string,
  candidateLabel: string,
  hanFoldMap: ReadonlyMap<string, string>,
): boolean {
  const keys = gemLookupKeys(isSupport, candidateLabel, hanFoldMap);
  if (keys.length === 0) {
    return true;
  }
  for (const key of keys) {
    const owners = occupancy.get(key);
    if (owners === undefined) {
      continue;
    }
    for (const ownerSkillId of owners) {
      if (ownerSkillId !== skillId) {
        return true;
      }
    }
  }
  return false;
}

export type WegameGemTuple = readonly [
  string,
  number,
  string,
  string,
  string,
  number,
  string,
  string,
];

export function buildGemOccupancy(
  gems: readonly WegameGemTuple[],
  hanFoldMap: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const occupancy = new Map<string, Set<string>>();
  for (const row of gems) {
    const [name, isSupport, , grantedEffectId, , , rawCn, rawTw] = row;
    registerGemOccupancy(occupancy, isSupport, grantedEffectId, name, hanFoldMap);
    registerGemOccupancy(occupancy, isSupport, grantedEffectId, rawCn, hanFoldMap);
    registerGemOccupancy(occupancy, isSupport, grantedEffectId, rawTw, hanFoldMap);
  }
  return occupancy;
}

export function countFoldedGemCollisions(
  gems: readonly WegameGemTuple[],
  hanFoldMap: ReadonlyMap<string, string>,
): number {
  const foldedOcc = new Map<string, Set<string>>();
  for (const row of gems) {
    const [name, isSupport, , grantedEffectId, , , rawCn, rawTw] = row;
    for (const label of [name, rawCn, rawTw]) {
      const folded = foldHanForGemKey(label, hanFoldMap);
      if (folded.length === 0) continue;
      const key = `${isSupport}::${folded}`;
      let owners = foldedOcc.get(key);
      if (owners === undefined) {
        owners = new Set<string>();
        foldedOcc.set(key, owners);
      }
      owners.add(grantedEffectId);
    }
  }
  let collisions = 0;
  for (const owners of foldedOcc.values()) {
    if (owners.size > 1) collisions += 1;
  }
  return collisions;
}

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function isPrototypePollutionKey(key: string): boolean {
  return PROTOTYPE_POLLUTION_KEYS.has(key);
}

export interface PobToolsZhPack {
  readonly cnItems: Readonly<Record<string, string>>;
  readonly twItems: Readonly<Record<string, string>>;
  readonly cnUniques?: Readonly<Record<string, string>>;
  readonly twUniques?: Readonly<Record<string, string>>;
  readonly cnGems: Readonly<Record<string, string>>;
  readonly twGems: Readonly<Record<string, string>>;
  readonly cnPassives: Readonly<Record<string, string>>;
  readonly twPassives: Readonly<Record<string, string>>;
  readonly cnStats: Readonly<Record<string, string>>;
  readonly twStats: Readonly<Record<string, string>>;
  readonly twStatsById: Readonly<Record<string, string>>;
}

export const EMPTY_POBTOOLS_ZH_PACK: PobToolsZhPack = {
  cnItems: {},
  twItems: {},
  cnUniques: {},
  twUniques: {},
  cnGems: {},
  twGems: {},
  cnPassives: {},
  twPassives: {},
  cnStats: {},
  twStats: {},
  twStatsById: {},
};

function readEntriesRecord(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = parseJsonSafely(fs.readFileSync(filePath, "utf8"), filePath);
  if (!isRecord(raw)) {
    return {};
  }
  const target = isRecord(raw.entries) ? raw.entries : raw;
  const entries: Array<readonly [string, string]> = [];
  for (const [k, v] of Object.entries(target)) {
    if (
      typeof v === "string" &&
      k.trim().length > 0 &&
      v.trim().length > 0 &&
      !isPrototypePollutionKey(k)
    ) {
      entries.push([k, v.trim()]);
    }
  }
  return Object.fromEntries(entries);
}

/**
 * Loads a `PobTools-zh` PoE2 bilingual pack directory containing `zh-rCN/*.json` and `zh-rTW/*.json`.
 * Accepts either the directory directly holding `zh-rCN`/`zh-rTW` or its parent `Data/poe2` root.
 */
export function loadPobToolsZhDir(zhDir: string): PobToolsZhPack {
  const absDir = path.resolve(zhDir);
  if (!fs.existsSync(absDir)) {
    return EMPTY_POBTOOLS_ZH_PACK;
  }

  const candidateRoot = fs.existsSync(path.join(absDir, "zh-rCN"))
    ? absDir
    : fs.existsSync(path.join(absDir, "poe2", "zh-rCN"))
      ? path.join(absDir, "poe2")
      : fs.existsSync(path.join(absDir, "Data", "poe2", "zh-rCN"))
        ? path.join(absDir, "Data", "poe2")
        : absDir;

  const cnDir = path.join(candidateRoot, "zh-rCN");
  const twDir = path.join(candidateRoot, "zh-rTW");

  return {
    cnItems: readEntriesRecord(path.join(cnDir, "items.json")),
    twItems: readEntriesRecord(path.join(twDir, "items.json")),
    cnUniques: readEntriesRecord(path.join(cnDir, "uniques.json")),
    twUniques: readEntriesRecord(path.join(twDir, "uniques.json")),
    cnGems: readEntriesRecord(path.join(cnDir, "gems.json")),
    twGems: readEntriesRecord(path.join(twDir, "gems.json")),
    cnPassives: readEntriesRecord(path.join(cnDir, "passives.json")),
    twPassives: readEntriesRecord(path.join(twDir, "passives.json")),
    cnStats: readEntriesRecord(path.join(cnDir, "stats.json")),
    twStats: readEntriesRecord(path.join(twDir, "stats.json")),
    twStatsById: readEntriesRecord(path.join(twDir, "stats_by_id.json")),
  };
}
