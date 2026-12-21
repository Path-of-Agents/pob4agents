// SPDX-License-Identifier: GPL-3.0-only
import { roundDecimals as roundTo } from "@pob4agents/core";
import type { Trade2QueryBody, Trade2StatFilter, Trade2StatGroup } from "@pob4agents/schema";
import {
  ATTACK_FLAT_SLOTS,
  ATTR_STAT_IDS,
  defaultCategoryForSlot,
  FORBIDDEN_WEIGHTED_STAT_IDS,
  GEM_LEVEL_RULES,
  GEM_LEVEL_SLOTS,
  isCrossbowWeaponContext,
  isSlotArmourLike,
  isSlotWeaponLike,
  OFFHAND_SLOTS,
  RESIST_STAT_IDS,
  TRARTHAN_CANNON_IMPLICIT_STAT_ID,
} from "./grad_tables.js";
import { lockSecurableQuery } from "./securable.js";

export { FORBIDDEN_WEIGHTED_STAT_IDS };

export type TradeFocusMode = "dps" | "balanced" | "ehp";

export interface GradDimEntry {
  readonly dStatPerUnit?: number | undefined;
  readonly dDpsPerUnit?: number | undefined;
  readonly dEhpPerUnit?: number | undefined;
  readonly relDpsPerUnit: number;
  readonly relEhpPerUnit: number;
  readonly scorePerUnit?: number | undefined;
}

export interface LoadBearingResistDeficit {
  readonly beforeSlack: number;
  readonly afterSlack: number;
  readonly lost: number;
}

export interface LoadBearingSlotReport {
  readonly slot: string;
  readonly resistDeficits?:
    | Readonly<Partial<Record<"Fire" | "Cold" | "Lightning" | "Chaos", LoadBearingResistDeficit>>>
    | undefined;
  readonly attributeDeficits?: Readonly<Partial<Record<"Str" | "Dex" | "Int", number>>> | undefined;
}

export interface SlotBuildContext {
  readonly slot: string;
  readonly category?: string | undefined;
  readonly isMinion?: boolean | undefined;
  readonly isSpell?: boolean | undefined;
  readonly isAttack?: boolean | undefined;
  readonly skillTags?: readonly string[] | undefined;
  readonly damageShares?:
    | Readonly<Partial<Record<"fire" | "cold" | "lightning" | "chaos" | "physical", number>>>
    | undefined;
  readonly overcapSlack?:
    | Readonly<Partial<Record<"fire" | "cold" | "lightning" | "chaos", number>>>
    | undefined;
  readonly currentEquipmentDefences?:
    | {
        readonly ar?: number | undefined;
        readonly ev?: number | undefined;
        readonly es?: number | undefined;
        readonly pdps?: number | undefined;
        readonly edps?: number | undefined;
        readonly dps?: number | undefined;
      }
    | undefined;
  readonly loadBearing?: LoadBearingSlotReport | undefined;
  readonly includeCorruptedLifePool?: boolean | undefined;
  readonly allowTrarthanCannon?: boolean | undefined;
}

export interface GradQueryBuildOptions {
  readonly focus?: TradeFocusMode | undefined;
  readonly ehpWeight?: number | undefined;
  readonly overcapBufferPct?: number | undefined;
  readonly minWeight?: number | undefined;
  readonly maxWeightedFilters?: number | undefined;
}

export interface BuiltGradQuery {
  readonly queryPayload: Trade2QueryBody;
  readonly weightsByStatId: Readonly<Record<string, number>>;
  readonly loadBearingConstraints: readonly string[];
  readonly skippedDimensions: readonly string[];
}

export function focusToEhpWeight(focus: TradeFocusMode | undefined): number {
  if (focus === "dps") {
    return 0.0;
  }
  if (focus === "ehp") {
    return 1.0;
  }
  return 0.5;
}

