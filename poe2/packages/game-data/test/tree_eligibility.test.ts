// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateSharedAllocationEligibility,
  evaluateWeaponSetEligibility,
  isStandaloneFreePassive,
  isWeaponSetEligible,
} from "../src/index.js";
import { isSharedAllocationEligible } from "../src/tree/tree_eligibility.js";

describe("@pob4agents/game-data weapon-set eligibility SSOT", () => {
  it("classifies normal passive nodes as eligible and rejects every PoB2 WS-ineligible category with exact reasons", () => {
    assert.deepEqual(evaluateWeaponSetEligibility({}), { eligible: true });
    assert.equal(isWeaponSetEligible({ kind: "notable" }), true);
    assert.equal(isWeaponSetEligible({ kind: "small" }), true);

    const cases: ReadonlyArray<
      readonly [Parameters<typeof evaluateWeaponSetEligibility>[0], string]
    > = [
      [{ isClassStart: true }, "class_start"],
      [{ kind: "start" }, "class_start"],
      [{ isAscendancyStart: true }, "ascendancy_start"],
      [{ kind: "ascendancyStart" }, "ascendancy_start"],
      [{ isAscendancy: true }, "ascendancy"],
      [{ ascendancyName: "Master at Arms" }, "ascendancy"],
      [{ isJewelSocket: true }, "jewel_socket"],
      [{ containJewelSocket: true }, "jewel_socket"],
      [{ kind: "jewel" }, "jewel_socket"],
      [{ isKeystone: true }, "keystone"],
      [{ kind: "keystone" }, "keystone"],
      [{ isMastery: true }, "mastery"],
      [{ isOnlyImage: true }, "only_image"],
      [{ isMultipleChoice: true }, "multiple_choice"],
      [{ isMultipleChoiceOption: true }, "multiple_choice"],
      [{ isMultipleChoiceVariant: true }, "multiple_choice"],
      [{ isBlighted: true }, "anoint_only"],
      [{ isAnointOnly: true }, "anoint_only"],
      [{ isQuestReward: true }, "quest_reward"],
      [{ disallowWeaponSet: true }, "disallow_weapon_set"],
    ];

    for (const [input, expectedReason] of cases) {
      const res = evaluateWeaponSetEligibility(input);
      assert.equal(res.eligible, false, `expected ineligible for ${expectedReason}`);
      assert.equal(res.reason, expectedReason);
      assert.equal(isWeaponSetEligible(input), false);
    }

    // Master at Arms Weapon Mastery nodes (`isOnlyWeaponSet=true`) are legal ONLY in WS1..WS3, never shared
    const weaponMastery = {
      isAscendancy: true,
      ascendancyName: "Master at Arms",
      isOnlyWeaponSet: true,
      isFreeAllocate: true,
      isHideConnection: true,
      isAnointOnly: true,
    };
    assert.deepEqual(evaluateWeaponSetEligibility(weaponMastery), { eligible: true });
    assert.equal(isWeaponSetEligible(weaponMastery), true);
    assert.deepEqual(evaluateSharedAllocationEligibility(weaponMastery), {
      eligible: false,
      reason: "only_weapon_set",
    });
    assert.equal(isSharedAllocationEligible(weaponMastery), false);

    // Independent free-allocate quest reward nodes are legal in shared and standalone-free
    const questNode = { isQuestReward: true, isFreeAllocate: true };
    assert.deepEqual(evaluateSharedAllocationEligibility(questNode), { eligible: true });
    assert.equal(isStandaloneFreePassive(questNode), true);
    assert.equal(isStandaloneFreePassive({ kind: "small" }), false);
    assert.equal(
      isStandaloneFreePassive({ isFreeAllocate: true, hasPhysicalConnections: false }),
      true,
    );

    // Connected or ascendancy isFreeAllocate nodes (#8415 Sanguimancy, #9988 Smith's Masterwork, #28254 Sacred Unity)
    // must NOT be treated as standalone-free passives exempt from connectivity validation
    assert.equal(
      isStandaloneFreePassive({
        isFreeAllocate: true,
        isAscendancy: true,
        ascendancyName: "Blood Mage",
        hasPhysicalConnections: true,
      }),
      false,
    );
    assert.equal(
      isStandaloneFreePassive({
        isFreeAllocate: true,
        ascendancyName: "Spirit Walker",
        hasPhysicalConnections: false,
      }),
      false,
    );
    assert.equal(
      isStandaloneFreePassive({ isFreeAllocate: true, hasPhysicalConnections: true }),
      false,
    );
  });
});
