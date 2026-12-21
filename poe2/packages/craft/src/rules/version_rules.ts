// SPDX-License-Identifier: GPL-3.0-only
/**
 * Centralized versioned crafting rules table for PoE2 (Owner Ruling 3-4).
 * Consolidates currency minimum mod-level floors (`35/44/50/70`), bone ilvl floors/caps,
 * single-item `Crafted` / `Desecrated` mod caps, PoE2 1.0 quality / Fracturing Orb / alloy /
 * flux / spell-gear / gloves rules, and disabled legacy currencies into one Pure Isomorphic
 * config module (`0 node:*`, `0 any`).
 */
import { MAX_ITEM_QUALITY } from "@pob4agents/schema";

export interface TieredOrbFloors {
  readonly base: number;
  readonly greater: number;
  readonly perfect: number;
}

export interface BoneLevelFloors {
  readonly gnawed: number;
  readonly preserved: number;
  readonly ancient: number;
}

export interface SingleItemModCaps {
  readonly maxCrafted: number;
  readonly maxDesecrated: number;
  /** Legacy alias kept for compatibility; matches `fractureMinFracturableMods`. */
  readonly fractureMinMods: number;
  /** PoE2 1.0: Fracturing Orb requires >= 4 fracturable explicit mods (Desecrated excluded). */
  readonly fractureMinFracturableMods: number;
  /** PoE2 1.0: Desecrated modifiers cannot be fractured and do not count toward the 4-mod gate. */
  readonly desecratedFracturable: boolean;
}

export interface ItemQualityCaps {
  /** PoE2 1.0: Hard cap on quality on the item itself (external sources like Gemling excluded). */
  readonly onItemHardCap: number;
  /** Hard cap on item quality prior to PoE2 1.0. */
  readonly previousHardCap: number;
  /** PoE2 1.0: Essence of the Breach applies +20% to Maximum Quality as a Fractured Modifier. */
  readonly breachEssenceFracturedMaxQualityBonus: number;
}

export interface Craft10RuleNotes {
  /** PoE2 1.0: Reforging Bench renamed to Forgemaster's Bench ("锻造大师工作台"). */
  readonly benchNameEn: string;
  readonly benchNameZh: string;
  readonly itemQualityHardCap: string;
  readonly essenceOfTheBreach: string;
  readonly celestialAlloyMartialWeapons: string;
  readonly swiftAlloyBelts: string;
  readonly elementalFluxes: string;
  readonly crystallisationOmenAlloys: string;
  readonly liquidContemptJewels: string;
  readonly spellGearGemLevels: string;
  readonly spellGearMoreDamage: string;
  readonly martialWeaponLocalCrit: string;
  readonly glovesCritSwap: string;
}

export interface DisabledCraftingCurrencyRule {
  readonly leverId: string;
  readonly name: string;
  readonly category: string;
  readonly removedInPatch: string;
  readonly reason: string;
  readonly alternative: string;
}

export interface CraftVersionRules {
  /** Asset weight bundle patch lock (PoE2 1.0.0). */
  readonly patch: string;
  /** Live crafting mechanics rule set version. */
  readonly rulesPatch: string;
  readonly currencyMinModLevelFloors: {
    readonly transmutation: TieredOrbFloors;
    readonly augmentation: TieredOrbFloors;
    readonly regal: TieredOrbFloors;
    readonly exalted: TieredOrbFloors;
    readonly chaos: TieredOrbFloors;
    readonly alchemy: { readonly base: number };
    readonly bone: BoneLevelFloors;
  };
  readonly boneMaxItemLevels: {
    readonly gnawed: number;
  };
  readonly singleItemModCaps: SingleItemModCaps;
  readonly itemQualityCaps: ItemQualityCaps;
  readonly patch10Notes: Craft10RuleNotes;
  readonly disabledLegacyCurrencies: Readonly<Record<string, DisabledCraftingCurrencyRule>>;
}

export const JAWBONE_SLUGS: ReadonlySet<string> = new Set([
  "Claws",
  "Daggers",
  "Wands",
  "One_Hand_Swords",
  "One_Hand_Axes",
  "One_Hand_Maces",
  "Sceptres",
  "Spears",
  "Flails",
  "Bows",
  "Staves",
  "Two_Hand_Swords",
  "Two_Hand_Axes",
  "Two_Hand_Maces",
  "Quarterstaves",
  "Crossbows",
  "Talismans",
  "Quivers",
  "Traps",
]);

