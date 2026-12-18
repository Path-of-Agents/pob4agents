// SPDX-License-Identifier: GPL-3.0-only
import { foldHan } from "@pob4agents/core";
import type { Poe2ReferenceEntry, Trade2Realm } from "@pob4agents/schema";
import { normalizeLookupKey } from "../shared/guards.js";
import { matchesNeedle } from "./data_query_gems.js";
import type { UniqueItemRecord } from "./lua_parsers.js";
import type { GameDataStore } from "./store.js";
import { resolveTabletUnique, TABLET_UNIQUES } from "./tablet_relic_dict.js";

export interface QueryUniquesResult {
  readonly items: Record<string, unknown>[];
  readonly totalMatched: number;
  readonly warnings: string[];
}

interface UniqueZhLookupIndex {
  readonly zhByEnLow: ReadonlyMap<string, readonly string[]>;
  readonly zhEntries: readonly {
    readonly zh: string;
    readonly en: string;
    readonly enLow: string;
  }[];
  readonly refUniques: readonly Poe2ReferenceEntry[];
}

const UNIQUE_INDEX_CACHE = new WeakMap<GameDataStore, UniqueZhLookupIndex>();

function getUniqueZhLookupIndex(store: GameDataStore): UniqueZhLookupIndex {
  const cached = UNIQUE_INDEX_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }

  const zhByEnLow = new Map<string, string[]>();
  const zhEntries: { readonly zh: string; readonly en: string; readonly enLow: string }[] = [];
  const addZhMapping = (zh: string, en: string): void => {
    const cleanZh = zh.trim();
    const cleanEn = en.trim();
    if (cleanZh.length === 0 || cleanEn.length === 0) {
      return;
    }
    const enLow = cleanEn.toLowerCase();
    const list = zhByEnLow.get(enLow);
    if (list === undefined) {
      zhByEnLow.set(enLow, [cleanZh]);
    } else if (!list.includes(cleanZh)) {
      list.push(cleanZh);
    }
    zhEntries.push({ zh: cleanZh, en: cleanEn, enLow });
  };

  for (const [zh, en] of Object.entries(store.getWegameCnStatPatch().zhToUnique)) {
    addZhMapping(zh, en);
  }

  const refUniques: Poe2ReferenceEntry[] = [];
  for (const indexed of store.getReferenceIndex().entries) {
    if (indexed.entry.kind === "unique") {
      refUniques.push(indexed.entry);
    }
  }

  const built: UniqueZhLookupIndex = { zhByEnLow, zhEntries, refUniques };
  UNIQUE_INDEX_CACHE.set(store, built);
  return built;
}

function refMatchesEngineUnique(ref: Poe2ReferenceEntry, u: UniqueItemRecord): boolean {
  const refNameLow = ref.name.toLowerCase();
  const uNameLow = u.name.toLowerCase();
  if (refNameLow === uNameLow) {
    return true;
  }
  const uBaseLow = u.baseType.toLowerCase();
  const withBase = uBaseLow.length > 0 ? `${uNameLow} ${uBaseLow}` : "";
  if (withBase.length > 0 && refNameLow === withBase) {
    return true;
  }
  return (
    ref.aliases?.some((alias) => {
      const al = alias.toLowerCase();
      return al === uNameLow || (withBase.length > 0 && al === withBase);
    }) === true
  );
}

function refMatchesEnKey(
  ref: Poe2ReferenceEntry,
  enLow: string,
  baseTypeLow?: string | undefined,
  store?: GameDataStore | undefined,
): boolean {
  const refNameLow = ref.name.toLowerCase();
  if (refNameLow === enLow) {
    return true;
  }
  const withBase =
    baseTypeLow !== undefined && baseTypeLow.length > 0 ? `${enLow} ${baseTypeLow}` : "";
  if (withBase.length > 0 && refNameLow === withBase) {
    return true;
  }
  if (
    ref.aliases?.some((alias) => {
      const al = alias.toLowerCase();
      return al === enLow || (withBase.length > 0 && al === withBase);
    }) === true
  ) {
    return true;
  }
  if (store !== undefined && refNameLow.startsWith(`${enLow} `)) {
    const trailingBase = ref.name.slice(enLow.length + 1).trim();
    if (trailingBase.length > 0 && store.resolveBaseName(trailingBase) !== null) {
      return true;
    }
  }
  return false;
}

function findPrimaryZhName(
  enLow: string,
  zhByEnLow: ReadonlyMap<string, readonly string[]>,
  refUniques: readonly Poe2ReferenceEntry[],
  baseTypeLow?: string | undefined,
): string | undefined {
  for (const ref of refUniques) {
    if (ref.nameZh !== undefined && refMatchesEnKey(ref, enLow, baseTypeLow)) {
      return ref.nameZh;
    }
  }
  const fromPatch = zhByEnLow.get(enLow);
  if (fromPatch !== undefined && fromPatch.length > 0) {
    const simplified = fromPatch.find((z) => foldHan(z) === z);
    return simplified ?? fromPatch[0];
  }
  return undefined;
}

