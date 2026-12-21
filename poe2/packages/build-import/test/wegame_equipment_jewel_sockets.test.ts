// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameDataStore } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";

function makeBaseBundle(equipments: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: { level: 92, class_name: "风暴编织者" },
    talent_tree: { hashes: [], specialisations: {}, skill_overrides: {}, quest_stats: [] },
    equipments,
    jewel_data: "[]",
    skills: [],
  };
}

describe("WeGame native PoB2 equipment jewel sockets (Sockets: J and <Slot name='<slot> Jewel Socket <n>'>)", () => {
  it("exports mixed rune + jewel sockets on Cadigan's Epiphany gloves as Sockets: S + Rune + Sockets: J and Gloves Jewel Socket 1", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    const converted = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          inventoryId: "Gloves",
          baseType: "符文师匠丝绸手套",
          name: "测试符文手套",
          frameType: 2,
          ilvl: 82,
          sockets: [{ type: "rune" }, { type: "jewel" }],
          socketedItems: [
            {
              socket: 0,
              baseType: "卡迪甘的顿悟",
              typeLine: "卡迪甘的顿悟",
              frameType: 5,
            },
            {
              socket: 1,
              baseType: "蓝玉",
              name: "测试手套珠宝",
              frameType: 2,
              ilvl: 81,
              explicitMods: ["+12% 最大能量护盾", "火焰抗性 +14%"],
            },
          ],
          explicitMods: ["生命上限 +65"],
        },
      ]),
      { translator: tr },
    );

    assert.equal(
      converted.warnings.some((w) => w.includes("Equipment-socketed jewels require manual review")),
      false,
    );
    assert.ok(
      converted.xml.includes("Sockets: S\nRune: Cadigan&apos;s Epiphany\nSockets: J") ||
        converted.xml.includes("Sockets: S\nRune: Cadigan's Epiphany\nSockets: J"),
    );
    assert.ok(converted.xml.includes('<Slot name="Gloves" itemId="1"/>'));
    assert.ok(converted.xml.includes('<Slot name="Gloves Jewel Socket 1" itemId="2"/>'));
    assert.ok(converted.xml.includes("Rarity: RARE\n测试手套珠宝\nSapphire"));
    assert.ok(converted.xml.includes("+14% to Fire Resistance"));
  });

  it("exports Darkness Enthroned belt with 2 socketed jewels into Belt Jewel Socket 1 and 2", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    const converted = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          inventoryId: "Belt",
          baseType: "细致腰带",
          name: "暗黑君王",
          frameType: 3,
          ilvl: 80,
          sockets: [{ type: "jewel" }, { type: "jewel" }],
          socketedItems: [
            {
              socket: 0,
              baseType: "红玉",
              name: "腰带珠宝甲",
              frameType: 2,
              explicitMods: ["火焰抗性 +12%"],
            },
            {
              socket: 1,
              baseType: "翡翠",
              name: "腰带珠宝乙",
              frameType: 2,
              explicitMods: ["冰霜抗性 +15%"],
            },
          ],
        },
      ]),
      { translator: tr },
    );

    assert.ok(converted.xml.includes("Sockets: J J"));
    assert.ok(converted.xml.includes('<Slot name="Belt" itemId="1"/>'));
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 1" itemId="2"/>'));
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 2" itemId="3"/>'));
    assert.ok(converted.xml.includes("Ruby"));
    assert.ok(converted.xml.includes("Emerald"));
  });

  it("reuses the first unoccupied jewel socket when a socketed jewel omits its socket index instead of creating an extra J socket", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    const converted = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          inventoryId: "Belt",
          baseType: "Fine Belt",
          name: "Darkness Enthroned",
          frameType: 3,
          ilvl: 80,
          sockets: [{ type: "jewel" }, { type: "jewel" }],
          socketedItems: [
            // Omitted `socket` index must fill free Jewel Socket 1, NOT allocate Jewel Socket 3!
            {
              baseType: "红玉",
              name: "Unindexed Jewel",
              frameType: 2,
              explicitMods: ["火焰抗性 +12%"],
            },
            {
              socket: 1,
              baseType: "翡翠",
              name: "Indexed Second Jewel",
              frameType: 2,
              explicitMods: ["冰霜抗性 +15%"],
            },
          ],
        },
      ]),
      { translator: tr },
    );

    assert.ok(converted.xml.includes("Sockets: J J\n"));
    assert.equal(converted.xml.includes("Sockets: J J J"), false);
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 1" itemId="2"/>'));
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 2" itemId="3"/>'));
    assert.equal(converted.xml.includes('<Slot name="Belt Jewel Socket 3"'), false);
  });

  it("supports up to 6 jewel sockets on Body Armour (Tabula Rasa) and warns cleanly on >6 or unsupported parent slot", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    const sevenJewels = Array.from({ length: 7 }, (_, i) => ({
      socket: i,
      baseType: "Ruby",
      name: `BodyJewel${i + 1}`,
      frameType: 2,
      explicitMods: ["+10% to Fire Resistance"],
    }));

    const converted = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          inventoryId: "BodyArmour",
          baseType: "Simple Robe",
          name: "Tabula Rasa",
          frameType: 3,
          sockets: Array.from({ length: 7 }, () => ({ type: "jewel" })),
          socketedItems: sevenJewels,
        },
        {
          inventoryId: "Amulet",
          baseType: "Gold Amulet",
          name: "Unsupported Jewel Amulet",
          frameType: 2,
          sockets: [{ type: "jewel" }],
          socketedItems: [
            {
              socket: 0,
              baseType: "Sapphire",
              name: "InvalidParentJewel",
              frameType: 2,
              explicitMods: ["+10% to Cold Resistance"],
            },
          ],
        },
      ]),
      { translator: tr },
    );

    assert.ok(converted.xml.includes('<Slot name="Body Armour Jewel Socket 1"'));
    assert.ok(converted.xml.includes('<Slot name="Body Armour Jewel Socket 6"'));
    assert.equal(converted.xml.includes('<Slot name="Body Armour Jewel Socket 7"'), false);
    assert.equal(converted.xml.includes('<Slot name="Amulet Jewel Socket 1"'), false);
    assert.ok(
      converted.warnings.some((w) => w.includes("exceeds PoB2 max 6")),
      "Expected >6 jewel socket warning",
    );
    assert.ok(
      converted.warnings.some(
        (w) => w.includes("Amulet") && w.includes("no native PoB2 Jewel Socket"),
      ),
      "Expected unsupported parent slot warning",
    );
  });

  it("avoids double-consuming duplicate socket indices and warns on unrecognized unconsumed socketed children", () => {
    const store = new GameDataStore();
    const tr = createWeGameTranslatorFromStore(store, undefined, {});

    const converted = convertWeGameBundleToPob2Xml(
      makeBaseBundle([
        {
          inventoryId: "Belt",
          baseType: "Fine Belt",
          name: "Duplicate Socket Belt",
          frameType: 3,
          sockets: [{ type: "jewel" }, { type: "jewel" }],
          socketedItems: [
            {
              socket: 0,
              baseType: "红玉",
              name: "DupJewel1",
              frameType: 2,
              explicitMods: ["火焰抗性 +12%"],
            },
            {
              socket: 0,
              baseType: "翡翠",
              name: "DupJewel2",
              frameType: 2,
              explicitMods: ["冰霜抗性 +15%"],
            },
            {
              socket: 9,
              baseType: "神秘未知内嵌物",
              name: "UnknownChild",
              frameType: 2,
            },
          ],
        },
      ]),
      { translator: tr },
    );

    assert.ok(converted.xml.includes("Sockets: J J\n"));
    assert.equal(converted.xml.includes("Sockets: J J J"), false);
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 1" itemId="2"/>'));
    assert.ok(converted.xml.includes('<Slot name="Belt Jewel Socket 2" itemId="3"/>'));
    assert.ok(converted.xml.includes("DupJewel1"));
    assert.ok(converted.xml.includes("DupJewel2"));
    assert.ok(
      converted.warnings.some((w) =>
        w.includes("Unrecognized socketed item omitted: 神秘未知内嵌物"),
      ),
      "Expected explicit warning for unrecognized unconsumed socketed child",
    );
  });
});
