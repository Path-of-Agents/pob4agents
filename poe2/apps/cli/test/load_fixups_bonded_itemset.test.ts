// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { augmentPostLoadFixups, detectNonShamanBondedFromXml } from "@pob4agents/analyzer";
import { isRecord, readOptionalString } from "@pob4agents/core";
import type { EngineCaller } from "@pob4agents/lua-bridge";

const MULTI_ITEM_SET_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="95" className="Mercenary" ascendClassName="Witchhunter"/>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Active Plate
Expert Plate
+120 to maximum Life
    </Item>
    <Item id="2">
Rarity: RARE
Active Gloves
War Wraps
Implicits: 1
Bonded: +20 to maximum Life
    </Item>
    <Item id="3">
Rarity: RARE
Bench Fox Plate
Expert Plate
Rune: Fox Idol
Bonded: +5% to Quality of all Skills
    </Item>
    <Item id="4">
Rarity: RARE
Bench Bonded Boots
Steeltoe Boots
Implicits: 1
Bonded: +20 to maximum Mana
    </Item>
    <ItemSet id="1" title="Active Set">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Gloves" itemId="2"/>
    </ItemSet>
    <ItemSet id="2" title="Inactive Fox Set">
      <Slot name="Body Armour" itemId="3"/>
      <Slot name="Boots" itemId="4"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>`;

describe("detectNonShamanBondedFromXml activeItemSet scoping", () => {
  it("ignores Fox Idol and Bonded items in inactive ItemSet 2 with zero warnings, zero fixups, and zero add_item calls", async () => {
    const addItemCalls: Array<Record<string, unknown>> = [];
    const callBridge: EngineCaller = async (method, params) => {
      if (method === "add_item") {
        addItemCalls.push({ ...params });
      }
      return { ok: true };
    };

    const direct = await detectNonShamanBondedFromXml(
      MULTI_ITEM_SET_XML,
      "Witchhunter",
      callBridge,
      true,
    );
    assert.equal(direct, null);
    assert.equal(addItemCalls.length, 0);

    const aug = await augmentPostLoadFixups({
      resolvedXml: MULTI_ITEM_SET_XML,
      savedXml: MULTI_ITEM_SET_XML,
      ascendClassName: "Witchhunter",
      existingWarnings: [],
      existingFixups: [],
      callBridge,
    });
    assert.deepEqual(aug.fixupWarnings, []);
    assert.deepEqual(aug.postLoadFixups, []);
    assert.equal(addItemCalls.length, 0);
  });

  it("activates Fox Idol warning and strips only active ItemSet 2 non-Fox explicit Bonded slots when activeItemSet=2", async () => {
    const activeSet2Xml = MULTI_ITEM_SET_XML.replace('activeItemSet="1"', 'activeItemSet="2"');
    const addItemSlots: string[] = [];
    const callBridge: EngineCaller = async (method, params) => {
      if (method === "add_item" && isRecord(params)) {
        const slot = readOptionalString(params, "slotName");
        if (slot !== undefined) {
          addItemSlots.push(slot);
        }
      }
      return { ok: true };
    };

    const res = await detectNonShamanBondedFromXml(activeSet2Xml, "Witchhunter", callBridge, true);
    assert.ok(res !== null);
    assert.match(res.warning, /\[bonded-non-shaman\]/);
    assert.ok(
      res.extraWarnings?.some((w) => w.includes("[fox-idol-bonded-unsimulated]")),
      `Expected fox-idol warning: ${JSON.stringify(res.extraWarnings)}`,
    );
    // Only Boots from active ItemSet 2 is stripped — never Gloves from inactive ItemSet 1!
    assert.deepEqual(addItemSlots, ["Boots"]);
    assert.deepEqual(res.fixup.strippedSlots, ["Boots"]);
  });
});
