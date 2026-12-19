// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "@pob4agents/core";
import { normalizePoe2EquipmentSlot, VALID_POE2_EQUIPMENT_SLOTS } from "@pob4agents/game-data";
import { resolvePoe2SlotName } from "../src/guardrails/gates.js";

describe("PoE2 1.0 Weapon Set 3 equipment slots & aliases", () => {
  it("includes Weapon 1 Set 3 and Weapon 2 Set 3 in VALID_POE2_EQUIPMENT_SLOTS", () => {
    assert.ok(VALID_POE2_EQUIPMENT_SLOTS.includes("Weapon 1 Set 3"));
    assert.ok(VALID_POE2_EQUIPMENT_SLOTS.includes("Weapon 2 Set 3"));
  });

  it("resolves canonical EN/ZH Set 3 weapon slots and nested jewel sockets", () => {
    const weapon1Set3Aliases = [
      "Weapon 1 Set 3",
      "weapon 1 set 3",
      "weapon1 set3",
      "weapon1set3",
      "weapon 1 set3",
      "weapon1 set 3",
      "weapon 1 ws3",
      "weapon3",
      "weapon 3",
      "mainhand 3",
      "main hand 3",
      "mainhand3",
      "主手3",
      "主手 3",
      "武器1组3",
      "武器 1 组 3",
      "第3套主手",
      "第三套主手",
    ];
    for (const raw of weapon1Set3Aliases) {
      assert.equal(resolvePoe2SlotName(raw), "Weapon 1 Set 3", `alias '${raw}'`);
      assert.equal(
        normalizePoe2EquipmentSlot(raw, { command: "what-if equip" }),
        "Weapon 1 Set 3",
        `normalize '${raw}'`,
      );
    }

    const weapon2Set3Aliases = [
      "Weapon 2 Set 3",
      "weapon 2 set 3",
      "weapon2 set3",
      "weapon2set3",
      "weapon 2 set3",
      "weapon2 set 3",
      "weapon 2 ws3",
      "offhand3",
      "offhand 3",
      "off hand 3",
      "副手3",
      "副手 3",
      "武器2组3",
      "武器 2 组 3",
      "第3套副手",
      "第三套副手",
    ];
    for (const raw of weapon2Set3Aliases) {
      assert.equal(resolvePoe2SlotName(raw), "Weapon 2 Set 3", `alias '${raw}'`);
      assert.equal(
        normalizePoe2EquipmentSlot(raw, { command: "item inspect" }),
        "Weapon 2 Set 3",
        `normalize '${raw}'`,
      );
    }

    assert.equal(
      resolvePoe2SlotName("Weapon 1 Set 3 Jewel Socket 1"),
      "Weapon 1 Set 3 Jewel Socket 1",
    );
    assert.equal(
      resolvePoe2SlotName("Weapon 2 Set 3 Jewel Socket 2"),
      "Weapon 2 Set 3 Jewel Socket 2",
    );
    assert.equal(resolvePoe2SlotName("weapon swap 2"), "Weapon 2 Swap");

    assert.throws(
      () => normalizePoe2EquipmentSlot("Weapon 1 Set 4", { command: "what-if equip" }),
      (caught: unknown) => caught instanceof AppError && caught.code === "POE2-INVALID-SLOT",
    );
  });
});