const RIB_PREFIXES: readonly string[] = [
  "Body_Armours",
  "Helmets",
  "Gloves",
  "Boots",
  "Shields",
  "Bucklers",
  "Foci",
];

const JEWEL_BONE_SLUGS: ReadonlySet<string> = new Set(["Ruby", "Emerald", "Sapphire", "Diamond"]);

/** Single source of truth for Abyssal Bone family mapping across MDP and SSP v2 solvers. */
export function boneFamilyForSlug(slug: string): string | null {
  if (slug === "Amulets" || slug === "Rings" || slug === "Belts") {
    return "Collarbone";
  }
  if (JEWEL_BONE_SLUGS.has(slug)) {
    return "Cranium";
  }
  if (slug.startsWith("Waystones")) {
    return "Vertebrae";
  }
  for (const pref of RIB_PREFIXES) {
    if (slug.startsWith(pref)) {
      return "Rib";
    }
  }
  if (slug.includes("Shield") || slug.startsWith("Targes")) {
    return "Rib";
  }
  if (JAWBONE_SLUGS.has(slug)) {
    return "Jawbone";
  }
  return null;
}

export const MARTIAL_WEAPON_SLUGS: ReadonlySet<string> = new Set([
  "Claws",
  "Daggers",
  "One_Hand_Swords",
  "One_Hand_Axes",
  "One_Hand_Maces",
  "Spears",
  "Flails",
  "Bows",
  "Two_Hand_Swords",
  "Two_Hand_Axes",
  "Two_Hand_Maces",
  "Quarterstaves",
  "Crossbows",
  "Talismans",
]);

