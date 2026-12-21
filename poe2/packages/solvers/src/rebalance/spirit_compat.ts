// SPDX-License-Identifier: GPL-3.0-only
import type { SpiritOption } from "./types.js";

export interface SpiritCompatibilityContext {
  readonly hasBloodMagic?: boolean | undefined;
  /** Patch 1.0.0 keystone Embrace the Night: removes Spirit entirely (replaced by Nightguard). */
  readonly hasEmbraceTheNight?: boolean | undefined;
  readonly mana?: number | undefined;
  readonly life?: number | undefined;
  readonly energyShield?: number | undefined;
  readonly evasion?: number | undefined;
  readonly armour?: number | undefined;
  readonly isCI?: boolean | undefined;
  readonly mainSkillIsAttack?: boolean | undefined;
  readonly mainSkillIsSpell?: boolean | undefined;
  readonly mainSkillName?: string | undefined;
  readonly mainSkillTags?: readonly string[] | undefined;
  readonly className?: string | undefined;
  readonly ascendancy?: string | undefined;
  readonly currentReservationNames?: readonly string[] | undefined;
}

export interface ExcludedSpiritOption {
  readonly optionId: string;
  readonly label: string;
  readonly reason: string;
}

const PURE_MARTIAL_CLASSES_AND_ASCENDANCIES: ReadonlySet<string> = new Set([
  "warrior",
  "titan",
  "warbringer",
  "smith of kitava",
  "duelist",
  "master at arms",
  "knight",
  "ranger",
  "deadeye",
  "pathfinder",
  "huntress",
  "amazon",
  "mercenary",
  "witchhunter",
  "gemling legionnaire",
  "tactician",
]);

const NON_SPELL_MAIN_SKILL_TAGS: ReadonlySet<string> = new Set([
  "attack",
  "melee",
  "slam",
  "strike",
  "mace",
  "bow",
  "crossbow",
  "spear",
  "quarterstaff",
  "warcry",
  "totem",
  "minion",
  "shapeshift",
]);

const ATTACK_SKILL_NAME_RE =
  /\b(?:slam|strike|shot|arrow|boneshatter|sunder|stampede|hammer|earthquake|earthshatter|volcanic fissure|fissure|molten blast|whirling|flurry|shards|cleave|attack|armour breaker|armor breaker|shield wall|resonating shield|shockwave totem|ancestral warrior|totem|ballista|grenade|spear|lance|twister|shred|pounce|maul|rampage|fury of the mountain|rapid assault|tempest bell|falling thunder|flicker|rake|blood hunt|fangs|mace|bow|crossbow)\b/i;

const SPELL_SKILL_NAME_RE =
  /\b(?:spark|arc|fireball|comet|frostbolt|ice nova|essence drain|contagion|detonate|hexblast|conduit|eye of winter|ball lightning|flame wall|ember|incinerate|cold snap|spell|lightning warp|frost wall|firestorm|mana tempest|orb of storms|solar orb|bonestorm|bone cage|unearth|profane ritual|dark effigy|despair|enfeeble|temporal chains|conductivity|flammability|hypothermia|vulnerability)\b/i;

export interface SkillDamageStyleClassification {
  readonly hasStructuredStyle: boolean;
  readonly isAttack: boolean;
  readonly isSpell: boolean;
}

/**
 * Single source of truth for classifying main-skill attack vs spell archetype in strict
 * precedence order:
 *   1. Structured skill tags (`skillTypes` / `tags`)
 *   2. Active skill / gem names
 *   3. Group label fallback ONLY when neither structured tags nor active skill names exist
 */
