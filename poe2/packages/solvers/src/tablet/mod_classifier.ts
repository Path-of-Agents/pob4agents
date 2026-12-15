// SPDX-License-Identifier: GPL-3.0-only
/**
 * Standalone EN / TW / CN Map Device Tablet affix-side classifier & hybrid line merger.
 * Aligned with PoE2 1.0 `modsview_weights.json.gz` (`*_Tablet`) and `poe2_craft_l10n.json.gz`.
 * Pure linear O(n) string matching (zero backtracking regexes, zero prototype lookups).
 */

import type { OpenSlots, ParsedTabletMod, TabletModSideConfidence } from "./types.js";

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
  "怪物群规模降低",
  "怪物群大小減少",
  "shrine",
  "strongbox",
  "神殿",
  "神龛",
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
  readonly unclassifiedModCount: number;
  readonly overflowModCount: number;
  readonly warnings: readonly string[];
  readonly hvTags: ReadonlySet<string>;
}

function hasAnyToken(low: string, tokens: readonly string[]): boolean {
  for (const tok of tokens) {
    if (low.includes(tok)) {
      return true;
    }
  }
  return false;
}

function hasChanceQualifier(low: string): boolean {
  return low.includes("chance") || low.includes("几率") || low.includes("機率");
}

function isReducedPackSizeLine(low: string): boolean {
  return (
    low.includes("reduced pack size") ||
    low.includes("怪物群规模降低") ||
    (low.includes("怪物群") && (low.includes("降低") || low.includes("減少")))
  );
}

function isWaystoneQuantityLine(low: string): boolean {
  return (
    (low.includes("quantity of waystones") && !low.includes("boss")) ||
    (low.includes("引路石数量") && !low.includes("首领")) ||
    (low.includes("換界石數量") && !low.includes("頭目"))
  );
}

function isAdditionalShrineOrStrongboxLine(low: string): boolean {
  if (hasChanceQualifier(low)) {
    return false;
  }
  return (
    low.includes("additional shrine") ||
    low.includes("additional strongbox") ||
    low.includes("额外的神龛") ||
    low.includes("额外的神殿") ||
    low.includes("额外的保险箱") ||
    (low.includes("額外") && (low.includes("神殿") || low.includes("保險箱")))
  );
}

function isAdditionalHybridPrefixAnchorLine(low: string): boolean {
  if (hasChanceQualifier(low)) {
    return false;
  }
  return (
    low.includes("additional azmeri") ||
    low.includes("additional essence") ||
    low.includes("additional rogue exile") ||
    low.includes("阿兹莫里之灵") ||
    low.includes("阿茲莫里魂靈") ||
    low.includes("额外的精华") ||
    low.includes("盗贼流放者") ||
    (low.includes("額外") && (low.includes("精髓") || low.includes("盜賊流亡者")))
  );
}

function sidesCompatible(a: "prefix" | "suffix" | null, b: "prefix" | "suffix" | null): boolean {
  return a === null || b === null || a === b;
}

/**
 * Merge adjacent lines belonging to PoE2 1.0 multi-line hybrid tablet modifiers
 * (3 two-line prefixes: Azmeri/Essence/Exile; 2 three-line suffixes: Shrine/Strongbox)
 * so each hybrid affix occupies strictly 1 slot.
 */
export function mergeHybridTabletLines(
  entries: readonly ExplicitTabletLine[],
): readonly ExplicitTabletLine[] {
  const merged: ExplicitTabletLine[] = [];
  let i = 0;
  while (i < entries.length) {
    const e0 = entries[i];
    if (e0 === undefined) {
      break;
    }
    const e1 = entries[i + 1];
    const e2 = entries[i + 2];

    // 3-line Suffix hybrids: TowerAdditionalShrine1 / TowerAdditionalStrongbox1
    if (
      e1 !== undefined &&
      e2 !== undefined &&
      sidesCompatible(e0.sideHint, e1.sideHint) &&
      sidesCompatible(e0.sideHint ?? e1.sideHint, e2.sideHint)
    ) {
      const lows = [e0.text.toLowerCase(), e1.text.toLowerCase(), e2.text.toLowerCase()];
      const hasReduced = lows.some(isReducedPackSizeLine);
      const hasWaystone = lows.some(isWaystoneQuantityLine);
      const hasTarget = lows.some(isAdditionalShrineOrStrongboxLine);
      if (hasReduced && hasWaystone && hasTarget) {
        merged.push({
          text: `${e0.text}\n${e1.text}\n${e2.text}`,
          sideHint: e0.sideHint ?? e1.sideHint ?? e2.sideHint,
        });
        i += 3;
        continue;
      }
    }

    // 2-line Prefix hybrids: TowerAdditionalAzmeriWisp1 / TowerAdditionalEssence1 / TowerAdditionalExile1
    if (e1 !== undefined && sidesCompatible(e0.sideHint, e1.sideHint)) {
      const l0 = e0.text.toLowerCase();
      const l1 = e1.text.toLowerCase();
      const isTwoLinePrefix =
        (isWaystoneQuantityLine(l0) && isAdditionalHybridPrefixAnchorLine(l1)) ||
        (isAdditionalHybridPrefixAnchorLine(l0) && isWaystoneQuantityLine(l1));
      if (isTwoLinePrefix) {
        merged.push({
          text: `${e0.text}\n${e1.text}`,
          sideHint: e0.sideHint ?? e1.sideHint,
        });
        i += 2;
        continue;
      }
    }

    merged.push(e0);
    i += 1;
  }
  return merged;
}

