// SPDX-License-Identifier: GPL-3.0-only
import type { ExtremeShadowConfigSpec } from "@pob4agents/schema";
import { validateConfigOverridesRecord } from "../what_if/config_overrides.js";
import type { ExtremeP1Result } from "./p1_audit.js";

/**
 * Phase P2: Construct strictly native PoB2 `ConfigOptions.lua` shadow environments
 * (Invariant I2: ZERO `--custom-mods`, validated with `allowCustomMods: false`).
 * `applied` starts `false` and is only flipped to `true` after P3 actually executes that
 * shadow environment cleanly against the engine.
 */
export function buildExtremeShadowConfigs(p1: ExtremeP1Result): readonly ExtremeShadowConfigSpec[] {
  const dmgType = p1.buildProfile.primaryDamageType;
  const subzeroOverrides: Record<string, boolean | number | string> = {};

  if (dmgType === "lightning") {
    subzeroOverrides.enemyLightningResist = -20;
  } else if (dmgType === "fire") {
    subzeroOverrides.enemyFireResist = -20;
  } else if (dmgType === "cold") {
    subzeroOverrides.enemyColdResist = -20;
  } else {
    subzeroOverrides.enemyFireResist = -20;
    subzeroOverrides.enemyColdResist = -20;
    subzeroOverrides.enemyLightningResist = -20;
  }

  const bossOverrides: Record<string, boolean | number | string> = {
    enemyIsBoss: "Pinnacle",
    enemyChaosResist: 50,
    conditionKilledShockedLast3Seconds: false,
  };
  if (p1.buildProfile.isAttack || p1.triggerModel.kind === "trigger") {
    bossOverrides.enemyDistance = 1;
  }

  const clearOverrides: Record<string, boolean | number | string> = {
    enemyIsBoss: "None",
    enemyFireResist: 0,
    enemyColdResist: 0,
    enemyLightningResist: 0,
  };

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
      applied: false,
    },
    {
      name: "SHADOW_BOSS",
      label: "Pinnacle Boss Dehydrated Shadow",
      configOverrides: validatedBoss,
      reason:
        "Evaluates true Pinnacle boss performance with enemyChaosResist=50, on-kill buffs off, and melee distance=1.",
      applied: false,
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
