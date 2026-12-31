// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { AppError, EXIT_CODES, echoArg, isRecord, ownValue } from "@pob4agents/core";
import { locatePoe2Assets } from "./asset_locator.js";
import type { EngineMethodParams } from "./bridge/methods.js";

const ADD_ITEM_RAW_KEY: keyof EngineMethodParams["add_item"] = "raw";

const MAX_BASE_QUERY_CHARS = 120;
const ITEM_BASE_NOT_RECOGNISED_RE = /item base not recognised/i;

const NON_BASE_HEADER_PREFIXES: readonly string[] = [
  "item class:",
  "物品类别:",
  "物品類別:",
  "物品种类:",
  "物品種類:",
  "rarity:",
  "稀有度:",
  "item level:",
  "物品等级:",
  "物品等級:",
  "levelreq:",
  "quality:",
  "品质:",
  "品質:",
  "armour:",
  "护甲:",
  "護甲:",
  "evasion:",
  "闪避值:",
  "閃避值:",
  "energy shield:",
  "能量护盾:",
  "能量護盾:",
  "ward:",
  "spirit:",
  "精魂:",
  "sockets:",
  "插槽:",
  "rune:",
  "符文:",
  "radius:",
  "charm slots:",
  "咒符栏:",
  "咒符栏位:",
  "unique id:",
  "variant:",
  "selected variant:",
  "has alt variant:",
  "league:",
  "implicits:",
  "requirements:",
  "requires:",
  "需求:",
  "--------",
];

let cachedBundledBaseNames: readonly string[] | null = null;

function normalizeHeaderColon(line: string): string {
  return line.replace(/：/g, ":").trim();
}

function isItemClassHeaderLine(line: string): boolean {
  const norm = normalizeHeaderColon(line).toLowerCase();
  return (
    norm.startsWith("item class:") ||
    norm.startsWith("物品类别:") ||
    norm.startsWith("物品類別:") ||
    norm.startsWith("物品种类:") ||
    norm.startsWith("物品種類:")
  );
}

function extractRarityValue(line: string): string | null {
  const norm = normalizeHeaderColon(line);
  const colonIdx = norm.indexOf(":");
  if (colonIdx < 0) {
    return null;
  }
  const keyCompact = norm.slice(0, colonIdx).replace(/\s+/g, "").toLowerCase();
  if (keyCompact === "rarity" || keyCompact === "稀有度") {
    return norm
      .slice(colonIdx + 1)
      .trim()
      .toUpperCase();
  }
  return null;
}

function isTwoLineNameAndBaseRarity(rarityUpper: string): boolean {
  return (
    rarityUpper === "RARE" ||
    rarityUpper === "UNIQUE" ||
    rarityUpper === "稀有" ||
    rarityUpper === "传奇" ||
    rarityUpper === "傳奇"
  );
}

function isNonBaseHeaderLine(line: string): boolean {
  const norm = normalizeHeaderColon(line);
  if (extractRarityValue(norm) !== null) {
    return true;
  }
  const low = norm.toLowerCase();
  for (const prefix of NON_BASE_HEADER_PREFIXES) {
    if (low.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/**
 * Extract the actual base-type line from PoB2 item text in linear `O(n)` time.
 * Supports EN and CN/TW clipboard headers (`Item Class:` / `物品类别:` / `物品種類:`,
 * `Rarity:` / `稀有度:` / `稀 有 度:`). For `RARE`/`UNIQUE` (`稀有`/`传奇`/`傳奇`) items,
 * returns `<Base>` (line 2 after Rarity), NOT the custom item name (line 1).
 */
export function extractItemBaseLineFromRaw(rawItemText: string): string {
  const lines = rawItemText
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length > 0 && !isItemClassHeaderLine(ln));
  if (lines.length === 0) {
    return "";
  }
  const first = lines[0] ?? "";
  const rarity = extractRarityValue(first);
  if (rarity !== null) {
    const line1 = lines[1] ?? "";
    const line2 = lines[2] ?? "";
    if (isTwoLineNameAndBaseRarity(rarity) && line2.length > 0 && !isNonBaseHeaderLine(line2)) {
      return line2;
    }
    if (line1.length > 0 && !isNonBaseHeaderLine(line1)) {
      return line1;
    }
    return "";
  }
  return !isNonBaseHeaderLine(first) ? first : "";
}

function loadBundledBaseNames(assetsDir?: string | undefined): readonly string[] {
  if (assetsDir === undefined && cachedBundledBaseNames !== null) {
    return cachedBundledBaseNames;
  }
  try {
    const loc = locatePoe2Assets(assetsDir !== undefined ? { assetsDir } : {});
    const filePath = path.join(loc.dataDir, "poe2_en_bases.json.gz");
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const parsed: unknown = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8"));
    if (!isRecord(parsed)) {
      return [];
    }
    const names = Object.keys(parsed)
      .map((k) => k.trim())
      .filter((k) => k.length > 0)
      .sort();
    if (assetsDir === undefined) {
      cachedBundledBaseNames = names;
    }
    return names;
  } catch {
    return [];
  }
}

function boundedLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) {
    prev[j] = j;
  }
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? m) + 1;
      const ins = (curr[j - 1] ?? n) + 1;
      const sub = (prev[j - 1] ?? m) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n] ?? Math.max(m, n);
}

