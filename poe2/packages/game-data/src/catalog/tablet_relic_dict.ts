// SPDX-License-Identifier: GPL-3.0-only
import { foldHan, normalizeLookupKey, ownValue } from "@pob4agents/core";
import type { StaleBaseWarning, Trade2Realm } from "@pob4agents/schema";
import {
  checkPoe1BaseHallucination,
  detectStaleBase,
  POE1_ONLY_BASES,
} from "../guardrails/stale_base.js";

export interface TriRealmNameMap {
  readonly intl: string;
  readonly tw: string;
  readonly cn: string;
}

export interface TabletBaseEntry {
  readonly canonicalEn: string;
  readonly slug: string;
  readonly itemClassId: "map.tablet";
  readonly implicitStatId: string;
  readonly baseUsesMax: 10;
  readonly realmNames: TriRealmNameMap;
  readonly legacyAliases: readonly string[];
}

export interface TabletUniqueEntry {
  readonly canonicalEn: string;
  readonly canonicalBase: string;
  readonly usesMax: 1 | 10;
  readonly isOneUseFullCharge: boolean;
  readonly minUsesTradeFilter: 1 | 10;
  readonly reverseBetterRoll: boolean;
  readonly realmNames: TriRealmNameMap;
  readonly riskNote: string;
}

export interface RelicBaseEntry {
  readonly canonicalEn: string;
  readonly slug: string;
  readonly itemClassId: "sanctum.relic";
  readonly width: number;
  readonly height: number;
  readonly sizeCategory: "small" | "medium" | "large";
  readonly realmNames: TriRealmNameMap;
  readonly aliases: readonly string[];
}

/**
 * PoE2 1.0.0 Map Device Tablet bases (8 bases, 10 base uses unchanged in 1.0.0 PN).
 * 1.0.0 PN notes: 5 Boss Fragments no longer scale with Tablet waystone-quantity mods; Pinnacle
 * Atlas points lowered 6 -> 3 (Expedition unchanged); Simulacrum Splinter drops are no longer
 * withheld until the end of Delirium Encounters; Ancient modifiers no longer appear in City Biomes.
 */
export const TABLET_BASES: readonly TabletBaseEntry[] = [
  {
    canonicalEn: "Irradiated Tablet",
    slug: "Irradiated_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_4041853756",
    baseUsesMax: 10,
    realmNames: { intl: "Irradiated Tablet", tw: "輻照碑牌", cn: "能量辐照石板" },
    legacyAliases: ["Irradiated Precursor Tablet", "Precursor Tablet"],
  },
  {
    canonicalEn: "Breach Tablet",
    slug: "Breach_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_2219129443",
    baseUsesMax: 10,
    realmNames: { intl: "Breach Tablet", tw: "裂痕碑牌", cn: "裂隙石板" },
    legacyAliases: ["Breach Precursor Tablet"],
  },
  {
    canonicalEn: "Ritual Tablet",
    slug: "Ritual_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3166002380",
    baseUsesMax: 10,
    realmNames: { intl: "Ritual Tablet", tw: "祭祀碑牌", cn: "驱灵仪式石板" },
    legacyAliases: ["Ritual Precursor Tablet", "祭祀石板"],
  },
  {
    canonicalEn: "Delirium Tablet",
    slug: "Delirium_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3879011313",
    baseUsesMax: 10,
    realmNames: { intl: "Delirium Tablet", tw: "譫妄碑牌", cn: "惊悸迷雾石板" },
    legacyAliases: ["Delirium Precursor Tablet", "谵妄石板"],
  },
  {
    canonicalEn: "Expedition Tablet",
    slug: "Expedition_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_1714888636",
    baseUsesMax: 10,
    realmNames: { intl: "Expedition Tablet", tw: "探險碑牌", cn: "先祖秘藏石板" },
    legacyAliases: ["Expedition Precursor Tablet", "探险石板"],
  },
  {
    canonicalEn: "Abyss Tablet",
    slug: "Abyss_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_2369421690",
    baseUsesMax: 10,
    realmNames: { intl: "Abyss Tablet", tw: "深淵碑牌", cn: "深渊石板" },
    legacyAliases: ["Abyss Precursor Tablet"],
  },
  {
    canonicalEn: "Overseer Tablet",
    slug: "Overseer_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3376302538",
    baseUsesMax: 10,
    realmNames: { intl: "Overseer Tablet", tw: "總督碑牌", cn: "霸主石板" },
    legacyAliases: ["Overseer Precursor Tablet", "总督石板"],
  },
  {
    canonicalEn: "Temple Tablet",
    slug: "Temple_Tablet",
    itemClassId: "map.tablet",
    implicitStatId: "implicit.stat_3035440454",
    baseUsesMax: 10,
    realmNames: { intl: "Temple Tablet", tw: "神廟碑牌", cn: "神庙石板" },
    legacyAliases: ["Temple Precursor Tablet"],
  },
] as const;

