// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { foldHan, normalizeLookupKey } from "@pob4agents/core";
import {
  RELIC_BASES,
  resolveTabletOrRelicBase,
  searchPoe2ClassOrAscendancyI18n,
  TABLET_BASES,
} from "@pob4agents/game-data";
import type { AffinityCatalogEntry, Trade2Realm } from "@pob4agents/schema";
import { loadAffinityCatalogFromDir } from "./affinity_catalog.js";
import { matchesNeedle } from "./data_query_gems.js";
import {
  type EnrichedTranslatorGem,
  enrichCatalogGemsFromEngineLua,
  enrichCatalogGemsOfflineSsot,
} from "./engine_triggered_skills.js";
import type { GameDataStore, MissingTranslationEntry } from "./store.js";

const SSOT_GEMS_CACHE = new WeakMap<GameDataStore, readonly EnrichedTranslatorGem[]>();

function getOfflineSsotGems(store: GameDataStore): readonly EnrichedTranslatorGem[] {
  const cached = SSOT_GEMS_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }
  const built = enrichCatalogGemsOfflineSsot(store.getGems());
  SSOT_GEMS_CACHE.set(store, built);
  return built;
}

function pickRealmValue(realm: Trade2Realm, en: string, cn: string, tw: string): string {
  if (realm === "cn") {
    return cn.length > 0 ? cn : en;
  }
  if (realm === "tw") {
    return tw.length > 0 ? tw : en;
  }
  return en;
}

function collectGemTranslations(
  gems: readonly EnrichedTranslatorGem[],
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  limit: number,
  items: Record<string, unknown>[],
  seenGemKeys: Set<string>,
): void {
  const pushGemTranslate = (en: string, cn: string, tw: string, skillId: string): void => {
    if (items.length >= limit || en.length === 0) {
      return;
    }
    const key = `${en.toLowerCase()}|${cn}|${tw}`;
    if (seenGemKeys.has(key)) {
      return;
    }
    seenGemKeys.add(key);
    const targetVal = pickRealmValue(realm, en, cn, tw);
    items.push({
      domain: "gem",
      en,
      ...(cn.length > 0 ? { cn } : {}),
      ...(tw.length > 0 ? { tw } : {}),
      targetRealmValue: targetVal,
      localized: targetVal,
      ...(skillId.length > 0 ? { skillId } : {}),
    });
  };

  for (const gem of gems) {
    if (items.length >= limit) {
      break;
    }
    if (
      gem.baseTypeName !== undefined &&
      gem.baseTypeName.length > 0 &&
      gem.baseTypeName.toLowerCase() !== gem.name.toLowerCase()
    ) {
      const btCn = gem.baseTypeNameZhCn ?? "";
      const btTw = gem.baseTypeNameZhTw ?? "";
      if (
        matchesNeedle(gem.baseTypeName, needleLow, needleFolded) ||
        (btCn.length > 0 && matchesNeedle(btCn, needleLow, needleFolded)) ||
        (btTw.length > 0 && matchesNeedle(btTw, needleLow, needleFolded))
      ) {
        pushGemTranslate(gem.baseTypeName, btCn, btTw, gem.skillId);
      }
    }
    if (
      (gem.zhCn.length > 0 || gem.zhTw.length > 0) &&
      (matchesNeedle(gem.name, needleLow, needleFolded) ||
        matchesNeedle(gem.zhCn, needleLow, needleFolded) ||
        matchesNeedle(gem.zhTw, needleLow, needleFolded))
    ) {
      pushGemTranslate(gem.name, gem.zhCn, gem.zhTw, gem.skillId);
    }
  }
}

function affinityMatchesNeedle(
  entry: AffinityCatalogEntry,
  needleLow: string,
  needleFolded: string,
): boolean {
  return (
    matchesNeedle(entry.nameEn, needleLow, needleFolded) ||
    matchesNeedle(entry.nameCn, needleLow, needleFolded) ||
    matchesNeedle(entry.nameTw, needleLow, needleFolded) ||
    matchesNeedle(entry.grantTextEn, needleLow, needleFolded) ||
    matchesNeedle(entry.grantTextCn, needleLow, needleFolded) ||
    matchesNeedle(entry.grantTextTw, needleLow, needleFolded) ||
    matchesNeedle(entry.statId, needleLow, needleFolded)
  );
}