function matchesUniqueModBody(
  u: UniqueItemRecord,
  needleLow: string,
  needleFolded: string,
): boolean {
  if (needleLow.length === 0) {
    return false;
  }
  if (u.implicits?.some((m) => matchesNeedle(m, needleLow, needleFolded)) === true) {
    return true;
  }
  return u.mods.some((m) => matchesNeedle(m, needleLow, needleFolded));
}

function buildMissingEngineHint(enName: string, zhName: string | undefined): string {
  const label = zhName !== undefined && zhName !== enName ? `${zhName} (${enName})` : enName;
  return `上游引擎 Data/Uniques/*.lua 暂未收录该 1.0 暗金词缀「${label}」，建议改查 \`pob2 trade search --name "${enName}"\` 或 \`pob2 trade link --name "${enName}"\`。`;
}

function collectTabletUniqueMatches(
  rawQuery: string,
  needleLow: string,
  needleFolded: string,
  realm: Trade2Realm,
  seenEnLow: Set<string>,
  primaryOut: Record<string, unknown>[],
): void {
  const direct = resolveTabletUnique(rawQuery);
  if (direct !== null) {
    seenEnLow.add(direct.canonicalEn.toLowerCase());
    primaryOut.push({
      name: direct.canonicalEn,
      localizedName: direct.realmNames[realm],
      baseType: direct.canonicalBase,
      itemClass: "Tablet",
      usesMax: direct.usesMax,
      isOneUseFullCharge: direct.isOneUseFullCharge,
      reverseBetterRoll: direct.reverseBetterRoll,
      mods: [direct.riskNote],
    });
  }

  for (const tu of TABLET_UNIQUES) {
    const key = tu.canonicalEn.toLowerCase();
    if (seenEnLow.has(key)) {
      continue;
    }
    if (
      matchesNeedle(tu.canonicalEn, needleLow, needleFolded) ||
      matchesNeedle(tu.realmNames.tw, needleLow, needleFolded) ||
      matchesNeedle(tu.realmNames.cn, needleLow, needleFolded) ||
      matchesNeedle(tu.canonicalBase, needleLow, needleFolded) ||
      matchesNeedle(tu.riskNote, needleLow, needleFolded)
    ) {
      seenEnLow.add(key);
      primaryOut.push({
        name: tu.canonicalEn,
        localizedName: tu.realmNames[realm],
        baseType: tu.canonicalBase,
        itemClass: "Tablet",
        usesMax: tu.usesMax,
        isOneUseFullCharge: tu.isOneUseFullCharge,
        reverseBetterRoll: tu.reverseBetterRoll,
        mods: [tu.riskNote],
      });
    }
  }
}

function collectZhToUniqueMatches(
  idx: UniqueZhLookupIndex,
  needleLow: string,
  needleFolded: string,
): Map<string, { readonly en: string; readonly zh: string }> {
  const matched = new Map<string, { readonly en: string; readonly zh: string }>();
  if (needleLow.length === 0) {
    return matched;
  }
  for (const entry of idx.zhEntries) {
    if (
      matchesNeedle(entry.zh, needleLow, needleFolded) ||
      matchesNeedle(entry.en, needleLow, needleFolded)
    ) {
      const prev = matched.get(entry.enLow);
      if (prev === undefined || (foldHan(entry.zh) === entry.zh && foldHan(prev.zh) !== prev.zh)) {
        matched.set(entry.enLow, { en: entry.en, zh: entry.zh });
      }
    }
  }
  return matched;
}

