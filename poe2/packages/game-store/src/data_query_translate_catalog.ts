// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  buildUniqueTitleLookupList,
  hasStrictTraditionalHan,
  indexUniqueZhCandidates,
  isPrototypePollutionKey,
  resolveCanonicalUniqueTitle,
  selectCanonicalUniqueCn,
} from "@pob4agents/core";
import {
  classifyGemObtainability,
  POE2_ABYSSAL_NOTABLES_I18N,
  POE2_BASE_RENAME_PAIRS,
  POE2_CLASSES_AND_ASCENDANCIES_I18N,
  POE2_NON_ANOINTABLE_NOTABLES_I18N,
  POE2_RUNE_RENAME_PAIRS,
  RELIC_BASES,
  TABLET_BASES,
  TABLET_UNIQUES,
} from "@pob4agents/game-data";
import { loadAffinityCatalogFromDir } from "./affinity_catalog.js";
import {
  assembleTranslateExport,
  type BuiltTranslateCatalog,
  type TranslateCatalogEntry,
  type TranslateExportOptions,
  type TranslateExportResult,
} from "./data_query_translate_types.js";
import { enrichCatalogGemsOfflineSsot } from "./engine_triggered_skills.js";
import type { GameDataStore } from "./store.js";

export {
  ALL_TRANSLATE_DOMAINS,
  parseTranslateDomains,
  TRANSLATE_ENTITY_DOMAINS,
  type TranslateCatalogEntry,
  type TranslateDomain,
  type TranslateEntityDomain,
  type TranslateExportEntry,
  type TranslateExportOptions,
  type TranslateExportResult,
} from "./data_query_translate_types.js";

/** Verified official cross-client / historical-rename aliases ONLY (never community slang). */
const OFFICIAL_UNIQUE_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["Pale Sovereign's Demand", ["苍白君主的号令"]],
]);

const CATALOG_CACHE = new WeakMap<GameDataStore, BuiltTranslateCatalog>();

function cleanCnValue(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0 || hasStrictTraditionalHan(trimmed)) {
    return null;
  }
  return trimmed;
}

function cleanTwValue(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Build a deterministic, linear-time (`O(n)`) identifier slug without anchored `+` trim regexes.
 * Equivalent to `.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")`.
 */
export function slugifyTranslateId(prefix: string, name: string): string {
  const lowered = name.trim().toLowerCase();
  let slug = "";
  let prevSep = false;
  for (let i = 0; i < lowered.length; i += 1) {
    const code = lowered.charCodeAt(i);
    const isAlnum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlnum) {
      if (prevSep && slug.length > 0) {
        slug += "_";
      }
      slug += lowered[i] ?? "";
      prevSep = false;
    } else {
      prevSep = true;
    }
  }
  return `${prefix}:${slug.length > 0 ? slug : lowered}`;
}

function dedupeStrings(
  values: readonly (string | null | undefined)[],
  exclude: readonly (string | null | undefined)[] = [],
): readonly string[] | undefined {
  const excludeSet = new Set<string>();
  for (const item of exclude) {
    const trimmed = item?.trim() ?? "";
    if (trimmed.length > 0) excludeSet.add(trimmed.toLowerCase());
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length === 0) continue;
    const low = trimmed.toLowerCase();
    if (excludeSet.has(low) || seen.has(low)) continue;
    seen.add(low);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

function buildRenameAliasMap(
  pairs: ReadonlyArray<readonly [string, string]>,
): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, string[]>();
  const add = (key: string, alias: string): void => {
    if (key.length === 0 || alias.length === 0 || key === alias) return;
    const list = map.get(key);
    if (list === undefined) map.set(key, [alias]);
    else if (!list.includes(alias)) list.push(alias);
  };
  for (const [legacy, current] of pairs) {
    add(current, legacy);
    add(legacy, current);
  }
  return map;
}

