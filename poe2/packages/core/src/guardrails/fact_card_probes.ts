// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "../guards.js";
import type { FactCard } from "./fact_cards.js";

export type FactCardProbeKind =
  | "misc_constant"
  | "tree_classes"
  | "gems_field"
  | "craft_rule"
  | "engine_stat"
  | "lua_pattern";

export type FactCardProbeComparator = "eq" | "gte" | "lte" | "contains" | "exists";
export type FactCardProbeValue = string | number | boolean;

export interface FactCardProbeFallbackTarget {
  readonly target: string;
  readonly key?: string | undefined;
}

export interface FactCardProbeAssertion {
  readonly id: string;
  readonly slug: string;
  readonly kind: FactCardProbeKind;
  readonly description: string;
  readonly target: string;
  readonly fallbackTargets?: readonly FactCardProbeFallbackTarget[] | undefined;
  readonly key: string;
  readonly expected: FactCardProbeValue;
  readonly expectedByMajorMinor?: Readonly<Record<string, FactCardProbeValue>> | undefined;
  readonly comparator: FactCardProbeComparator;
}

export interface FactCardProbeOutcome {
  readonly assertionId: string;
  readonly passed: boolean;
  readonly skipped?: boolean | undefined;
  readonly actual?: string | number | boolean | null | undefined;
  readonly detail?: string | undefined;
}

export type FactCardProbeRunner = (
  assertion: FactCardProbeAssertion,
  card: FactCard,
  activeEnginePatch?: string | null,
) => Promise<FactCardProbeOutcome> | FactCardProbeOutcome;

export type FactCardSelfCheckStatus = "verified" | "needs_review" | "unprobed";

export interface VerifiedFactCardEntry {
  readonly slug: string;
  readonly title: string;
  readonly patchVerified: string;
  readonly status: FactCardSelfCheckStatus;
  readonly badge: "[已核验]" | "[待复核]" | "[未探针]";
  readonly riskLevel: "HIGH" | "MEDIUM" | "LOW" | null;
  readonly assertionsTotal: number;
  readonly assertionsPassed: number;
  readonly assertionsFailed: number;
  readonly results: readonly FactCardProbeOutcome[];
  readonly reasons: readonly string[];
}

export interface GroundVerificationReport {
  readonly ok: true;
  readonly game: "poe2";
  readonly activeEnginePatch: string | null;
  readonly nativeEngineDataPatch?: string | null | undefined;
  readonly totalCards: number;
  readonly verifiedCount: number;
  readonly needsReviewCount: number;
  readonly unprobedCount: number;
  readonly entries: readonly VerifiedFactCardEntry[];
}

/**
 * Deterministic engine-probe assertion descriptors for `#38` self-checking `ground` cards.
 * Every assertion binds a fact card slug to a concrete PoB2 runtime constant, table, or file.
 */
