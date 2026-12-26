// SPDX-License-Identifier: GPL-3.0-only
import { ownValue } from "@pob4agents/core";
export type Ground10RiskLevel = "HIGH" | "MEDIUM" | "LOW";
export type Ground10Surface = "S1" | "S2" | "S3";
export type GroundVerificationStatus = "verified_0_5_5" | "needs_review_1_0" | "verified_1_0";

export interface Ground10RiskMeta {
  readonly slug: string;
  readonly risk: Ground10RiskLevel;
  readonly surfaces: readonly Ground10Surface[];
  readonly driftReason: string;
  readonly dayOneCheck: string;
  readonly status: GroundVerificationStatus;
}

export type GroundRiskOverrideHook = (
  slug: string,
  base: Ground10RiskMeta | null,
) => Ground10RiskMeta | null;

type CompactRiskEntry = readonly [
  risk: Ground10RiskLevel,
  surfaces: readonly Ground10Surface[],
  driftReason: string,
  dayOneCheck: string,
];

const RAW_RISK_1_0_TABLE: Readonly<Record<string, CompactRiskEntry>> = {
  // HIGH (16)
  uncut_gems_and_jewellers_sockets: [
    "HIGH",
    ["S1"],
    "1.0 gem socket progression, 57 new skills, Banner/Totem/Crossbow/Hazard rules remain patch-sensitive.",
    "pob2 skills --json; verify Data/CurrencyNames.lua & Gems socket rules",
  ],
  spirit_reservation_and_weapon_sets: [
    "HIGH",
    ["S2", "S3"],
    "1.0 6-Act campaign (+100 Spirit) and Duelist Master at Arms 3rd Weapon Set; verify WS1/WS2/WS3 Spirit reservation.",
    "pob2 spirit --json on multi weapon-set build",
  ],
  waystone_revives_portal_scaling: [
    "HIGH",
    ["S3"],
    "Waystone portal/revive scaling (max 6 revives) and 1.0 failable maps/Commander endgame rules remain patch-sensitive.",
    "Verify 1.0 Revival Availability keyword and Atlas Commander/Map updates",
  ],
  tablets_in_map_device_and_towers: [
    "HIGH",
    ["S3"],
    "Tablet placement (Map Device vs Towers) already flipped 0.3->0.5 and remains a recurring endgame balance lever.",
    "Verify Map Device UI and AtlasUpgradeItem data",
  ],
  atlas_masters_and_pinnacles_0_5: [
    "HIGH",
    ["S3"],
    "1.0 rebuilt the Core Atlas Tree (75 pts, 3 pts/pinnacle) and updated Jado/Doryani master options.",
    "Scan Data/Bosses.lua + WorldAreas.lua for Atlas masters/pinnacles",
  ],
  crafting_tiered_basic_orbs_floors: [
    "HIGH",
    ["S3"],
    "Greater/Perfect orb ilvl floors (35/50 and 44/70) are direct crafting balance levers across patches.",
    "pob2 craft odds --base <B> --ilvl 82 --lever 'Perfect Exalted Orb'",
  ],
  crafting_essences_vs_perfect_corrupted_essences: [
    "HIGH",
    ["S3"],
    "Essence tiers and Perfect/Corrupted essence behavior frequently shift across crafting patches.",
    "pob2 craft inspect --base <B>; verify essence & perfect_essence pools",
  ],
  crafting_verisium_alloys_and_runeforging_0_5: [
    "HIGH",
    ["S3"],
    "1.0 retuned Verisium Alloys (Celestial/Swift) and Fluxes; Runeforging recipes remain balance-sensitive.",
    "Compare Data/ModRunes.lua and Data/VerisiumCrafts.lua across patches",
  ],
  crafting_verisium_unique_only_upgrade_bases_1_0: [
    "HIGH",
    ["S3"],
    "1.0 Verisium Anvil unique-only Runeforged/Runemastered base registry may expand as new Runeforging recipes ship.",
    "Audit Data/Bases/*.lua and Data/VerisiumCrafts.lua for new *Verisium* bases",
  ],
  crafting_omens_sinistral_dextral_whittling_catalysing: [
    "HIGH",
    ["S3"],
    "1.0 removed 4 Ritual Chaotic Omens; Ritual Omen roster and Whittling rules may shift in future patches.",
    "pob2 craft next --file <f> --want <mod>; verify Omen list",
  ],
  crafting_abyssal_desecration_bones_and_well: [
    "HIGH",
    ["S3"],
    "1.0 keeps Abyssal Desecration core and explicitly bars Fracturing Desecrated mods.",
    "Check Data/ModVeiled.lua and base_items across patches",
  ],
  crafting_essence_of_the_abyss_mark_loop: [
    "HIGH",
    ["S3"],
    "Essence of the Abyss / Mark of the Abyssal Lord loop (+ Crystallisation on Essences & Alloys) is patch-sensitive.",
    "Check Data/Essence.lua and Data/ModItem.lua EssenceAbyss entries",
  ],
  crafting_liquid_emotions_jewel_crafting: [
    "HIGH",
    ["S1", "S3"],
    "1.0 updated 63 jewel sockets (-30% radius) and Liquid Contempt/Melancholy jewel crafting rules.",
    "Check liquid/Ancient source_pool on rare jewel inspect",
  ],
  druid_shapeshifting_and_talismans_0_4: [
    "HIGH",
    ["S2"],
    "Talisman 2H Str/Int weapon bases (31 in 1.0) and Bear/Wolf/Wyvern shapeshifting balance may shift across patches.",
    "Check Data/Bases/talisman.lua and shapeshift skill interactions",
  ],
  classes_released_vs_1_0_upcoming: [
    "HIGH",
    ["S2"],
    "1.0 ships 10 playable classes / 27 ascendancies (adding Duelist/Shadow); future patches add Marauder/Templar.",
    "Scan TreeData/1_0/tree.lua classes and ascendancies dynamically",
  ],
  gold_economy_respec_gamble_async_trade: [
    "HIGH",
    ["S2", "S3"],
    "Gold respec curve (15-10,129/pt, Atlas 5,000) and 1.0 Hooded One gem reshaping shift with economy tuning.",
    "Verify Data/Misc.lua goldRespecPrices & AtlasPassiveRespecCost",
  ],
  crafting_single_crafted_mod_cap_0_5: [
    "HIGH",
    ["S3"],
    "Max-1 Crafted mod & fractured slot occupation rule (with 1.0 Fractured Essence of the Breach) is a key crafting lever.",
    "pob2 craft inspect on dual-crafted fixture",
  ],
  // MEDIUM (30)
  quality_multiplicative_more: [
    "MEDIUM",
    ["S3"],
    "1% MORE quality structure is stable, though caps (20%/30%) may be tuned.",
    "Verify 20% quality DPS multiplier on weapon",
  ],
  base_crit_damage_bonus_100: [
    "MEDIUM",
    ["S3"],
    "+100% base crit bonus is a balance constant in Data/Misc.lua.",
    "Verify base_critical_hit_damage_bonus in Data/Misc.lua",
  ],
  support_gems_0_3_tiered_freedom: [
    "MEDIUM",
    ["S2", "S3"],
    "Multi-copy support gem and gemFamily rules may adjust in 1.0.",
    "Check gemFamily enforcement in pob2 skills --json",
  ],
  lineage_supports_endgame: [
    "MEDIUM",
    ["S3"],
    "Lineage support drop pools are tied to endgame content.",
    "Verify isLineage flags in Data/Gems.lua",
  ],
  meta_gems_energy_mechanics: [
    "MEDIUM",
    ["S3"],
    "PoB2 v0.26.0 CalcTriggers.lua models Meta-Gem Energy and 100% Ailment Threshold cap; Energy thresholds remain balance-sensitive.",
    "Check Modules/CalcTriggers.lua and Meta gem Energy fields in pob2 skills",
  ],
  armour_formula_and_before_resistances: [
    "MEDIUM",
    ["S3"],
    "Armour 10x hit coefficient is a tunable formula constant.",
    "Verify Phys Max Hit mitigation curve in CalcDefence.lua",
  ],
  deflection_0_5_formula: [
    "MEDIUM",
    ["S3"],
    "Deflection (40% base / 95% cap) was reworked in 0.5 and may be retuned.",
    "Check BasePercentDamageDeflected in Data/Misc.lua",
  ],
  passive_block_cap_50_and_active_block: [
    "MEDIUM",
    ["S1", "S3"],
    "50% passive block cap and block notables may shift with 1.0 tree expansion.",
    "Check block cap and new tree notables in 1.0",
  ],
  grim_feast_minion_revival_rework: [
    "MEDIUM",
    ["S1", "S3"],
    "Grim Feast underwent repeated reworks since 0.2.",
    "Verify Grim Feast skill effect in 1.0 Data/Skills",
  ],
  keystone_mind_over_matter: [
    "MEDIUM",
    ["S3"],
    "MoM absorption ratio/penalties are balance-sensitive.",
    "Verify Mind Over Matter keystone stats in 1.0 tree",
  ],
  ignite_flammability_system: [
    "MEDIUM",
    ["S3"],
    "0.3+ Ignite Flammability system may receive numeric adjustments.",
    "Verify Flammability scaling in CalcOffence.lua",
  ],
  shock_chill_freeze_electrocute_thresholds: [
    "MEDIUM",
    ["S3"],
    "Ailment baseline magnitudes and thresholds are balance constants.",
    "Verify ailment thresholds in Data/Misc.lua",
  ],
  light_stun_vs_heavy_stun_mechanics: [
    "MEDIUM",
    ["S3"],
    "Light/Heavy stun 15% floor threshold is a tunable constant.",
    "Verify stun thresholds in CalcDefence.lua",
  ],
  charms_replace_utility_flasks: [
    "MEDIUM",
    ["S3"],
    "Charm charge economy and base types may expand in 1.0.",
    'Check Data/Bases/flask.lua (type = "Charm") in 1.0',
  ],
  crafting_tier_numbering_t1_is_best: [
    "MEDIUM",
    ["S3"],
    "T1-is-best display convention is stable, but family tier counts shift if new tiers are added.",
    "Verify displayTier vs internal rank on 1.0 mod pools",
  ],
  crafting_homogenising_and_recombinators_removed: [
    "MEDIUM",
    ["S3"],
    "Removed mechanics (except Scouring) could return in future patches.",
    "Verify patch notes for Homogenising/Recombinator status",
  ],
  crafting_fracturing_orb_4_mod_rule: [
    "MEDIUM",
    ["S3"],
    "4-mod minimum and Crafted-slot lock could be adjusted in crafting updates.",
    "Verify fracturing eligibility rules in 1.0",
  ],
  crafting_sanctification_and_corruption_finishers: [
    "MEDIUM",
    ["S3"],
    "1.0 fixed Sanctification roll bounds back to 0.78-1.22x and raised item quality hard cap to 50%.",
    "Verify Classes/Item.lua sanctified lock and 1.0 quality/Sanctification rules",
  ],
  crafting_augment_sockets_overwrite_and_bonded: [
    "MEDIUM",
    ["S1", "S2"],
    "Overwrite behavior and Shaman Bonded gate may interact with 1.0 classes/sockets.",
    "Verify ModRunes.lua overwrite & Bonded rules",
  ],
  culling_strike_rarity_thresholds: [
    "MEDIUM",
    ["S3"],
    "35/20/10/5% rarity culling thresholds are numeric balance constants.",
    "Verify culling thresholds in 1.0",
  ],
  leech_one_second_and_40k_hit_cap: [
    "MEDIUM",
    ["S3"],
    "1s leech duration and 40k per-hit cap are numeric constants.",
    "Verify leech cap constants in CalcOffence.lua",
  ],
  vaal_temple_incursion_currencies_0_4: [
    "MEDIUM",
    ["S3"],
    "Vaal Temple / Incursion crafting orbs may shift drop sources or outcomes in 1.0.",
    "Verify Architect's Orb / Vaal Cultivation entries in 1.0",
  ],
  crafting_desecration_mixed_unveil_pool: [
    "MEDIUM",
    ["S3"],
    "1.0 bars Fracturing Desecrated mods and updates Focus/Wand pools; unomened Collarbone slot distribution remains community-verified.",
    "pob2 craft odds --base <B> --lever 'Ancient Collarbone' --omen omen_of_dextral_necromancy",
  ],
  crafting_jewellery_catalyst_quality_window: [
    "MEDIUM",
    ["S3"],
    "1.0 raised item quality hard cap to 50% and made Essence of the Breach (+20% Maximum Quality) Fractured; Catalysing-Omen weight boost remains empirical.",
    "Verify Data/Essence.lua EssenceBreach and 50% quality cap across patches",
  ],
  // LOW (13)
  damage_conversion_two_step: [
    "LOW",
    ["S3"],
    "Core PoE2 two-step post-conversion scaling architecture.",
    "Spot-check CalcOffence.lua conversion pass",
  ],
  gain_as_extra_scaling: [
    "LOW",
    ["S3"],
    "Core PoE2 single-hop gain-as-extra scaling rule.",
    "Spot-check new 1.0 gain-as-extra modifiers",
  ],
  attribute_inherent_bonuses: [
    "LOW",
    ["S2"],
    "Base Str/Dex/Int inherent bonuses are foundational rules.",
    "Verify Str/Dex/Int per-point bonuses in Data/Misc.lua",
  ],
  accuracy_distance_penalty: [
    "LOW",
    ["S3"],
    "20-90 unit ranged accuracy falloff is a core combat design rule.",
    "Check HitChance vs distance curve",
  ],
  evasion_spells_and_acrobatics: [
    "LOW",
    ["S3"],
    "Evasion works against non-AoE spells (can_evade_spells=1, 95% cap); Acrobatics was removed from the passive tree in 0.3+.",
    "Verify can_evade_spells and DefaultMaxEvadeChancePercent in Data/Misc.lua",
  ],
  energy_shield_chaos_2x_and_bleed_poison_bypass: [
    "LOW",
    ["S3"],
    "2x Chaos ES damage and bleed/poison bypass are core PoE2 identity rules.",
    "Verify CI vs non-CI chaos damage calculation",
  ],
  keystone_chaos_inoculation: [
    "LOW",
    ["S3"],
    "CI (1 Life + Chaos & Bleed immunity) is a foundational keystone.",
    "Verify CI Life=1 and immunities on diagnose",
  ],
  keystone_eldritch_battery: [
    "LOW",
    ["S3"],
    "EB ES->Mana conversion architecture is stable.",
    "Verify EB conversion ratio in 1.0 tree",
  ],
  keystone_glancing_blows: [
    "LOW",
    ["S3"],
    "Glancing Blows lucky deflection / unlucky evasion design is stable.",
    "Verify Glancing Blows text in 1.0 tree",
  ],
  keystone_avatar_of_fire: [
    "LOW",
    ["S3"],
    "75% conversion rate is a single stable keystone constant.",
    "Verify Avatar of Fire conversion %",
  ],
  crafting_no_scour_no_alteration_no_bench: [
    "LOW",
    ["S3"],
    "No Scouring/Alteration/Bench is core PoE2 crafting identity.",
    "Verify lever catalog contains no Scouring/Alteration",
  ],
  armour_and_shield_movement_speed_penalties: [
    "LOW",
    ["S3"],
    "Inherent body armour & shield move speed penalties are baseline item rules.",
    "Verify move penalty fields on Body Armour / Shield bases",
  ],
  resistances_cap_and_overcap_buffer: [
    "LOW",
    ["S3"],
    "75% cap + overcap buffer (never equalizing) is a stable defensive rule.",
    "Verify resistance audit policy on diagnose/fix-gaps",
  ],
  sorcery_ward_barrier_cap: [
    "MEDIUM",
    ["S3"],
    "GGG reduced Sorcery Ward's barrier cap from 32,000 (0.5.5) to 5,000 in 1.0.0; PoB2 v0.26.0 stores 5,000 in other.lua without clamping ElementalAegisValue in CalcDefence.lua.",
    "Check Sorcery Ward on a Witchhunter whose combined Armour and Evasion exceeds 16,667.",
  ],
  verglas_ice_crystal_extra_cold: [
    "MEDIUM",
    ["S3"],
    "PoB2 v0.26.0 still does not simulate Verglas crystal-life extra Cold (1% per 2,000 life); Frost Wall crystal life was cut 400%->100% in 1.0.",
    "Verify Data/Skills/sup_int.lua SupportVerglasPlayer stat handling in PoB2",
  ],
  verisium_manifestations_unsimulated: [
    "MEDIUM",
    ["S3"],
    "PoB2 v0.26.0 still does not model Verisium Manifestations minion DPS or Runic Ward expenditure.",
    "Verify Data/Skills/other.lua VerisiumManifestationPlayer simulation status",
  ],
  glacial_bolt_crystal_overlap_and_500ms_penalty: [
    "MEDIUM",
    ["S3"],
    "PoB2 v0.26.0 still models single-crystal baseline and encodes the -80% non-self <500ms shatter penalty (act_str.lua:9923).",
    "Verify Data/Skills/act_str.lua ice_crystals_damage_+%_final_for_first_500_ms_when_not_killed_by_self",
  ],
  duelist_1_0_ascendancies_master_at_arms_and_knight: [
    "MEDIUM",
    ["S1", "S2"],
    "PoB2 v0.26.0 ships native TreeData/1_0 and 3rd Weapon Set, while select Duelist variantEffects and Warband unlockConstraints still require red-text monitoring.",
    "Re-run live red_text_probe on Duelist Master at Arms & Knight after upstream PoB2 updates",
  ],
  shadow_1_0_ascendancies_assassin_and_infiltrator: [
    "MEDIUM",
    ["S1", "S2"],
    "PoB2 v0.26.0 ships native TreeData/1_0, while select Shadow Necrotic Poison, Darkness/Shadowcloak, and Shade split mechanics still require red-text monitoring.",
    "Re-run live red_text_probe on Shadow Assassin & Infiltrator after upstream PoB2 updates",
  ],
  necrotic_poison_1_0: [
    "MEDIUM",
    ["S3"],
    "1.0.0 introduced Necrotic Poison (4s base Poison duration, uncapped simultaneous stacks, 16s Lethal Venom override); PoB2 CalcOffence.lua does not yet separate Necrotic stack caps.",
    "Verify Data/Misc.lua BasePoisonDuration=4 & AssasinNecroticPoisonDurationOverrideMs=16000",
  ],
  decay_debuff_1_0: [
    "MEDIUM",
    ["S3"],
    "1.0.0 added non-damaging Decay debuff, SupportDecayPlayer (+100% more Decay, -25% less Dmg), and PoB2 v0.26.0 CalcPerform.lua doDecay uptime modeling.",
    "Verify Modules/CalcPerform.lua doDecay & Data/Skills/sup_int.lua SupportDecayPlayer",
  ],
  gas_cloud_1_0_mechanics: [
    "MEDIUM",
    ["S3"],
    "1.0.0 reworked Gas Clouds to a single Necrotic Poison and removed Ignited-enemy auto-detonation (Detonator-only); blast combos remain unmodeled in CalcOffence.lua.",
    "Verify Data/Skills/act_dex.lua GasArrowPlayer & act_str.lua ToxicGrenadePlayer",
  ],
  maximum_charges_1_0_tree_cap: [
    "MEDIUM",
    ["S2", "S3"],
    "1.0.0 removed all +1 max Charge tree notables and halved the three +2 notables (Overflowing Power/Fervour/Endurance) to +1 (Base 3 + Tree 1 = 4).",
    "Verify Data/Misc.lua max_*_charges=3 and TreeData/1_0/tree.lua nodes #5663/#21537/#65204",
  ],
  item_rarity_currency_and_negative_iir: [
    "MEDIUM",
    ["S3"],
    "PoE2 IIR affects Currency drop tiers and Player/Area IIR buckets multiply (with Player diminishing returns & Negative IIR white-base farming); exact diminishing curve remains unpublished.",
    "Verify in-game ItemRarity tooltip and Patch 1.0+ Rarity/Currency drop rules",
  ],
  sekhemas_honour_resistance_and_relics: [
    "MEDIUM",
    ["S3"],
    "Trial of the Sekhemas Honour Resistance cap (75%/90% hard max), 1.0 Ward-causes-Honour-loss rule, and Zarokh Unique Relic quantity scaling remain patch-sensitive.",
    "Verify in-game HonourResistance tooltip, Patch 1.0+ Ward/Honour rules, and Zarokh Relic drops",
  ],
  darkness_rage_valour_emotion_exclusivity_1_0: [
    "MEDIUM",
    ["S1", "S2"],
    "PoE2 1.0 Darkness/Rage/Valour emotion pool mutual exclusion and Meginord's Girdle 1.0 Str>=200 Rage trigger are not yet modeled in PoB2 v0.26.0 calc modules.",
    "Verify Data/Misc.lua Darkness/Rage/Valour constants, Data/Skills/sup_str.lua SupportDeathsFuryPlayer, and live PoB2 calc modeling",
  ],
  blueflame_bracers_frostflame_elemental_discharge_core_1_0: [
    "MEDIUM",
    ["S2", "S3"],
    "Blueflame Bracers ColdCanIgnite landed in PoB2 v0.28.0+ (ModParser.lua), while Bloodmarked weapon Elemental Discharge remains nil in ModCache.lua and may gain upstream support in future releases.",
    "Verify Data/Uniques/gloves.lua Blueflame Bracers, Modules/ModParser.lua ColdCanIgnite, Data/Skills/other.lua Frostflame, and Data/ModCache.lua Bloodmarked ED status",
  ],
  elemental_discharge_damage_gate_and_blueflame_pipeline_1_0: [
    "MEDIUM",
    ["S3"],
    "Elemental Discharge post-conversion final-type damage gate (DealNoFire/DealNoCold/DealNoLightning) and Blueflame Bracers Fire->Cold interaction with Gain-as-Extra-Fire are core skill mechanics.",
    "Verify Data/Skills/sup_int.lua elemental_discharge_no_physical_chaos_damage and Data/Uniques/gloves.lua Fire->Cold conversion",
  ],
  blueflame_elemental_discharge_deadlocks_and_embitter_traps_1_0: [
    "MEDIUM",
    ["S2", "S3"],
    "Elemental Discharge Support ailment-lockout, Embitter DamageGainIsOnlyCold, and Bloodmarked ED Fire-only tags define deterministic zero-damage/zero-trigger deadlocks.",
    "Verify Data/Skills/sup_int.lua SupportElementalDischargePlayer/SupportEmbitterPlayer and Data/Skills/other.lua TriggeredElementalDischargeOnConsumeIgnitePlayer tags",
  ],
  shrine_buffs_and_vampiric_shrines_1_0: [
    "MEDIUM",
    ["S3"],
    "PoE2 1.0 Bloodmarked Conqueror helmet Vampiric Shrine conversion and alternating Shrine buff items remain unmodeled (nil) in PoB2 v0.28.1 Data/ModCache.lua.",
    "Verify Data/ModBloodmarked.lua ConquerorsHelmetVampireShrines1, Data/ModItemExclusive.lua UniqueShrineBuffAlternating1, and Data/ModCache.lua status",
  ],
};