function addWeight(target: Map<string, number>, statId: string, weight: number): void {
  if (FORBIDDEN_WEIGHTED_STAT_IDS.has(statId) || !Number.isFinite(weight) || weight <= 0) {
    return;
  }
  const rounded = roundTo(weight, 2);
  if (rounded <= 0) {
    return;
  }
  const prev = target.get(statId) ?? 0;
  if (rounded > prev) {
    target.set(statId, rounded);
  }
}

function emitOffensiveWeights(
  dim: string,
  scaled: number,
  ctx: SlotBuildContext,
  slotLow: string,
  isArmour: boolean,
  isWeapon: boolean,
  tagSet: ReadonlySet<string>,
  weights: Map<string, number>,
  skipped: string[],
): void {
  const isMinion = ctx.isMinion === true;
  const shares = ctx.damageShares ?? {};
  const isAttackFlatSlot =
    ATTACK_FLAT_SLOTS.has(slotLow) && !(OFFHAND_SLOTS.has(slotLow) && isArmour);

  const flatAttackMap: Readonly<Record<string, readonly [string, string]>> = {
    flat_phys: ["explicit.stat_3032590688", "explicit.stat_1574590649"],
    flat_fire: ["explicit.stat_1573130764", "explicit.stat_849987426"],
    flat_cold: ["explicit.stat_4067062424", "explicit.stat_2347036682"],
    flat_light: ["explicit.stat_1754445556", "explicit.stat_2854751904"],
    flat_chaos: ["explicit.stat_674553446", "explicit.stat_262946222"],
  };
  const flatPair = flatAttackMap[dim];
  if (flatPair !== undefined) {
    if (isMinion) {
      addWeight(weights, flatPair[1], scaled);
    } else if (ctx.isSpell === true && ctx.isAttack !== true) {
      skipped.push(`${dim}:spell_no_attack_flat`);
    } else if (isWeapon) {
      skipped.push(`${dim}:weapon_uses_equipment_dps`);
    } else if (isAttackFlatSlot) {
      addWeight(weights, flatPair[0], scaled);
    } else {
      skipped.push(`${dim}:slot_cannot_roll_attack_flat`);
    }
    return;
  }

  if (dim === "inc_damage") {
    if (isMinion) {
      addWeight(weights, "explicit.stat_1589917703", scaled);
      if (isWeapon || slotLow === "helmet") {
        addWeight(weights, "explicit.stat_1798257884", scaled);
      }
      return;
    }
    addWeight(weights, "explicit.stat_2154246560", scaled);
    const eleShare = (shares.fire ?? 0) + (shares.cold ?? 0) + (shares.lightning ?? 0);
    if (eleShare >= 0.15) {
      addWeight(weights, "explicit.stat_3141070085", scaled * eleShare);
    }
    if ((shares.fire ?? 0) >= 0.15) {
      addWeight(weights, "explicit.stat_3962278098", scaled * (shares.fire ?? 0));
    }
    if ((shares.cold ?? 0) >= 0.15) {
      addWeight(weights, "explicit.stat_3291658075", scaled * (shares.cold ?? 0));
    }
    if ((shares.lightning ?? 0) >= 0.15) {
      addWeight(weights, "explicit.stat_2231156303", scaled * (shares.lightning ?? 0));
    }
    if ((shares.chaos ?? 0) >= 0.15) {
      addWeight(weights, "explicit.stat_736967255", scaled * (shares.chaos ?? 0));
    }
    if ((shares.physical ?? 0) >= 0.15 && !isWeapon) {
      addWeight(weights, "explicit.stat_1509134228", scaled * (shares.physical ?? 0));
    }
    return;
  }

  if (dim === "inc_spell_dmg") {
    if (!isMinion && (ctx.isSpell === true || tagSet.has("spell"))) {
      addWeight(weights, "explicit.stat_2974417149", scaled);
    } else {
      skipped.push("inc_spell_dmg:non_spell_or_minion");
    }
    return;
  }

  if (dim === "inc_attack_dmg") {
    if (isMinion) {
      skipped.push("inc_attack_dmg:minion_uses_inc_damage");
      return;
    }
    addWeight(weights, "explicit.stat_2843214518", scaled);
    const eleShare = (shares.fire ?? 0) + (shares.cold ?? 0) + (shares.lightning ?? 0);
    if (eleShare >= 0.15) {
      addWeight(weights, "explicit.stat_387439868", scaled * eleShare);
    }
    if (tagSet.has("melee")) {
      addWeight(weights, "explicit.stat_1002362373", scaled);
    }
    if (tagSet.has("projectile")) {
      addWeight(weights, "explicit.stat_1839076647", scaled);
    }
    return;
  }

  if (dim === "inc_crit_chance") {
    if (isMinion) {
      addWeight(weights, "explicit.stat_491450213", scaled);
      if (isWeapon) {
        addWeight(weights, "explicit.stat_1250712710", scaled);
      }
    } else {
      addWeight(weights, "explicit.stat_587431675", scaled);
      if (ctx.isSpell === true || tagSet.has("spell")) {
        addWeight(weights, "explicit.stat_737908626", scaled);
      }
      if (ctx.isAttack === true || tagSet.has("attack")) {
        addWeight(weights, "explicit.stat_2194114101", scaled);
      }
    }
    return;
  }

  if (dim === "crit_multi") {
    if (isMinion) {
      addWeight(weights, "explicit.stat_1854213750", scaled);
      if (isWeapon) {
        addWeight(weights, "explicit.stat_3057012405", scaled);
      }
    } else {
      addWeight(weights, "explicit.stat_3556824919", scaled);
      if (ctx.isSpell === true || tagSet.has("spell")) {
        addWeight(weights, "explicit.stat_274716455", scaled);
      }
      if (ctx.isAttack === true || tagSet.has("attack")) {
        addWeight(weights, "explicit.stat_3714003708", scaled);
      }
      if (isWeapon) {
        addWeight(weights, "explicit.stat_2694482655", scaled);
      }
    }
    return;
  }

  if (dim === "inc_speed") {
    if (isMinion) {
      addWeight(weights, "explicit.stat_3091578504", scaled);
      if (isWeapon) {
        addWeight(weights, "explicit.stat_1998951374", scaled);
      }
    } else if (isWeapon && ctx.isAttack === true) {
      skipped.push("inc_speed:weapon_local_as_excluded");
    } else {
      addWeight(weights, "explicit.stat_970213192", scaled);
      if (ctx.isAttack === true || tagSet.has("attack")) {
        addWeight(weights, "explicit.stat_681332047", scaled);
      }
      if (ctx.isSpell === true || tagSet.has("spell")) {
        addWeight(weights, "explicit.stat_2891184298", scaled);
      }
    }
    return;
  }

  if (dim === "gem_level") {
    if (!GEM_LEVEL_SLOTS.has(slotLow)) {
      skipped.push("gem_level:slot_cannot_roll_levels");
      return;
    }
    const matched = GEM_LEVEL_RULES.filter(
      (rule) =>
        rule.allowedSlots.includes(slotLow) &&
        rule.requiredTags.every((t) => tagSet.has(t) || (t === "minion" && isMinion)),
    ).sort((a, b) => b.priority - a.priority);
    for (const rule of matched.slice(0, 3)) {
      addWeight(weights, rule.id, scaled);
    }
    return;
  }

  if (dim === "minus_enemy_res") {
    if (isMinion) {
      skipped.push("minus_enemy_res:minion_excluded_no_monster_pen_trap");
      return;
    }
    const fireS = shares.fire ?? 0;
    const coldS = shares.cold ?? 0;
    const lightS = shares.lightning ?? 0;
    const eleS = fireS + coldS + lightS;
    if (eleS < 0.15) {
      skipped.push("minus_enemy_res:pure_phys_or_chaos_excluded");
      return;
    }
    addWeight(weights, "explicit.stat_2101383955", scaled * eleS);
    if (fireS >= 0.15) {
      addWeight(weights, "explicit.stat_2653955271", scaled * fireS);
    }
    if (coldS >= 0.15) {
      addWeight(weights, "explicit.stat_3417711605", scaled * coldS);
    }
    if (lightS >= 0.15) {
      addWeight(weights, "explicit.stat_818778753", scaled * lightS);
    }
  }
}