export const FACT_CARD_PROBE_ASSERTIONS: readonly FactCardProbeAssertion[] = [
  {
    id: "armour_ratio_10",
    slug: "armour_formula_and_before_resistances",
    kind: "misc_constant",
    description: "Armour mitigation divisor ArmourRatio == 10 in Modules/Data.lua",
    target: "Modules/Data.lua",
    key: "ArmourRatio",
    expected: 10,
    comparator: "eq",
  },
  {
    id: "deflection_base_40",
    slug: "deflection_0_5_formula",
    kind: "misc_constant",
    description: "BasePercentDamageDeflected == 40 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "BasePercentDamageDeflected",
    expected: 40,
    comparator: "eq",
  },
  {
    id: "base_crit_bonus_100",
    slug: "base_crit_damage_bonus_100",
    kind: "misc_constant",
    description: "Player base_critical_hit_damage_bonus == 100 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "base_critical_hit_damage_bonus",
    expected: 100,
    comparator: "eq",
  },
  {
    id: "passive_block_cap_50",
    slug: "passive_block_cap_50_and_active_block",
    kind: "misc_constant",
    description: "Passive base max block == 50 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "object_inherent_base_maximum_block_%_from_ot",
    expected: 50,
    comparator: "eq",
  },
  {
    id: "evasion_can_evade_spells",
    slug: "evasion_spells_and_acrobatics",
    kind: "misc_constant",
    description: "can_evade_spells == 1 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "can_evade_spells",
    expected: 1,
    comparator: "eq",
  },
  {
    id: "evasion_default_max_95",
    slug: "evasion_spells_and_acrobatics",
    kind: "misc_constant",
    description: "DefaultMaxEvadeChancePercent == 95 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "DefaultMaxEvadeChancePercent",
    expected: 95,
    comparator: "eq",
  },
  {
    id: "attr_dex_accuracy_6",
    slug: "attribute_inherent_bonuses",
    kind: "misc_constant",
    description: "AccuracyPerDexBase == 6 in Modules/Data.lua",
    target: "Modules/Data.lua",
    key: "AccuracyPerDexBase",
    expected: 6,
    comparator: "eq",
  },
  {
    id: "accuracy_falloff_start_20",
    slug: "accuracy_distance_penalty",
    kind: "misc_constant",
    description: "AccuracyFalloffStart == 20 in Modules/Data.lua",
    target: "Modules/Data.lua",
    key: "AccuracyFalloffStart",
    expected: 20,
    comparator: "eq",
  },
  {
    id: "accuracy_falloff_end_90",
    slug: "accuracy_distance_penalty",
    kind: "misc_constant",
    description: "AccuracyFalloffEnd == 90 in Modules/Data.lua",
    target: "Modules/Data.lua",
    key: "AccuracyFalloffEnd",
    expected: 90,
    comparator: "eq",
  },
  {
    id: "es_recharge_delay_4000ms",
    slug: "energy_shield_chaos_2x_and_bleed_poison_bypass",
    kind: "misc_constant",
    description: "BaseShieldRegenCooldownTimeMs == 4000 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "BaseShieldRegenCooldownTimeMs",
    expected: 4000,
    comparator: "eq",
  },
  {
    id: "ignite_duration_4s",
    slug: "ignite_flammability_system",
    kind: "misc_constant",
    description: "BaseIgniteDuration == 4 (0.5) / 5 (1.0) in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "BaseIgniteDuration",
    expected: 4,
    expectedByMajorMinor: { "1.0": 5 },
    comparator: "eq",
  },
  {
    id: "shock_duration_8s",
    slug: "shock_chill_freeze_electrocute_thresholds",
    kind: "misc_constant",
    description: "BaseShockDuration == 8 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "BaseShockDuration",
    expected: 8,
    comparator: "eq",
  },
  {
    id: "ailment_threshold_life_0_5",
    slug: "shock_chill_freeze_electrocute_thresholds",
    kind: "misc_constant",
    description: "PlayerAilmentThresholdLifeFactor == 0.5 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "PlayerAilmentThresholdLifeFactor",
    expected: 0.5,
    comparator: "eq",
  },
  {
    id: "culling_normal_35",
    slug: "culling_strike_rarity_thresholds",
    kind: "misc_constant",
    description: "CullingStrikeNormalThreshold == 35 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "CullingStrikeNormalThreshold",
    expected: 35,
    comparator: "eq",
  },
  {
    id: "culling_unique_5",
    slug: "culling_strike_rarity_thresholds",
    kind: "misc_constant",
    description: "CullingStrikeUniqueThreshold == 5 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "CullingStrikeUniqueThreshold",
    expected: 5,
    comparator: "eq",
  },
  {
    id: "leech_40k_hit_cap",
    slug: "leech_one_second_and_40k_hit_cap",
    kind: "misc_constant",
    description: "EffectiveMaxDamageForLeech == 40000 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "EffectiveMaxDamageForLeech",
    expected: 40000,
    comparator: "eq",
  },
  {
    id: "sprint_min_time_100ms",
    slug: "armour_and_shield_movement_speed_penalties",
    kind: "misc_constant",
    description: "dodge_roll_sprint_minimum_time_ms == 100 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "dodge_roll_sprint_minimum_time_ms",
    expected: 100,
    comparator: "eq",
  },
  {
    id: "gold_atlas_respec_5000",
    slug: "gold_economy_respec_gamble_async_trade",
    kind: "misc_constant",
    description: "AtlasPassiveRespecCost == 5000 in Data/Misc.lua",
    target: "Data/Misc.lua",
    key: "AtlasPassiveRespecCost",
    expected: 5000,
    comparator: "eq",
  },
  {
    id: "lineage_field_in_gems_lua",
    slug: "lineage_supports_endgame",
    kind: "gems_field",
    description: "Data/Gems.lua defines lineage = true tags for Lineage supports",
    target: "Data/Gems.lua",
    key: "lineage = true",
    expected: true,
    comparator: "exists",
  },
  {
    id: "gem_family_in_skills_lua",
    slug: "support_gems_0_3_tiered_freedom",
    kind: "lua_pattern",
    description: "Data/Skills/sup_int.lua defines gemFamily support categories",
    target: "Data/Skills/sup_int.lua",
    key: "gemFamily",
    expected: true,
    comparator: "exists",
  },
  {
    id: "tree_classes_count_8",
    slug: "classes_released_vs_1_0_upcoming",
    kind: "tree_classes",
    description:
      "Runtime TreeData/tree.lua playable class count matches active patch (8 in 0.5, 10 in 1.0)",
    target: "TreeData/tree.lua",
    key: "classCount",
    expected: 8,
    expectedByMajorMinor: { "1.0": 10 },
    comparator: "eq",
  },
  {
    id: "spirit_quest_rewards_present",
    slug: "spirit_reservation_and_weapon_sets",
    kind: "lua_pattern",
    description: "Data/QuestRewards.lua defines permanent +Spirit campaign rewards",
    target: "Data/QuestRewards.lua",
    key: "to Spirit",
    expected: true,
    comparator: "exists",
  },
  {
    id: "charms_base_file_present",
    slug: "charms_replace_utility_flasks",
    kind: "lua_pattern",
    description:
      'Data/Bases/charm.lua (legacy) or Data/Bases/flask.lua (type = "Charm") defines PoE2 Belt Charms',
    target: "Data/Bases/charm.lua",
    fallbackTargets: [{ target: "Data/Bases/flask.lua", key: 'type = "Charm"' }],
    key: "Charm",
    expected: true,
    comparator: "exists",
  },
  {
    id: "talisman_weapon_class_present",
    slug: "druid_shapeshifting_and_talismans_0_4",
    kind: "lua_pattern",
    description: "Data/Bases/talisman.lua defines PoE2 Talisman weapon class",
    target: "Data/Bases/talisman.lua",
    key: "Talisman",
    expected: true,
    comparator: "exists",
  },
  {
    id: "verisium_crafts_present",
    slug: "crafting_verisium_alloys_and_runeforging_0_5",
    kind: "lua_pattern",
    description: "Data/VerisiumCrafts.lua exists for 0.5 Verisium Runeforging",
    target: "Data/VerisiumCrafts.lua",
    key: "return",
    expected: true,
    comparator: "exists",
  },
];

