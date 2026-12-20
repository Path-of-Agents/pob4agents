// SPDX-License-Identifier: GPL-3.0-only
/**
 * PoE2 1.0 crafting advisories and lever notes (EN patch-notes grounded).
 * Pure isomorphic module (0 node:* imports).
 */

import { POE2_FORGEMARK_RENAME_PAIRS } from "@pob4agents/game-data";
import {
  CRAFT_VERSION_RULES,
  type CraftVersionRules,
  countFracturableMods,
  MARTIAL_WEAPON_SLUGS,
} from "./version_rules.js";

const FORGEMARK_RENAME_BY_LEGACY: ReadonlyMap<string, readonly [string, string]> = new Map(
  POE2_FORGEMARK_RENAME_PAIRS.map(([legacy, current]) => [legacy.toLowerCase(), [legacy, current]]),
);

const UPGRADING_FORGEMARK_NAMES: ReadonlySet<string> = new Set(
  POE2_FORGEMARK_RENAME_PAIRS.flatMap(([legacy, current]) => [
    legacy.toLowerCase(),
    current.toLowerCase(),
  ]),
);

const FORGEMARK_LEVER_RE =
  /\b(?:forgemark|crimson\s+iron|scarlet\s+hide|vermilion\s+gold|sanguar\s+(?:resin|thread|oil))\b|熔炉印记|升阶熔炉印记/i;
const BLOODVIAL_LEVER_RE = /\b(?:bloodvial|bloodmark)\b|血瓶|鲜血印记/i;
const FORGEMARK_MOD_LINE_RE =
  /\b(?:upgrading\s+|greater\s+|perfect\s+)?forgemark\b|熔炉印记|熔爐標記/i;
const BLOODMARK_MOD_LINE_RE = /\b(?:bloodmark|bloodvial)\b|鲜血印记|鮮血標記/i;

function normalizeLeverPhrase(name: string): string {
  return name.trim().toLowerCase().replaceAll("_", " ").replace(/\s+/g, " ");
}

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
  const normPhrase = normalizeLeverPhrase(leverName);
  const renamePair = FORGEMARK_RENAME_BY_LEGACY.get(normPhrase);
  if (renamePair !== undefined) {
    const [legacyName, currentName] = renamePair;
    return `PoE2 1.0.1 已将「${legacyName}」更名为「${currentName}」（1–2 章升阶熔炉印记，仅限 ilvl <= 35 装备升阶 1 级；ilvl > 35 常规熔炉印记为替换并分裂词缀，非升阶）。`;
  }
  if (UPGRADING_FORGEMARK_NAMES.has(normPhrase)) {
    return "PoE2 1.0 升阶熔炉印记（Sanguar Resin / Thread / Oil）仅限 ilvl <= 35 装备升阶 1 级，且禁止用于已有分裂词缀的装备；ilvl > 35 装备的熔炉印记会移除并替换为随机分裂词缀，严禁标记核心词缀。";
  }
  if (BLOODVIAL_LEVER_RE.test(normPhrase)) {
    return "PoE2 1.0 血瓶/鲜血印记（Bloodvial / Bloodmark）面向终局装备（最低词缀等级 65，ilvl >= 65），单件装备限 1 条鲜血印记且与已有分裂词缀互斥，重铸后会替换为独占鲜血词缀并永久分裂锁定。";
  }
  if (FORGEMARK_LEVER_RE.test(normPhrase)) {
    return "PoE2 1.0 熔炉印记（Forgemark）禁止用于已有分裂词缀的装备；ilvl > 35 装备重铸时会移除并替换为随机分裂词缀而非升阶，切勿标记核心好词缀。";
  }
  return null;
}

export interface ForgemarkAdvisoryInput {
  readonly ilvl: number;
  readonly hasFractured: boolean;
  readonly hasForgemark?: boolean;
  readonly hasBloodmark?: boolean;
  readonly leverName?: string;
  readonly corrupted?: boolean;
  readonly sanctified?: boolean;
  readonly mirrored?: boolean;
}