function collectAffinityTranslations(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  limit: number,
  items: Record<string, unknown>[],
): void {
  if (items.length >= limit) {
    return;
  }
  const catalogPath = path.join(store.dataDir, "affinity_catalog.json.gz");
  if (!fs.existsSync(catalogPath)) {
    return;
  }
  const affinityIndex = loadAffinityCatalogFromDir(store.dataDir);
  for (const entry of affinityIndex.catalog.entries) {
    if (items.length >= limit) {
      break;
    }
    if (!affinityMatchesNeedle(entry, needleLow, needleFolded)) {
      continue;
    }
    const cn = entry.nameCn !== entry.nameEn ? entry.nameCn : "";
    const tw = entry.nameTw !== entry.nameEn ? entry.nameTw : "";
    const targetVal = pickRealmValue(realm, entry.nameEn, cn, tw);
    items.push({
      domain: "affinity",
      en: entry.nameEn,
      ...(cn.length > 0 ? { cn } : {}),
      ...(tw.length > 0 ? { tw } : {}),
      targetRealmValue: targetVal,
      localized: targetVal,
      statId: entry.statId,
      tier: entry.tier,
    });
  }
}

function collectUniqueTranslations(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  limit: number,
  items: Record<string, unknown>[],
): void {
  if (items.length >= limit) {
    return;
  }
  const seenUniqueEn = new Set<string>();
  const patchZhByEn = new Map<string, { cn: string; tw: string }>();
  const patchEntries = Object.entries(store.getWegameCnStatPatch().zhToUnique);
  for (const [zh, en] of patchEntries) {
    const enLow = en.trim().toLowerCase();
    if (enLow.length === 0 || zh.trim().length === 0) {
      continue;
    }
    let bucket = patchZhByEn.get(enLow);
    if (bucket === undefined) {
      bucket = { cn: "", tw: "" };
      patchZhByEn.set(enLow, bucket);
    }
    const cleanZh = zh.trim();
    if (foldHan(cleanZh) !== cleanZh) {
      if (bucket.tw.length === 0) {
        bucket.tw = cleanZh;
      }
    } else if (bucket.cn.length === 0) {
      bucket.cn = cleanZh;
    }
  }

  for (const indexed of store.getReferenceIndex().entries) {
    if (items.length >= limit) {
      break;
    }
    const ref = indexed.entry;
    if (ref.kind !== "unique") {
      continue;
    }
    const enLow = ref.name.trim().toLowerCase();
    if (seenUniqueEn.has(enLow)) {
      continue;
    }
    const matched =
      matchesNeedle(ref.name, needleLow, needleFolded) ||
      (ref.nameZh !== undefined && matchesNeedle(ref.nameZh, needleLow, needleFolded)) ||
      ref.aliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true;
    if (!matched) {
      continue;
    }
    seenUniqueEn.add(enLow);
    const patchBucket = patchZhByEn.get(enLow);
    const cn = ref.nameZh?.trim() || patchBucket?.cn || "";
    const tradAlias =
      patchBucket?.tw ||
      ref.aliases?.find((a) => {
        const clean = a.trim();
        return clean.length > 0 && foldHan(clean) !== clean;
      }) ||
      "";
    const targetVal = pickRealmValue(realm, ref.name, cn, tradAlias);
    items.push({
      domain: "unique",
      en: ref.name,
      ...(cn.length > 0 ? { cn } : {}),
      ...(tradAlias.length > 0 ? { tw: tradAlias } : {}),
      targetRealmValue: targetVal,
      localized: targetVal,
      ...(ref.aliases !== undefined && ref.aliases.length > 0 ? { aliases: ref.aliases } : {}),
    });
  }

  if (items.length < limit) {
    for (const [zh, en] of patchEntries) {
      if (items.length >= limit) {
        break;
      }
      const enLow = en.trim().toLowerCase();
      if (seenUniqueEn.has(enLow)) {
        continue;
      }
      if (
        !matchesNeedle(zh, needleLow, needleFolded) &&
        !matchesNeedle(en, needleLow, needleFolded)
      ) {
        continue;
      }
      seenUniqueEn.add(enLow);
      const bucket = patchZhByEn.get(enLow);
      const cn = bucket?.cn ?? "";
      const tw = bucket?.tw ?? "";
      const targetVal = pickRealmValue(realm, en, cn, tw);
      items.push({
        domain: "unique",
        en,
        ...(cn.length > 0 ? { cn } : {}),
        ...(tw.length > 0 ? { tw } : {}),
        targetRealmValue: targetVal,
        localized: targetVal,
      });
    }
  }
}

