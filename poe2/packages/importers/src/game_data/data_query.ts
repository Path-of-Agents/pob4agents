// SPDX-License-Identifier: GPL-3.0-only
import {
  AppError,
  checkPoe1BaseHallucination,
  detectStaleBase,
  EXIT_CODES,
  foldHan,
  ownValue,
  POE2_RUNE_RENAME_PAIRS,
  searchPoe2ClassOrAscendancyI18n,
} from "@pob4agents/core";
import { loadClassSpecsFromTree, loadJewelSocketsFromTree } from "@pob4agents/lua-bridge";
import type { StaleBaseWarning, Trade2Realm } from "@pob4agents/schema";
import { normalizeLookupKey } from "../shared/guards.js";
import { formatQualityStatLabel } from "./gem_quality_parser.js";
import {
  type GameDataStore,
  type GameDataStoreOptions,
  getGameDataStore,
  type MissingTranslationEntry,
} from "./store.js";
import {
  resolveTabletOrRelicBase,
  resolveTabletUnique,
  TABLET_BASES,
  TABLET_UNIQUES,
} from "./tablet_relic_dict.js";

export type DataQueryKind =
  | "gem"
  | "unique"
  | "mod"
  | "base"
  | "rune"
  | "companion"
  | "translate"
  | "tree";

export interface DataQueryOptions extends GameDataStoreOptions {
  readonly realm?: Trade2Realm | undefined;
  readonly limit?: number | undefined;
  readonly tameableOnly?: boolean | undefined;
  readonly maxSpirit?: number | undefined;
  readonly store?: GameDataStore | undefined;
}

export interface DataQueryResult {
  readonly ok: true;
  readonly game: "poe2";
  readonly kind: DataQueryKind;
  readonly query: string;
  readonly realm: Trade2Realm;
  readonly count: number;
  readonly items: readonly Record<string, unknown>[];
  readonly warnings: readonly string[];
  readonly staleBaseWarning?: StaleBaseWarning | undefined;
  readonly missingTranslations: readonly MissingTranslationEntry[];
  readonly r05Disclosure?: string | undefined;
}

function matchesNeedle(haystack: string, needleLow: string, needleFolded: string): boolean {
  if (needleLow.length === 0) {
    return true;
  }
  const low = haystack.toLowerCase();
  return low.includes(needleLow) || foldHan(low).includes(needleFolded);
}

