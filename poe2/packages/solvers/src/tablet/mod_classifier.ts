// SPDX-License-Identifier: GPL-3.0-only
/**
 * Standalone EN / TW / CN Map Device Tablet affix-side classifier.
 * Aligned with PoE2 1.0 `modsview_weights.json.gz` (`*_Tablet`) and `poe2_craft_l10n.json.gz`.
 * Pure linear O(n) string matching (zero backtracking regexes, zero prototype lookups).
 */

const DEFINITE_SUFFIX_TOKENS: readonly string[] = [
  // Chance-based mods (none of the 13 PoE2 1.0 tablet prefixes contain chance / 几率 / 機率)
  "chance",
  "几率",
  "機率",
  // Generic & boss suffix mods
  "additional random modifier",
  "额外的随机词缀",
  "額外隨機詞綴",
  "額外詞綴",
  "额外词缀",
  "additional rare modifier",
  "额外具有",
  "額外具有",
  "dropped by map bosses",
  "map bosses grant",
  "地图首领",
  "地圖頭目",
  "quantity of waystones",
  "引路石数量",
  "換界石數量",
  "reduced pack size",
  "shrine",
  "strongbox",
  "神殿",
  "保险箱",
  "保險箱",
  // League-specific suffix mods (Breach, Ritual, Abyss, Delirium, Expedition, Vaal Beacon)
  "ritual altar",
  "ritual favour",
  "tribute",
  "驱灵祭坛",
  "祭祀神壇",
  "贡品",
  "貢禮",
  "恩典",
  "恩惠",
  "omen",
  "预兆",
  "徵兆",
  "breach",
  "wombgift",
  "hiveblood",
  "裂隙",
  "裂痕",
  "孕育赠礼",
  "胎贈",
  "虫巢之血",
  "巢裔之血",
  "abyss",
  "desecrat",
  "深渊",
  "深淵",
  "渎灵",
  "褻瀆",
  "delirium",
  "simulacrum",
  "惊悸迷雾",
  "譫妄",
  "拟像",
  "幻像",
  "破溃之镜",
  "破碎之鏡",
  "expedition",
  "runic",
  "logbook",
  "verisium",
  "先祖秘藏",
  "探險",
  "符文怪物",
  "日志",
  "日誌",
  "维金",
  "維里西姆",
  "vaal beacon",
  "瓦尔灯塔",
  "瓦爾烽塔",
] as const;

const DEFINITE_PREFIX_TOKENS: readonly string[] = [
  // 1. Monsters have (10-15)% increased Effectiveness
  "increased effectiveness",
  "怪物的效用",
  "怪物的效能",
  "怪物的强度提高",
  // 2. (8-12)% increased Rarity of Items found in Map
  "increased rarity of items",
  "物品稀有度",
  "物品的稀有度",
  // 3. (5-7)% increased Pack Size in Map
  "increased pack size",
  "怪物群大小",
  "怪物群规模",
  // 4. Map has (30-40)% increased Magic Monsters
  "increased magic monsters",
  "魔法怪物",
  // 5. Map has (25-35)% increased number of Rare Monsters
  "increased number of rare monsters",
  "稀有怪物數量",
  "稀有怪物数量",
  // 6. Map has (15-20)% increased Monster Rarity
  "increased monster rarity",
  "怪物稀有度",
  // 7. (25-35)% increased Gold found in Map
  "increased gold found",
  "金幣的掉落量",
  "金币数量",
  "金幣數量",
  "找到的金币",
  "獲取的金幣",
  // 8. (12-18)% increased Experience gain in Map
  "increased experience gain",
  "經驗獲得",
  "經驗量",
  "經驗獲取",
  "经验值",
  "经验获取",
  // 9. Map contains (2-3) additional Rare Chests
  "additional rare chest",
  "稀有宝箱",
  "稀有寶箱",
  "稀有箱子",
  // 10. Map contains 1 additional Summoning Circles
  "additional summoning circle",
  "召唤法阵",
  "召喚法陣",
  // 11. Map is inhabited by 1 additional Rogue Exiles
  "additional rogue exile",
  "盗贼流放者",
  "盜賊流亡者",
] as const;

const NON_OVERSEER_PREFIX_TOKENS: readonly string[] = [
  // On non-Overseer tablets these are Prefixes; Overseer also has boss-linked Suffix variants.
  "additional essence",
  "additional azmeri",
  "额外的精华",
  "阿兹莫里之灵",
  "阿茲莫里魂靈",
] as const;

function hasAnyToken(low: string, tokens: readonly string[]): boolean {
  for (const tok of tokens) {
    if (low.includes(tok)) {
      return true;
    }
  }
  return false;
}

/**
 * Classify a single explicit tablet modifier line without the full craft mod pool.
 * Returns `"prefix"`, `"suffix"`, or `null` when unrecognized so the caller can enforce
 * slot-cap invariants instead of blindly defaulting every unknown line to suffix.
 */
export function classifyStandaloneTabletModSide(
  line: string,
  canonicalBase: string,
): "prefix" | "suffix" | null {
  const low = line.toLowerCase();
  if (hasAnyToken(low, DEFINITE_SUFFIX_TOKENS)) {
    return "suffix";
  }
  if (hasAnyToken(low, DEFINITE_PREFIX_TOKENS)) {
    return "prefix";
  }
  if (canonicalBase !== "Overseer Tablet") {
    if (hasAnyToken(low, NON_OVERSEER_PREFIX_TOKENS)) {
      return "prefix";
    }
    if (low.includes("額外") && low.includes("精髓")) {
      return "prefix";
    }
  }
  return null;
}

import type { OpenSlots, ParsedTabletMod } from "./types.js";