function collectGradientWeights(
  gradients: Readonly<Record<string, GradDimEntry>>,
  ctx: SlotBuildContext,
  slotLow: string,
  isArmour: boolean,
  isWeapon: boolean,
  tagSet: ReadonlySet<string>,
  options: GradQueryBuildOptions,
): { readonly weights: Map<string, number>; readonly skipped: string[] } {
  const ehpWeight = options.ehpWeight ?? focusToEhpWeight(options.focus);
  const weights = new Map<string, number>();
  const skipped: string[] = [];

  for (const [dim, entry] of Object.entries(gradients)) {
    const rawW =
      entry.scorePerUnit !== undefined &&
      options.ehpWeight === undefined &&
      options.focus === undefined
        ? entry.scorePerUnit
        : entry.relDpsPerUnit + ehpWeight * entry.relEhpPerUnit;
    if (!Number.isFinite(rawW) || rawW <= 1e-5) {
      continue;
    }
    const scaled = rawW * 1000;
    switch (dim) {
      case "flat_life":
        addWeight(weights, "pseudo.pseudo_total_life", scaled);
        break;
      case "flat_es":
        if (isArmour) {
          skipped.push("flat_es:armour_uses_equipment_filters_es");
        } else {
          addWeight(weights, "pseudo.pseudo_total_energy_shield", scaled);
        }
        break;
      case "flat_armour":
        if (isArmour) {
          skipped.push("flat_armour:armour_uses_equipment_filters_ar");
        } else {
          addWeight(weights, "explicit.stat_809229260", scaled);
        }
        break;
      case "flat_evasion":
        if (isArmour) {
          skipped.push("flat_evasion:armour_uses_equipment_filters_ev");
        } else {
          addWeight(weights, "explicit.stat_2144192055", scaled);
        }
        break;
      case "inc_life":
        if (slotLow.startsWith("jewel") || ctx.includeCorruptedLifePool === true) {
          addWeight(weights, "explicit.stat_983749596", scaled);
        } else {
          skipped.push("inc_life:excluded_on_normal_rare_gear");
        }
        break;
      case "inc_es":
        if (slotLow === "amulet" || slotLow.startsWith("jewel")) {
          addWeight(weights, "pseudo.pseudo_increased_energy_shield", scaled);
        } else {
          skipped.push("inc_es:armour_uses_equipment_filters_es");
        }
        break;
      case "flat_mana":
        addWeight(weights, "pseudo.pseudo_total_mana", scaled);
        break;
      case "fire_res":
        addWeight(weights, "pseudo.pseudo_total_fire_resistance", scaled);
        break;
      case "cold_res":
        addWeight(weights, "pseudo.pseudo_total_cold_resistance", scaled);
        break;
      case "light_res":
        addWeight(weights, "pseudo.pseudo_total_lightning_resistance", scaled);
        break;
      case "chaos_res":
        addWeight(weights, "pseudo.pseudo_total_chaos_resistance", scaled);
        break;
      default:
        emitOffensiveWeights(
          dim,
          scaled,
          ctx,
          slotLow,
          isArmour,
          isWeapon,
          tagSet,
          weights,
          skipped,
        );
        break;
    }
  }

  const positiveWeights = [...weights.values()].sort((a, b) => a - b);
  const medianWeight = positiveWeights[Math.floor(positiveWeights.length / 2)] ?? 1.0;
  const slack = ctx.overcapSlack ?? {};
  const slackMap: ReadonlyArray<readonly [keyof typeof slack, string]> = [
    ["fire", "pseudo.pseudo_total_fire_resistance"],
    ["cold", "pseudo.pseudo_total_cold_resistance"],
    ["lightning", "pseudo.pseudo_total_lightning_resistance"],
  ];
  for (const [k, statId] of slackMap) {
    const val = slack[k];
    if (val !== undefined && val < 15 && !weights.has(statId)) {
      addWeight(weights, statId, 0.15 * medianWeight);
    }
  }
  return { weights, skipped };
}