/**
 * Return up to `limit` closest valid PoE2 base names for an unrecognised item base,
 * with bounded input length and prototype-safe iteration.
 */
export function suggestClosestItemBases(
  rawQueryBase: string,
  knownBases: Iterable<string>,
  limit = 3,
): readonly string[] {
  const query = rawQueryBase.trim().slice(0, MAX_BASE_QUERY_CHARS).toLowerCase();
  if (query.length === 0 || limit <= 0) {
    return [];
  }
  const queryTokens = new Set(query.split(/[^a-z0-9]+/).filter((t) => t.length >= 2));
  const scored: Array<{ readonly name: string; readonly rank: number; readonly dist: number }> = [];
  const seen = new Set<string>();

  for (const rawBase of knownBases) {
    const clean = rawBase.trim();
    if (clean.length === 0 || clean.length > MAX_BASE_QUERY_CHARS) {
      continue;
    }
    const low = clean.toLowerCase();
    if (seen.has(low)) {
      continue;
    }
    seen.add(low);
    const dist = boundedLevenshtein(query, low);
    let sharedTokens = 0;
    if (queryTokens.size > 0) {
      for (const tok of low.split(/[^a-z0-9]+/)) {
        if (tok.length >= 2 && queryTokens.has(tok)) {
          sharedTokens += 1;
        }
      }
    }
    const substrBonus = low.includes(query) || query.includes(low) ? 4 : 0;
    const rank = dist - sharedTokens * 3 - substrBonus;
    scored.push({ name: clean, rank, dist });
  }

  scored.sort((a, b) => a.rank - b.rank || a.dist - b.dist || a.name.localeCompare(b.name));
  return scored.slice(0, limit).map((item) => item.name);
}

/**
 * Reclassify a Lua `add_item` `"item base not recognised"` failure into structured
 * `POE2-INVALID-ITEM-BASE` (`rc=1`, `UnknownBase`), echoing the actual unrecognised base line
 * from `rawItemText` (not the custom item name) plus Top-3 closest valid PoE2 base candidates.
 */
export function classifyInvalidItemBaseError(
  error: unknown,
  rawItemText: string,
  options?: {
    readonly knownBases?: Iterable<string> | undefined;
    readonly assetsDir?: string | undefined;
  },
): AppError | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (!ITEM_BASE_NOT_RECOGNISED_RE.test(message)) {
    return null;
  }
  const extractedBase = extractItemBaseLineFromRaw(rawItemText);
  const safeBase = echoArg((extractedBase || "<empty>").slice(0, MAX_BASE_QUERY_CHARS));
  const baseCatalog = options?.knownBases ?? loadBundledBaseNames(options?.assetsDir);
  const candidates =
    extractedBase.length > 0 ? suggestClosestItemBases(extractedBase, baseCatalog, 3) : [];
  const candSuffix = candidates.length > 0 ? ` Closest valid bases: ${candidates.join(", ")}.` : "";
  return new AppError(
    "POE2-INVALID-ITEM-BASE",
    "UnknownBase",
    `Unrecognised PoE2 item base '${safeBase}'.${candSuffix}`,
    {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint:
        candidates.length > 0
          ? `Use a valid PoE2 item base (e.g. ${candidates.join(", ")}) or run \`pob2 data base "<query>"\` to look up exact base names.`
          : 'Verify the item text uses a valid PoE2 base type via `pob2 data base "<query>"`.',
      details: {
        unrecognisedBase: safeBase,
        candidates,
      },
      cause: error,
    },
  );
}

export function maybeClassifyAddItemError(
  method: string,
  params: Readonly<Record<string, unknown>>,
  error: unknown,
  assetsDir?: string | undefined,
): AppError | null {
  if (method !== "add_item") {
    return null;
  }
  const raw = ownValue(params, ADD_ITEM_RAW_KEY);
  if (typeof raw !== "string") {
    return null;
  }
  return classifyInvalidItemBaseError(error, raw, { assetsDir });
}