/**
 * Classify a single (or merged multi-line) explicit tablet modifier without the full craft mod pool.
 * Returns `"prefix"`, `"suffix"`, or `null` when unrecognized so the caller can enforce
 * slot-cap invariants instead of blindly overflowing maxPrefix/maxSuffix.
 */
export function classifyStandaloneTabletModSide(
  line: string,
  canonicalBase: string,
): "prefix" | "suffix" | null {
  const low = line.toLowerCase();
  if (low.includes("\n")) {
    if (isReducedPackSizeLine(low) || isAdditionalShrineOrStrongboxLine(low)) {
      return "suffix";
    }
    if (isWaystoneQuantityLine(low) && isAdditionalHybridPrefixAnchorLine(low)) {
      return "prefix";
    }
  }
  if (hasAnyToken(low, DEFINITE_SUFFIX_TOKENS) || isReducedPackSizeLine(low)) {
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

interface PendingModRecord {
  readonly text: string;
  readonly tag: string | null;
  slot: "prefix" | "suffix" | "unique" | "unclassified" | null;
  sideConfidence: TabletModSideConfidence;
}

/**
 * Classify explicit tablet lines with optional authoritative craft-pool sides,
 * strictly preserving Magic (1P+1S) and Rare (2P+2S) open-slot invariants
 * (`prefixCount <= maxPrefix`, `suffixCount <= maxSuffix`,
 * `prefixCount + openPrefix === maxPrefix`, `suffixCount + openSuffix === maxSuffix`).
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
  const records: PendingModRecord[] = [];
  let prefixCount = 0;
  let suffixCount = 0;
  let unclassifiedModCount = 0;
  let overflowModCount = 0;

  // Pass 1: Assign deterministically recognized mods within strict slot caps.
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
    } else if (!isReducedPackSizeLine(ln.toLowerCase())) {
      for (const [hvName, hvPat] of HIGH_VALUE_PATTERNS) {
        if (hvPat.test(ln)) {
          tag = hvName;
          hvTags.add(hvName);
          break;
        }
      }
    }

    if (rarity === "Unique") {
      records.push({ text: ln, tag, slot: "unique", sideConfidence: "authoritative" });
      continue;
    }

    const authoritative = resolveAffixSide?.(ln, idx) ?? null;
    const determined =
      authoritative ?? entry.sideHint ?? classifyStandaloneTabletModSide(ln, canonicalBase);
    const confidence: TabletModSideConfidence =
      authoritative !== null || entry.sideHint !== null
        ? "authoritative"
        : determined !== null
          ? "heuristic"
          : "unclassified";

    if (determined === "prefix") {
      if (prefixCount < maxPrefix) {
        prefixCount += 1;
        records.push({ text: ln, tag, slot: "prefix", sideConfidence: confidence });
      } else {
        overflowModCount += 1;
        records.push({ text: ln, tag, slot: "unclassified", sideConfidence: confidence });
      }
    } else if (determined === "suffix") {
      if (suffixCount < maxSuffix) {
        suffixCount += 1;
        records.push({ text: ln, tag, slot: "suffix", sideConfidence: confidence });
      } else {
        overflowModCount += 1;
        records.push({ text: ln, tag, slot: "unclassified", sideConfidence: confidence });
      }
    } else {
      records.push({ text: ln, tag, slot: null, sideConfidence: "unclassified" });
    }
  }

  // Pass 2: Assign unclassified lines prefix-first (aligned with craft/inspector.ts) into open slots;
  // never overflow maxPrefix / maxSuffix when no open slots remain.
  const mods: ParsedTabletMod[] = [];
  let assignedUnclassifiedCount = 0;
  for (const rec of records) {
    let slot = rec.slot;
    if (slot === null) {
      unclassifiedModCount += 1;
      if (prefixCount < maxPrefix) {
        slot = "prefix";
        prefixCount += 1;
        assignedUnclassifiedCount += 1;
      } else if (suffixCount < maxSuffix) {
        slot = "suffix";
        suffixCount += 1;
        assignedUnclassifiedCount += 1;
      } else {
        slot = "unclassified";
        overflowModCount += 1;
      }
    }
    mods.push({
      text: rec.text,
      slot,
      sideConfidence: rec.sideConfidence,
      highValue: rec.tag !== null,
      tag: rec.tag,
    });
  }

  const warnings: string[] = [];
  if (assignedUnclassifiedCount > 0) {
    warnings.push(
      `[tablet-unclassified] ${assignedUnclassifiedCount} explicit modifier(s) could not be matched to the tablet mod pool and were assigned prefix-first to open slot(s); verify affix sides before crafting.`,
    );
  }
  if (overflowModCount > 0) {
    warnings.push(
      `[tablet-slot-overflow] ${overflowModCount} explicit modifier(s) exceeded ${rarity} tablet slot caps (${maxPrefix}P+${maxSuffix}S) and were kept as unclassified without overflowing prefixCount/suffixCount.`,
    );
  }

  const openPrefix = maxPrefix - prefixCount;
  const openSuffix = maxSuffix - suffixCount;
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
    unclassifiedModCount,
    overflowModCount,
    warnings,
    hvTags,
  };
}