function buildLoadBearingAndFilters(
  lb: LoadBearingSlotReport | undefined,
  overcapBufferPct: number,
): { readonly andFilters: Trade2StatFilter[]; readonly constraints: string[] } {
  const andFilters: Trade2StatFilter[] = [];
  const constraints: string[] = [];
  if (lb === undefined) {
    return { andFilters, constraints };
  }
  const overcapBuf = Math.max(0, overcapBufferPct);
  if (lb.resistDeficits !== undefined) {
    for (const elem of ["Fire", "Cold", "Lightning", "Chaos"] as const) {
      const def = lb.resistDeficits[elem];
      if (def !== undefined && def.afterSlack < 0) {
        const minNeeded = Math.ceil(Math.abs(def.afterSlack) + (elem === "Chaos" ? 0 : overcapBuf));
        andFilters.push({ id: RESIST_STAT_IDS[elem], value: { min: minNeeded } });
        constraints.push(`${elem}Res>=${minNeeded}`);
      }
    }
  }
  if (lb.attributeDeficits !== undefined) {
    for (const attr of ["Str", "Dex", "Int"] as const) {
      const deficit = lb.attributeDeficits[attr];
      if (deficit !== undefined && deficit > 0) {
        const minNeeded = Math.ceil(deficit);
        andFilters.push({ id: ATTR_STAT_IDS[attr], value: { min: minNeeded } });
        constraints.push(`${attr}>=${minNeeded}`);
      }
    }
  }
  return { andFilters, constraints };
}

