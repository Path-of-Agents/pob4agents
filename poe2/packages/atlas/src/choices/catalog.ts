// SPDX-License-Identifier: GPL-3.0-only

/**
 * Declarative economic specs for Atlas 1.0 `variantEffects` multi-choice nodes.
 *
 * Strictly distinguishes:
 * - `conversion`: explicit probability/opportunity-cost currency transformation (computes exact
 *   net delta per drop/trigger and flags negative-EV traps with red-card pitfalls).
 * - `basket`: scale-invariant live-price ranking across an option's verified CX item pool
 *   (no fabricated drop rates — compares live unit/basket prices directly).
 * - `structural`: mechanical/QOL/non-CX option (transparently preserved without fake EV).
 */

export type ChoiceOptionRule =
  | {
      readonly kind: "conversion";
      readonly probability: number;
      readonly fromKey: string;
      readonly toKey: string;
      readonly unitLabelCn: string;
      readonly unitLabelEn: string;
    }
  | {
      readonly kind: "tier_upgrade";
      readonly probability: number;
      readonly pairs: ReadonlyArray<readonly [string, string]>;
      readonly unitLabelCn: string;
      readonly unitLabelEn: string;
    }
  | {
      readonly kind: "opportunity_cost";
      readonly costKey: string;
      readonly quantity: number;
      readonly noteCn: string;
      readonly noteEn: string;
    }
  | {
      readonly kind: "bonus_drop";
      readonly probability: number;
      readonly dropKey: string;
      readonly unitLabelCn: string;
      readonly unitLabelEn: string;
    }
  | {
      readonly kind: "basket";
      readonly itemKeys?: readonly string[] | undefined;
      readonly categories?: readonly string[] | undefined;
      readonly topN?: number | undefined;
      readonly noteCn?: string | undefined;
      readonly noteEn?: string | undefined;
    }
  | {
      readonly kind: "structural";
      readonly noteCn?: string | undefined;
      readonly noteEn?: string | undefined;
    };

export type ChoiceNodeEvaluationMode =
  | "currency_conversion"
  | "scale_invariant_price"
  | "opportunity_cost"
  | "structural";

export interface ChoiceNodeSpec {
  readonly nodeId: number;
  readonly mode: ChoiceNodeEvaluationMode;
  readonly summaryCn: string;
  readonly summaryEn: string;
  readonly effects: Readonly<Record<number, ChoiceOptionRule>>;
}