export function queryUniquesData(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): QueryUniquesResult {
  const needleLow = normalizeLookupKey(rawQuery);
  const needleFolded = foldHan(needleLow);
  const idx = getUniqueZhLookupIndex(store);

  const primaryOut: Record<string, unknown>[] = [];
  const modBodyOut: Record<string, unknown>[] = [];
  const refOut: Record<string, unknown>[] = [];
  const unindexedOut: Record<string, unknown>[] = [];
  const seenEnLow = new Set<string>();
  const matchedEngineRecords: UniqueItemRecord[] = [];
  const warnings: string[] = [];

  collectTabletUniqueMatches(rawQuery, needleLow, needleFolded, realm, seenEnLow, primaryOut);
  const matchedZhToEn = collectZhToUniqueMatches(idx, needleLow, needleFolded);

  // Also map poe2db_reference Chinese names & aliases to help resolve engine uniques by ZH alias.
  const matchedRefSlugs = new Set<string>();
  const matchedRefEntries: Poe2ReferenceEntry[] = [];
  for (const ref of idx.refUniques) {
    const refMatched =
      needleLow.length === 0 ||
      matchesNeedle(ref.name, needleLow, needleFolded) ||
      (ref.nameZh !== undefined && matchesNeedle(ref.nameZh, needleLow, needleFolded)) ||
      ref.aliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true ||
      matchesNeedle(ref.summary, needleLow, needleFolded);
    if (refMatched) {
      matchedRefSlugs.add(ref.slug);
      matchedRefEntries.push(ref);
    }
  }

  // 3. Search engine Data/Uniques/*.lua (name, baseType, zhToUnique reverse hit, ref alias, or mods body)
  const engineUniques = store.getUniques();
  for (const u of engineUniques) {
    const uKey = u.name.toLowerCase();
    if (seenEnLow.has(uKey)) {
      continue;
    }
    const zhHit = matchedZhToEn.get(uKey);
    const refAliasHit =
      needleLow.length > 0 && matchedRefEntries.some((ref) => refMatchesEngineUnique(ref, u));
    const nameOrBaseHit =
      matchesNeedle(u.name, needleLow, needleFolded) ||
      matchesNeedle(u.baseType, needleLow, needleFolded) ||
      zhHit !== undefined ||
      refAliasHit;
    const modHit = !nameOrBaseHit && matchesUniqueModBody(u, needleLow, needleFolded);
    if (!nameOrBaseHit && !modHit) {
      continue;
    }
    seenEnLow.add(uKey);
    matchedEngineRecords.push(u);
    const refPrimaryZh = findPrimaryZhName(
      uKey,
      idx.zhByEnLow,
      idx.refUniques,
      u.baseType.toLowerCase(),
    );
    const localizedName =
      refPrimaryZh !== undefined && idx.refUniques.some((r) => r.nameZh === refPrimaryZh)
        ? refPrimaryZh
        : (zhHit?.zh ?? refPrimaryZh);
    const record: Record<string, unknown> = {
      ...u,
      ...(localizedName !== undefined ? { localizedName } : {}),
    };
    if (nameOrBaseHit) {
      primaryOut.push(record);
    } else {
      modBodyOut.push(record);
    }
  }

  // 4. Merge poe2db_reference.json.gz 1.0 unique references not already covered by engine Uniques
  const coveredByRefEnLow = new Set<string>();
  const missingRefLabels: string[] = [];
  for (const ref of idx.refUniques) {
    if (!matchedRefSlugs.has(ref.slug)) {
      continue;
    }
    const refLow = ref.name.toLowerCase();
    const alreadyInEngine =
      seenEnLow.has(refLow) || matchedEngineRecords.some((u) => refMatchesEngineUnique(ref, u));
    if (alreadyInEngine) {
      continue;
    }
    seenEnLow.add(refLow);
    for (const [enLow] of matchedZhToEn) {
      if (refMatchesEnKey(ref, enLow, undefined, store)) {
        coveredByRefEnLow.add(enLow);
      }
    }
    const label = ref.nameZh !== undefined ? `${ref.nameZh} (${ref.name})` : ref.name;
    if (needleLow.length > 0) {
      missingRefLabels.push(label);
    }
    refOut.push({
      name: ref.name,
      ...(ref.nameZh !== undefined ? { localizedName: ref.nameZh } : {}),
      itemClass: ref.group ?? "Unique (1.0 Reference)",
      mods: [ref.summary],
      source: ref.source,
      slug: ref.slug,
      ...(ref.aliases !== undefined && ref.aliases.length > 0 ? { aliases: ref.aliases } : {}),
      modsMissingInEngine: true,
      note: buildMissingEngineHint(ref.name, ref.nameZh),
    });
  }

  // 5. Explicit missing-mod guidance for zhToUnique hits absent from engine Data/Uniques/*.lua
  const missingZhItems: { readonly en: string; readonly zh: string }[] = [];
  if (needleLow.length > 0) {
    for (const [enLow, pair] of matchedZhToEn) {
      if (seenEnLow.has(enLow) || coveredByRefEnLow.has(enLow)) {
        continue;
      }
      seenEnLow.add(enLow);
      missingZhItems.push(pair);
      unindexedOut.push({
        name: pair.en,
        localizedName: pair.zh,
        itemClass: "Unique (Unindexed in Engine)",
        mods: [],
        modsMissingInEngine: true,
        note: buildMissingEngineHint(pair.en, pair.zh),
      });
    }
  }

  if (missingZhItems.length > 0) {
    const preview = missingZhItems
      .slice(0, 5)
      .map((p) => `${p.zh} (${p.en})`)
      .join("、");
    const more = missingZhItems.length > 5 ? ` 等 ${missingZhItems.length} 件` : "";
    const firstEn = missingZhItems[0]?.en ?? rawQuery.trim();
    warnings.push(
      `上游引擎 Data/Uniques/*.lua 暂未收录 1.0 暗金词缀：${preview}${more}。建议改查 \`pob2 trade search --name "${firstEn}"\` 或 \`pob2 trade link --name "${firstEn}"\`。`,
    );
  }
  if (missingRefLabels.length > 0) {
    const preview = missingRefLabels.slice(0, 5).join("、");
    const more = missingRefLabels.length > 5 ? ` 等 ${missingRefLabels.length} 件` : "";
    warnings.push(
      `上游引擎 Data/Uniques/*.lua 暂未收录以下 1.0 暗金完整词缀（已回退 poe2db_reference 离线摘要）：${preview}${more}；查实时词缀范围与市集挂单请用 \`pob2 trade search\` / \`pob2 trade link\`。`,
    );
  }

  const combined = [...primaryOut, ...refOut, ...modBodyOut, ...unindexedOut];
  return {
    items: combined.slice(0, limit),
    totalMatched: combined.length,
    warnings,
  };
}