function collectRuneEmotionAndNotableTranslations(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  limit: number,
  items: Record<string, unknown>[],
): void {
  if (items.length >= limit) {
    return;
  }
  const ri = store.getRuneInstillData();
  for (const rune of ri.runes) {
    if (items.length >= limit) {
      break;
    }
    if (
      matchesNeedle(rune.name, needleLow, needleFolded) ||
      (rune.zhCn.length > 0 && matchesNeedle(rune.zhCn, needleLow, needleFolded)) ||
      (rune.zhTw.length > 0 && matchesNeedle(rune.zhTw, needleLow, needleFolded))
    ) {
      const targetVal = pickRealmValue(realm, rune.name, rune.zhCn, rune.zhTw);
      items.push({
        domain: "rune",
        en: rune.name,
        ...(rune.zhCn.length > 0 ? { cn: rune.zhCn } : {}),
        ...(rune.zhTw.length > 0 ? { tw: rune.zhTw } : {}),
        targetRealmValue: targetVal,
        localized: targetVal,
      });
    }
  }
  for (const em of ri.emotions) {
    if (items.length >= limit) {
      break;
    }
    if (
      matchesNeedle(em.liveName, needleLow, needleFolded) ||
      matchesNeedle(em.legacyName, needleLow, needleFolded) ||
      (em.zhCn.length > 0 && matchesNeedle(em.zhCn, needleLow, needleFolded)) ||
      (em.zhTw.length > 0 && matchesNeedle(em.zhTw, needleLow, needleFolded))
    ) {
      const targetVal = pickRealmValue(realm, em.liveName, em.zhCn, em.zhTw);
      items.push({
        domain: "emotion",
        en: em.liveName,
        ...(em.zhCn.length > 0 ? { cn: em.zhCn } : {}),
        ...(em.zhTw.length > 0 ? { tw: em.zhTw } : {}),
        targetRealmValue: targetVal,
        localized: targetVal,
      });
    }
  }
  const seenNotables = new Set<string>();
  for (const inst of ri.instills) {
    if (items.length >= limit) {
      break;
    }
    if (
      !matchesNeedle(inst.name, needleLow, needleFolded) &&
      !(inst.zhCn.length > 0 && matchesNeedle(inst.zhCn, needleLow, needleFolded))
    ) {
      continue;
    }
    const key = `${inst.name.toLowerCase()}|${inst.zhCn}`;
    if (seenNotables.has(key)) {
      continue;
    }
    seenNotables.add(key);
    // Strict realm isolation: `rune_instill_catalog.json.gz` carries verified official CN only,
    // so TW realm intentionally retains English rather than fabricating or cross-converting CN.
    const targetVal = pickRealmValue(realm, inst.name, inst.zhCn, "");
    items.push({
      domain: "notable",
      en: inst.name,
      ...(inst.zhCn.length > 0 ? { cn: inst.zhCn } : {}),
      targetRealmValue: targetVal,
      localized: targetVal,
      nodeId: inst.nodeId,
    });
  }
}

/**
 * SSOT-first offline term translator (`pob2 data translate`).
 * Queries bundled `assets/data/*.json.gz` catalogs via `GameDataStore` with zero disk Lua
 * scanning; falls back lazily to `store.getGemLuaSource()` only on an SSOT miss when an
 * engine directory or explicit Lua path is configured (e.g. engine-only triggered skills).
 */