const PATCH_MAJOR_MINOR_RE = /^v?(\d+)[._](\d+)/i;

export function parsePatchMajorMinor(version: string): readonly [number, number] | null {
  const match = PATCH_MAJOR_MINOR_RE.exec(version.trim());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  return [Number.parseInt(match[1], 10), Number.parseInt(match[2], 10)] as const;
}

function resolveProbeExpected(
  assertion: FactCardProbeAssertion,
  activeEnginePatch?: string | null,
): FactCardProbeValue {
  const overrides = assertion.expectedByMajorMinor;
  if (overrides === undefined || activeEnginePatch === undefined || activeEnginePatch === null) {
    return assertion.expected;
  }
  const parsed = parsePatchMajorMinor(activeEnginePatch);
  if (parsed === null) {
    return assertion.expected;
  }
  const majorMinor = `${parsed[0]}.${parsed[1]}`;
  return ownValue(overrides, majorMinor) ?? assertion.expected;
}

export function getFactCardProbeAssertions(slug?: string): readonly FactCardProbeAssertion[] {
  if (slug === undefined) {
    return FACT_CARD_PROBE_ASSERTIONS;
  }
  return FACT_CARD_PROBE_ASSERTIONS.filter((a) => a.slug === slug);
}

export function evaluateFactCardAssertionValue(
  assertion: FactCardProbeAssertion,
  actual: string | number | boolean | null | undefined,
  detail?: string,
  activeEnginePatch?: string | null,
): FactCardProbeOutcome {
  if (actual === undefined || actual === null) {
    return {
      assertionId: assertion.id,
      passed: false,
      actual: actual ?? null,
      detail: detail ?? `Missing actual value for ${assertion.target}:${assertion.key}`,
    };
  }

  const expected = resolveProbeExpected(assertion, activeEnginePatch);
  let passed = false;
  switch (assertion.comparator) {
    case "eq":
      if (typeof expected === "number" && typeof actual === "number") {
        passed = Math.abs(actual - expected) < 1e-6;
      } else {
        passed = actual === expected;
      }
      break;
    case "gte":
      passed = typeof expected === "number" && typeof actual === "number" && actual >= expected;
      break;
    case "lte":
      passed = typeof expected === "number" && typeof actual === "number" && actual <= expected;
      break;
    case "contains":
      passed = String(actual).toLowerCase().includes(String(expected).toLowerCase());
      break;
    case "exists":
      passed = Boolean(actual) === Boolean(expected);
      break;
  }

  return {
    assertionId: assertion.id,
    passed,
    actual,
    ...(detail !== undefined
      ? { detail }
      : passed
        ? {}
        : {
            detail: `Expected ${assertion.key} (${assertion.comparator}) ${String(expected)}, got ${String(actual)}`,
          }),
  };
}
