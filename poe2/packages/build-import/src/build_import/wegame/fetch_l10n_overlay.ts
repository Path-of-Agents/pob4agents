// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { isRecord, POB2_ENV_KEYS, stripRichLinks } from "@pob4agents/core";
import {
  detectLatestTreeVersion,
  loadPassiveNamesByStringIdFromTree,
  parsePassiveNamesByStringIdFromLua,
} from "@pob4agents/lua-bridge";
import { countChar } from "./template_conflicts.js";
import { stripEnRangeParens } from "./template_tokens.js";
import {
  cleanWeGameText,
  countLineBreaks,
  isBrokenTruncatedStat,
  normalizeStatMultiline,
  normExactWeGameKey,
  normWeGameKey,
} from "./text_normalize.js";

export interface DiscoveredL10nLocaleDirs {
  readonly cnDir: string | null;
  readonly twDir: string | null;
}

export function discoverOptionalL10nLocaleDirs(
  engineDir: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): DiscoveredL10nLocaleDirs {
  const roots: string[] = [];
  for (const envKey of [POB2_ENV_KEYS.DATA_DIR, POB2_ENV_KEYS.L10N_DIR]) {
    const raw = (env[envKey] ?? "").trim();
    if (raw.length > 0) {
      roots.push(raw, path.join(raw, "Data", "poe2"));
    }
  }
  const effEngine = engineDir?.trim() || (env[POB2_ENV_KEYS.ENGINE_DIR] ?? "").trim();
  if (effEngine.length > 0) {
    // CLI callers pass the engine root (`<engine>/Data/poe2`); some pass its `PoE2/` game dir.
    roots.push(
      path.join(effEngine, "Data", "poe2"),
      path.join(path.dirname(effEngine), "Data", "poe2"),
    );
  }

  let cnDir: string | null = null;
  let twDir: string | null = null;
  for (const root of roots) {
    if (cnDir === null) {
      const candCn = path.join(root, "zh-rCN");
      if (fs.existsSync(candCn)) {
        cnDir = candCn;
      }
    }
    if (twDir === null) {
      const candTw = path.join(root, "zh-rTW");
      if (fs.existsSync(candTw)) {
        twDir = candTw;
      }
    }
    if (cnDir !== null && twDir !== null) {
      break;
    }
  }
  return { cnDir, twDir };
}

function readL10nEntries(filePath: string): ReadonlyArray<readonly [string, string]> {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) {
      return [];
    }
    const out: Array<readonly [string, string]> = [];
    for (const [k, v] of Object.entries(parsed.entries)) {
      if (typeof v === "string") {
        out.push([k, v]);
      }
    }
    return out;
  } catch {
    return [];
  }
}

const L10N_FILES = [
  "items.json",
  "uniques.json",
  "passives.json",
  "stats.json",
  "gems.json",
] as const;

