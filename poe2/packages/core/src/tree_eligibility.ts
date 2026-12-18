// SPDX-License-Identifier: GPL-3.0-only

export type WeaponSetIneligibleReason =
  | "class_start"
  | "ascendancy_start"
  | "ascendancy"
  | "jewel_socket"
  | "keystone"
  | "mastery"
  | "only_image"
  | "multiple_choice"
  | "anoint_only"
  | "disallow_weapon_set";

export interface WeaponSetEligibilityInput {
  readonly isClassStart?: boolean | undefined;
  readonly isAscendancyStart?: boolean | undefined;
  readonly isAscendancy?: boolean | undefined;
  readonly ascendancyName?: string | undefined;
  readonly isJewelSocket?: boolean | undefined;
  readonly containJewelSocket?: boolean | undefined;
  readonly isKeystone?: boolean | undefined;
  readonly isMastery?: boolean | undefined;
  readonly isOnlyImage?: boolean | undefined;
  readonly isMultipleChoice?: boolean | undefined;
  readonly isMultipleChoiceOption?: boolean | undefined;
  readonly isMultipleChoiceVariant?: boolean | undefined;
  readonly isBlighted?: boolean | undefined;
  readonly isAnointOnly?: boolean | undefined;
  readonly disallowWeaponSet?: boolean | undefined;
  readonly kind?: string | undefined;
}

export interface WeaponSetEligibilityResult {
  readonly eligible: boolean;
  readonly reason?: WeaponSetIneligibleReason | undefined;
}

/**
 * Single source of truth for PoE2 passive weapon-set (`allocMode 1|2|3`) eligibility,
 * aligned with PoB2 `v0.26.0` `Classes/PassiveSpec.lua` (`AllocNode` / `isUnallocGlobalNode`)
 * and `TreeData/1_0/tree.lua` node flags.
 */
export function evaluateWeaponSetEligibility(
  node: WeaponSetEligibilityInput,
): WeaponSetEligibilityResult {
  if (node.isClassStart === true || node.kind === "start") {
    return { eligible: false, reason: "class_start" };
  }
  if (node.isAscendancyStart === true || node.kind === "ascendancyStart") {
    return { eligible: false, reason: "ascendancy_start" };
  }
  if (
    node.isAscendancy === true ||
    node.kind === "ascendancy" ||
    (node.ascendancyName !== undefined && node.ascendancyName.trim().length > 0)
  ) {
    return { eligible: false, reason: "ascendancy" };
  }
  if (node.isJewelSocket === true || node.containJewelSocket === true || node.kind === "jewel") {
    return { eligible: false, reason: "jewel_socket" };
  }
  if (node.isKeystone === true || node.kind === "keystone") {
    return { eligible: false, reason: "keystone" };
  }
  if (node.isMastery === true || node.kind === "mastery") {
    return { eligible: false, reason: "mastery" };
  }
  if (node.isOnlyImage === true) {
    return { eligible: false, reason: "only_image" };
  }
  if (
    node.isMultipleChoice === true ||
    node.isMultipleChoiceOption === true ||
    node.isMultipleChoiceVariant === true
  ) {
    return { eligible: false, reason: "multiple_choice" };
  }
  if (node.isBlighted === true || node.isAnointOnly === true) {
    return { eligible: false, reason: "anoint_only" };
  }
  if (node.disallowWeaponSet === true) {
    return { eligible: false, reason: "disallow_weapon_set" };
  }
  return { eligible: true };
}

export function isWeaponSetEligible(node: WeaponSetEligibilityInput): boolean {
  return evaluateWeaponSetEligibility(node).eligible;
}
