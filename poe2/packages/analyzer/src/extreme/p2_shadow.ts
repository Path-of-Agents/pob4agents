// SPDX-License-Identifier: GPL-3.0-only
import type { ExtremeShadowConfigSpec } from "@pob4agents/schema";
import { validateConfigOverridesRecord } from "../what_if/config_overrides.js";
import type { ExtremeP1Result } from "./p1_audit.js";

/**
 * Phase P2: Construct strictly native PoB2 Config shadow environments (Invariant I2: ZERO
 * `--custom-mods`, validated with `allowCustomMods: false`).
 *
 * - `SHADOW_SUBZERO_RES`: lowers enemy elemental resist to expose PoE2 0% penetration floor
 *   illusions (`ElePen` collapse when enemy res <= 0).
 * - `SHADOW_BOSS`: Pinnacle Boss baseline (`enemyIsBoss=Pinnacle`, `enemyChaosResist=50`,
 *   `KilledShockedLast3Seconds=false`, plus `enemyDistance=1` for melee/attack slam builds).
 * - `SHADOW_CLEAR`: Optional mapping/clear baseline (`enemyIsBoss=None`, `enemyAllElementalResist=0`).
 */
export function buildExtremeShadowConfigs(p1: ExtremeP1Result): readonly ExtremeShadowConfigSpec[] {
  const dmgType = p1.buildProfile.primaryDamageType;
  const subzeroOverrides: Record<string, boolean | number | string> = {};

  if (dmgType === "lightning") {
    subzeroOverrides.enemyLightningResist = -20;
    subzeroOverrides.enemyAllElementalResist = 0;
  } else if (dmgType === "fire") {
    subzeroOverrides.enemyFireResist = -20;
    subzeroOverrides.enemyAllElementalResist = 0;
  } else {
    subzeroOverrides.enemyAllElementalResist = -20;
  }

  const bossOverrides: Record<string, boolean | number | string> = {
    enemyIsBoss: "Pinnacle",
    enemyChaosResist: 50,
    KilledShockedLast3Seconds: false,
  };
  if (p1.buildProfile.isAttack || p1.triggerModel.kind === "trigger") {
    bossOverrides.enemyDistance = 1;
  }

  const clearOverrides: Record<string, boolean | number | string> = {
    enemyIsBoss: "None",
    enemyAllElementalResist: 0,
  };

  // Validate every shadow override strictly forbidding customMods (Invariant I2 / R-06).
  const validatedSubzero =
    validateConfigOverridesRecord(subzeroOverrides, "SHADOW_SUBZERO_RES", {
      allowCustomMods: false,
    }) ?? {};
  const validatedBoss =
    validateConfigOverridesRecord(bossOverrides, "SHADOW_BOSS", {
      allowCustomMods: false,
    }) ?? {};
  const validatedClear =
    validateConfigOverridesRecord(clearOverrides, "SHADOW_CLEAR", {
      allowCustomMods: false,
    }) ?? {};

  return [
    {
      name: "SHADOW_SUBZERO_RES",
      label: "Sub-Zero Enemy Resist (PoE2 0% Penetration Floor Audit)",
      configOverrides: validatedSubzero,
      reason:
        "Exposes Penetration illusions (e.g. ElePen) when exposure/curse drives enemy resistance <= 0%.",
      applied: true,
    },
    {
      name: "SHADOW_BOSS",
      label: "Pinnacle Boss Dehydrated Shadow",
      configOverrides: validatedBoss,
      reason:
        "Evaluates true Pinnacle boss performance with enemyChaosResist=50, on-kill buffs off, and melee distance=1.",
      applied: true,
    },
    {
      name: "SHADOW_CLEAR",
      label: "Mapping / Clear Shadow",
      configOverrides: validatedClear,
      reason: "Optional non-boss clear baseline (0% enemy elemental resistance).",
      applied: false,
    },
  ];
}
