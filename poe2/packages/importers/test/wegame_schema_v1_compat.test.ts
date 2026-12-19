// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateBuildXml } from "@pob4agents/game-data";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { synthesizeWeGameJewelItem } from "../src/build_import/wegame/jewel_extract.js";
import { CHARACTER_RUNE_SLOTS } from "../src/build_import/wegame/tables.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function makeBundle(overrides: {
  readonly className?: string | undefined;
  readonly treeVersion?: string | undefined;
  readonly hashes?: readonly number[] | undefined;
  readonly specialisations?: Readonly<Record<string, unknown>> | undefined;
  readonly jewelDataMeta?: Readonly<Record<string, unknown>> | undefined;
  readonly equipments?: readonly Record<string, unknown>[] | undefined;
  readonly jewels?: readonly Record<string, unknown>[] | undefined;
}): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: {
      level: 94,
      class_name: overrides.className ?? "武器大师",
    },
    talent_tree: {
      hashes: overrides.hashes ?? [50986, 62386],
      specialisations: overrides.specialisations ?? {},
      skill_overrides: {},
      quest_stats: [],
      ...(overrides.treeVersion !== undefined ? { tree_version: overrides.treeVersion } : {}),
      ...(overrides.jewelDataMeta !== undefined ? { jewel_data: overrides.jewelDataMeta } : {}),
    },
    equipments: overrides.equipments ?? [],
    jewel_data: JSON.stringify(overrides.jewels ?? []),
    skills: [],
  };
}

