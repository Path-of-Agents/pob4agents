// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

export const EnemyEleResistElementSchema = z.enum(["Fire", "Cold", "Lightning"]);
export type EnemyEleResistElement = z.infer<typeof EnemyEleResistElementSchema>;

export interface EnemyElementResistDetail {
  readonly baseResist: number;
  readonly exposureMagnitude: number;
  readonly rawExposureMagnitude?: number;
  readonly exposureSources: readonly string[];
  readonly curseReduction: number;
  readonly curseSources: readonly string[];
  readonly preInversionResist: number;
  readonly penetration: number;
  readonly penetrationMin: number;
  readonly effectiveResist: number;
  readonly ignoresResistance?: boolean;
}

export const EnemyElementResistDetailSchema = z
  .object({
    baseResist: z.number().finite(),
    exposureMagnitude: z.number().finite().nonnegative(),
    rawExposureMagnitude: z.number().finite().nonnegative().exactOptional(),
    exposureSources: z.array(z.string().min(1)).readonly(),
    curseReduction: z.number().finite().nonnegative(),
    curseSources: z.array(z.string().min(1)).readonly(),
    preInversionResist: z.number().finite(),
    penetration: z.number().finite(),
    penetrationMin: z.number().finite(),
    effectiveResist: z.number().finite(),
    ignoresResistance: z.boolean().exactOptional(),
  })
  .strict();

export interface EnemyElePenetrationSummary {
  readonly elemental: number;
  readonly Fire: number;
  readonly Cold: number;
  readonly Lightning: number;
}

export const EnemyElePenetrationSummarySchema = z
  .object({
    elemental: z.number().finite(),
    Fire: z.number().finite(),
    Cold: z.number().finite(),
    Lightning: z.number().finite(),
  })
  .strict();

/**
 * Main-skill enemy elemental resistance, Exposure, Curse, Resistance Inversion, and Penetration
 * context probed directly from PoB2 `mainEnv.enemyDB` and `mainSkill.skillModList`.
 *
 * Units:
 * - `hitsInvertEleResChance`: `0..1` probability fraction matching PoB2 `CalcOffence.lua:4179`
 *   (`1.0` = 100% chance such as Rakiata's Flow, `0.15` = 15% chance).
 * - `exposureEffectOnSelf`: multiplier from `enemyDB:More(nil, "ExposureEffectOnSelf")`
 *   (`0.5` on Boss / Pinnacle / Uber via `MonsterUnique14`, `1.0` on Mapping `None`).
 * - Resistances, Exposure magnitudes, Curse reductions, and Penetration values are in percentage
 *   points (e.g. `50` = 50% resist, `12` = -12% applied Exposure, `15` = 15% penetration).
 */
export interface EnemyEleResistsContext {
  readonly enemyIsBoss: string;
  readonly exposureEffectOnSelf: number;
  readonly hitsInvertEleResChance: number;
  readonly hasInversion: boolean;
  readonly elementalPenetration: number;
  readonly penetration: EnemyElePenetrationSummary;
  readonly hasHitDamage?: boolean;
  readonly hasElementalDamage: boolean;
  readonly elementalDamageSharePct?: number;
  readonly activeExposureSources: readonly string[];
  readonly activeCurseSources: readonly string[];
  readonly elements: {
    readonly Fire: EnemyElementResistDetail;
    readonly Cold: EnemyElementResistDetail;
    readonly Lightning: EnemyElementResistDetail;
  };
}

export const EnemyEleResistsContextSchema = z
  .object({
    enemyIsBoss: z.string().min(1),
    exposureEffectOnSelf: z.number().finite().nonnegative(),
    hitsInvertEleResChance: z.number().finite().min(0).max(1),
    hasInversion: z.boolean(),
    elementalPenetration: z.number().finite(),
    penetration: EnemyElePenetrationSummarySchema,
    hasHitDamage: z.boolean().exactOptional(),
    hasElementalDamage: z.boolean(),
    elementalDamageSharePct: z.number().finite().min(0).max(100).exactOptional(),
    activeExposureSources: z.array(z.string().min(1)).readonly(),
    activeCurseSources: z.array(z.string().min(1)).readonly(),
    elements: z
      .object({
        Fire: EnemyElementResistDetailSchema,
        Cold: EnemyElementResistDetailSchema,
        Lightning: EnemyElementResistDetailSchema,
      })
      .strict(),
  })
  .strict();