export function classifyMainSkillDamageStyle(input: {
  readonly structuredTags?: readonly string[] | undefined;
  readonly skillNames?: readonly string[] | undefined;
  readonly fallbackLabel?: string | undefined;
}): SkillDamageStyleClassification {
  const normTags = new Set(
    (input.structuredTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  const tagHasSpell = normTags.has("spell");
  const tagHasNonSpell = [...normTags].some((t) => NON_SPELL_MAIN_SKILL_TAGS.has(t));
  if (tagHasSpell || tagHasNonSpell) {
    return {
      hasStructuredStyle: true,
      isAttack: tagHasNonSpell,
      isSpell: tagHasSpell,
    };
  }

  const names = (input.skillNames ?? []).map((n) => n.trim()).filter(Boolean);
  if (names.length > 0) {
    let isAttack = false;
    let isSpell = false;
    for (const name of names) {
      if (ATTACK_SKILL_NAME_RE.test(name)) {
        isAttack = true;
      }
      if (SPELL_SKILL_NAME_RE.test(name)) {
        isSpell = true;
      }
    }
    return { hasStructuredStyle: false, isAttack, isSpell };
  }

  const label = (input.fallbackLabel ?? "").trim();
  return {
    hasStructuredStyle: false,
    isAttack: label.length > 0 && ATTACK_SKILL_NAME_RE.test(label),
    isSpell: label.length > 0 && SPELL_SKILL_NAME_RE.test(label),
  };
}

function normalizeSpiritOptionBaseName(label: string): string {
  const trimmed = label.trim();
  if (trimmed.endsWith(")")) {
    const open = trimmed.lastIndexOf("(");
    if (open >= 0) {
      const inner = trimmed.slice(open + 1, -1);
      if (
        inner.length > "spirit".length &&
        inner.charCodeAt(0) >= 48 &&
        inner.charCodeAt(0) <= 57 &&
        inner.slice(-"spirit".length).toLowerCase() === "spirit"
      ) {
        const digits = inner.slice(0, inner.length - "spirit".length).trimEnd();
        if (digits.length > 0 && /^\d+$/.test(digits)) {
          return trimmed.slice(0, open).trim().toLowerCase();
        }
      }
    }
  }
  return trimmed.toLowerCase();
}

/**
 * Filter Spirit pack candidates against live build pools, keystones, main skill tags,
 * class/ascendancy archetype, and already-active Spirit reservations.
 */
export function filterCompatibleSpiritOptions(
  options: readonly SpiritOption[],
  context: SpiritCompatibilityContext,
): {
  readonly compatible: readonly SpiritOption[];
  readonly excluded: readonly ExcludedSpiritOption[];
} {
  const noMana =
    context.hasBloodMagic === true || (context.mana !== undefined && context.mana <= 0);
  const noEs = context.energyShield !== undefined && context.energyShield <= 0;
  const noEvasion = context.evasion !== undefined && context.evasion <= 0;
  const tagStyle = classifyMainSkillDamageStyle({ structuredTags: context.mainSkillTags });
  const hasExplicitBool =
    context.mainSkillIsSpell !== undefined || context.mainSkillIsAttack !== undefined;
  const nameStyle =
    !tagStyle.hasStructuredStyle &&
    !hasExplicitBool &&
    context.mainSkillName !== undefined &&
    context.mainSkillName.trim().length > 0
      ? classifyMainSkillDamageStyle({ skillNames: [context.mainSkillName] })
      : undefined;

  // Strict precedence: structured skill tags -> explicit booleans -> mainSkillName fallback.
  const isSpellMain = tagStyle.hasStructuredStyle
    ? tagStyle.isSpell
    : hasExplicitBool
      ? context.mainSkillIsSpell === true
      : nameStyle?.isSpell === true;
  const nonSpellAttack = tagStyle.hasStructuredStyle
    ? !tagStyle.isSpell && tagStyle.isAttack
    : hasExplicitBool
      ? !isSpellMain && context.mainSkillIsAttack === true
      : !isSpellMain && nameStyle?.isAttack === true;
  const clsLow = (context.className ?? "").trim().toLowerCase();
  const ascLow = (context.ascendancy ?? "").trim().toLowerCase();
  const isPureMartialNonSpell =
    !isSpellMain &&
    (PURE_MARTIAL_CLASSES_AND_ASCENDANCIES.has(clsLow) ||
      PURE_MARTIAL_CLASSES_AND_ASCENDANCIES.has(ascLow));
  const isLowManaLifeNonSpell =
    !isSpellMain &&
    context.life !== undefined &&
    context.mana !== undefined &&
    context.mana > 0 &&
    context.mana < 500 &&
    context.life >= context.mana * 3;
  const activeNames = new Set(
    (context.currentReservationNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  const compatible: SpiritOption[] = [];
  const excluded: ExcludedSpiritOption[] = [];

  for (const opt of options) {
    if (context.hasEmbraceTheNight === true && opt.spiritDelta > 0) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "incompatible_embrace_the_night_zero_spirit",
      });
      continue;
    }
    const baseName = normalizeSpiritOptionBaseName(opt.label);
    if (activeNames.has(baseName)) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "already_active_reservation",
      });
      continue;
    }
    if (opt.optionId === "buff_archmage" || baseName === "archmage") {
      if (noMana) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
        });
        continue;
      }
      if (nonSpellAttack || isPureMartialNonSpell || isLowManaLifeNonSpell) {
        excluded.push({
          optionId: opt.optionId,
          label: opt.label,
          reason: nonSpellAttack
            ? "incompatible_non_spell_main_skill"
            : isPureMartialNonSpell
              ? "incompatible_martial_archetype_non_spell"
              : "incompatible_low_mana_life_non_spell",
        });
        continue;
      }
    }
    if (noMana && (baseName.startsWith("clarity") || baseName === "mana remnants")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: context.hasBloodMagic ? "incompatible_blood_magic" : "incompatible_zero_mana",
      });
      continue;
    }
    if (noEs && (opt.optionId === "buff_grim_feast" || baseName === "grim feast")) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: "incompatible_zero_energy_shield",
      });
      continue;
    }
    if (
      (noEs || noEvasion) &&
      (opt.optionId === "buff_ghost_dance" || baseName === "ghost dance")
    ) {
      excluded.push({
        optionId: opt.optionId,
        label: opt.label,
        reason: noEs ? "incompatible_zero_energy_shield" : "incompatible_zero_evasion",
      });
      continue;
    }
    compatible.push(opt);
  }
  return { compatible, excluded };
}