const BASE_RENAME_ALIASES = buildRenameAliasMap(POE2_BASE_RENAME_PAIRS);
const RUNE_RENAME_ALIASES = buildRenameAliasMap(POE2_RUNE_RENAME_PAIRS);

function appendGemEntries(store: GameDataStore, out: TranslateCatalogEntry[]): void {
  const seen = new Set<string>();
  const gems = enrichCatalogGemsOfflineSsot(store.getGems());
  for (const gem of gems) {
    const obt = classifyGemObtainability({
      name: gem.name,
      isSupport: gem.isSupport,
      hasLoadedEngineGems: false,
    });
    const id =
      gem.skillId.length > 0 ? gem.skillId : gem.gemId || slugifyTranslateId("gem", gem.name);
    const dedupeKey = `${gem.name.toLowerCase()}|${id.toLowerCase()}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      out.push({
        domain: "gem",
        id,
        disambiguation: gem.isSupport ? `gem:support (${id})` : `gem:active (${id})`,
        kind: gem.isSupport ? "support_gem" : "active_gem",
        en: gem.name,
        cn: cleanCnValue(gem.zhCn),
        tw: cleanTwValue(gem.zhTw),
        obtainable: obt.obtainable,
        ...(obt.label !== undefined ? { obtainabilityLabel: obt.label } : {}),
        ...(obt.note !== undefined ? { unobtainableNote: obt.note } : {}),
        officialAliases: [],
        extra: {
          ...(gem.skillId.length > 0 ? { skillId: gem.skillId } : {}),
          ...(gem.gemId.length > 0 ? { gemId: gem.gemId } : {}),
          isSupport: gem.isSupport,
        },
      });
    }
    if (
      gem.baseTypeName !== undefined &&
      gem.baseTypeName.length > 0 &&
      gem.baseTypeName.toLowerCase() !== gem.name.toLowerCase()
    ) {
      const btKey = `${gem.baseTypeName.toLowerCase()}|${id.toLowerCase()}`;
      if (!seen.has(btKey)) {
        seen.add(btKey);
        out.push({
          domain: "gem",
          id: `${id}:base`,
          disambiguation: `gem:base (${id})`,
          kind: "gem_base",
          en: gem.baseTypeName,
          cn: cleanCnValue(gem.baseTypeNameZhCn),
          tw: cleanTwValue(gem.baseTypeNameZhTw),
          obtainable: obt.obtainable,
          ...(obt.label !== undefined ? { obtainabilityLabel: obt.label } : {}),
          ...(obt.note !== undefined ? { unobtainableNote: obt.note } : {}),
          officialAliases: [],
          extra: { ...(gem.skillId.length > 0 ? { skillId: gem.skillId } : {}) },
        });
      }
    }
  }
}

function appendUniqueEntries(store: GameDataStore, out: TranslateCatalogEntry[]): void {
  const patch = store.getWegameCnStatPatch();
  const patchZhByEn = indexUniqueZhCandidates(patch.zhToUnique);
  const knownTitlesByLength = buildUniqueTitleLookupList(patch.zhToUnique);

  const seenEnLow = new Set<string>();
  for (const tu of TABLET_UNIQUES) {
    seenEnLow.add(tu.canonicalEn.toLowerCase());
    out.push({
      domain: "unique",
      id: slugifyTranslateId("unique", tu.canonicalEn),
      disambiguation: "unique:tablet",
      kind: "tablet_unique",
      en: tu.canonicalEn,
      cn: cleanCnValue(tu.realmNames.cn),
      tw: cleanTwValue(tu.realmNames.tw),
      obtainable: true,
      officialAliases: [],
    });
  }

  for (const indexed of store.getReferenceIndex().entries) {
    const ref = indexed.entry;
    if (ref.kind !== "unique") continue;
    const canonicalTitle = resolveCanonicalUniqueTitle(ref.name, knownTitlesByLength);
    const low = canonicalTitle.toLowerCase();
    if (seenEnLow.has(low)) continue;
    seenEnLow.add(low);
    const bucket = patchZhByEn.get(low);
    const { cn, secondaryCn } = selectCanonicalUniqueCn(ref.nameZh, bucket);
    const tw =
      bucket?.tw ?? ref.aliases?.find((a) => hasStrictTraditionalHan(a.trim()))?.trim() ?? null;
    const officialAliases = [...(OFFICIAL_UNIQUE_ALIASES.get(canonicalTitle) ?? [])];
    const searchAliases = dedupeStrings(
      [
        ref.name !== canonicalTitle ? ref.name : undefined,
        ...(ref.aliases ?? []),
        ...secondaryCn,
        ...(bucket?.extraTw ?? []),
      ],
      [canonicalTitle, cn, tw, ...officialAliases],
    );
    out.push({
      domain: "unique",
      id: ref.slug,
      disambiguation: "unique",
      en: canonicalTitle,
      cn,
      tw,
      obtainable: true,
      officialAliases,
      ...(searchAliases !== undefined ? { searchAliases } : {}),
    });
  }

  for (const [low, bucket] of patchZhByEn) {
    if (seenEnLow.has(low)) continue;
    seenEnLow.add(low);
    const officialAliases = [...(OFFICIAL_UNIQUE_ALIASES.get(bucket.en) ?? [])];
    const searchAliases = dedupeStrings(
      [...bucket.extraCn, ...bucket.extraTw],
      [bucket.en, bucket.cn, bucket.tw, ...officialAliases],
    );
    out.push({
      domain: "unique",
      id: slugifyTranslateId("unique", bucket.en),
      disambiguation: "unique",
      en: bucket.en,
      cn: bucket.cn,
      tw: bucket.tw,
      obtainable: true,
      officialAliases,
      ...(searchAliases !== undefined ? { searchAliases } : {}),
    });
  }
}

function appendBaseEntries(store: GameDataStore, out: TranslateCatalogEntry[]): void {
  const seenEnLow = new Set<string>();
  for (const [subkind, list] of [
    ["tablet", TABLET_BASES],
    ["relic", RELIC_BASES],
  ] as const) {
    for (const item of list) {
      const low = item.canonicalEn.toLowerCase();
      if (seenEnLow.has(low)) continue;
      seenEnLow.add(low);
      const legacy =
        "legacyAliases" in item ? item.legacyAliases.filter((a) => a !== item.canonicalEn) : [];
      out.push({
        domain: "base",
        id: `base:${item.slug}`,
        disambiguation: `base:${subkind}`,
        kind: subkind,
        en: item.canonicalEn,
        cn: cleanCnValue(item.realmNames.cn),
        tw: cleanTwValue(item.realmNames.tw),
        obtainable: true,
        officialAliases: legacy,
      });
    }
  }

  const l10n = store.getCraftL10n();
  const patch = store.getWegameCnStatPatch();
  const cnByBase = new Map<string, string[]>();
  const twByBase = new Map<string, string[]>();
  for (const [zh, en] of Object.entries(l10n.zhToBase)) {
    const cleanZh = zh.trim();
    const cleanEn = en.trim();
    if (cleanZh.length === 0 || cleanEn.length === 0 || isPrototypePollutionKey(cleanEn)) continue;
    const map = hasStrictTraditionalHan(cleanZh) ? twByBase : cnByBase;
    const list = map.get(cleanEn);
    if (list === undefined) map.set(cleanEn, [cleanZh]);
    else if (!list.includes(cleanZh)) list.push(cleanZh);
  }

  const allBaseNames = new Set<string>([
    ...Object.keys(store.getEnBases()),
    ...Object.keys(l10n.baseToSlug),
    ...Object.keys(patch.baseEnToCn),
  ]);
  for (const en of allBaseNames) {
    const cleanEn = en.trim();
    if (cleanEn.length === 0 || isPrototypePollutionKey(cleanEn)) continue;
    const low = cleanEn.toLowerCase();
    if (seenEnLow.has(low)) continue;
    seenEnLow.add(low);
    const patchCn = Object.hasOwn(patch.baseEnToCn, cleanEn)
      ? cleanCnValue(patch.baseEnToCn[cleanEn])
      : null;
    const cnCands = cnByBase.get(cleanEn) ?? [];
    const twCands = twByBase.get(cleanEn) ?? [];
    const slug = Object.hasOwn(l10n.baseToSlug, cleanEn) ? l10n.baseToSlug[cleanEn] : undefined;
    const cn = patchCn ?? cnCands[0] ?? null;
    const tw = twCands[0] ?? null;
    const officialAliases = [...(BASE_RENAME_ALIASES.get(cleanEn) ?? [])];
    const searchAliases = dedupeStrings(
      [...cnCands, ...twCands],
      [cleanEn, cn, tw, ...officialAliases],
    );
    out.push({
      domain: "base",
      id:
        slug !== undefined && slug.length > 0
          ? `base:${slug}:${cleanEn}`
          : slugifyTranslateId("base", cleanEn),
      disambiguation: slug !== undefined && slug.length > 0 ? `base (${slug})` : "base",
      en: cleanEn,
      cn,
      tw,
      obtainable: true,
      officialAliases,
      ...(searchAliases !== undefined ? { searchAliases } : {}),
      ...(slug !== undefined && slug.length > 0 ? { extra: { slug } } : {}),
    });
  }
}

function appendPassiveEntries(store: GameDataStore, out: TranslateCatalogEntry[]): void {
  const seen = new Set<string>();
  for (const cls of POE2_CLASSES_AND_ASCENDANCIES_I18N) {
    seen.add(`${cls.kind}|${cls.en.toLowerCase()}`);
    const cn = cleanCnValue(cls.cn);
    const tw = cleanTwValue(cls.tw);
    const searchAliases = dedupeStrings(cls.aliases, [cls.en, cn, tw]);
    out.push({
      domain: "passive",
      id: `${cls.kind}:${cls.en}`,
      disambiguation: `passive:${cls.kind}`,
      kind: cls.kind,
      en: cls.en,
      cn,
      tw,
      obtainable: true,
      officialAliases: [],
      ...(searchAliases !== undefined ? { searchAliases } : {}),
      extra: { className: cls.className },
    });
  }

  for (const indexed of store.getReferenceIndex().entries) {
    const ref = indexed.entry;
    if (ref.kind !== "keystone" && ref.kind !== "ascendancy") continue;
    const subkind = ref.kind === "keystone" ? "keystone" : "ascendancy_notable";
    const key = `${subkind}|${ref.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cn = cleanCnValue(ref.nameZh);
    const searchAliases = dedupeStrings(ref.aliases ?? [], [ref.name, cn]);
    out.push({
      domain: "passive",
      id: ref.slug,
      disambiguation: `passive:${subkind}`,
      kind: subkind,
      en: ref.name,
      cn,
      tw: null,
      obtainable: true,
      officialAliases: [],
      ...(searchAliases !== undefined ? { searchAliases } : {}),
    });
  }

  for (const inst of store.getRuneInstillData().instills) {
    const key = `notable|${inst.name.toLowerCase()}|${inst.nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      domain: "passive",
      id: `node:${inst.nodeId}`,
      disambiguation: `passive:notable (#${inst.nodeId})`,
      kind: "notable",
      en: inst.name,
      cn: cleanCnValue(inst.zhCn),
      tw: null,
      obtainable: true,
      officialAliases: [],
      extra: { nodeId: inst.nodeId },
    });
  }

  for (const notable of POE2_NON_ANOINTABLE_NOTABLES_I18N) {
    const key = `notable|${notable.en.toLowerCase()}|${notable.nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      domain: "passive",
      id: `node:${notable.nodeId}`,
      disambiguation: `passive:notable (#${notable.nodeId})`,
      kind: "notable",
      en: notable.en,
      cn: cleanCnValue(notable.cn),
      tw: null,
      obtainable: true,
      officialAliases: [],
      extra: { nodeId: notable.nodeId },
    });
  }

  for (const ab of POE2_ABYSSAL_NOTABLES_I18N) {
    const key = `abyssal_notable|${ab.en.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cn = cleanCnValue(ab.cn);
    const tw = cleanTwValue(ab.tw);
    const searchFields = dedupeStrings([ab.id, ab.statEn, ab.statCn], [ab.en, cn, tw]);
    out.push({
      domain: "passive",
      id: ab.id,
      disambiguation: `passive:abyssal_notable (#${ab.hash})`,
      kind: "abyssal_notable",
      en: ab.en,
      cn,
      tw,
      obtainable: true,
      officialAliases: [],
      ...(searchFields !== undefined ? { searchFields } : {}),
      extra: {
        hash: ab.hash,
        statEn: ab.statEn,
        statCn: ab.statCn,
      },
    });
  }
}