export const TABLET_UNIQUES: readonly TabletUniqueEntry[] = [
  {
    canonicalEn: "Clear Skies",
    canonicalBase: "Delirium Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Clear Skies", tw: "蒼空", cn: "万里晴空" },
    riskNote:
      "(-10 to 10)% reduced Deliriousness: positive values lower delirium risk. (1.0.0: Simulacrum Splinter drops are no longer withheld until the end of Delirium Encounters.)",
  },
  {
    canonicalEn: "Cruel Hegemony",
    canonicalBase: "Overseer Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Cruel Hegemony", tw: "殘暴霸權", cn: "残酷霸权" },
    riskNote: "Map Boss gains +1 additional modifier; high one-shot risk amplifier.",
  },
  {
    canonicalEn: "Season of the Hunt",
    canonicalBase: "Overseer Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Season of the Hunt", tw: "狩獵季節", cn: "狩猎时节" },
    riskNote:
      "Map Boss possessed by Azmeri spirit; high lethality amplifier. (1.0.0: Doryani Dam the River lets Azmeri Spirits influence Rare Monsters; Azmeri spirit release passives reworked.)",
  },
  {
    canonicalEn: "Forgotten By Time",
    canonicalBase: "Expedition Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: false,
    realmNames: { intl: "Forgotten By Time", tw: "時間之遺", cn: "时光的埋没" },
    riskNote: "Duplicates Runic Monsters in Expedition encounters.",
  },
  {
    canonicalEn: "Freedom of Faith",
    canonicalBase: "Ritual Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Freedom of Faith", tw: "信仰的自由", cn: "信念的自由" },
    riskNote: "(10 to 15)% increased Tribute cost: lower roll is strictly better.",
  },
  {
    canonicalEn: "Wraeclast Besieged",
    canonicalBase: "Breach Tablet",
    usesMax: 10,
    isOneUseFullCharge: false,
    minUsesTradeFilter: 10,
    reverseBetterRoll: true,
    realmNames: { intl: "Wraeclast Besieged", tw: "被圍攻的瓦爾克拉斯", cn: "围困瓦尔克拉斯" },
    riskNote: "(-10 to 20)% reduced Pack Size: negative roll increases pack size.",
  },
  {
    canonicalEn: "Mastered Domain",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Mastered Domain", tw: "主宰領地", cn: "疆域主宰" },
    riskNote: "Native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "The Grand Project",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "The Grand Project", tw: "偉大計劃", cn: "宏伟计划" },
    riskNote: "Tower-only native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "Visions of Paradise",
    canonicalBase: "Irradiated Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Visions of Paradise", tw: "天堂異象", cn: "乐园幻象" },
    riskNote: "Native 1-use full-charge unique; NEVER lock uses >= 10 in Trade2.",
  },
  {
    canonicalEn: "Unforeseen Consequences",
    canonicalBase: "Abyss Tablet",
    usesMax: 1,
    isOneUseFullCharge: true,
    minUsesTradeFilter: 1,
    reverseBetterRoll: false,
    realmNames: { intl: "Unforeseen Consequences", tw: "始料未及的後果", cn: "无常因果" },
    riskNote: "Adds 14-18 Abysses; native 1-use full-charge unique; NEVER lock uses >= 10.",
  },
] as const;

