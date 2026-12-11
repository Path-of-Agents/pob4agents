// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 crafting advisories and lever notes (EN patch-notes grounded).
 * Pure isomorphic module (0 node:* imports).
 */

import {
  CRAFT_VERSION_RULES,
  type CraftVersionRules,
  countFracturableMods,
  MARTIAL_WEAPON_SLUGS,
} from "./version_rules.js";

const SPELL_GEAR_SLUGS: ReadonlySet<string> = new Set(["Wands", "Staves", "Foci"]);

const ELEMENTAL_FLUX_LEVER_BY_ALIAS: ReadonlyMap<string, string> = new Map([
  ["chilling_flux", "chilling_flux"],
  ["blazing_flux", "blazing_flux"],
  ["crackling_flux", "crackling_flux"],
  ["void_flux", "void_flux"],
  ["冰寒溶剂", "chilling_flux"],
  ["冰寒溶劑", "chilling_flux"],
  ["炽焰溶剂", "blazing_flux"],
  ["熾焰溶劑", "blazing_flux"],
  ["雷霆溶剂", "crackling_flux"],
  ["雷霆溶劑", "crackling_flux"],
  ["虚空溶剂", "void_flux"],
  ["虛空溶劑", "void_flux"],
]);

export function resolveElementalFluxLeverId(name: string): string | null {
  const trimmed = name.trim();
  const direct = ELEMENTAL_FLUX_LEVER_BY_ALIAS.get(trimmed);
  if (direct !== undefined) {
    return direct;
  }
  const normalized = trimmed
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part.length > 0)
    .join("_");
  return ELEMENTAL_FLUX_LEVER_BY_ALIAS.get(normalized) ?? null;
}

export function isElementalFluxName(name: string): boolean {
  return resolveElementalFluxLeverId(name) !== null;
}

export function getCraft10LeverNote(
  leverName: string,
  baseSlug?: string,
  rules: CraftVersionRules = CRAFT_VERSION_RULES,
): string | null {
  const low = leverName.trim().toLowerCase();
  if (isElementalFluxName(leverName)) {
    return rules.patch10Notes.elementalFluxes;
  }
  if (
    low === "essence of the breach" ||
    low === "essence_of_the_breach" ||
    leverName.includes("裂隙精华") ||
    leverName.includes("裂痕精華")
  ) {
    return rules.patch10Notes.essenceOfTheBreach;
  }
  if (
    (low === "celestial alloy" || low === "celestial_alloy" || leverName.includes("天界合金")) &&
    (baseSlug === undefined || MARTIAL_WEAPON_SLUGS.has(baseSlug))
  ) {
    return rules.patch10Notes.celestialAlloyMartialWeapons;
  }
  // Official EN 1.0 patch notes contain a typo ("Swift Allow"); canonical in-game name is "Swift Alloy".
  if (
    (low === "swift alloy" ||
      low === "swift_alloy" ||
      low === "swift allow" ||
      low === "swift_allow" ||
      leverName.includes("迅捷合金")) &&
    (baseSlug === undefined || baseSlug === "Belts")
  ) {
    return rules.patch10Notes.swiftAlloyBelts;
  }
  if (
    low === "ancient liquid contempt" ||
    low === "ancient_liquid_contempt" ||
    low === "ancient potent liquid contempt" ||
    low === "ancient_potent_liquid_contempt" ||
    leverName.includes("远古液化轻蔑") ||
    leverName.includes("远古强效液化轻蔑")
  ) {
    return rules.patch10Notes.liquidContemptJewels;
  }
  if (
    low === "omen of sinistral crystallisation" ||
    low === "omen_of_sinistral_crystallisation" ||
    low === "omen of dextral crystallisation" ||
    low === "omen_of_dextral_crystallisation"
  ) {
    return rules.patch10Notes.crystallisationOmenAlloys;
  }
  return null;
}

export interface Craft10InspectedModLike {
  readonly modId: string;
  readonly affixSide?: string;
  readonly translatedText: string;
  readonly sourcePool: string;
  readonly isCrafted: boolean;
  readonly fractured: boolean;
  readonly isDesecrated: boolean;
}

const FLAT_LOCAL_CRIT_RE = /^\+[\d.]+%\s+to\s+critical\s+hit\s+chance$/i;
const BELT_FLASK_CHARGES_RE = /flasks\s+gain\s+.*charges?\s+per\s+second/i;
const LOCAL_ATTACK_SPEED_RE = /increased\s+attack\s+speed/i;
const SPELL_GEM_LEVEL_RE = /\+\d+\s+to\s+level\s+of\s+all\s+(?:[a-z]+\s+)?spell\s+skills/i;
const SPELL_OR_TYPE_INC_DMG_RE =
  /\bincreased\s+(?:spell|fire|cold|lightning|chaos|physical)\s+damage\b/i;
const GLOVES_CRIT_DMG_RE = /critical\s+damage\s+bonus/i;
const MAX_QUALITY_MOD_RE = /to\s+maximum\s+quality/i;

export function collectCraft10ItemAdvisories(params: {
  readonly rarity: string;
  readonly baseSlug: string;
  readonly quality?: number;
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

  if (params.quality !== undefined && params.quality > rules.itemQualityCaps.onItemHardCap) {
    out.push(
      `[1.0 品质规则] 当前物品品质 +${params.quality}% 高于物品本体硬上限 ${rules.itemQualityCaps.onItemHardCap}%：${rules.patch10Notes.itemQualityHardCap}`,
    );
  }

  const hasLegacyUnfracturedMaxQuality = params.mods.some(
    (m) =>
      (m.isCrafted || m.sourcePool === "perfect_essence") &&
      !m.fractured &&
      MAX_QUALITY_MOD_RE.test(m.translatedText),
  );
  if (hasLegacyUnfracturedMaxQuality) {
    out.push(`[1.0 品质规则] ${rules.patch10Notes.essenceOfTheBreach}`);
  }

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

  if (SPELL_GEAR_SLUGS.has(params.baseSlug)) {
    const hasSpellGemLevel = params.mods.some((m) => SPELL_GEM_LEVEL_RE.test(m.translatedText));
    if (hasSpellGemLevel) {
      out.push(`[1.0 法系词缀变更] ${rules.patch10Notes.spellGearGemLevels}`);
    }
    const hasIncSpellOrTypePrefix = params.mods.some(
      (m) =>
        (m.affixSide === undefined || m.affixSide === "prefix") &&
        SPELL_OR_TYPE_INC_DMG_RE.test(m.translatedText),
    );
    if (hasIncSpellOrTypePrefix) {
      out.push(`[1.0 法系词缀变更] ${rules.patch10Notes.spellGearMoreDamage}`);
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

  if (params.baseSlug.startsWith("Gloves")) {
    const hasGlovesCritDmg = params.mods.some(
      (m) =>
        m.modId.includes("CriticalStrikeMultiplier") ||
        m.modId.includes("CriticalDamageBonus") ||
        GLOVES_CRIT_DMG_RE.test(m.translatedText),
    );
    if (hasGlovesCritDmg) {
      out.push(`[1.0 词缀变更] ${rules.patch10Notes.glovesCritSwap}`);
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