export const ECONOMIC_CHOICE_NODE_SPECS: readonly ChoiceNodeSpec[] = [
  // [49430] Swamp Mastery / 沼泽专精
  {
    nodeId: 49430,
    mode: "currency_conversion",
    summaryCn: "混沌石↔崇高石掉落转化净值（实时汇率下负期望自动标红避坑）",
    summaryEn: "Chaos <-> Exalted currency conversion net delta (flags negative-EV trap)",
    effects: {
      12379: {
        kind: "conversion",
        probability: 0.3,
        fromKey: "chaos_orb",
        toKey: "exalted_orb",
        unitLabelCn: "每颗混沌石掉落",
        unitLabelEn: "per Chaos Orb drop",
      },
      60555: {
        kind: "conversion",
        probability: 0.15,
        fromKey: "exalted_orb",
        toKey: "chaos_orb",
        unitLabelCn: "每颗崇高石掉落",
        unitLabelEn: "per Exalted Orb drop",
      },
      43214: {
        kind: "structural",
        noteCn: "结构增益：+8% 怪物群落规模（无通货转换损耗）",
        noteEn: "Structural: +8% Pack Size (no currency conversion)",
      },
    },
  },
  // [54111] Desert Mastery / 沙漠专精
  {
    nodeId: 54111,
    mode: "currency_conversion",
    summaryCn: "富豪石↔点金石掉落转化净值（负期望自动标红避坑）",
    summaryEn: "Regal <-> Alchemy currency conversion net delta (flags negative-EV trap)",
    effects: {
      2700: {
        kind: "conversion",
        probability: 0.2,
        fromKey: "regal_orb",
        toKey: "orb_of_alchemy",
        unitLabelCn: "每颗基础富豪石掉落",
        unitLabelEn: "per base Regal Orb drop",
      },
      57465: {
        kind: "conversion",
        probability: 0.2,
        fromKey: "orb_of_alchemy",
        toKey: "regal_orb",
        unitLabelCn: "每颗点金石掉落",
        unitLabelEn: "per Alchemy Orb drop",
      },
      61101: {
        kind: "structural",
        noteCn: "结构增益：+10% 怪物效能",
        noteEn: "Structural: +10% Monster Effectiveness",
      },
    },
  },
  // [717] Grass Mastery / 草原专精
  {
    nodeId: 717,
    mode: "currency_conversion",
    summaryCn: "基础→高级 vs 高级→完美通货升阶净值（按核心通货实时价差对比）",
    summaryEn: "Basic->Greater vs Greater->Perfect currency upgrade spread",
    effects: {
      51371: {
        kind: "tier_upgrade",
        probability: 0.12,
        pairs: [
          ["exalted_orb", "greater_exalted_orb"],
          ["chaos_orb", "greater_chaos_orb"],
          ["regal_orb", "greater_regal_orb"],
          ["orb_of_transmutation", "greater_orb_of_transmutation"],
          ["orb_of_augmentation", "greater_orb_of_augmentation"],
        ],
        unitLabelCn: "每次基础通货触发均摊（5种主力通货等权参考）",
        unitLabelEn: "equal-weight avg across 5 core basic->greater tiers",
      },
      65034: {
        kind: "tier_upgrade",
        probability: 0.06,
        pairs: [
          ["greater_exalted_orb", "perfect_exalted_orb"],
          ["greater_chaos_orb", "perfect_chaos_orb"],
          ["greater_regal_orb", "perfect_regal_orb"],
        ],
        unitLabelCn: "每次高级通货触发均摊（3种主力通货等权参考；基础基数更低）",
        unitLabelEn: "equal-weight avg across 3 core greater->perfect tiers (rarer base drop)",
      },
      37073: {
        kind: "structural",
        noteCn: "结构增益：+20% 怪物效能",
        noteEn: "Structural: +20% Monster Effectiveness",
      },
    },
  },
  // [63846] Tear Open the Rift / 撕开裂隙
  {
    nodeId: 63846,
    mode: "opportunity_cost",
    summaryCn: "揭示裂隙要塞额外消耗1颗裂隙石的实时机会成本与回本线",
    summaryEn: "Opportunity cost of consuming an extra Breachstone on reveal",
    effects: {
      63198: {
        kind: "opportunity_cost",
        costKey: "breachstone",
        quantity: 1,
        noteCn: "每次揭示额外消耗1颗裂隙石；若揭示K张图，每图须净增 > 裂隙石价/K 才回本",
        noteEn:
          "Consumes 1 extra Breachstone; break-even requires > price/K net gain across K maps",
      },
      22696: {
        kind: "structural",
        noteCn: "零额外裂隙石成本（仅给单张揭示地图添加词缀）",
        noteEn: "Zero extra Breachstone cost (adds modifier to one revealed map)",
      },
    },
  },
  // [26988] Crystalline Patterns / 水晶纹样 (7选1 精华定向)
  {
    nodeId: 26988,
    mode: "scale_invariant_price",
    summaryCn: "7选1 高级/完美精华 +150% 定向掉落（尺度不变实时物价排序）",
    summaryEn: "7-way Greater/Perfect Essence targeting (+150% chance, scale-invariant ranking)",
    effects: {
      3847: {
        kind: "basket",
        itemKeys: ["greater_essence_of_battle", "perfect_essence_of_battle"],
      },
      61637: {
        kind: "basket",
        itemKeys: ["greater_essence_of_sorcery", "perfect_essence_of_sorcery"],
      },
      6806: {
        kind: "basket",
        itemKeys: [
          "greater_essence_of_haste",
          "perfect_essence_of_haste",
          "greater_essence_of_alacrity",
          "perfect_essence_of_alacrity",
        ],
      },
      41202: {
        kind: "basket",
        itemKeys: ["greater_essence_of_the_infinite", "perfect_essence_of_the_infinite"],
      },
      26213: {
        kind: "basket",
        itemKeys: ["greater_essence_of_seeking", "perfect_essence_of_seeking"],
      },
      47094: {
        kind: "basket",
        itemKeys: ["greater_essence_of_opulence", "perfect_essence_of_opulence"],
      },
      21630: {
        kind: "basket",
        itemKeys: ["greater_essence_of_command", "perfect_essence_of_command"],
      },
    },
  },
  // [63810] Essence Dowsing / 精华探源 (8选1 精华定向)
  {
    nodeId: 63810,
    mode: "scale_invariant_price",
    summaryCn: "8选1 高级/完美精华 +150% 定向掉落（尺度不变实时物价排序）",
    summaryEn: "8-way Greater/Perfect Essence targeting (+150% chance, scale-invariant ranking)",
    effects: {
      44036: {
        kind: "basket",
        itemKeys: ["greater_essence_of_the_body", "perfect_essence_of_the_body"],
      },
      19189: {
        kind: "basket",
        itemKeys: ["greater_essence_of_the_mind", "perfect_essence_of_the_mind"],
      },
      25867: {
        kind: "basket",
        itemKeys: ["greater_essence_of_enhancement", "perfect_essence_of_enhancement"],
      },
      40217: {
        kind: "basket",
        itemKeys: ["greater_essence_of_abrasion", "perfect_essence_of_abrasion"],
      },
      19943: {
        kind: "basket",
        itemKeys: [
          "greater_essence_of_flames",
          "perfect_essence_of_flames",
          "greater_essence_of_insulation",
          "perfect_essence_of_insulation",
        ],
      },
      20541: {
        kind: "basket",
        itemKeys: [
          "greater_essence_of_ice",
          "perfect_essence_of_ice",
          "greater_essence_of_thawing",
          "perfect_essence_of_thawing",
        ],
      },
      11305: {
        kind: "basket",
        itemKeys: [
          "greater_essence_of_electricity",
          "perfect_essence_of_electricity",
          "greater_essence_of_grounding",
          "perfect_essence_of_grounding",
        ],
      },
      46407: { kind: "basket", itemKeys: ["greater_essence_of_ruin", "perfect_essence_of_ruin"] },
    },
  },
  // [4871] Breeding Program / 繁育计划 (裂隙孕育赠礼 4选1)
  {
    nodeId: 4871,
    mode: "scale_invariant_price",
    summaryCn: "裂隙孕育赠礼 4选1（关联各孕囊核心可交易裂隙通货/催化剂参考价）",
    summaryEn: "Breach Wombgift 4-way focus (referenced against core tradable Breach outputs)",
    effects: {
      52600: {
        kind: "basket",
        itemKeys: ["breachlord_sac", "breachstone", "essence_of_the_breach", "breach_splinter"],
        noteCn: "通货孕囊核心产出（含裂隙领主圣器/裂隙石/裂隙精华）",
        noteEn: "Currency Womb outputs (Breachlord Sac / Breachstone / Essence of the Breach)",
      },
      52614: {
        kind: "basket",
        itemKeys: [
          "refined_reaver_catalyst",
          "refined_chayulas_catalyst",
          "refined_flesh_catalyst",
          "refined_neural_catalyst",
        ],
        noteCn: "项链孕囊关联精炼催化剂参考池",
        noteEn: "Amulet Womb reference refined catalysts",
      },
      57255: {
        kind: "basket",
        itemKeys: [
          "refined_carapace_catalyst",
          "refined_skittering_catalyst",
          "refined_sibilant_catalyst",
          "refined_adaptive_catalyst",
        ],
        noteCn: "腰带孕囊关联精炼催化剂参考池",
        noteEn: "Belt Womb reference refined catalysts",
      },
      48081: {
        kind: "basket",
        itemKeys: [
          "refined_tuls_catalyst",
          "refined_eshs_catalyst",
          "refined_xophs_catalyst",
          "refined_uul_netols_catalyst",
        ],
        noteCn: "戒指孕囊关联精炼催化剂参考池",
        noteEn: "Ring Womb reference refined catalysts",
      },
    },
  },
  // [25524] Vile Treasures / 污秽宝藏 (深渊 3选1)
  {
    nodeId: 25524,
    mode: "scale_invariant_price",
    summaryCn: "深渊宝藏 3选1：深渊之眼/深渊通货 vs 预兆 vs 血脉辅助（按各自 TOP 实时价参考）",
    summaryEn:
      "Abyss Vile Treasures 3-way: Abyssal vs Omens vs Lineage Supports (top-basket price)",
    effects: {
      48280: {
        kind: "basket",
        itemKeys: ["amanamus_gaze", "kurgals_gaze", "tecrods_gaze", "ulamans_gaze"],
        noteCn: "深渊之眼（四派系凝视）参考价",
        noteEn: "Abyssal Eyes (Gaze pool) live price reference",
      },
      40536: {
        kind: "basket",
        itemKeys: [
          "omen_of_the_sovereign",
          "omen_of_the_liege",
          "omen_of_the_blackblooded",
          "omen_of_abyssal_echoes",
        ],
        noteCn: "深渊预兆核心池实时价",
        noteEn: "Abyssal Omen core pool live prices",
      },
      30697: {
        kind: "basket",
        categories: ["LineageSupportGems"],
        topN: 8,
        noteCn: "血脉辅助 TOP 8 实时价参考",
        noteEn: "Top 8 Lineage Support Gems live price reference",
      },
    },
  },
  // [965] Balance of Power / 力量平衡 (深渊派系 4选1)
  {
    nodeId: 965,
    mode: "scale_invariant_price",
    summaryCn: "深渊派系 4选1（阿曼娜姆 / 古加尔 / 乌拉曼 对应凝视与派系预兆实时价）",
    summaryEn: "Abyss Faction 4-way focus (Amanamu / Kurgal / Ulaman faction drops)",
    effects: {
      32839: {
        kind: "basket",
        itemKeys: ["amanamus_gaze", "amanamus_tithe", "omen_of_the_sovereign"],
      },
      18704: {
        kind: "basket",
        itemKeys: ["kurgals_gaze", "kurgals_leash", "omen_of_the_blackblooded"],
      },
      21135: {
        kind: "basket",
        itemKeys: ["ulamans_gaze", "omen_of_the_liege"],
      },
      1259: {
        kind: "structural",
        noteCn: "随机任意派系（无定向偏置）",
        noteEn: "Any Faction (no targeted bias)",
      },
    },
  },
  // [6151] Atziri's Assets / 阿兹里资产 (穿越神庙 4选1)
  {
    nodeId: 6151,
    mode: "scale_invariant_price",
    summaryCn: "穿越神庙 4选1：神庙通货池实时价参考（暗金/勋章属非通货行物品）",
    summaryEn: "Atziri's Assets 4-way: Temple Currency CX pool vs non-CX uniques/medallions",
    effects: {
      18647: {
        kind: "basket",
        categories: ["Vaal"],
        topN: 8,
        noteCn: "神庙/瓦尔通货 TOP 8 实时价参考",
        noteEn: "Top 8 Vaal/Temple Currency live price reference",
      },
      39372: {
        kind: "structural",
        noteCn: "瓦尔暗金装备（非通货行物品，按装备市集单查）",
        noteEn: "Vaal Unique item (non-CX item)",
      },
      51460: {
        kind: "structural",
        noteCn: "神庙勋章（非通货行物品）",
        noteEn: "Temple Medallion (non-CX item)",
      },
      49129: {
        kind: "structural",
        noteCn: "20% 额外阿兹里暗金（非通货行物品）",
        noteEn: "20% chance of extra Atziri Unique (non-CX item)",
      },
    },
  },
  // [5401] Forest Mastery / 森林专精 (3选1)
  {
    nodeId: 5401,
    mode: "scale_invariant_price",
    summaryCn: "森林专精 3选1：未切割高级宝石 vs 血脉辅助 vs +18% 稀有怪",
    summaryEn: "Forest Mastery 3-way: Uncut Gems vs Lineage Supports vs +18% Rare Monsters",
    effects: {
      28410: {
        kind: "basket",
        itemKeys: ["uncut_skill_gem_level_20", "uncut_spirit_gem_level_20"],
        noteCn: "20级未切割技能/精魂宝石实时价参考",
        noteEn: "Level 20 Uncut Skill/Spirit Gem live price reference",
      },
      56681: {
        kind: "basket",
        categories: ["LineageSupportGems"],
        topN: 8,
        noteCn: "血脉辅助 TOP 8 实时价参考",
        noteEn: "Top 8 Lineage Support Gems live price reference",
      },
      58023: {
        kind: "structural",
        noteCn: "结构增益：+18% 稀有怪物数量",
        noteEn: "Structural: +18% Rare Monsters",
      },
    },
  },
  // [35272] Gift of the Cleansed / 净土馈赠 (3选1)
  {
    nodeId: 35272,
    mode: "currency_conversion",
    summaryCn: "净土馈赠 3选1：召唤法阵Boss额外5%掉破溃宝珠精确单次期望 vs 神殿/阿兹米里精魂",
    summaryEn: "Gift of the Cleansed 3-way: 5% Fracturing Orb exact bonus vs Shrine/Azmeri Spirit",
    effects: {
      38874: {
        kind: "bonus_drop",
        probability: 0.05,
        dropKey: "fracturing_orb",
        unitLabelCn: "每次含额外词缀的召唤法阵Boss击杀",
        unitLabelEn: "per Summoning Circle Boss with additional modifier",
      },
      24057: {
        kind: "structural",
        noteCn: "结构增益：神殿出现率与增益效果提升",
        noteEn: "Structural: Shrine chance & buff effect",
      },
      10498: {
        kind: "structural",
        noteCn: "结构增益：阿兹米里精魂出现率与赋能提升",
        noteEn: "Structural: Azmeri Spirit chance & empowerment",
      },
    },
  },
  // [39795] Mountain Mastery / 山地专精 (3选1)
  {
    nodeId: 39795,
    mode: "scale_invariant_price",
    summaryCn: "山地专精 3选1：+60% 符文数量（实时符文高价池参考）vs +60% 碑牌 vs +8% 稀有度",
    summaryEn: "Mountain Mastery 3-way: +60% Runes (top Rune prices) vs +60% Tablets vs +8% Rarity",
    effects: {
      45476: {
        kind: "basket",
        categories: ["Runes"],
        topN: 8,
        noteCn: "符文/灵核 TOP 8 实时价参考",
        noteEn: "Top 8 Runes/Soul Cores live price reference",
      },
      33167: {
        kind: "structural",
        noteCn: "+60% 碑牌数量（碑牌属非通货行物品）",
        noteEn: "+60% Tablet Quantity (non-CX item)",
      },
      24529: {
        kind: "structural",
        noteCn: "结构增益：+8% 物品稀有度",
        noteEn: "Structural: +8% Item Rarity",
      },
    },
  },
] as const;