export const CRAFT_VERSION_RULES: CraftVersionRules = {
  patch: "1.0.0",
  rulesPatch: "1.0.0",
  currencyMinModLevelFloors: {
    transmutation: { base: 1, greater: 44, perfect: 70 },
    augmentation: { base: 1, greater: 44, perfect: 70 },
    regal: { base: 1, greater: 35, perfect: 50 },
    exalted: { base: 1, greater: 35, perfect: 50 },
    chaos: { base: 1, greater: 35, perfect: 50 },
    alchemy: { base: 1 },
    bone: { gnawed: 1, preserved: 1, ancient: 40 },
  },
  boneMaxItemLevels: {
    gnawed: 64,
  },
  singleItemModCaps: {
    maxCrafted: 1,
    maxDesecrated: 1,
    fractureMinMods: 4,
    fractureMinFracturableMods: 4,
    desecratedFracturable: false,
  },
  itemQualityCaps: {
    onItemHardCap: MAX_ITEM_QUALITY,
    previousHardCap: 40,
    breachEssenceFracturedMaxQualityBonus: 20,
  },
  patch10Notes: {
    benchNameEn: "Forgemaster's Bench",
    benchNameZh: "锻造大师工作台",
    itemQualityHardCap:
      "PoE2 1.0 起物品自身品质硬上限提升至 50%（原为 40%）；该上限仅作用于物品本体品质，不限制由外部来源（如古灵使徒等）赋予该物品的品质。",
    essenceOfTheBreach:
      "PoE2 1.0 起「裂隙精华（Essence of the Breach）」施加的「+20% 最大品质（+20% to Maximum Quality）」现作为分裂词缀（Fractured Modifier）锁定在物品上。",
    celestialAlloyMartialWeapons:
      "PoE2 1.0 起「天界合金（Celestial Alloy）」用于战斗武器改为使暴击率提高 5–8%（5-8% increased Critical Hit Chance，原为攻击速度提高 5–8%）。",
    swiftAlloyBelts:
      "PoE2 1.0 起「迅捷合金（Swift Alloy）」用于腰带不再提供药剂每秒获得 0.75–1 点充能（Flasks Gain 0.75-1 Charges per Second）。",
    elementalFluxes:
      "PoE2 1.0 起四种元素溶剂（Chilling / Blazing / Crackling / Void Flux，冰寒/炽焰/雷霆/虚空溶剂）每次各仅将 1 条随机词缀转化为对应类型，不再能生成多条同类型词缀。",
    crystallisationOmenAlloys:
      "PoE2 1.0 起左/右结晶预兆（Omen of Sinistral / Dextral Crystallisation）文案明确同样适用于合金（Alloys，纯文案补充，机制一致）。",
    liquidContemptJewels:
      "PoE2 1.0 起远古/远古强效液化轻蔑（Ancient / Ancient Potent Liquid Contempt）赋予珠宝的「+1 前缀上限 / +1 后缀上限」现视为分裂词缀（Fractured Modifier）。",
    spellGearGemLevels:
      "PoE2 1.0 起法系武器/法器的法术技能等级词缀均由后缀改为前缀且上限下调：长杖全法术上限 +4（原 +6）/ 单标签上限 +5（原 +7），法杖全法术上限 +3（原 +4）/ 单标签上限 +4（原 +5），法器全法术 +1（原 +2）。",
    spellGearMoreDamage:
      "PoE2 1.0 起长杖（Staves）、法杖（Wands）与法器（Foci）上提供「提高法术伤害 / 提高特定类型伤害（increased）」的前缀已改为「额外总增伤害（more）」：法杖纯伤 20–57% / 混合 9–28%、长杖纯伤 32–99% / 混合 11–40%、法器 10–21%。",
    martialWeaponLocalCrit:
      "PoE2 1.0 起战斗武器暴击率词缀已改为提高局部暴击率（T1 57–66%，原为固定 +4.41–5%）；现有物品不受影响。",
    glovesCritSwap:
      "PoE2 1.0 起手套（Gloves）不再可洗出暴击伤害加成（Critical Damage Bonus）词缀，改为可洗出暴击率（Critical Hit Chance）词缀。",
  },
  disabledLegacyCurrencies: {
    orb_of_scouring: {
      leverId: "orb_of_scouring",
      name: "Orb of Scouring",
      category: "removed",
      removedInPatch: "0.1",
      reason: "PoE2 中不存在重铸石（Orb of Scouring）。",
      alternative:
        "使用三阶基础通货/剥离石/混沌石（配合消减预兆 Omen of Whittling）或更换白底重开。",
    },
    orb_of_alteration: {
      leverId: "orb_of_alteration",
      name: "Orb of Alteration",
      category: "removed",
      removedInPatch: "0.1",
      reason: "PoE2 中不存在改造石（Orb of Alteration）。",
      alternative:
        "使用高阶/完美蜕变石（floor 44/70）+ 增幅石批量洗魔法底，或在至少含 4 条可分裂词缀（不含渎灵词缀）的稀有装上用破溃宝珠锁定核心词缀。",
    },
    omen_of_homogenising_exaltation: {
      leverId: "omen_of_homogenising_exaltation",
      name: "Omen of Homogenising Exaltation",
      category: "omen",
      removedInPatch: "removed_0.4",
      reason: "同质化崇高预兆（Omen of Homogenising Exaltation）已于 PoE2 0.4.0 从掉落池移除。",
      alternative:
        "改用高阶/完美崇高石 + 左/右崇高预兆（Sinistral/Dextral Exaltation）、完美精华/合金（单件限 1 Crafted）或深渊渎灵骨头 + Boss 预兆。",
    },
    omen_of_homogenising_coronation: {
      leverId: "omen_of_homogenising_coronation",
      name: "Omen of Homogenising Coronation",
      category: "omen",
      removedInPatch: "removed_0.4",
      reason: "同质化富豪预兆（Omen of Homogenising Coronation）已于 PoE2 0.4.0 从掉落池移除。",
      alternative:
        "改用高阶/完美富豪石或精华升级魔法装，再在稀有装阶段配合左/右崇高预兆（Sinistral/Dextral Exaltation）与深渊渎灵定向补词。",
    },
    omen_of_sinistral_coronation: {
      leverId: "omen_of_sinistral_coronation",
      name: "Omen of Sinistral Coronation",
      category: "omen",
      removedInPatch: "removed_0.3",
      reason: "左旋富豪预兆（Omen of Sinistral Coronation）已于 PoE2 0.3.0 从掉落池移除。",
      alternative:
        "改用高阶/完美富豪石直接升级魔法装，或用左旋崇高预兆（Omen of Sinistral Exaltation）在稀有装阶段定向补前缀。",
    },
    omen_of_dextral_coronation: {
      leverId: "omen_of_dextral_coronation",
      name: "Omen of Dextral Coronation",
      category: "omen",
      removedInPatch: "removed_0.3",
      reason: "右旋富豪预兆（Omen of Dextral Coronation）已于 PoE2 0.3.0 从掉落池移除。",
      alternative:
        "改用高阶/完美富豪石直接升级魔法装，或用右旋崇高预兆（Omen of Dextral Exaltation）在稀有装阶段定向补后缀。",
    },
    omen_of_sinistral_alchemy: {
      leverId: "omen_of_sinistral_alchemy",
      name: "Omen of Sinistral Alchemy",
      category: "omen",
      removedInPatch: "removed_0.3",
      reason: "左旋点金预兆（Omen of Sinistral Alchemy）已于 PoE2 0.3.0 从掉落池移除。",
      alternative:
        "改用高阶/完美蜕变石（floor 44/70）+ 增幅石起手，或在稀有装阶段使用左旋崇高预兆（Omen of Sinistral Exaltation）。",
    },
    omen_of_dextral_alchemy: {
      leverId: "omen_of_dextral_alchemy",
      name: "Omen of Dextral Alchemy",
      category: "omen",
      removedInPatch: "removed_0.3",
      reason: "右旋点金预兆（Omen of Dextral Alchemy）已于 PoE2 0.3.0 从掉落池移除。",
      alternative:
        "改用高阶/完美蜕变石（floor 44/70）+ 增幅石起手，或在稀有装阶段使用右旋崇高预兆（Omen of Dextral Exaltation）。",
    },
    omen_of_greater_annulment: {
      leverId: "omen_of_greater_annulment",
      name: "Omen of Greater Annulment",
      category: "omen",
      removedInPatch: "removed_0.3",
      reason: "高阶剥离预兆（Omen of Greater Annulment）已于 PoE2 0.3.0 从掉落池移除。",
      alternative:
        "改用剥离石配合左/右剥离预兆（Sinistral/Dextral Annulment）、光明预兆（Omen of Light）或消减预兆（Omen of Whittling）。",
    },
    omen_of_corruption: {
      leverId: "omen_of_corruption",
      name: "Omen of Corruption",
      category: "omen",
      removedInPatch: "removed_0.5",
      reason: "腐化预兆（Omen of Corruption）已于 PoE2 0.5.0/1.0 退场移除，不再可获得。",
      alternative:
        "改用常规瓦尔宝珠、神殿双重腐化通货（Architect's Orb）或神圣化预兆（Omen of Sanctification）收尾。",
    },
    omen_of_recombination: {
      leverId: "omen_of_recombination",
      name: "Omen of Recombination",
      category: "omen",
      removedInPatch: "removed_0.5",
      reason: "重组预兆（Omen of Recombination）与重组器已于 PoE2 0.5.0 退场停用。",
      alternative:
        "改用至少 4 条可分裂词缀的破溃宝珠检查点（渎灵词缀不计入）+ 完美精华/维里西姆合金（单件限 1 Crafted）+ 深渊渎灵（单件限 1 Desecrated）。",
    },
    recombinator: {
      leverId: "recombinator",
      name: "Recombinator",
      category: "removed",
      removedInPatch: "removed_0.5",
      reason: "重组器（Recombinator）已于 PoE2 0.5.0（Return of the Ancients）退场停用。",
      alternative:
        "改用至少 4 条可分裂词缀的破溃宝珠锁定最稀缺词缀（渎灵词缀不可分裂）+ 完美精华/维里西姆合金（单件限 1 Crafted）+ 消减预兆/深渊渎灵。",
    },
    omen_of_chaotic_rarity: {
      leverId: "omen_of_chaotic_rarity",
      name: "Omen of Chaotic Rarity",
      category: "omen",
      removedInPatch: "removed_1.0",
      reason:
        "混沌稀有度预兆（Omen of Chaotic Rarity）已于 PoE2 1.0 从驱灵仪式奖励池移除，不再可获得。",
      alternative: "改用当前可用的引路石/石板策略或常规通货制作流程。",
    },
    omen_of_chaotic_quantity: {
      leverId: "omen_of_chaotic_quantity",
      name: "Omen of Chaotic Quantity",
      category: "omen",
      removedInPatch: "removed_1.0",
      reason:
        "混沌数量预兆（Omen of Chaotic Quantity）已于 PoE2 1.0 从驱灵仪式奖励池移除，不再可获得。",
      alternative: "改用当前可用的引路石/石板策略或常规通货制作流程。",
    },
    omen_of_chaotic_monsters: {
      leverId: "omen_of_chaotic_monsters",
      name: "Omen of Chaotic Monsters",
      category: "omen",
      removedInPatch: "removed_1.0",
      reason:
        "混沌怪物预兆（Omen of Chaotic Monsters）已于 PoE2 1.0 从驱灵仪式奖励池移除，不再可获得。",
      alternative: "改用当前可用的引路石/石板策略或常规通货制作流程。",
    },
    omen_of_chaotic_effectiveness: {
      leverId: "omen_of_chaotic_effectiveness",
      name: "Omen of Chaotic Effectiveness",
      category: "omen",
      removedInPatch: "removed_1.0",
      reason:
        "混沌效能预兆（Omen of Chaotic Effectiveness）已于 PoE2 1.0 从驱灵仪式奖励池移除，不再可获得。",
      alternative: "改用当前可用的引路石/石板策略或常规通货制作流程。",
    },
  },
};

