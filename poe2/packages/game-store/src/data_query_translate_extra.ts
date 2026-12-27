// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { hasStrictTraditionalHan, isPrototypePollutionKey } from "@pob4agents/core";
import { POE2_DESECRATED_MOD_NAME_I18N, POE2_RUNE_RENAME_PAIRS } from "@pob4agents/game-data";
import { loadAffinityCatalogFromDir } from "./affinity_catalog.js";
import type { TranslateCatalogEntry } from "./data_query_translate_types.js";
import type { GameDataStore } from "./store.js";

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

function buildRuneRenameAliases(): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, string[]>();
  const add = (key: string, alias: string): void => {
    if (key.length === 0 || alias.length === 0 || key === alias) return;
    const list = map.get(key);
    if (list === undefined) map.set(key, [alias]);
    else if (!list.includes(alias)) list.push(alias);
  };
  for (const [legacy, current] of POE2_RUNE_RENAME_PAIRS) {
    add(current, legacy);
    add(legacy, current);
  }
  return map;
}

const RUNE_RENAME_ALIASES = buildRuneRenameAliases();

export function appendRemainingEntityEntries(
  store: GameDataStore,
  out: TranslateCatalogEntry[],
  slugify: (prefix: string, name: string) => string,
): void {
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
        id: slugify("omen", cleanEn),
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
        id: slugify("currency", cleanEn),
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
      id: slugify("emotion", em.liveName),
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
      id: slugify("rune", rune.name),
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

  for (const dm of POE2_DESECRATED_MOD_NAME_I18N) {
    const cn = cleanCnValue(dm.cn);
    const tw = cleanTwValue(dm.tw);
    const searchFields = dedupeStrings(
      [dm.modId, dm.textEn, dm.textCn, dm.group, dm.statId],
      [dm.nameEn, cn, tw],
    );
    out.push({
      domain: "keyword",
      id: dm.modId,
      disambiguation: `desecrated_mod:${dm.itemClassSlug.toLowerCase()}`,
      kind: "desecrated_mod",
      en: dm.nameEn,
      cn,
      tw,
      obtainable: true,
      officialAliases: [],
      ...(searchFields !== undefined ? { searchFields } : {}),
      extra: {
        modId: dm.modId,
        affix: dm.affix,
        pool: "desecrated",
        itemClassSlug: dm.itemClassSlug,
        statEn: dm.textEn,
        statCn: dm.textCn,
        statId: dm.statId,
      },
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

export function buildStatEntries(
  store: GameDataStore,
  slugify: (prefix: string, name: string) => string,
): TranslateCatalogEntry[] {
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
      id: slugify("stat", bucket.en),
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
