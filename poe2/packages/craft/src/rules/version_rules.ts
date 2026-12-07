// SPDX-License-Identifier: GPL-3.0-only
/**
 * Centralized versioned crafting rules table for PoE2 (Owner Ruling 3-4).
 * Consolidates currency minimum mod-level floors (`35/50/55/70`), bone ilvl floors/caps,
 * single-item `Crafted` / `Desecrated` mod caps, PoE2 1.0 Fracturing Orb / alloy / solvent
 * rules, and disabled legacy currencies into one Pure Isomorphic config module (`0 node:*`, `0 any`).
 */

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

export interface Craft10RuleNotes {
  /** PoE2 1.0: Reforging Bench ("重铸台") renamed to "锻造大师工作台". */
  readonly benchNameZh: string;
  readonly celestialAlloyMartialWeapons: string;
  readonly swiftAlloyBelts: string;
  readonly elementalSolvents: string;
  readonly martialWeaponLocalCrit: string;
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
  /** Asset weight bundle patch lock (stays at 0.5.5 until 1.0 unpack updates assets/data). */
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

/** Single source of truth for Abyssal Bone family mapping across MDP and SSP v2 solvers. */
export function boneFamilyForSlug(slug: string): string | null {
  if (slug === "Amulets" || slug === "Rings" || slug === "Belts") {
    return "Collarbone";
  }
  for (const pref of RIB_PREFIXES) {
    if (slug.startsWith(pref)) {
      return "Rib";
    }
  }
  if (slug.includes("Shield") || slug === "Targes") {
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

const ELEMENTAL_SOLVENT_KEYS: ReadonlySet<string> = new Set([
  "frigid_solvent",
  "blazing_solvent",
  "voltaic_solvent",
  "void_solvent",
  "冰寒溶剂",
  "冰寒溶劑",
  "炽焰溶剂",
  "熾焰溶劑",
  "雷霆溶剂",
  "雷霆溶劑",
  "虚空溶剂",
  "虛空溶劑",
]);

export const CRAFT_VERSION_RULES: CraftVersionRules = {
  patch: "0.5.5",
  rulesPatch: "1.0.0",
  currencyMinModLevelFloors: {
    transmutation: { base: 1, greater: 55, perfect: 70 },
    augmentation: { base: 1, greater: 55, perfect: 70 },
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
  patch10Notes: {
    benchNameZh: "锻造大师工作台",
    celestialAlloyMartialWeapons:
      "PoE2 1.0 起「天界合金（Celestial Alloy）」用于战斗武器改为使暴击率提高 5–8%（原为攻击速度提高 5–8%）。",
    swiftAlloyBelts:
      "PoE2 1.0 起「迅捷合金（Swift Alloy）」用于腰带不再提供药剂每秒获得 0.75–1 点充能。",
    elementalSolvents:
      "PoE2 1.0 起冰寒/炽焰/雷霆/虚空溶剂每次各仅将 1 条随机词缀转化为对应类型，不再能生成多条同类型词缀。",
    martialWeaponLocalCrit:
      "PoE2 1.0 起战斗武器暴击率词缀已改为提高局部暴击率（T1 57–66%，原为固定 +4.41–5%）；现有物品不受影响。",
  },
  disabledLegacyCurrencies: {
    orb_of_scouring: {
      leverId: "orb_of_scouring",
      name: "Orb of Scouring",
      category: "removed",
      removedInPatch: "0.1",
      reason: "PoE2 中不存在重铸石（Orb of Scouring）。",
      alternative:
        "使用三阶基础通货/剥离石/混沌石（配合削切预兆 Omen of Whittling）或更换白底重开。",
    },
    orb_of_alteration: {
      leverId: "orb_of_alteration",
      name: "Orb of Alteration",
      category: "removed",
      removedInPatch: "0.1",
      reason: "PoE2 中不存在改造石（Orb of Alteration）。",
      alternative:
        "使用高阶/完美蜕变石（floor 55/70）+ 增幅石批量洗魔法底，或在至少含 4 条可分裂词缀（不含渎灵词缀）的稀有装上用破溃宝珠（破裂石）锁定核心词缀。",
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
        "改用高阶/完美富豪石 + 左/右富豪预兆（Sinistral/Dextral Coronation）或高阶精华升级魔法装。",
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
        "改用至少 4 条可分裂词缀的破溃宝珠锁定最稀缺词缀（渎灵词缀不可分裂）+ 完美精华/维里西姆合金（单件限 1 Crafted）+ 削切预兆/深渊渎灵。",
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

export function isElementalSolventName(name: string): boolean {
  const trimmed = name.trim();
  if (ELEMENTAL_SOLVENT_KEYS.has(trimmed)) {
    return true;
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return ELEMENTAL_SOLVENT_KEYS.has(normalized);
}

export function getCraft10LeverNote(
  leverName: string,
  baseSlug?: string,
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): string | null {
  const low = leverName.trim().toLowerCase();
  if (isElementalSolventName(leverName)) {
    return rules.patch10Notes.elementalSolvents;
  }
  if (
    (low === "celestial alloy" || low === "celestial_alloy" || leverName.includes("天界合金")) &&
    (baseSlug === undefined || MARTIAL_WEAPON_SLUGS.has(baseSlug))
  ) {
    return rules.patch10Notes.celestialAlloyMartialWeapons;
  }
  if (
    (low === "swift alloy" || low === "swift_alloy" || leverName.includes("迅捷合金")) &&
    (baseSlug === undefined || baseSlug === "Belts")
  ) {
    return rules.patch10Notes.swiftAlloyBelts;
  }
  return null;
}

export interface Craft10InspectedModLike {
  readonly modId: string;
  readonly translatedText: string;
  readonly sourcePool: string;
  readonly isCrafted: boolean;
  readonly fractured: boolean;
  readonly isDesecrated: boolean;
}

const FLAT_LOCAL_CRIT_RE = /^\+[\d.]+%\s+to\s+critical\s+hit\s+chance$/i;
const BELT_FLASK_CHARGES_RE = /flasks\s+gain\s+.*charges?\s+per\s+second/i;
const LOCAL_ATTACK_SPEED_RE = /increased\s+attack\s+speed/i;

export function collectCraft10ItemAdvisories(params: {
  readonly rarity: string;
  readonly baseSlug: string;
  readonly corrupted: boolean;
  readonly sanctified: boolean;
  readonly mirrored?: boolean;
  readonly mods: readonly Craft10InspectedModLike[];
  readonly rules?: CraftVersionRules;
}): string[] {
  const rules = params.rules ?? CRAFT_VERSION_RULES;
  const out: string[] = [];
  const hasFrac = params.mods.some((m) => m.fractured);
  const desecratedCount = params.mods.filter((m) => m.isDesecrated).length;
  const fracturableCount = countFracturableMods(params.mods, rules);
  const minFrac = rules.singleItemModCaps.fractureMinFracturableMods;

  if (
    params.rarity === "RARE" &&
    !params.corrupted &&
    !params.sanctified &&
    params.mirrored !== true &&
    !hasFrac &&
    desecratedCount > 0
  ) {
    if (params.mods.length >= minFrac && fracturableCount < minFrac) {
      out.push(
        `[1.0 破溃宝珠规则] 当前共 ${params.mods.length} 条显式词缀，但仅 ${fracturableCount}/${minFrac} 条可分裂词缀：PoE2 1.0 起渎灵词缀不可分裂且不计入破溃宝珠（Fracturing Orb）的 ${minFrac} 条门槛，须先补足至少 ${minFrac} 条非渎灵词缀。`,
      );
    } else if (fracturableCount >= minFrac) {
      out.push(
        `[1.0 破溃宝珠规则] 物品含 ${desecratedCount} 条渎灵词缀（不可分裂），当前可分裂词缀为 ${fracturableCount} 条（满足 >= ${minFrac} 门槛，破溃宝珠仅在该 ${fracturableCount} 条中随机锁定 1 条）。`,
      );
    }
  }

  if (MARTIAL_WEAPON_SLUGS.has(params.baseSlug)) {
    const hasFlatLocalCrit = params.mods.some(
      (m) =>
        m.modId.startsWith("LocalCriticalStrikeChance") ||
        FLAT_LOCAL_CRIT_RE.test(m.translatedText.trim()),
    );
    if (hasFlatLocalCrit) {
      out.push(`[1.0 词缀变更] ${rules.patch10Notes.martialWeaponLocalCrit}`);
    }
    const hasLegacyCelestialAs = params.mods.some(
      (m) => m.sourcePool === "alloy" && LOCAL_ATTACK_SPEED_RE.test(m.translatedText),
    );
    if (hasLegacyCelestialAs) {
      out.push(`[1.0 合金变更] ${rules.patch10Notes.celestialAlloyMartialWeapons}`);
    }
  }

  if (params.baseSlug === "Belts") {
    const hasLegacySwiftBelt = params.mods.some(
      (m) =>
        (m.isCrafted || m.sourcePool === "alloy") && BELT_FLASK_CHARGES_RE.test(m.translatedText),
    );
    if (hasLegacySwiftBelt) {
      out.push(`[1.0 合金变更] ${rules.patch10Notes.swiftAlloyBelts}`);
    }
  }

  return out;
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