export function detectForgemarkModLines(lines: readonly string[]): {
  readonly hasForgemark: boolean;
  readonly hasBloodmark: boolean;
} {
  let hasForgemark = false;
  let hasBloodmark = false;
  for (const ln of lines) {
    if (FORGEMARK_MOD_LINE_RE.test(ln)) {
      hasForgemark = true;
    }
    if (BLOODMARK_MOD_LINE_RE.test(ln)) {
      hasBloodmark = true;
    }
  }
  return { hasForgemark, hasBloodmark };
}

/**
 * PoE2 1.0 Forgemark / Bloodvial brick-prevention guardrails (inspect & rule-check only;
 * intentionally excluded from `ssp_v2` solver):
 * 1) Existing Fractured modifier forbids applying Forgemark / Bloodvial.
 * 2) `ilvl > 35` Forgemarks replace and fracture the marked mod instead of upgrading its tier.
 * 3) `ilvl >= 65` Bloodvial / Bloodmark is capped at 1 Bloodmark per item.
 */
export function collectForgemarkAdvisories(params: ForgemarkAdvisoryInput): string[] {
  const out: string[] = [];
  const normLever = params.leverName !== undefined ? normalizeLeverPhrase(params.leverName) : null;

  if (normLever !== null) {
    const renamePair = FORGEMARK_RENAME_BY_LEGACY.get(normLever);
    if (renamePair !== undefined) {
      out.push(
        `[1.0.1 熔炉印记更名] 「${renamePair[0]}」已于 PoE2 1.0.1 更名为「${renamePair[1]}」（1–2 章升阶熔炉印记，避免与 ilvl > 35 替换型熔炉印记混淆）。`,
      );
    }
  }

  if (params.corrupted === true || params.sanctified === true || params.mirrored === true) {
    out.push(
      "[1.0 熔炉印记护栏] 物品已腐化、神圣化或已复制，无法施加熔炉印记（Forgemark）或在重铸台重铸。",
    );
  }

  if (params.hasFractured) {
    out.push(
      "[1.0 熔炉印记护栏] 禁止操作：该装备已存在分裂词缀（Fractured），PoE2 1.0 不允许对已有分裂词缀的装备再次施加熔炉印记（Forgemark）或血瓶/鲜血印记（Bloodvial / Bloodmark）。",
    );
  }

  if (params.ilvl > 35) {
    const isUpgradingLever = normLever !== null && UPGRADING_FORGEMARK_NAMES.has(normLever);
    if (isUpgradingLever) {
      out.push(
        `[1.0 熔炉印记护栏] 高风险毁胚拦截：当前装备 ilvl=${params.ilvl} > 35，1–2 章升阶熔炉印记（Sanguar Resin/Thread/Oil）不可用于 ilvl > 35 装备；更高阶熔炉印记在重铸台是移除并替换为随机分裂词缀而非升阶。`,
      );
    } else {
      out.push(
        `[1.0 熔炉印记护栏] 高风险毁胚提醒：当前装备 ilvl=${params.ilvl} > 35，熔炉印记（Forgemark）在重铸台会移除被标记词缀并替换为随机分裂词缀（而非升阶；仅 ilvl <= 35 升阶熔炉印记可升阶），严禁标记核心好词缀。`,
      );
    }
  }

  if (params.ilvl >= 65) {
    if (params.hasBloodmark === true) {
      out.push(
        `[1.0 血瓶/鲜血印记护栏] 当前装备（ilvl=${params.ilvl} >= 65）已含 1 条鲜血印记（Bloodmark），已达单件装备 1 条血瓶/鲜血印记上限，不可再叠加第二条血瓶。`,
      );
    } else {
      out.push(
        `[1.0 血瓶/鲜血印记护栏] 终局装备（ilvl=${params.ilvl} >= 65）使用血瓶（Bloodvial / Bloodmark）受单件装备上限 1 条约束（且与已有分裂词缀互斥），重铸后将替换为独占鲜血词缀并永久分裂锁定。`,
      );
    }
  }

  return out;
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