function appendRemainingEntityEntries(store: GameDataStore, out: TranslateCatalogEntry[]): void {
  const patch = store.getWegameCnStatPatch();
  const seenCurrency = new Set<string>();
  const seenOmen = new Set<string>();
  for (const [en, cnRaw] of Object.entries(patch.staticEnToCn)) {
    const cleanEn = en.trim();
    if (cleanEn.length === 0 || isPrototypePollutionKey(cleanEn)) continue;
    const cn = cleanCnValue(cnRaw);
    const low = cleanEn.toLowerCase();
    if (cleanEn.startsWith("Omen of ")) {
      if (seenOmen.has(low)) continue;
      seenOmen.add(low);
      out.push({
        domain: "omen",
        id: slugifyTranslateId("omen", cleanEn),
        disambiguation: "omen",
        en: cleanEn,
        cn,
        tw: null,
        obtainable: true,
        officialAliases: [],
      });
    } else {
      if (seenCurrency.has(low)) continue;
      seenCurrency.add(low);
      out.push({
        domain: "currency",
        id: slugifyTranslateId("currency", cleanEn),
        disambiguation: "currency",
        en: cleanEn,
        cn,
        tw: null,
        obtainable: true,
        officialAliases: [],
      });
    }
  }

  const ri = store.getRuneInstillData();
  for (const em of ri.emotions) {
    const low = em.liveName.toLowerCase();
    if (seenCurrency.has(low)) continue;
    seenCurrency.add(low);
    out.push({
      domain: "currency",
      id: slugifyTranslateId("emotion", em.liveName),
      disambiguation: "currency:emotion",
      kind: "emotion",
      en: em.liveName,
      cn: cleanCnValue(em.zhCn),
      tw: cleanTwValue(em.zhTw),
      obtainable: true,
      officialAliases:
        em.legacyName.length > 0 && em.legacyName !== em.liveName ? [em.legacyName] : [],
    });
  }

  const seenRune = new Set<string>();
  for (const rune of ri.runes) {
    const low = rune.name.toLowerCase();
    if (seenRune.has(low)) continue;
    seenRune.add(low);
    out.push({
      domain: "rune",
      id: slugifyTranslateId("rune", rune.name),
      disambiguation: `rune:${rune.kind.toLowerCase()}`,
      kind: rune.kind.toLowerCase(),
      en: rune.name,
      cn: cleanCnValue(rune.zhCn),
      tw: cleanTwValue(rune.zhTw),
      obtainable: true,
      officialAliases: [...(RUNE_RENAME_ALIASES.get(rune.name) ?? [])],
    });
  }

  for (const indexed of store.getReferenceIndex().entries) {
    const ref = indexed.entry;
    if (ref.kind !== "keyword") continue;
    const cn = cleanCnValue(ref.nameZh);
    const searchAliases = dedupeStrings(ref.aliases ?? [], [ref.name, cn]);
    out.push({
      domain: "keyword",
      id: ref.slug,
      disambiguation: "keyword",
      en: ref.name,
      cn,
      tw: null,
      obtainable: true,
      officialAliases: [],
      ...(searchAliases !== undefined ? { searchAliases } : {}),
    });
  }

  const affinityPath = path.join(store.dataDir, "affinity_catalog.json.gz");
  if (fs.existsSync(affinityPath)) {
    const affinityIdx = loadAffinityCatalogFromDir(store.dataDir);
    for (const entry of affinityIdx.catalog.entries) {
      const cn = entry.nameCn !== entry.nameEn ? cleanCnValue(entry.nameCn) : null;
      const tw = entry.nameTw !== entry.nameEn ? cleanTwValue(entry.nameTw) : null;
      const searchFields = dedupeStrings(
        [entry.statId, entry.grantTextEn, entry.grantTextCn, entry.grantTextTw],
        [entry.nameEn, cn, tw],
      );
      out.push({
        domain: "affinity",
        id: entry.statId,
        disambiguation: `affinity:${entry.tier}`,
        en: entry.nameEn,
        cn,
        tw,
        obtainable: true,
        officialAliases: [],
        ...(searchFields !== undefined ? { searchFields } : {}),
        extra: { statId: entry.statId, tier: entry.tier },
      });
    }
  }
}