function queryGems(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): Record<string, unknown>[] {
  const luaSrc = store.getGemLuaSource();
  const gemLuaByName = new Map(luaSrc.gems.map((g) => [g.name.toLowerCase(), g]));
  const gemLuaById = new Map(luaSrc.gems.map((g) => [g.gemId, g]));
  const skillById = new Map(luaSrc.skills.map((s) => [s.skillId, s]));
  const skillByName = new Map(luaSrc.skills.map((s) => [s.name.toLowerCase(), s]));
  const spiritSupByName = new Map(
    store.getRuneInstillData().spiritSupports.map((s) => [s.name.toLowerCase(), s.spiritCost]),
  );

  const out: Record<string, unknown>[] = [];
  for (const gem of store.getGems()) {
    if (
      matchesNeedle(gem.name, needleLow, needleFolded) ||
      matchesNeedle(gem.zhCn, needleLow, needleFolded) ||
      matchesNeedle(gem.zhTw, needleLow, needleFolded) ||
      matchesNeedle(gem.skillId, needleLow, needleFolded)
    ) {
      const luaGem = gemLuaById.get(gem.gemId) ?? gemLuaByName.get(gem.name.toLowerCase());
      const luaSkill =
        skillById.get(luaGem?.grantedEffectId ?? gem.skillId) ??
        skillById.get(gem.skillId) ??
        skillByName.get(gem.name.toLowerCase());
      const tags = [...new Set([...(luaGem?.tags ?? []), ...(luaSkill?.skillTypes ?? [])])];
      const spiritCost = luaSkill?.spiritReservation ?? spiritSupByName.get(gem.name.toLowerCase());
      const qualityStats = (luaSkill?.qualityStats ?? [])
        .filter((q) => !q.isAltQuality)
        .map((q) => formatQualityStatLabel(q.stat, q.valuePerQuality));
      out.push({
        ...gem,
        ...(luaGem?.gemType ? { gemType: luaGem.gemType } : {}),
        ...(luaGem?.naturalMaxLevel !== undefined
          ? { naturalMaxLevel: luaGem.naturalMaxLevel }
          : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(spiritCost !== undefined ? { spiritCost } : {}),
        ...(luaSkill?.manaCost !== undefined ? { manaCost: luaSkill.manaCost } : {}),
        ...(luaSkill?.castTime !== undefined ? { castTime: luaSkill.castTime } : {}),
        ...(luaSkill?.levelRequirement !== undefined
          ? { levelRequirement: luaSkill.levelRequirement }
          : {}),
        ...(qualityStats.length > 0 ? { qualityStats } : {}),
        ...(luaSkill?.description ? { description: luaSkill.description } : {}),
        ...(luaSkill?.statLines !== undefined && luaSkill.statLines.length > 0
          ? { stats: luaSkill.statLines }
          : {}),
      });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
}

function queryBases(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): {
  readonly items: Record<string, unknown>[];
  readonly staleBaseWarning?: StaleBaseWarning | undefined;
  readonly warnings: string[];
} {
  checkPoe1BaseHallucination(rawQuery);
  const warnings: string[] = [];
  const stale = detectStaleBase(rawQuery);
  if (stale !== null) {
    warnings.push(stale.message);
  }
  const needleLow = normalizeLookupKey(stale?.canonicalBase ?? rawQuery);
  const needleFolded = foldHan(needleLow);

  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  const directTri = resolveTabletOrRelicBase(rawQuery);
  if (directTri !== null) {
    seen.add(directTri.canonicalEn);
    items.push({
      name: directTri.canonicalEn,
      localizedName: directTri.realmNames[realm],
      slug: directTri.slug,
      kind: directTri.kind,
      itemClassId: directTri.itemClassId,
      realmNames: directTri.realmNames,
    });
  }

  const l10n = store.getCraftL10n();
  const zhResolved =
    ownValue(l10n.zhToBase, rawQuery.trim()) ?? ownValue(l10n.zhToBase, foldHan(rawQuery.trim()));
  if (zhResolved !== undefined && !seen.has(zhResolved)) {
    seen.add(zhResolved);
    items.push({
      name: zhResolved,
      slug: ownValue(l10n.baseToSlug, zhResolved) ?? "",
      matchedFrom: rawQuery.trim(),
    });
  }

  for (const [enName, slug] of Object.entries(l10n.baseToSlug)) {
    if (items.length >= limit) {
      break;
    }
    if (seen.has(enName)) {
      continue;
    }
    if (
      matchesNeedle(enName, needleLow, needleFolded) ||
      matchesNeedle(slug, needleLow, needleFolded)
    ) {
      seen.add(enName);
      const tri = resolveTabletOrRelicBase(enName);
      items.push({
        name: enName,
        slug,
        ...(tri !== null
          ? { localizedName: tri.realmNames[realm], realmNames: tri.realmNames, kind: tri.kind }
          : {}),
      });
    }
  }

  if (items.length < limit) {
    for (const [zhName, enName] of Object.entries(l10n.zhToBase)) {
      if (items.length >= limit) {
        break;
      }
      if (seen.has(enName)) {
        continue;
      }
      if (matchesNeedle(zhName, needleLow, needleFolded)) {
        seen.add(enName);
        items.push({ name: enName, localizedName: zhName, slug: l10n.baseToSlug[enName] ?? "" });
      }
    }
  }

  return { items, ...(stale !== null ? { staleBaseWarning: stale } : {}), warnings };
}

const RUNE_RENAME_ALIASES_BY_LOWER: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  const add = (from: string, to: string): void => {
    const key = from.toLowerCase();
    const list = map.get(key);
    if (list === undefined) {
      map.set(key, [to]);
    } else if (!list.includes(to)) {
      list.push(to);
    }
  };
  for (const [legacy, current] of POE2_RUNE_RENAME_PAIRS) {
    add(legacy, current);
    add(current, legacy);
  }
  return map;
})();

function queryRunes(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const rune of store.getRuneInstillData().runes) {
    const aliases = RUNE_RENAME_ALIASES_BY_LOWER.get(rune.name.toLowerCase());
    if (
      matchesNeedle(rune.name, needleLow, needleFolded) ||
      matchesNeedle(rune.zhCn, needleLow, needleFolded) ||
      matchesNeedle(rune.zhTw, needleLow, needleFolded) ||
      matchesNeedle(rune.kind, needleLow, needleFolded) ||
      aliases?.some((a) => matchesNeedle(a, needleLow, needleFolded)) === true
    ) {
      out.push({
        ...rune,
        ...(aliases !== undefined ? { aliases } : {}),
      });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
}

function queryUniques(
  store: GameDataStore,
  rawQuery: string,
  realm: Trade2Realm,
  limit: number,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const needleLow = normalizeLookupKey(rawQuery);
  const needleFolded = foldHan(needleLow);

  const direct = resolveTabletUnique(rawQuery);
  if (direct !== null) {
    seen.add(direct.canonicalEn);
    out.push({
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
    if (out.length >= limit || seen.has(tu.canonicalEn)) {
      continue;
    }
    if (
      matchesNeedle(tu.canonicalEn, needleLow, needleFolded) ||
      matchesNeedle(tu.realmNames.tw, needleLow, needleFolded) ||
      matchesNeedle(tu.realmNames.cn, needleLow, needleFolded) ||
      matchesNeedle(tu.canonicalBase, needleLow, needleFolded)
    ) {
      seen.add(tu.canonicalEn);
      out.push({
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

  for (const u of store.getUniques()) {
    if (out.length >= limit || seen.has(u.name)) {
      continue;
    }
    if (
      matchesNeedle(u.name, needleLow, needleFolded) ||
      matchesNeedle(u.baseType, needleLow, needleFolded)
    ) {
      seen.add(u.name);
      out.push({ ...u });
    }
  }
  return out;
}

function queryCompanions(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  options: DataQueryOptions,
  limit: number,
): { readonly items: Record<string, unknown>[]; readonly warnings: string[] } {
  const all = store.getCompanions();
  const warnings: string[] = [];
  if (all.length === 0) {
    warnings.push(
      "Spectres.lua not found in configured engineDir; provide engineDir or spectresLuaPath for full 619 companion lookup.",
    );
  }
  const out: Record<string, unknown>[] = [];
  for (const comp of all) {
    if (options.tameableOnly === true && !comp.tameable) {
      continue;
    }
    if (options.maxSpirit !== undefined && comp.spiritCost > options.maxSpirit) {
      continue;
    }
    const matched =
      matchesNeedle(comp.name, needleLow, needleFolded) ||
      matchesNeedle(comp.id, needleLow, needleFolded) ||
      comp.areas.some((a) => matchesNeedle(a, needleLow, needleFolded)) ||
      comp.skills.some((s) => matchesNeedle(s, needleLow, needleFolded));
    if (matched) {
      out.push({ ...comp });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return { items: out, warnings };
}

function queryMods(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of store.getModSummaries()) {
    if (
      matchesNeedle(m.name, needleLow, needleFolded) ||
      matchesNeedle(m.modId, needleLow, needleFolded) ||
      matchesNeedle(m.group, needleLow, needleFolded) ||
      matchesNeedle(m.text, needleLow, needleFolded)
    ) {
      out.push({ ...m });
      if (out.length >= limit) {
        break;
      }
    }
  }
  return out;
}

function queryTranslate(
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
  if (tri !== null) {
    items.push({
      domain: tri.kind,
      en: tri.canonicalEn,
      tw: tri.realmNames.tw,
      cn: tri.realmNames.cn,
      targetRealmValue: tri.realmNames[realm],
    });
  }

  for (const t of TABLET_BASES) {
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
        domain: "tablet",
        en: t.canonicalEn,
        tw: t.realmNames.tw,
        cn: t.realmNames.cn,
        targetRealmValue: t.realmNames[realm],
      });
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
  for (const [zhStat, enStat] of Object.entries(l10n.zhStatTemplates)) {
    if (items.length >= limit) {
      break;
    }
    if (
      matchesNeedle(zhStat, needleLow, needleFolded) ||
      matchesNeedle(enStat, needleLow, needleFolded)
    ) {
      items.push({ domain: "stat", en: enStat, localized: zhStat });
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

function queryTree(
  store: GameDataStore,
  needleLow: string,
  needleFolded: string,
  limit: number,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const inst of store.getRuneInstillData().instills) {
    if (
      matchesNeedle(inst.name, needleLow, needleFolded) ||
      matchesNeedle(inst.zhCn, needleLow, needleFolded) ||
      inst.stats.some((s) => matchesNeedle(s, needleLow, needleFolded))
    ) {
      out.push({ entryType: "notable_instill", ...inst });
      if (out.length >= limit) {
        break;
      }
    }
  }

  if (store.engineDir !== undefined && out.length < limit) {
    const sockets = loadJewelSocketsFromTree(store.engineDir);
    const classes = loadClassSpecsFromTree(store.engineDir);
    if (sockets !== null && matchesNeedle("jewel socket", needleLow, needleFolded)) {
      out.push({ entryType: "jewel_sockets", count: sockets.length, nodeIds: sockets });
    }
    if (classes !== null) {
      for (const c of classes) {
        if (out.length >= limit) {
          break;
        }
        if (matchesNeedle(c.ascendancyName || c.className, needleLow, needleFolded)) {
          out.push({ entryType: "class_spec", ...c });
        }
      }
    }
  }
  return out;
}

const VALID_DATA_KINDS: ReadonlySet<string> = new Set([
  "gem",
  "unique",
  "mod",
  "base",
  "rune",
  "companion",
  "translate",
  "tree",
]);

/**
 * `#40` Unified offline encyclopedia query (`pob2 data <gem|unique|mod|base|rune|companion|translate|tree>`).
 */
export function queryGameData(
  kind: DataQueryKind,
  query: string,
  options: DataQueryOptions = {},
): DataQueryResult {
  if (!VALID_DATA_KINDS.has(kind)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported data query kind '${String(kind)}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
      },
    );
  }
  const store = options.store ?? getGameDataStore(options);
  const realm = options.realm ?? "intl";
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  const needleLow = normalizeLookupKey(query);
  const needleFolded = foldHan(needleLow);

  const emptyWarnings: readonly string[] = [];
  const emptyMissing: readonly MissingTranslationEntry[] = [];
  const baseEnvelope = {
    ok: true as const,
    game: "poe2" as const,
    kind,
    query,
    realm,
    warnings: emptyWarnings,
    missingTranslations: emptyMissing,
  };

  switch (kind) {
    case "gem": {
      const items = queryGems(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "base": {
      const res = queryBases(store, query, realm, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        warnings: res.warnings,
        ...(res.staleBaseWarning !== undefined ? { staleBaseWarning: res.staleBaseWarning } : {}),
      };
    }
    case "rune": {
      const items = queryRunes(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "unique": {
      const items = queryUniques(store, query, realm, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "companion": {
      const res = queryCompanions(store, needleLow, needleFolded, options, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        warnings: res.warnings,
        r05Disclosure:
          "R-05: Factual spirit cost, skills, and spawn areas only; random rare beast aura scoring is intentionally not fabricated.",
      };
    }
    case "mod": {
      const items = queryMods(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
    case "translate": {
      const res = queryTranslate(store, query, realm, limit);
      return {
        ...baseEnvelope,
        count: res.items.length,
        items: res.items,
        missingTranslations: res.missingTranslations,
      };
    }
    case "tree": {
      const items = queryTree(store, needleLow, needleFolded, limit);
      return { ...baseEnvelope, count: items.length, items };
    }
  }
}