export function getGround10RiskMeta(
  slug: string,
  options: {
    readonly patchVerified?: string | undefined;
    readonly activeEnginePatch?: string | undefined;
    readonly hook?: GroundRiskOverrideHook | undefined;
  } = {},
): Ground10RiskMeta | null {
  const raw = ownValue(RAW_RISK_1_0_TABLE, slug);
  let meta: Ground10RiskMeta | null = null;
  if (raw !== undefined) {
    const [risk, surfaces, driftReason, dayOneCheck] = raw;
    const active = (options.activeEnginePatch ?? "").trim();
    const verified = (options.patchVerified ?? "0.5.5").trim();
    let status: GroundVerificationStatus;
    if (verified.startsWith("1.")) {
      status = "verified_1_0";
    } else if (active.startsWith("1.")) {
      status = "needs_review_1_0";
    } else {
      status = "verified_0_5_5";
    }
    meta = { slug, risk, surfaces, driftReason, dayOneCheck, status };
  }
  return options.hook !== undefined ? options.hook(slug, meta) : meta;
}

export const GROUND_1_0_RISK_SLUGS: readonly string[] = Object.keys(RAW_RISK_1_0_TABLE);

export function getGround10RiskSummary(): {
  readonly total: number;
  readonly high: number;
  readonly medium: number;
  readonly low: number;
} {
  let high = 0;
  let medium = 0;
  let low = 0;
  for (const entry of Object.values(RAW_RISK_1_0_TABLE)) {
    if (entry[0] === "HIGH") {
      high += 1;
    } else if (entry[0] === "MEDIUM") {
      medium += 1;
    } else {
      low += 1;
    }
  }
  return { total: high + medium + low, high, medium, low };
}