export const RELIC_BASES: readonly RelicBaseEntry[] = [
  {
    canonicalEn: "Urn Relic",
    slug: "Urn_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 2,
    sizeCategory: "small",
    realmNames: { intl: "Urn Relic", tw: "古甕聖物", cn: "壶瓮遗物" },
    aliases: ["古瓮圣物", "壶瓮圣物", "甕聖物"],
  },
  {
    canonicalEn: "Seal Relic",
    slug: "Seal_Relic",
    itemClassId: "sanctum.relic",
    width: 2,
    height: 1,
    sizeCategory: "small",
    realmNames: { intl: "Seal Relic", tw: "草紙聖物", cn: "封印遗物" },
    aliases: ["草纸圣物", "封印圣物", "封印聖物"],
  },
  {
    canonicalEn: "Amphora Relic",
    slug: "Amphora_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 3,
    sizeCategory: "medium",
    realmNames: { intl: "Amphora Relic", tw: "陶罐聖物", cn: "土罐遗物" },
    aliases: ["陶罐圣物", "土罐圣物", "双耳瓶圣物", "雙耳瓶聖物"],
  },
  {
    canonicalEn: "Tapestry Relic",
    slug: "Tapestry_Relic",
    itemClassId: "sanctum.relic",
    width: 3,
    height: 1,
    sizeCategory: "medium",
    realmNames: { intl: "Tapestry Relic", tw: "聖經聖物", cn: "挂毯遗物" },
    aliases: ["圣经圣物", "挂毯圣物", "掛毯聖物"],
  },
  {
    canonicalEn: "Coffer Relic",
    slug: "Coffer_Relic",
    itemClassId: "sanctum.relic",
    width: 2,
    height: 2,
    sizeCategory: "large",
    realmNames: { intl: "Coffer Relic", tw: "寶箱聖物", cn: "匣柜遗物" },
    aliases: ["宝箱圣物", "宝匣圣物", "匣柜圣物"],
  },
  {
    canonicalEn: "Vase Relic",
    slug: "Vase_Relic",
    itemClassId: "sanctum.relic",
    width: 1,
    height: 4,
    sizeCategory: "large",
    realmNames: { intl: "Vase Relic", tw: "器皿聖物", cn: "花瓶遗物" },
    aliases: ["器皿圣物", "花瓶圣物"],
  },
  {
    canonicalEn: "Incense Relic",
    slug: "Incense_Relic",
    itemClassId: "sanctum.relic",
    width: 4,
    height: 1,
    sizeCategory: "large",
    realmNames: { intl: "Incense Relic", tw: "香爐聖物", cn: "熏香遗物" },
    aliases: ["香炉圣物", "熏香圣物", "香炉遗物"],
  },
] as const;

export const ONE_USE_TABLET_UNIQUE_NAMES: ReadonlySet<string> = new Set(
  TABLET_UNIQUES.filter((u) => u.isOneUseFullCharge).map((u) => u.canonicalEn),
);

export interface ResolvedTabletOrRelicBase {
  readonly kind: "tablet" | "relic";
  readonly canonicalEn: string;
  readonly slug: string;
  readonly itemClassId: "map.tablet" | "sanctum.relic";
  readonly matchedRealm: Trade2Realm | "alias";
  readonly realmNames: TriRealmNameMap;
}

function matchTriRealm(
  rawKey: string,
  foldedKey: string,
  names: TriRealmNameMap,
  aliases: readonly string[],
): Trade2Realm | "alias" | null {
  if (normalizeLookupKey(names.intl) === rawKey) {
    return "intl";
  }
  if (normalizeLookupKey(names.tw) === rawKey || foldHan(names.tw).toLowerCase() === foldedKey) {
    return "tw";
  }
  if (normalizeLookupKey(names.cn) === rawKey || foldHan(names.cn).toLowerCase() === foldedKey) {
    return "cn";
  }
  for (const alias of aliases) {
    if (normalizeLookupKey(alias) === rawKey || foldHan(alias).toLowerCase() === foldedKey) {
      return "alias";
    }
  }
  return null;
}