export interface FracturableModLike {
  readonly fractured: boolean;
  readonly isDesecrated: boolean;
}

export function isModFracturable(
  mod: FracturableModLike,
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): boolean {
  if (mod.fractured) {
    return false;
  }
  if (!rules.singleItemModCaps.desecratedFracturable && mod.isDesecrated) {
    return false;
  }
  return true;
}

const FRACTURED_RESULT_LEVERS: ReadonlySet<string> = new Set([
  "essence of the breach",
  "essence_of_the_breach",
  "ancient liquid contempt",
  "ancient_liquid_contempt",
  "ancient potent liquid contempt",
  "ancient_potent_liquid_contempt",
]);

/**
 * PoE2 1.0: Essence of the Breach (+20% to Maximum Quality) and Ancient / Ancient Potent
 * Liquid Contempt (+1 Prefix/Suffix Modifier Allowed on Jewels) apply Fractured Modifiers.
 */
export function leverAppliesFracturedMod(leverName: string): boolean {
  return FRACTURED_RESULT_LEVERS.has(leverName.trim().toLowerCase());
}

export function countFracturableMods(
  mods: readonly FracturableModLike[],
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): number {
  let count = 0;
  for (const mod of mods) {
    if (isModFracturable(mod, rules)) {
      count += 1;
    }
  }
  return count;
}