function buildStatEntries(store: GameDataStore): TranslateCatalogEntry[] {
  const byEn = new Map<string, { en: string; cn: string | null; tw: string | null }>();
  const ingest = (zhStat: string, enStat: string, preferCn: boolean): void => {
    const cleanZh = zhStat.trim();
    const cleanEn = enStat.trim();
    if (
      cleanZh.length === 0 ||
      cleanEn.length === 0 ||
      cleanZh.includes("\n") ||
      cleanEn.includes("\n") ||
      isPrototypePollutionKey(cleanEn)
    ) {
      return;
    }
    const low = cleanEn.toLowerCase();
    let bucket = byEn.get(low);
    if (bucket === undefined) {
      bucket = { en: cleanEn, cn: null, tw: null };
      byEn.set(low, bucket);
    }
    if (hasStrictTraditionalHan(cleanZh)) {
      if (bucket.tw === null) bucket.tw = cleanZh;
    } else if (preferCn || bucket.cn === null) {
      bucket.cn = cleanZh;
    }
  };
  for (const [zhStat, enStat] of Object.entries(store.getCraftL10n().zhStatTemplates)) {
    ingest(zhStat, enStat, false);
  }
  for (const [zhStat, enStat] of Object.entries(store.getWegameCnStatPatch().templates)) {
    ingest(zhStat, enStat, true);
  }

  const out: TranslateCatalogEntry[] = [];
  for (const bucket of byEn.values()) {
    out.push({
      domain: "stat",
      id: slugifyTranslateId("stat", bucket.en),
      disambiguation: "stat",
      en: bucket.en,
      cn: bucket.cn,
      tw: bucket.tw,
      obtainable: true,
      officialAliases: [],
    });
  }
  return out;
}

export function getTranslateCatalog(store: GameDataStore): BuiltTranslateCatalog {
  const cached = CATALOG_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const entities: TranslateCatalogEntry[] = [];
  appendGemEntries(store, entities);
  appendUniqueEntries(store, entities);
  appendBaseEntries(store, entities);
  appendPassiveEntries(store, entities);
  appendRemainingEntityEntries(store, entities);
  const stats = buildStatEntries(store);
  const built: BuiltTranslateCatalog = { entities, stats };
  CATALOG_CACHE.set(store, built);
  return built;
}

export function buildTranslateExport(
  store: GameDataStore,
  options: TranslateExportOptions = {},
): TranslateExportResult {
  return assembleTranslateExport(getTranslateCatalog(store), options);
}