const PASSIVE_EN_DIRTY_RE = /^[+(-]|[\d%{}#\r\n]|\\n/;
const PASSIVE_ZH_DIRTY_RE = /[{}#\r\n]|\\n/;

function cleanPassiveNameEn(rawEn: string): string | null {
  const cleaned = stripRichLinks(rawEn).trim();
  if (cleaned.length === 0 || PASSIVE_EN_DIRTY_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function statFingerprint(filePath: string): string {
  try {
    const st = fs.statSync(filePath, { bigint: true });
    if (!st.isFile()) {
      return "-";
    }
    return `${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return "-";
  }
}

export function buildL10nCacheKey(twDir: string | null, cnDir: string | null): string {
  const parts: string[] = [twDir ?? "", cnDir ?? ""];
  for (const dir of [twDir, cnDir]) {
    if (dir === null) {
      continue;
    }
    for (const file of L10N_FILES) {
      parts.push(statFingerprint(path.join(dir, file)));
    }
  }
  return parts.join("|");
}

export interface L10nOverlayBuffers {
  readonly validSet: ReadonlySet<string>;
  readonly knownRuneNames: ReadonlySet<string>;
  readonly zhToBaseMap: Map<string, string>;
  readonly zhToBasesMap: Map<string, Set<string>>;
  readonly zhToUniqueMap: Map<string, string>;
  readonly zhToPassiveMap: Map<string, string>;
  readonly extraRunes: Array<{
    readonly name: string;
    readonly zhCn?: string | undefined;
    readonly zhTw?: string | undefined;
  }>;
  readonly targetTemplates: Array<readonly [string, string]>;
}

export function addZhToBasesEntry(map: Map<string, Set<string>>, zhKey: string, en: string): void {
  if (zhKey.length === 0 || en.length === 0) {
    return;
  }
  let bucket = map.get(zhKey);
  if (bucket === undefined) {
    bucket = new Set<string>();
    map.set(zhKey, bucket);
  }
  bucket.add(en);
}

export function mergeL10nDirIntoCatalog(
  locDir: string,
  isCn: boolean,
  out: L10nOverlayBuffers,
): void {
  for (const [en, zh] of readL10nEntries(path.join(locDir, "items.json"))) {
    // Skip dirty leading/trailing-space fragments in upstream l10n tables.
    if (en.length === 0 || en !== en.trim()) {
      continue;
    }
    const exactZh = normExactWeGameKey(zh);
    if (exactZh.length === 0) {
      continue;
    }
    if (out.validSet.size === 0 || out.validSet.has(en)) {
      addZhToBasesEntry(out.zhToBasesMap, exactZh, en);
      if (isCn || !out.zhToBaseMap.has(exactZh)) {
        out.zhToBaseMap.set(exactZh, en);
      }
    }
    if (out.knownRuneNames.has(en)) {
      out.extraRunes.push(isCn ? { name: en, zhCn: exactZh } : { name: en, zhTw: exactZh });
    }
  }
  for (const [en, zh] of readL10nEntries(path.join(locDir, "uniques.json"))) {
    // Skip dirty partial-name fragments (e.g. `" Curtain": " 夜幕"` in zh-rTW/uniques.json).
    if (en.length === 0 || en !== en.trim()) {
      continue;
    }
    const exactZh = normExactWeGameKey(zh);
    if (exactZh.length === 0) {
      continue;
    }
    if (isCn || !out.zhToUniqueMap.has(exactZh)) {
      out.zhToUniqueMap.set(exactZh, en);
    }
  }
  for (const [en, zh] of readL10nEntries(path.join(locDir, "passives.json"))) {
    if (PASSIVE_ZH_DIRTY_RE.test(zh)) {
      continue;
    }
    const cleanEn = cleanPassiveNameEn(en);
    if (cleanEn === null) {
      continue;
    }
    const compactZh = normWeGameKey(cleanWeGameText(zh)).replace(/\s+/g, "");
    if (compactZh.length > 0 && (isCn || !out.zhToPassiveMap.has(compactZh))) {
      out.zhToPassiveMap.set(compactZh, cleanEn);
    }
  }
  for (const [en, zh] of readL10nEntries(path.join(locDir, "stats.json"))) {
    const cleanZh = normalizeStatMultiline(cleanWeGameText(zh));
    let cleanEn = normalizeStatMultiline(stripEnRangeParens(en));
    if (isBrokenTruncatedStat(cleanZh, cleanEn)) {
      continue;
    }
    if (!cleanZh.includes("\n") && cleanEn.includes("\n") && countLineBreaks(cleanEn) === 1) {
      cleanEn = cleanEn.replaceAll("\n", " ");
    }
    const hasBrace = cleanZh.includes("{") || cleanEn.includes("{");
    if (!hasBrace && (cleanZh.includes("#") || cleanEn.includes("#"))) {
      // Red line: never blindly register >=2 `#` positional templates (reversed CN slot risk).
      if (countChar(cleanZh, 35) > 1 || countChar(cleanEn, 35) > 1) {
        continue;
      }
    }
    out.targetTemplates.push([cleanZh, cleanEn]);
  }
}

export function loadPassiveStringIdOverlay(
  effEngineDir: string,
  dataDir: string,
  env: Readonly<NodeJS.ProcessEnv>,
): Map<string, string> | null {
  let passiveByStringIdMap: Map<string, string> | null = null;
  let engineTreeVersion: string | null = null;
  if (effEngineDir.length > 0) {
    engineTreeVersion = detectLatestTreeVersion(effEngineDir, { env });
    passiveByStringIdMap = loadPassiveNamesByStringIdFromTree(effEngineDir, undefined, { env });
  }
  if (passiveByStringIdMap === null || engineTreeVersion !== "1_0") {
    const bundledTreeGz = path.join(dataDir, "tree_1_0.lua.gz");
    if (fs.existsSync(bundledTreeGz)) {
      try {
        const luaText = zlib.gunzipSync(fs.readFileSync(bundledTreeGz)).toString("utf8");
        const bundledMap = parsePassiveNamesByStringIdFromLua(luaText);
        if (passiveByStringIdMap === null) {
          passiveByStringIdMap = bundledMap;
        } else {
          for (const [key, name] of bundledMap) {
            if (!passiveByStringIdMap.has(key)) {
              passiveByStringIdMap.set(key, name);
            }
          }
        }
      } catch {
        // Keep engine-derived map (or null) when bundled gzip cannot be read.
      }
    }
  }
  return passiveByStringIdMap;
}