export const TRANSMUTE_ORB_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ["Orb of Transmutation", CRAFT_VERSION_RULES.currencyMinModLevelFloors.transmutation.base],
  [
    "Greater Orb of Transmutation",
    CRAFT_VERSION_RULES.currencyMinModLevelFloors.transmutation.greater,
  ],
  [
    "Perfect Orb of Transmutation",
    CRAFT_VERSION_RULES.currencyMinModLevelFloors.transmutation.perfect,
  ],
];

export const AUGMENT_ORB_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ["Orb of Augmentation", CRAFT_VERSION_RULES.currencyMinModLevelFloors.augmentation.base],
  [
    "Greater Orb of Augmentation",
    CRAFT_VERSION_RULES.currencyMinModLevelFloors.augmentation.greater,
  ],
  [
    "Perfect Orb of Augmentation",
    CRAFT_VERSION_RULES.currencyMinModLevelFloors.augmentation.perfect,
  ],
];

export const REGAL_ORB_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ["Regal Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.regal.base],
  ["Greater Regal Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.regal.greater],
  ["Perfect Regal Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.regal.perfect],
];

export const EXALT_ORB_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ["Exalted Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.exalted.base],
  ["Greater Exalted Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.exalted.greater],
  ["Perfect Exalted Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.exalted.perfect],
];

export const CHAOS_ORB_FLOORS: ReadonlyArray<readonly [string, number]> = [
  ["Chaos Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.chaos.base],
  ["Greater Chaos Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.chaos.greater],
  ["Perfect Chaos Orb", CRAFT_VERSION_RULES.currencyMinModLevelFloors.chaos.perfect],
];

export function selectBoneTierForIlvl(
  ilvl: number,
  boneFamily: string,
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): { readonly name: string; readonly minModLevelFloor: number } {
  if (boneFamily === "Cranium" || boneFamily === "Vertebrae") {
    return {
      name: `Preserved ${boneFamily}`,
      minModLevelFloor: rules.currencyMinModLevelFloors.bone.preserved,
    };
  }
  const ancientFloor = rules.currencyMinModLevelFloors.bone.ancient;
  if (ilvl >= ancientFloor) {
    return { name: `Ancient ${boneFamily}`, minModLevelFloor: ancientFloor };
  }
  return {
    name: `Preserved ${boneFamily}`,
    minModLevelFloor: rules.currencyMinModLevelFloors.bone.preserved,
  };
}

export function buildRemovedLeverMessages(
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): Readonly<Record<string, readonly [string, string]>> {
  const out: Record<string, readonly [string, string]> = {};
  for (const [key, entry] of Object.entries(rules.disabledLegacyCurrencies)) {
    out[key] = [entry.reason, entry.alternative];
  }
  return out;
}