const HIGH_VALUE_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["random_mods", /additional random modifier|額外.*詞綴|额外的随机词缀/i],
  ["pack_size", /increased pack size|怪物群大小|怪物群规模/i],
  ["wombgifts", /wombgift|胎贈|孕育赠礼/i],
  ["hiveblood", /hiveblood|巢裔之血|虫巢之血/i],
  ["ritual_reroll", /reroll.*favour|重骰恩|重置恩典/i],
  ["ritual_omen", /omen|徵兆|预兆/i],
  ["abyss_extra", /additional abyss|額外.*深淵|额外.*深渊|desecrat|褻瀆|渎灵/i],
  ["delirium_core", /pauses the delirium|simulacrum splinter|幻像斷片|拟像裂片/i],
  ["expedition_core", /duplicate runic|logbook|verisium|維里西姆|维金/i],
  ["boss_core", /dropped by map bosses|地圖頭目掉落|地图首领掉落/i],
  ["temple_core", /additional crystal|vaal beacon|瓦爾烽塔|瓦尔灯塔/i],
  ["experience", /increased experience gain|經驗獲得|經驗量|经验值/i],
];

export interface ExplicitTabletLine {
  readonly text: string;
  readonly sideHint: "prefix" | "suffix" | null;
}

export type TabletAffixSideResolver = (
  modLine: string,
  index: number,
) => "prefix" | "suffix" | null;

export interface ClassifiedTabletMods {
  readonly mods: readonly ParsedTabletMod[];
  readonly prefixCount: number;
  readonly suffixCount: number;
  readonly openSlots: OpenSlots;
  readonly hvTags: ReadonlySet<string>;
}

/**
 * True when a tablet explicit line is the generic Monster Effectiveness prefix
 * (excluding Breach / Abyss league-specific effectiveness suffixes).
 */
export function isGenericMonsterEffectivenessMod(line: string): boolean {
  const low = line.toLowerCase();
  if (
    low.includes("breach") ||
    low.includes("abyss") ||
    low.includes("裂隙") ||
    low.includes("裂痕") ||
    low.includes("深渊") ||
    low.includes("深淵")
  ) {
    return false;
  }
  return (
    (low.includes("monsters have") && low.includes("increased effectiveness")) ||
    low.includes("怪物的效用") ||
    low.includes("怪物的效能") ||
    low.includes("怪物的强度提高")
  );
}

/**
 * Classify explicit tablet lines with optional authoritative craft-pool sides,
 * enforcing Magic (1P+1S) and Rare (2P+2S) open-slot invariants for unrecognized mods.
 */
export function classifyExplicitTabletMods(params: {
  readonly explicitEntries: readonly ExplicitTabletLine[];
  readonly rarity: string;
  readonly canonicalBase: string;
  readonly resolveAffixSide?: TabletAffixSideResolver | undefined;
}): ClassifiedTabletMods {
  const { explicitEntries, rarity, canonicalBase, resolveAffixSide } = params;
  const maxPrefix = rarity === "Magic" ? 1 : rarity === "Rare" ? 2 : 0;
  const maxSuffix = rarity === "Magic" ? 1 : rarity === "Rare" ? 2 : 0;

  const hvTags = new Set<string>();
  const resolvedSlots: Array<"prefix" | "suffix" | "unique" | null> = [];
  const resolvedTags: Array<string | null> = [];
  let prefixCount = 0;
  let suffixCount = 0;

  for (let idx = 0; idx < explicitEntries.length; idx += 1) {
    const entry = explicitEntries[idx];
    if (entry === undefined) {
      continue;
    }
    const ln = entry.text;
    let tag: string | null = null;
    if (isGenericMonsterEffectivenessMod(ln)) {
      tag = "effectiveness";
      hvTags.add("effectiveness");
    } else {
      for (const [hvName, hvPat] of HIGH_VALUE_PATTERNS) {
        if (hvPat.test(ln)) {
          tag = hvName;
          hvTags.add(hvName);
          break;
        }
      }
    }
    resolvedTags.push(tag);

    if (rarity === "Unique") {
      resolvedSlots.push("unique");
      continue;
    }
    const authoritative = resolveAffixSide?.(ln, idx) ?? null;
    const determined =
      authoritative ?? entry.sideHint ?? classifyStandaloneTabletModSide(ln, canonicalBase);
    if (determined === "prefix") {
      prefixCount += 1;
      resolvedSlots.push("prefix");
    } else if (determined === "suffix") {
      suffixCount += 1;
      resolvedSlots.push("suffix");
    } else {
      resolvedSlots.push(null);
    }
  }

  const mods: ParsedTabletMod[] = [];
  for (let idx = 0; idx < explicitEntries.length; idx += 1) {
    const entry = explicitEntries[idx];
    if (entry === undefined) {
      continue;
    }
    let slot = resolvedSlots[idx] ?? null;
    if (slot === null) {
      if (suffixCount < maxSuffix) {
        slot = "suffix";
        suffixCount += 1;
      } else if (prefixCount < maxPrefix) {
        slot = "prefix";
        prefixCount += 1;
      } else {
        slot = "suffix";
        suffixCount += 1;
      }
    }
    const tag = resolvedTags[idx] ?? null;
    mods.push({ text: entry.text, slot, highValue: tag !== null, tag });
  }

  const openPrefix = Math.max(0, maxPrefix - prefixCount);
  const openSuffix = Math.max(0, maxSuffix - suffixCount);
  return {
    mods,
    prefixCount,
    suffixCount,
    openSlots: {
      maxPrefix,
      maxSuffix,
      openPrefix,
      openSuffix,
      summary: `${maxPrefix}P+${maxSuffix}S`,
    },
    hvTags,
  };
}
