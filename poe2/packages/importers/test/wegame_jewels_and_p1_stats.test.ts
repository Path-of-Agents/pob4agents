// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseTreeGraphFromLua } from "@pob4agents/lua-bridge";
import {
  analyzeBuildXmlPostLoadWarnings,
  extractAlternateClassStartsFromXml,
} from "../src/build_import/fixups/scan.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function makeMinimalWeGameBundle(overrides: {
  readonly equipments?: readonly Record<string, unknown>[];
  readonly jewels?: readonly Record<string, unknown>[];
  readonly skills?: readonly Record<string, unknown>[];
}): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: { level: 99, class_name: "Gemling Legionnaire" },
    equipments: overrides.equipments ?? [],
    talent_tree: {
      hashes: [2491, 54127],
      specialisations: {},
      skill_overrides: {},
      quest_stats: [],
      jewel_radius_meta: {
        "15": { type: "JewelDiamond" },
        "16": { radius: 840, type: "JewelDiamond" },
      },
      tree_version: "1_0",
    },
    jewel_data: JSON.stringify(overrides.jewels ?? []),
    skills: overrides.skills ?? [],
  };
}

describe("WeGame From Nothing, Megalomaniac, P1 stats, soul cores, and starting-point guards", () => {
  it("resolves any 1.0 From Nothing Keystone via rich-link stringId in single-entry and split lines", () => {
    const translator = new WeGameTranslator({
      passiveByStringId: {
        passive_keystone_withering_disintegration: "Withering Disintegration",
        passive_keystone_custom_future_example: "Astral Convergence",
      },
    });

    const singleEntry = translator.translateMultilineStat(
      "[passive_keystone_withering_disintegration|枯萎崩解]范围内的天赋可以在\n未连结至天赋树的情况下配置",
    );
    assert.equal(singleEntry.matched, true);
    assert.equal(
      singleEntry.translated,
      "Passives in Radius of Withering Disintegration can be Allocated without being connected to your tree",
    );

    const generalized = translator.translateMultilineStat(
      "[passive_keystone_custom_future_example|未知未来基石]范围内的天赋可以在\n未连结至天赋树的情况下配置",
    );
    assert.equal(generalized.matched, true);
    assert.equal(
      generalized.translated,
      "Passives in Radius of Astral Convergence can be Allocated without being connected to your tree",
    );
  });

  it("emits an explicit warning when WeGame GetJewels omits Megalomaniac mod_descriptions, and translates 3 Allocates when provided", () => {
    const translator = new WeGameTranslator({
      passiveByStringId: {
        passive_notable_augmented_flesh: "Augmented Flesh",
        passive_notable_thaumaturgic_generator: "Thaumaturgic Generator",
      },
      zhToInstill: { 势如流水: "Flow Like Water" },
    });

    const emptyRes = convertWeGameBundleToPob2Xml(
      makeMinimalWeGameBundle({
        jewels: [
          {
            socket_id: "PassiveJewel_15",
            jewel: {
              id: "25cb015c448a48920d3b31ffd7dfd1fb",
              display_name: "妄想症",
              name: "宝钻",
              rarity: 3,
              level: 81,
              mod_descriptions: [],
            },
          },
        ],
      }),
      { translator, treeVersion: "1_0" },
    );
    assert.ok(
      emptyRes.warnings.some((w) => w.includes("Megalomaniac") && w.includes("2491")),
      `Expected explicit Megalomaniac empty-mods warning, got: ${JSON.stringify(emptyRes.warnings)}`,
    );

    const fullRes = convertWeGameBundleToPob2Xml(
      makeMinimalWeGameBundle({
        jewels: [
          {
            socket_id: "PassiveJewel_15",
            jewel: {
              id: "25cb015c448a48920d3b31ffd7dfd1fb",
              display_name: "妄想症",
              name: "宝钻",
              rarity: 3,
              level: 81,
              mod_descriptions: [
                {
                  type: 0,
                  values: [
                    "配置 [DeliriumAnoint_AugmentedFlesh|增幅血肉]",
                    "配置 [DeliriumAnoint_ThaumaturgicGenerator|奇术发生器]",
                    "配置 势如流水",
                  ],
                },
              ],
            },
          },
        ],
      }),
      { translator, treeVersion: "1_0" },
    );
    assert.ok(fullRes.xml.includes("Allocates Augmented Flesh"));
    assert.ok(fullRes.xml.includes("Allocates Thaumaturgic Generator"));
    assert.ok(fullRes.xml.includes("Allocates Flow Like Water"));
    assert.equal(
      fullRes.warnings.some((w) => w.includes("Megalomaniac")),
      false,
    );
  });

  it("translates all P1 sample stats, Jiquani's Soul Core of Squalls, and 1.0 support gems from bundled SSOT", () => {
    const translator = createWeGameTranslatorFromStore();

    const cases: ReadonlyArray<readonly [string, string]> = [
      [
        "每个镶嵌的插槽使全局[Armour|护甲]，[Evasion|闪避]与[EnergyShield|能量护盾]提高 12%",
        "12% increased Global Armour, Evasion and Energy Shield per Socket filled",
      ],
      ["[Gain|获得]等同于14%伤害的额外[Fire|火焰]伤害", "Gain 14% of Damage as Extra Fire Damage"],
      [
        "[Gain|获得]等同于16%伤害的额外[Lightning|闪电]伤害",
        "Gain 16% of Damage as Extra Lightning Damage",
      ],
      ["[Gain|获得]等同于53%伤害的额外火焰伤害", "Gain 53% of Damage as Extra Fire Damage"],
      [
        "[Gain|获得]等同于5%伤害的额外所有[ElementalDamage|元素]伤害",
        "Gain 5% of Damage as Extra Damage of all Elements",
      ],
      ["能量球上限提高 39%", "39% increased maximum Charges"],
      ["能量球上限提高 55%", "55% increased maximum Charges"],
      ["能量球上限提高 62%", "62% increased maximum Charges"],
      [
        "[Presence|在场]的[Allies|友军][Gain|获得]等同于20%伤害的额外火焰伤害",
        "Allies in your Presence Gain 20% of Damage as Extra Fire Damage",
      ],
      [
        "可被[ElementalGround|元素地面效果]加持的[Wind|风系技能]有:",
        "Wind Skills which can be boosted by Elemental Ground Surfaces have:",
      ],
      [
        "1% 的几率视作被[IgnitedGround|点燃地面]加持，",
        "1% chance to count as being boosted by Ignited Ground,",
      ],
      [
        "有 1% 的几率视作被[ShockedGround|感电地面]加持，",
        "1% chance to count as being boosted by Shocked Ground,",
      ],
      [
        "有 1% 的几率视作被[ChilledGround|冰缓地面]加持",
        "1% chance to count as being boosted by Chilled Ground",
      ],
    ];
    for (const [zh, expected] of cases) {
      const res = translator.translateStatLine(zh);
      assert.equal(res.matched, true, `Expected stat to match: ${zh}`);
      assert.equal(res.translated, expected);
    }

    const runeRes = translator.translateRune("佳华尼的暴风灵核");
    assert.equal(runeRes.matched, true);
    assert.equal(runeRes.translated, "Jiquani's Soul Core of Squalls");

    const ballistics = translator.translateGem("弹道学", true);
    assert.equal(ballistics.candidate?.name, "Ballistics");
    assert.equal(ballistics.candidate?.skillId, "SupportProjectileAccelerationPlayerThree");

    const frantic = translator.translateGem("狂乱速攻", true);
    assert.equal(frantic.candidate?.name, "Frantic Rapid Attacks");
    assert.equal(frantic.candidate?.skillId, "SupportRapidAttacksPlayerThree");

    // Offline From Nothing 1.0 Keystone via bundled tree_1_0.lua.gz stringId index
    const fnRes = translator.translateMultilineStat(
      "[passive_keystone_withering_disintegration|枯萎崩解]范围内的天赋可以在\n未连结至天赋树的情况下配置",
    );
    assert.equal(fnRes.matched, true);
    assert.equal(
      fnRes.translated,
      "Passives in Radius of Withering Disintegration can be Allocated without being connected to your tree",
    );
  });

  it("blocks zh-rCN/stats.json starting-point mistranslations and translates short and full CN/TW forms cleanly", () => {
    const translator = new WeGameTranslator({
      zhStatTemplateLayers: [
        {
          priority: 20,
          entries: [
            ["可以从游侠的起点配置天赋", "Can Allocate Passives from the Warrior's starting point"],
            [
              "可以从圣堂武僧的起点配置天赋",
              "Can Allocate Passives from the Sorceress's starting point",
            ],
          ],
          preCleaned: true,
        },
      ],
    });
    assert.equal(
      translator.translateStatLine("可以从游侠的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Ranger's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从圣堂武僧的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Templar's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从暗影的起点配置天赋技能").translated,
      "Can Allocate Passive Skills from the Shadow's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以從聖騎士的起點配置天賦").translated,
      "Can Allocate Passive Skills from the Templar's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从雇佣兵的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Mercenary's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从女术士的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Sorceress's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从女巫的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Witch's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从女猎手的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Huntress's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从武僧的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Monk's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从德鲁伊的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Druid's starting point",
    );
    assert.equal(
      translator.translateStatLine("可以从决斗者的起点配置天赋").translated,
      "Can Allocate Passive Skills from the Duelist's starting point",
    );
  });

  it("analyzes disconnected-origin Split Personality XML with zero false tree-disconnected warnings", () => {
    const treeLua = `
return {
  classes = {
    [4] = { name = "Shadow", ascendancies = {} },
    [9] = { name = "Mercenary", ascendancies = { [3] = { name = "Gemling Legionnaire", id = "Mercenary3" } } },
  },
  nodes = {
    [50986] = { name = "Mercenary Start", classesStart = { "Duelist", "Mercenary" }, connections = { { id = 50987, orbit = 0 } } },
    [50987] = { name = "Mercenary Neighbor", connections = { { id = 50986, orbit = 0 } } },
    [44683] = { name = "Shadow Start", classesStart = { "Shadow", "Monk" }, connections = { { id = 10364, orbit = 0 } } },
    [10364] = { name = "Attack Damage", connections = { { id = 44683, orbit = 0 }, { id = 32671, orbit = 0 } } },
    [32671] = { name = "Jewel Socket", isJewelSocket = true, connections = { { id = 10364, orbit = 0 } } },
  },
}`;
    const graph = parseTreeGraphFromLua(treeLua);
    const xmlWithSockets = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="90" className="Mercenary" ascendClassName="Gemling Legionnaire"/>
  <Tree activeSpec="1">
    <Spec treeVersion="1_0" classId="9" ascendClassId="3" nodes="10364,32671">
      <Sockets><Socket nodeId="32671" itemId="1"/></Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Split Personality
Ruby
Implicits: 0
Can Allocate Passive Skills from the Shadow&apos;s starting point
    </Item>
    <ItemSet id="1"/>
  </Items>
</PathOfBuilding2>`;
    const res1 = analyzeBuildXmlPostLoadWarnings(xmlWithSockets, { treeGraph: graph });
    assert.equal(res1.disconnectedNodesDropped, 0);
    assert.equal(
      res1.warnings.some((w) => w.includes("tree-disconnected")),
      false,
    );

    const xmlSlotOnly = xmlWithSockets
      .replace('<Sockets><Socket nodeId="32671" itemId="1"/></Sockets>', "")
      .replace(
        '<ItemSet id="1"/>',
        '<ItemSet id="1"><Slot name="Jewel 32671" itemId="1"/></ItemSet>',
      );
    const res2 = analyzeBuildXmlPostLoadWarnings(xmlSlotOnly, { treeGraph: graph });
    assert.equal(res2.disconnectedNodesDropped, 0);

    const xmlExplicitEmptySocket = xmlWithSockets
      .replace('<Socket nodeId="32671" itemId="1"/>', '<Socket nodeId="32671" itemId="0"/>')
      .replace(
        '<ItemSet id="1"/>',
        '<ItemSet id="1"><Slot name="Jewel 32671" itemId="1"/></ItemSet>',
      );
    assert.deepEqual(extractAlternateClassStartsFromXml(xmlExplicitEmptySocket), []);
    const res3 = analyzeBuildXmlPostLoadWarnings(xmlExplicitEmptySocket, { treeGraph: graph });
    assert.equal(res3.disconnectedNodesDropped, 2);
  });

  it("merges bundled 1_0 passive stringIds when engineDir only contains a legacy 0_5 tree", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-legacy-05-tree-"));
    try {
      const tree05Dir = path.join(tmpDir, "PoE2", "TreeData", "0_5");
      fs.mkdirSync(tree05Dir, { recursive: true });
      fs.writeFileSync(
        path.join(tree05Dir, "tree.lua"),
        `return {
  nodes = {
    [1001] = { name = "Legacy Notable", stringId = "passive_notable_legacy_only", isNotable = true },
  },
}\n`,
        "utf8",
      );
      const translator = createWeGameTranslatorFromStore(undefined, tmpDir);
      const legacyRes = translator.translateStatLine("配置 [passive_notable_legacy_only|旧核心]");
      assert.equal(legacyRes.matched, true);
      assert.equal(legacyRes.translated, "Allocates Legacy Notable");

      const v10Res = translator.translateMultilineStat(
        "[passive_keystone_withering_disintegration|枯萎崩解]范围内的天赋可以在\n未连结至天赋树的情况下配置",
      );
      assert.equal(v10Res.matched, true);
      assert.equal(
        v10Res.translated,
        "Passives in Radius of Withering Disintegration can be Allocated without being connected to your tree",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
