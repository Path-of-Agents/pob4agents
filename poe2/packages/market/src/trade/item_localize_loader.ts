// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, hasCjk, isRecord, POB2_ENV_KEYS, stripUtf8Bom } from "@pob4agents/core";
import { getGameDataStore } from "@pob4agents/game-store";
import { isOfflineEnv, type NetHttpClient, resolveCacheDir } from "@pob4agents/platform";
import type { Trade2QueryBody, Trade2Realm } from "@pob4agents/schema";
import {
  createTrade2ItemLocalizer,
  type LocalizedTrade2QueryResult,
  type Trade2ItemLocalizerSources,
} from "./item_localize.js";
import {
  loadTrade2MetaBundle,
  readTrade2RealmDocs,
  resolveTrade2MetaFixtureDir,
} from "./meta_store.js";
import { lockSecurableQuery } from "./securable.js";

export interface LocalizeTrade2QueryOptions {
  readonly realm: Trade2Realm;
  readonly assetsDir?: string | undefined;
  readonly fixtureDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly offline?: boolean | undefined;
  readonly httpClient?: NetHttpClient | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly cwd?: string | undefined;
}

function readCachedItemsPayload(cacheDir: string | undefined, realm: Trade2Realm): unknown {
  if (cacheDir === undefined || cacheDir.trim().length === 0) {
    return undefined;
  }
  const filePath = path.join(cacheDir, "http", `trade2_meta_${realm}_items.json`);
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, "utf8")));
    if (isRecord(raw) && isRecord(raw.payload)) {
      return raw.payload;
    }
  } catch {
    // Ignore corrupted cache envelope and fall back cleanly.
  }
  return undefined;
}

function readOptionalLocaleEnToLocal(
  env: Readonly<NodeJS.ProcessEnv>,
  realm: "tw" | "cn",
  fileName: "uniques.json" | "items.json",
): ReadonlyMap<string, string> | undefined {
  const subdir = realm === "tw" ? "zh-rTW" : "zh-rCN";
  const roots: string[] = [];
  for (const key of [POB2_ENV_KEYS.DATA_DIR, POB2_ENV_KEYS.L10N_DIR, POB2_ENV_KEYS.ENGINE_DIR]) {
    const val = (env[key] ?? "").trim();
    if (val.length > 0) {
      roots.push(val, path.join(val, "Data", "poe2"));
    }
  }
  for (const root of roots) {
    const filePath = path.join(root, subdir, fileName);
    if (!fs.existsSync(filePath)) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, "utf8")));
      if (!isRecord(parsed) || !isRecord(parsed.entries)) {
        continue;
      }
      const out = new Map<string, string>();
      for (const [en, loc] of Object.entries(parsed.entries)) {
        if (typeof loc === "string" && en.length > 0 && en === en.trim() && loc.trim().length > 0) {
          out.set(en, loc.trim());
        }
      }
      return out;
    } catch {
      // Ignore unreadable optional overlay.
    }
  }
  return undefined;
}

function collectCatalogRuneEmotionCn(
  store: ReturnType<typeof getGameDataStore>,
): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const runeCatalog = store.getRuneInstillData();
    for (const r of runeCatalog.runes) {
      const en = r.name.trim();
      const cn = r.zhCn.trim();
      if (en.length > 0 && cn.length > 0 && !out.has(en)) out.set(en, cn);
    }
    for (const em of runeCatalog.emotions) {
      const cn = em.zhCn.trim();
      if (cn.length === 0) continue;
      const live = em.liveName.trim();
      const legacy = em.legacyName.trim();
      if (live.length > 0 && !out.has(live)) out.set(live, cn);
      if (legacy.length > 0 && !out.has(legacy)) out.set(legacy, cn);
    }
  } catch {
    // Allow partial test sandboxes without rune_instill_catalog.json.gz.
  }
  return out;
}