function buildSlotEquipmentFilters(
  gradients: Readonly<Record<string, GradDimEntry>>,
  ctx: SlotBuildContext,
  slotLow: string,
  isArmour: boolean,
  isWeapon: boolean,
): Record<string, unknown> {
  const isJewelleryOrBelt =
    slotLow.startsWith("ring") ||
    slotLow === "amulet" ||
    slotLow === "belt" ||
    slotLow.startsWith("jewel");
  const filtersObj: Record<string, unknown> = {};
  const explicitCategory =
    ctx.category !== undefined && ctx.category.trim().length > 0 ? ctx.category.trim() : undefined;
  const category = explicitCategory ?? defaultCategoryForSlot(slotLow);
  if (category !== undefined) {
    filtersObj.type_filters = { filters: { category: { option: category } } };
  }
  const eqInner: Record<string, unknown> = {};
  const curDef = ctx.currentEquipmentDefences;
  if (isArmour && curDef !== undefined) {
    if ((curDef.es ?? 0) > 0 && (gradients.flat_es?.relEhpPerUnit ?? 0) > 0) {
      eqInner.es = { min: Math.floor((curDef.es ?? 0) * 0.85) };
    }
    if ((curDef.ar ?? 0) > 0 && (gradients.flat_armour?.relEhpPerUnit ?? 0) > 0) {
      eqInner.ar = { min: Math.floor((curDef.ar ?? 0) * 0.85) };
    }
    if ((curDef.ev ?? 0) > 0 && (gradients.flat_evasion?.relEhpPerUnit ?? 0) > 0) {
      eqInner.ev = { min: Math.floor((curDef.ev ?? 0) * 0.85) };
    }
  }
  if (isWeapon && curDef !== undefined) {
    if ((curDef.pdps ?? 0) > 0) {
      eqInner.pdps = { min: Math.floor((curDef.pdps ?? 0) * 0.9) };
    } else if ((curDef.edps ?? 0) > 0) {
      eqInner.edps = { min: Math.floor((curDef.edps ?? 0) * 0.9) };
    } else if ((curDef.dps ?? 0) > 0) {
      eqInner.dps = { min: Math.floor((curDef.dps ?? 0) * 0.9) };
    }
  }
  if (Object.keys(eqInner).length > 0 && !isJewelleryOrBelt) {
    filtersObj.equipment_filters = { filters: eqInner };
  }
  return filtersObj;
}