/**
 * `#34-B6` tri-realm Tablet (8 bases) & Relic (7 bases) resolver (`INTL Tablet / TW 碑牌 / CN 石板`).
 */
export function resolveTabletOrRelicBase(rawName: string): ResolvedTabletOrRelicBase | null {
  const key = normalizeLookupKey(rawName);
  if (key.length === 0) {
    return null;
  }
  const folded = foldHan(key).toLowerCase();

  for (const tablet of TABLET_BASES) {
    const matched = matchTriRealm(key, folded, tablet.realmNames, tablet.legacyAliases);
    if (matched !== null) {
      return {
        kind: "tablet",
        canonicalEn: tablet.canonicalEn,
        slug: tablet.slug,
        itemClassId: tablet.itemClassId,
        matchedRealm: matched,
        realmNames: tablet.realmNames,
      };
    }
  }

  for (const relic of RELIC_BASES) {
    const matched = matchTriRealm(key, folded, relic.realmNames, relic.aliases);
    if (matched !== null) {
      return {
        kind: "relic",
        canonicalEn: relic.canonicalEn,
        slug: relic.slug,
        itemClassId: relic.itemClassId,
        matchedRealm: matched,
        realmNames: relic.realmNames,
      };
    }
  }

  return null;
}

export function formatTabletOrRelicForRealm(
  canonicalOrLocal: string,
  realm: Trade2Realm,
): string | null {
  const resolved = resolveTabletOrRelicBase(canonicalOrLocal);
  return resolved !== null ? resolved.realmNames[realm] : null;
}

export function resolveTabletUnique(rawName: string): TabletUniqueEntry | null {
  const key = normalizeLookupKey(rawName);
  if (key.length === 0) {
    return null;
  }
  const folded = foldHan(key).toLowerCase();
  for (const unique of TABLET_UNIQUES) {
    if (matchTriRealm(key, folded, unique.realmNames, []) !== null) {
      return unique;
    }
  }
  return null;
}

export function buildTabletRelicZhToEnMap(): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLET_BASES) {
    out[t.realmNames.tw] = t.canonicalEn;
    out[t.realmNames.cn] = t.canonicalEn;
    for (const alias of t.legacyAliases) {
      out[alias] = t.canonicalEn;
    }
  }
  for (const r of RELIC_BASES) {
    out[r.realmNames.tw] = r.canonicalEn;
    out[r.realmNames.cn] = r.canonicalEn;
    for (const alias of r.aliases) {
      out[alias] = r.canonicalEn;
    }
  }
  return out;
}

export interface BaseTrapAudit {
  readonly rawBase: string;
  readonly staleBaseWarning: StaleBaseWarning | null;
  readonly poe1TrapReason: string | null;
}

/**
 * Pure audit checking legacy PoE2 `0.1` `Expert`/`Advanced` prefixes (`#34-B3`)
 * and PoE1-only base traps (`POE1_ONLY_BASES`), without throwing unless `throwOnPoe1Trap` is set.
 */
export function auditBaseItemTraps(
  rawBase: string,
  options: { readonly throwOnPoe1Trap?: boolean } = {},
): BaseTrapAudit {
  if (options.throwOnPoe1Trap === true) {
    checkPoe1BaseHallucination(rawBase);
  }
  const staleBaseWarning = detectStaleBase(rawBase);
  const low = normalizeLookupKey(rawBase);
  const folded = foldHan(low);
  const poe1TrapReason =
    ownValue(POE1_ONLY_BASES, low) ?? ownValue(POE1_ONLY_BASES, folded) ?? null;
  return { rawBase, staleBaseWarning, poe1TrapReason };
}