function collectOfflineLocalizerSources(
  options: LocalizeTrade2QueryOptions,
): Trade2ItemLocalizerSources {
  const env = options.env ?? process.env;
  const explicitFixture =
    (options.fixtureDir ?? "").trim().length > 0 ||
    (env.POB2_META_FIXTURE_DIR ?? "").trim().length > 0;
  const fixtureDir = resolveTrade2MetaFixtureDir({
    fixtureDir: options.fixtureDir,
    assetsDir: options.assetsDir,
    env,
    cwd: options.cwd,
  });

  let intlItemsDoc: unknown;
  let targetItemsDoc: unknown;
  if (!explicitFixture) {
    const cacheDir = options.cacheDir ?? resolveCacheDir(undefined, env);
    const cachedIntl = readCachedItemsPayload(cacheDir, "intl");
    const cachedTarget =
      options.realm === "intl" ? cachedIntl : readCachedItemsPayload(cacheDir, options.realm);
    if (cachedIntl !== undefined && cachedTarget !== undefined) {
      intlItemsDoc = cachedIntl;
      targetItemsDoc = cachedTarget;
    }
  }
  if ((intlItemsDoc === undefined || targetItemsDoc === undefined) && fixtureDir !== null) {
    const intlFixture = readTrade2RealmDocs(fixtureDir, "intl");
    const targetFixture =
      options.realm === "intl" ? intlFixture : readTrade2RealmDocs(fixtureDir, options.realm);
    if (intlFixture !== null && targetFixture !== null) {
      intlItemsDoc = intlFixture.items;
      targetItemsDoc = targetFixture.items;
    }
  }

  let zhToUnique: Readonly<Record<string, string>> | undefined;
  let zhToBase: Readonly<Record<string, string>> | undefined;
  let enBases: Readonly<Record<string, string>> | undefined;
  let cnPatchStaticEnToCn: Readonly<Record<string, string>> | undefined;
  let cnPatchBaseEnToCn: Readonly<Record<string, string>> | undefined;
  let catalogEnToCn = new Map<string, string>();
  try {
    const store = getGameDataStore({ assetsDir: options.assetsDir });
    const cnPatch = store.getWegameCnStatPatch();
    zhToUnique = cnPatch.zhToUnique;
    cnPatchStaticEnToCn = cnPatch.staticEnToCn;
    cnPatchBaseEnToCn = cnPatch.baseEnToCn;
    zhToBase = store.getCraftL10n().zhToBase;
    enBases = store.getEnBases();
    catalogEnToCn = collectCatalogRuneEmotionCn(store);
  } catch {
    // Allow minimal test sandboxes without bundled SSOT data to degrade gracefully.
  }

  const localEnToTargetUnique =
    options.realm === "intl"
      ? undefined
      : readOptionalLocaleEnToLocal(env, options.realm, "uniques.json");
  const diskLocalEnToTargetBase =
    options.realm === "intl"
      ? undefined
      : readOptionalLocaleEnToLocal(env, options.realm, "items.json");

  let localEnToTargetBase: ReadonlyMap<string, string> | undefined = diskLocalEnToTargetBase;
  if (options.realm === "cn") {
    const mergedCnBase = new Map<string, string>();
    if (diskLocalEnToTargetBase !== undefined) {
      for (const [en, loc] of diskLocalEnToTargetBase) {
        mergedCnBase.set(en, loc);
      }
    }
    for (const [en, cn] of Object.entries(cnPatchStaticEnToCn ?? {})) {
      if (!mergedCnBase.has(en)) {
        mergedCnBase.set(en, cn);
      }
    }
    for (const [en, cn] of Object.entries(cnPatchBaseEnToCn ?? {})) {
      if (!mergedCnBase.has(en)) {
        mergedCnBase.set(en, cn);
      }
    }
    for (const [en, cn] of catalogEnToCn) {
      if (!mergedCnBase.has(en)) {
        mergedCnBase.set(en, cn);
      }
    }
    if (mergedCnBase.size > 0) {
      localEnToTargetBase = mergedCnBase;
    }
  } else if (
    options.realm === "intl" &&
    (cnPatchStaticEnToCn !== undefined || cnPatchBaseEnToCn !== undefined || catalogEnToCn.size > 0)
  ) {
    const mergedZhToBase = new Map<string, string>(Object.entries(zhToBase ?? {}));
    for (const [en, cn] of Object.entries(cnPatchStaticEnToCn ?? {})) {
      if (!mergedZhToBase.has(cn)) {
        mergedZhToBase.set(cn, en);
      }
    }
    for (const [en, cn] of Object.entries(cnPatchBaseEnToCn ?? {})) {
      if (!mergedZhToBase.has(cn)) {
        mergedZhToBase.set(cn, en);
      }
    }
    for (const [en, cn] of catalogEnToCn) {
      if (!mergedZhToBase.has(cn)) {
        mergedZhToBase.set(cn, en);
      }
    }
    zhToBase = Object.fromEntries(mergedZhToBase);
  }

  return {
    realm: options.realm,
    intlItemsDoc,
    targetItemsDoc,
    zhToUnique,
    zhToBase,
    enBases,
    localEnToTargetUnique,
    localEnToTargetBase,
  };
}