/**
 * Pure 24-dim `compute_grad_build` + `loadBearingGear` -> `securable` Trade2 Weighted Sum query mapper.
 * Enforces all 9 PoE2 pitfalls (armour local defences -> `equipment_filters`, minion IDs, no monster-pen trap,
 * no base-crit/local-AS leakage, no `pseudo_total_all_elemental_resistances` double-count).
 */
export function buildWeightedQueryFromGradients(
  gradients: Readonly<Record<string, GradDimEntry>>,
  ctx: SlotBuildContext,
  options: GradQueryBuildOptions = {},
): BuiltGradQuery {
  const slotLow = ctx.slot.trim().toLowerCase();
  const isArmour = isSlotArmourLike(slotLow, ctx.category, ctx.currentEquipmentDefences);
  const isWeapon = isSlotWeaponLike(slotLow, ctx.category, ctx.currentEquipmentDefences);
  const tagSet = new Set((ctx.skillTags ?? []).map((t) => t.trim().toLowerCase()));
  if (ctx.isSpell === true) {
    tagSet.add("spell");
  }
  if (ctx.isAttack === true) {
    tagSet.add("attack");
  }
  if (ctx.isMinion === true) {
    tagSet.add("minion");
  }

  const { weights, skipped } = collectGradientWeights(
    gradients,
    ctx,
    slotLow,
    isArmour,
    isWeapon,
    tagSet,
    options,
  );
  const { andFilters, constraints } = buildLoadBearingAndFilters(
    ctx.loadBearing,
    options.overcapBufferPct ?? 0,
  );
  const filtersObj = buildSlotEquipmentFilters(gradients, ctx, slotLow, isArmour, isWeapon);

  const maxWeighted = Math.max(1, options.maxWeightedFilters ?? 20);
  const sortedWeightEntries = [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxWeighted);

  const weightsByStatId: Record<string, number> = {};
  const weightFilters: Trade2StatFilter[] = sortedWeightEntries.map(([id, weight]) => {
    weightsByStatId[id] = weight;
    return { id, value: { weight } };
  });

  const statsGroups: Trade2StatGroup[] = [];
  if (weightFilters.length > 0) {
    statsGroups.push({
      type: "weight",
      ...(options.minWeight !== undefined ? { value: { min: options.minWeight } } : {}),
      filters: weightFilters,
    });
  }
  if (andFilters.length > 0) {
    statsGroups.push({ type: "and", filters: andFilters });
  }
  if (
    ctx.allowTrarthanCannon !== true &&
    !tagSet.has("cannon") &&
    isCrossbowWeaponContext(isWeapon, ctx.category, tagSet)
  ) {
    statsGroups.push({
      type: "not",
      filters: [{ id: TRARTHAN_CANNON_IMPLICIT_STAT_ID }],
    });
  }

  const queryPayload = lockSecurableQuery({
    query: {
      status: { option: "securable" },
      stats: statsGroups,
      ...(Object.keys(filtersObj).length > 0 ? { filters: filtersObj } : {}),
    },
    sort: weightFilters.length > 0 ? { "statgroup.0": "desc" } : { price: "asc" },
  });

  return {
    queryPayload,
    weightsByStatId,
    loadBearingConstraints: constraints,
    skippedDimensions: skipped,
  };
}