export function queryTranslateData(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): {
  readonly items: Record<string, unknown>[];
  readonly missingTranslations: MissingTranslationEntry[];
} {
  const items: Record<string, unknown>[] = [];
  const missingTranslations: MissingTranslationEntry[] = [];
  const needleLow = normalizeLookupKey(rawQuery);
  const needleFolded = foldHan(needleLow);

  for (const cls of searchPoe2ClassOrAscendancyI18n(rawQuery)) {
    if (items.length >= limit) {
      break;
    }
    const targetVal = realm === "cn" ? cls.cn : realm === "tw" ? cls.tw : cls.en;
    items.push({
      domain: cls.kind,
      kind: cls.kind,
      en: cls.en,
      cn: cls.cn,
      tw: cls.tw,
      className: cls.className,
      targetRealmValue: targetVal,
      localized: targetVal,
    });
  }

  const tri = resolveTabletOrRelicBase(rawQuery);
  if (tri !== null && items.length < limit) {
    items.push({
      domain: tri.kind,
      en: tri.canonicalEn,
      tw: tri.realmNames.tw,
      cn: tri.realmNames.cn,
      targetRealmValue: tri.realmNames[realm],
    });
  }

  for (const [domain, entries] of [
    ["tablet", TABLET_BASES],
    ["relic", RELIC_BASES],
  ] as const) {
    for (const t of entries) {
      if (items.length >= limit) {
        break;
      }
      if (
        tri?.canonicalEn !== t.canonicalEn &&
        (matchesNeedle(t.canonicalEn, needleLow, needleFolded) ||
          matchesNeedle(t.realmNames.tw, needleLow, needleFolded) ||
          matchesNeedle(t.realmNames.cn, needleLow, needleFolded))
      ) {
        items.push({
          domain,
          en: t.canonicalEn,
          tw: t.realmNames.tw,
          cn: t.realmNames.cn,
          targetRealmValue: t.realmNames[realm],
        });
      }
    }
  }

  const l10n = store.getCraftL10n();
  for (const [zh, en] of Object.entries(l10n.zhToBase)) {
    if (items.length >= limit) {
      break;
    }
    if (matchesNeedle(zh, needleLow, needleFolded) || matchesNeedle(en, needleLow, needleFolded)) {
      items.push({ domain: "base", en, localized: zh });
    }
  }

  const seenGemKeys = new Set<string>();
  if (items.length < limit) {
    const ssotGems = getOfflineSsotGems(store);
    collectGemTranslations(ssotGems, needleLow, needleFolded, realm, limit, items, seenGemKeys);
  }

  collectAffinityTranslations(store, needleLow, needleFolded, realm, limit, items);
  collectUniqueTranslations(store, needleLow, needleFolded, realm, limit, items);
  collectRuneEmotionAndNotableTranslations(store, needleLow, needleFolded, realm, limit, items);

  const seenStatKeys = new Set<string>();
  for (const [zhStat, enStat] of Object.entries(l10n.zhStatTemplates)) {
    if (items.length >= limit) {
      break;
    }
    if (
      matchesNeedle(zhStat, needleLow, needleFolded) ||
      matchesNeedle(enStat, needleLow, needleFolded)
    ) {
      seenStatKeys.add(`${enStat.toLowerCase()}|${zhStat}`);
      items.push({ domain: "stat", en: enStat, localized: zhStat });
    }
  }
  if (items.length < limit) {
    for (const [zhStat, enStat] of Object.entries(store.getWegameCnStatPatch().templates)) {
      if (items.length >= limit) {
        break;
      }
      const key = `${enStat.toLowerCase()}|${zhStat}`;
      if (seenStatKeys.has(key)) {
        continue;
      }
      if (
        matchesNeedle(zhStat, needleLow, needleFolded) ||
        matchesNeedle(enStat, needleLow, needleFolded)
      ) {
        seenStatKeys.add(key);
        items.push({ domain: "stat", en: enStat, localized: zhStat });
      }
    }
  }

  // Lazy engine-Lua fallback ONLY on SSOT miss when an engine or Lua override is configured
  // (catches Lua-only triggered skills absent from wegame_runes_gems.json.gz such as Bone Shrapnel Explosion).
  const hasEngineLuaTarget =
    (store.engineDir !== undefined && store.engineDir.trim().length > 0) ||
    store.gemsLuaPath !== undefined ||
    store.skillsDir !== undefined;
  if (items.length === 0 && rawQuery.trim().length > 0 && hasEngineLuaTarget) {
    const luaSrc = store.getGemLuaSource();
    if (luaSrc.gems.length > 0 || luaSrc.skills.length > 0) {
      const enrichedGems = enrichCatalogGemsFromEngineLua(
        store.getGems(),
        luaSrc.gems,
        luaSrc.skills,
        { engineDir: store.engineDir },
      );
      collectGemTranslations(
        enrichedGems,
        needleLow,
        needleFolded,
        realm,
        limit,
        items,
        seenGemKeys,
      );
    }
  }

  if (items.length === 0 && realm !== "intl" && rawQuery.trim().length > 0) {
    missingTranslations.push({
      kind: "base",
      idOrKey: rawQuery.trim(),
      realm,
      fallbackEn: rawQuery.trim(),
    });
  }
  return { items, missingTranslations };
}