/**
 * Localize `query.name` and `query.type` in a `securable`-locked Trade2 query for `options.realm`.
 * - Fast-path no-op when neither `name` nor `type` is present.
 * - Stage 1 resolves offline via bundled SSOT l10n + Trade2 meta fixtures + warm disk cache.
 * - Stage 2 (only when Stage 1 is unresolved/ambiguous and online) fetches live Trade2 `/items`.
 */
export async function localizeTrade2QueryForRealm(
  body: Trade2QueryBody,
  options: LocalizeTrade2QueryOptions,
): Promise<LocalizedTrade2QueryResult> {
  const locked = lockSecurableQuery(body);
  if (locked.query.name === undefined && locked.query.type === undefined) {
    return { query: locked, changed: false, warnings: [], needsLiveMeta: false };
  }

  const sources = collectOfflineLocalizerSources(options);
  const stage1 = createTrade2ItemLocalizer(sources).localizeQuery(locked);
  const env = options.env ?? process.env;
  const offline = options.offline ?? options.httpClient?.offline ?? isOfflineEnv(env);
  const explicitFixture =
    (options.fixtureDir ?? "").trim().length > 0 ||
    (env.POB2_META_FIXTURE_DIR ?? "").trim().length > 0;
  if (!stage1.needsLiveMeta || offline || explicitFixture || options.realm === "intl") {
    return stage1;
  }

  try {
    const liveBundle = await loadTrade2MetaBundle(options.realm, {
      cacheDir: options.cacheDir,
      offline: false,
      client: options.httpClient,
      env,
    });
    return createTrade2ItemLocalizer({
      ...sources,
      intlItemsDoc: liveBundle.intlDocs.items,
      targetItemsDoc: liveBundle.targetDocs.items,
    }).localizeQuery(locked);
  } catch {
    return stage1;
  }
}

interface MagicBaseCatalogIndex {
  readonly enLowToCanon: ReadonlyMap<string, string>;
  readonly zhByLen: readonly (readonly [string, string])[];
}

const MAGIC_BASE_CATALOG_CACHE = new WeakMap<object, MagicBaseCatalogIndex>();
const MAX_MAGIC_EN_SUFFIX_WORDS = 16;
const VERISIUM_EN_PRECEDING_WORDS: ReadonlySet<string> = new Set([
  "runemastered",
  "runeforged",
  "runefather's",
]);
const VERISIUM_ZH_PRECEDING_MARKERS: readonly string[] = ["符文师匠", "符炼", "符锻", "符文"];

function isVerisiumCanonicalBase(canonEn: string): boolean {
  const low = canonEn.toLowerCase();
  return (
    low.startsWith("runemastered ") ||
    low.startsWith("runeforged ") ||
    low.startsWith("runefather's ")
  );
}

function hasAdjacentZhVerisiumMarker(folded: string, matchIdx: number): boolean {
  const leading = folded.slice(0, matchIdx).trimEnd();
  if (leading.length === 0) {
    return false;
  }
  for (const marker of VERISIUM_ZH_PRECEDING_MARKERS) {
    if (leading.endsWith(marker)) {
      return true;
    }
  }
  return false;
}

function collapseAsciiSpaces(raw: string): string {
  const trimmed = raw.trim();
  let out = "";
  let prevSpace = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charAt(i);
    if (ch === " " || ch === "\t" || ch === "\u3000") {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += ch;
      prevSpace = false;
    }
  }
  return out;
}

function matchLongestEnBaseSuffix(
  phrase: string,
  enLowToCanon: ReadonlyMap<string, string>,
): string | null {
  const low = phrase.toLowerCase();
  const exact = enLowToCanon.get(low);
  if (exact !== undefined) {
    return exact;
  }
  const words = low.split(" ");
  const start = Math.max(0, words.length - MAX_MAGIC_EN_SUFFIX_WORDS);
  for (let i = start; i < words.length; i += 1) {
    const candidate = words.slice(i).join(" ");
    const hit = enLowToCanon.get(candidate);
    if (hit !== undefined) {
      // Never strip a preceding Verisium prefix (`Runemastered`/`Runeforged`/`Runefather's`)
      // down to a plain non-Verisium base.
      const prevWord = i > 0 ? words[i - 1] : undefined;
      if (
        prevWord !== undefined &&
        VERISIUM_EN_PRECEDING_WORDS.has(prevWord) &&
        !isVerisiumCanonicalBase(hit)
      ) {
        return null;
      }
      return hit;
    }
  }
  return null;
}