describe("WeGame PoE2 1.0 schema compatibility", () => {
  it("scales 1.0 numeric jewel radii at 0.84x while keeping 0.5 ticks and prioritizing radiusMin, fixed uniques, and upgrade mods", () => {
    const tr = new WeGameTranslator({
      zhToUnique: {
        英雄的悲歌: "Heroic Tragedy",
        泉井之心: "Heart of the Well",
      },
    });

    // 1.0 exact ticks & midpoint boundaries
    for (const [radius, expected] of [
      [840, "Small"],
      [903, "Small"],
      [904, "Medium"],
      [966, "Medium"],
      [1029, "Medium"],
      [1030, "Large"],
      [1092, "Large"],
      [1176, "Large"],
      [1177, "Very Large"],
      [1260, "Very Large"],
    ] as const) {
      const synth = synthesizeWeGameJewelItem(
        { id: "Metadata/Items/Jewels/JewelStrRadius", name: "失落的红玉", rarity: 2 },
        { radius },
        tr,
        "1_0",
      );
      assert.equal(synth.jewelRadiusLabel, expected, `1_0 radius ${radius}`);
    }

    // 0.5 / omitted treeVersion preserves legacy 1000/1150/1300/1500 snapping
    for (const tv of ["0_5", undefined] as const) {
      for (const [radius, expected] of [
        [966, "Small"],
        [1000, "Small"],
        [1150, "Medium"],
        [1200, "Medium"],
        [1300, "Large"],
        [1500, "Very Large"],
      ] as const) {
        const synth = synthesizeWeGameJewelItem(
          { id: "Metadata/Items/Jewels/JewelStrRadius", name: "失落的红玉", rarity: 2 },
          { radius },
          tr,
          tv,
        );
        assert.equal(synth.jewelRadiusLabel, expected, `${String(tv)} radius ${radius}`);
      }
    }

    // Priority 1: radiusMin > 0 forces Variable
    const varMeta = synthesizeWeGameJewelItem(
      { id: "Metadata/Items/Jewels/JewelDiamond", name: "宝钻", rarity: 3 },
      { radiusMin: 600, radius: 1092 },
      tr,
      "1_0",
    );
    assert.equal(varMeta.jewelRadiusLabel, "Variable");
  });

  it("prioritizes fixed-radius uniques, Timeless Jewels, and EN/CN/TW upgrade mods over raw numeric radii and passes 1_0 treeVersion end-to-end", () => {
    const tr = new WeGameTranslator({
      zhToUnique: {
        英雄的悲歌: "Heroic Tragedy",
        泉井之心: "Heart of the Well",
      },
    });

    // Priority 2: fixed-radius uniques & Timeless Jewel beat raw numeric slotMeta.radius
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelTimeless",
          name: "Timeless Jewel",
          display_name: "英雄的悲歌",
          rarity: 3,
        },
        { radius: 840 },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Very Large",
    );
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelTimeless",
          name: "Timeless Jewel",
          display_name: "Unknown Timeless",
          rarity: 3,
        },
        { radius: 840 },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Very Large",
    );
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelDiamond",
          name: "宝钻",
          display_name: "无尽之钻",
          rarity: 3,
        },
        { radius: 1260 },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Small",
    );
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelDiamond",
          name: "宝钻",
          display_name: "对抗黑暗",
          rarity: 3,
        },
        { radius: 1260 },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Small",
    );
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelDiamond",
          name: "宝钻",
          display_name: "掌控蜕变",
          rarity: 3,
        },
        { radius: 1092 },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Variable",
    );

    // Priority 3: explicit upgrade mod (EN / CN / TW with rich text) beats numeric slotMeta.radius
    for (const [modText, expected] of [
      ["Upgrades Radius to Medium", "Medium"],
      ["{fractured}Upgrades Radius to Large", "Large"],
      ["Upgrades Radius to Very Large", "Very Large"],
      ["将[Radius|范围]升级为中等", "Medium"],
      ["将[Radius|范围]升级为大型", "Large"],
      ["将范围升级为极大", "Very Large"],
      ["将范围升级为非常大", "Very Large"],
      ["將[Radius|範圍]升級為中型", "Medium"],
      ["將範圍升級為極大", "Very Large"],
    ] as const) {
      const synth = synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelStrRadius",
          name: "失落的红玉",
          rarity: 2,
          mod_descriptions: [{ type: 0, values: [modText] }],
        },
        { radius: 840 },
        tr,
        "1_0",
      );
      assert.equal(synth.jewelRadiusLabel, expected, `upgrade mod: ${modText}`);
    }

    // Priority 5: string slotMeta.radius and jewel.properties fallback
    assert.equal(
      synthesizeWeGameJewelItem(
        { id: "Metadata/Items/Jewels/JewelStrRadius", name: "失落的红玉", rarity: 2 },
        { radius: "Large" },
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Large",
    );
    assert.equal(
      synthesizeWeGameJewelItem(
        {
          id: "Metadata/Items/Jewels/JewelStrRadius",
          name: "失落的红玉",
          rarity: 2,
          properties: [{ name: "范围", values: [["大型", 0]] }],
        },
        null,
        tr,
        "1_0",
      ).jewelRadiusLabel,
      "Large",
    );

    // End-to-end 1.0 convertWeGameBundleToPob2Xml passes effTreeVersion="1_0" into jewel synthesis
    const converted = convertWeGameBundleToPob2Xml(
      makeBundle({
        jewelDataMeta: {
          "0": { type: "JewelIntRadius", radius: 966 },
          "1": { type: "JewelIntRadius", radius: 1092 },
          "2": { type: "JewelDiamond", radius: 840 },
        },
        jewels: [
          {
            socket_id: "PassiveJewel_0",
            jewel: {
              id: "Metadata/Items/Jewels/JewelIntRadius",
              name: "失落的蓝玉",
              display_name: "Medium Time-Lost",
              rarity: 2,
              explicitMods: ["+10 to Intelligence"],
            },
          },
          {
            socket_id: "PassiveJewel_1",
            jewel: {
              id: "Metadata/Items/Jewels/JewelIntRadius",
              name: "失落的蓝玉",
              display_name: "Large Time-Lost",
              rarity: 2,
              explicitMods: ["+10 to Intelligence"],
            },
          },
          {
            socket_id: "PassiveJewel_2",
            jewel: {
              id: "Metadata/Items/Jewels/JewelTimeless",
              name: "Timeless Jewel",
              display_name: "英雄的悲歌",
              rarity: 3,
              explicitMods: ["Historic"],
            },
          },
        ],
      }),
      { translator: tr },
    );
    validateBuildXml(converted.xml, { expectedGame: "poe2" });
    assert.ok(converted.xml.includes("Medium Time-Lost\nTime-Lost Sapphire\nRadius: Medium\n"));
    assert.ok(converted.xml.includes("Large Time-Lost\nTime-Lost Sapphire\nRadius: Large\n"));
    assert.ok(converted.xml.includes("Heroic Tragedy\nTimeless Jewel\nRadius: Very Large\n"));
  });

  it("maps GetJewels integer mod_descriptions[].type (0/1/2/3) to explicit/fractured/desecrated/crafted without duplicate lines", () => {
    const tr = new WeGameTranslator({
      zhToUnique: { 泉井之心: "Heart of the Well" },
    });

    const converted = convertWeGameBundleToPob2Xml(
      makeBundle({
        jewels: [
          {
            socket_id: "PassiveJewel_0",
            jewel: {
              id: "Metadata/Items/Jewels/JewelDiamond",
              name: "宝钻",
              display_name: "泉井之心",
              rarity: 3,
              level: 82,
              mod_descriptions: [
                {
                  type: 2,
                  values: [
                    "+10 to Strength",
                    "+12 to Dexterity",
                    { description: "+15 to Intelligence", corrupted: true },
                    "+20 to maximum Life",
                  ],
                },
              ],
            },
          },
          {
            socket_id: "PassiveJewel_1",
            jewel: {
              id: "Metadata/Items/Jewels/JewelStr",
              name: "红玉",
              display_name: "Mixed Mod Ruby",
              rarity: 2,
              level: 81,
              // Duplicate line across explicitMods and type: 1 must deduplicate into one {fractured} line
              explicitMods: ["+14% to Fire Resistance"],
              mod_descriptions: [
                { type: 0, values: ["+8% to Cold Resistance"] },
                { type: 1, values: ["+14% to Fire Resistance"] },
                {
                  type: 3,
                  flags: { mutated: true },
                  values: ["54% increased effect of Prefix Modifiers"],
                },
              ],
            },
          },
        ],
      }),
      { translator: tr },
    );

    validateBuildXml(converted.xml, { expectedGame: "poe2" });
    assert.ok(converted.xml.includes("{desecrated}+10 to Strength"));
    assert.ok(converted.xml.includes("{desecrated}+12 to Dexterity"));
    assert.ok(converted.xml.includes("{corrupted}{desecrated}+15 to Intelligence"));
    assert.ok(converted.xml.includes("{desecrated}+20 to maximum Life"));
    assert.ok(converted.xml.includes("\n+8% to Cold Resistance\n"));
    assert.ok(converted.xml.includes("{fractured}+14% to Fire Resistance"));
    assert.ok(converted.xml.includes("{crafted}{mutated}54% increased effect of Prefix Modifiers"));

    // Verify no duplicate lines for fractured mod or desecrated mods
    assert.equal(converted.xml.split("+14% to Fire Resistance").length - 1, 1);
    assert.equal(converted.xml.split("+10 to Strength").length - 1, 1);
    assert.equal(converted.xml.split("54% increased effect of Prefix Modifiers").length - 1, 1);
  });

  it("renders Runic Ward (property type 54) and frameType 11/12/13/14 rarities cleanly", () => {
    const tr = new WeGameTranslator();
    const converted = convertWeGameBundleToPob2Xml(
      makeBundle({
        equipments: [
          {
            inventoryId: "Helm",
            frameType: 11,
            baseType: "Runic Crown",
            typeLine: "Runic Crown",
            ilvl: 82,
            properties: [{ name: "[Ward|符文结界]", values: [["142", 1]], type: 54 }],
          },
          {
            inventoryId: "Gloves",
            frameType: 12,
            typeLine: "Runic Gauntlets",
            ilvl: 82,
            properties: [{ name: "[Ward|符文结界]", values: [["210", 1]], type: 54 }],
            explicitMods: ["+30 to maximum Life"],
          },
          {
            inventoryId: "Boots",
            frameType: 13,
            name: "Gale Tread",
            baseType: "Runic Sabatons",
            ilvl: 82,
            properties: [{ name: "[Ward|符文结界]", values: [["325", 1]], type: 54 }],
            explicitMods: ["30% increased Movement Speed"],
          },
          {
            inventoryId: "BodyArmour",
            frameType: 14,
            name: "Runeforged Carapace",
            baseType: "Runic Plate",
            ilvl: 83,
            properties: [{ name: "[Ward|符文结界]", values: [["480", 1]], type: 54 }],
            explicitMods: ["+50 to Spirit"],
          },
        ],
      }),
      { translator: tr },
    );

    validateBuildXml(converted.xml, { expectedGame: "poe2" });
    assert.ok(converted.xml.includes("Rarity: NORMAL\nRunic Crown\nWard: 142\nItem Level: 82"));
    assert.ok(converted.xml.includes("Rarity: MAGIC\nRunic Gauntlets\nWard: 210\nItem Level: 82"));
    assert.ok(
      converted.xml.includes("Rarity: RARE\nGale Tread\nRunic Sabatons\nWard: 325\nItem Level: 82"),
    );
    assert.ok(
      converted.xml.includes(
        "Rarity: UNIQUE\nRuneforged Carapace\nRunic Plate\nWard: 480\nItem Level: 83",
      ),
    );
  });

  it("silently skips unindexed frameType=4 granted skill gems in socketedItems while still warning on unrecognized items", () => {
    const tr = new WeGameTranslator();
    const converted = convertWeGameBundleToPob2Xml(
      makeBundle({
        equipments: [
          {
            inventoryId: "Weapon",
            frameType: 2,
            name: "Storm Spear",
            baseType: "Forked Spear",
            sockets: [{ type: "rune" }],
            socketedItems: [
              { socket: 0, baseType: "高级锻铁符文", typeLine: "高级锻铁符文", frameType: 5 },
              { baseType: "战矛飞掷", typeLine: "战矛飞掷", frameType: 4 },
              { baseType: "恐惧终结", typeLine: "恐惧终结", frameType: 4 },
            ],
            explicitMods: ["+10% to Fire Resistance"],
          },
          {
            inventoryId: "Gloves",
            frameType: 2,
            name: "Mystery Gloves",
            baseType: "Baroque Gloves",
            sockets: [],
            socketedItems: [{ baseType: "未知异物", typeLine: "未知异物", frameType: 2 }],
          },
        ],
      }),
      { translator: tr },
    );

    validateBuildXml(converted.xml, { expectedGame: "poe2" });
    assert.ok(converted.xml.includes("Sockets: S\nRune: Greater Iron Rune\nImplicits: 0"));
    assert.equal(converted.xml.includes("Sockets: S S"), false);
    assert.equal(
      converted.warnings.some((w) => w.includes("战矛飞掷") || w.includes("恐惧终结")),
      false,
    );
    assert.ok(
      converted.warnings.some((w) => w.includes("Unrecognized socketed item omitted: 未知异物")),
    );
  });

  it("supports Weapon Set 3 gear, jewel sockets, passive specialisation, dual weaponSet ABI, and suppresses WS3 when empty", () => {
    const tr = new WeGameTranslator();
    const withWs3 = convertWeGameBundleToPob2Xml(
      makeBundle({
        hashes: [100, 200],
        specialisations: {
          set1: [301],
          set2: [401],
          set3: [502, 501, 502],
          set4: [999],
        },
        equipments: [
          {
            inventoryId: "Weapon3",
            frameType: 2,
            name: "Third Blade",
            baseType: "Broad Sword",
            sockets: [{ type: "jewel" }],
            socketedItems: [
              {
                socket: 0,
                baseType: "红玉",
                name: "WS3 Ruby",
                frameType: 2,
                explicitMods: ["+10% to Fire Resistance"],
              },
            ],
          },
          {
            inventoryId: "Offhand3",
            frameType: 2,
            name: "Third Shield",
            baseType: "Braced Tower Shield",
          },
        ],
      }),
      { translator: tr },
    );

    validateBuildXml(withWs3.xml, { expectedGame: "poe2" });
    assert.ok(withWs3.xml.includes('nodes="100,200,301,401,501,502"'));
    assert.ok(
      withWs3.xml.includes(
        '<WeaponSet1 nodes="301"/>\n\t\t\t<WeaponSet2 nodes="401"/>\n\t\t\t<WeaponSet3 nodes="501,502"/>',
      ),
    );
    assert.ok(
      withWs3.xml.includes(
        '<Items activeItemSet="1" useSecondWeaponSet="false" weaponSet="1" showStatDifferences="true">',
      ),
    );
    assert.ok(
      withWs3.xml.includes(
        '<ItemSet id="1" useSecondWeaponSet="false" weaponSet="1" title="Default">',
      ),
    );
    assert.ok(withWs3.xml.includes('<Slot name="Weapon 1 Set 3" itemId="1"/>'));
    assert.ok(withWs3.xml.includes('<Slot name="Weapon 1 Set 3 Jewel Socket 1" itemId="2"/>'));
    assert.ok(withWs3.xml.includes('<Slot name="Weapon 2 Set 3" itemId="3"/>'));
    assert.equal(withWs3.stats.weaponSet3Nodes, 2);
    assert.equal(
      withWs3.warnings.some((w) => w.includes("Inactive passive specialisation omitted: set3")),
      false,
    );
    assert.ok(
      withWs3.warnings.some((w) => w.includes("Inactive passive specialisation omitted: set4")),
    );
    assert.ok(
      withWs3.warnings.some((w) => w.includes("WeGame does not export skill weapon-set bindings")),
    );

    // WS3-only swap (no WS2 weapon or nodes) still emits weapon-set binding warning
    const ws3Only = convertWeGameBundleToPob2Xml(
      makeBundle({
        specialisations: { set3: [777] },
      }),
      { translator: tr },
    );
    assert.ok(ws3Only.xml.includes('<WeaponSet3 nodes="777"/>'));
    assert.ok(
      ws3Only.warnings.some((w) => w.includes("WeGame does not export skill weapon-set bindings")),
    );

    // Empty WS3 does not emit <WeaponSet3>
    const withoutWs3 = convertWeGameBundleToPob2Xml(makeBundle({}), { translator: tr });
    assert.equal(withoutWs3.xml.includes("<WeaponSet3"), false);
    assert.equal(withoutWs3.stats.weaponSet3Nodes, 0);
  });

  it("maps Chakra character rune slots (x=0..4) to <RuneSlot>, translates runes, warns on out-of-range x, and omits <RuneSlot> when absent", () => {
    assert.equal(CHARACTER_RUNE_SLOTS[0], "Helmet Rune #1");
    assert.equal(CHARACTER_RUNE_SLOTS[1], "Body Armour Rune #1");
    assert.equal(CHARACTER_RUNE_SLOTS[2], "Body Armour Rune #2");
    assert.equal(CHARACTER_RUNE_SLOTS[3], "Gloves Rune #1");
    assert.equal(CHARACTER_RUNE_SLOTS[4], "Boots Rune #1");

    const tr = new WeGameTranslator();
    const converted = convertWeGameBundleToPob2Xml(
      makeBundle({
        equipments: [
          // Intentionally unordered x values to verify deterministic slot order
          { inventoryId: "Chakra", x: 4, baseType: "未收录奇异符文" },
          { inventoryId: "Chakra", x: 1, baseType: "高级锻铁符文" },
          { inventoryId: "Chakra", x: 0, baseType: "雷尔德领主的春光符文" },
          { inventoryId: "Chakra", x: 3, typeLine: "风暴符文" },
          { inventoryId: "Chakra", x: 2, baseType: "Greater Glacial Rune" },
          // Out-of-range and missing x must warn and skip
          { inventoryId: "Chakra", x: 5, baseType: "风暴符文" },
          { inventoryId: "Chakra", x: -1, baseType: "风暴符文" },
          { inventoryId: "Chakra", baseType: "风暴符文" },
        ],
      }),
      { translator: tr },
    );

    validateBuildXml(converted.xml, { expectedGame: "poe2" });
    assert.equal(converted.stats.equipments, 0);
    assert.equal(converted.xml.includes("<Item id="), false);
    assert.equal(
      converted.warnings.some((w) => w.includes("Equipment slot omitted: 'Chakra'")),
      false,
    );
    assert.ok(
      converted.xml.includes(
        [
          '\t\t\t<RuneSlot slotName="Helmet Rune #1" runeName="Thane Leld&apos;s Rune of Spring"/>',
          '\t\t\t<RuneSlot slotName="Body Armour Rune #1" runeName="Greater Iron Rune"/>',
          '\t\t\t<RuneSlot slotName="Body Armour Rune #2" runeName="Greater Glacial Rune"/>',
          '\t\t\t<RuneSlot slotName="Gloves Rune #1" runeName="Storm Rune"/>',
          '\t\t\t<RuneSlot slotName="Boots Rune #1" runeName="未收录奇异符文"/>',
        ].join("\n"),
      ),
    );
    assert.ok(
      converted.warnings.some((w) => w.includes("Untranslated rune preserved: 未收录奇异符文")),
    );
    assert.ok(
      converted.warnings.some((w) => w.includes("Character rune slot omitted: Chakra x=5")),
    );
    assert.ok(
      converted.warnings.some((w) => w.includes("Character rune slot omitted: Chakra x=-1")),
    );

    // Zero Chakra entries -> no <RuneSlot> tags emitted
    const empty = convertWeGameBundleToPob2Xml(makeBundle({}), { translator: tr });
    assert.equal(empty.xml.includes("<RuneSlot"), false);
  });

  it("maps Flask x=0..7 to Flask 1..2 and Charm 1..6 and rejects x=8 or x=-1", () => {
    const tr = new WeGameTranslator();
    const equipments: Record<string, unknown>[] = [
      { inventoryId: "Flask", x: 0, frameType: 1, baseType: "Ultimate Life Flask" },
      { inventoryId: "Flask", x: 1, frameType: 1, baseType: "Ultimate Mana Flask" },
      { inventoryId: "Flask", x: 2, frameType: 1, baseType: "Antidote Charm" },
      { inventoryId: "Flask", x: 3, frameType: 1, baseType: "Grounding Charm" },
      { inventoryId: "Flask", x: 4, frameType: 1, baseType: "Thawing Charm" },
      { inventoryId: "Flask", x: 5, frameType: 1, baseType: "Stone Charm" },
      { inventoryId: "Flask", x: 6, frameType: 1, baseType: "Dousing Charm" },
      { inventoryId: "Flask", x: 7, frameType: 1, baseType: "Golden Charm" },
    ];

    const okRes = convertWeGameBundleToPob2Xml(makeBundle({ equipments }), { translator: tr });
    validateBuildXml(okRes.xml, { expectedGame: "poe2" });
    assert.equal(okRes.stats.equipments, 8);
    assert.equal(
      okRes.warnings.some((w) => w.includes("Equipment slot omitted")),
      false,
    );
    for (const slot of [
      "Flask 1",
      "Flask 2",
      "Charm 1",
      "Charm 2",
      "Charm 3",
      "Charm 4",
      "Charm 5",
      "Charm 6",
    ]) {
      assert.ok(okRes.xml.includes(`<Slot name="${slot}"`), `missing ${slot}`);
    }

    const overflowRes = convertWeGameBundleToPob2Xml(
      makeBundle({
        equipments: [
          { inventoryId: "Flask", x: 8, frameType: 1, baseType: "Golden Charm" },
          { inventoryId: "Flask", x: -1, frameType: 1, baseType: "Golden Charm" },
        ],
      }),
      { translator: tr },
    );
    assert.equal(overflowRes.stats.equipments, 0);
    assert.ok(overflowRes.warnings.some((w) => w.includes("Equipment slot omitted: 'Flask'")));
  });
});