function buildMagicBaseCatalogIndex(
  store: ReturnType<typeof getGameDataStore>,
): MagicBaseCatalogIndex {
  const cached = MAGIC_BASE_CATALOG_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const enLowToCanon = new Map<string, string>();
  for (const enName of Object.keys(store.getEnBases())) {
    const clean = enName.trim();
    if (clean.length > 0) {
      enLowToCanon.set(clean.toLowerCase(), clean);
    }
  }
  const l10n = store.getCraftL10n();
  for (const enName of Object.keys(l10n.baseToSlug)) {
    const clean = enName.trim();
    if (clean.length > 0 && !enLowToCanon.has(clean.toLowerCase())) {
      enLowToCanon.set(clean.toLowerCase(), clean);
    }
  }
  const zhFoldedToEn = new Map<string, string>();
  for (const [zhName, enName] of Object.entries(l10n.zhToBase)) {
    const folded = foldHan(zhName).trim();
    const cleanEn = enName.trim();
    if (folded.length > 0 && cleanEn.length > 0 && !zhFoldedToEn.has(folded)) {
      zhFoldedToEn.set(folded, cleanEn);
    }
  }
  const zhByLen = [...zhFoldedToEn.entries()].sort((a, b) => b[0].length - a[0].length);
  const built: MagicBaseCatalogIndex = { enLowToCanon, zhByLen };
  MAGIC_BASE_CATALOG_CACHE.set(store, built);
  return built;
}

/**
 * Create a cached, O(n) catalog-backed Magic base extractor using bundled SSOT `GameDataStore`
 * (`poe2_craft_l10n` + `enBases`). Strips Magic prefixes/suffixes via longest-suffix lookup for EN
 * (preventing suffix-noun hijacking) and longest-substring match for CJK.
 */
export function createCatalogMagicBaseResolver(options?: {
  readonly assetsDir?: string | undefined;
}): (rawMagicLine: string) => string | null {
  let index: MagicBaseCatalogIndex | null | undefined;
  const ensureIndex = (): MagicBaseCatalogIndex | null => {
    if (index !== undefined) {
      return index;
    }
    try {
      const store = getGameDataStore({ assetsDir: options?.assetsDir });
      index = buildMagicBaseCatalogIndex(store);
    } catch {
      index = null;
    }
    return index;
  };

  return (rawMagicLine: string): string | null => {
    const collapsed = collapseAsciiSpaces(rawMagicLine);
    if (collapsed.length === 0) {
      return null;
    }
    const idx = ensureIndex();
    if (idx === null) {
      return null;
    }
    if (hasCjk(collapsed)) {
      const folded = foldHan(collapsed);
      for (const [zhKey, canonEn] of idx.zhByLen) {
        const matchIdx = folded.indexOf(zhKey);
        if (matchIdx >= 0) {
          // Never strip an adjacent Verisium marker (`符文师匠`/`符炼`/`符锻`/`符文`)
          // down to a plain non-Verisium base.
          if (!isVerisiumCanonicalBase(canonEn) && hasAdjacentZhVerisiumMarker(folded, matchIdx)) {
            return null;
          }
          return canonEn;
        }
      }
      return null;
    }
    const low = collapsed.toLowerCase();
    const direct = idx.enLowToCanon.get(low);
    if (direct !== undefined) {
      return direct;
    }
    const ofIdx = low.lastIndexOf(" of ");
    if (ofIdx > 0) {
      const head = collapsed.slice(0, ofIdx).trim();
      if (head.length > 0) {
        const fromHead = matchLongestEnBaseSuffix(head, idx.enLowToCanon);
        if (fromHead !== null) {
          return fromHead;
        }
      }
      // Only accept a full-line fallback when the matched base itself contains ` of `
      // (e.g. `Runeforged Fists of Stone`), preventing suffix words from hijacking unknown bases.
      const fromFull = matchLongestEnBaseSuffix(collapsed, idx.enLowToCanon);
      return fromFull?.toLowerCase().includes(" of ") ? fromFull : null;
    }
    return matchLongestEnBaseSuffix(collapsed, idx.enLowToCanon);
  };
}
