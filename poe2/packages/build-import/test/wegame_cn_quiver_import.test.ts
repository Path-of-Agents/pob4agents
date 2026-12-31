// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateBuildXml } from "@pob4agents/game-data";
import { GameDataStore } from "@pob4agents/game-store";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { createWeGameTranslatorFromStore } from "../src/build_import/wegame/fetch.js";
import { WeGameTranslator } from "../src/build_import/wegame/translate.js";

function buildBowQuiverWeGameBundle(quiverBaseType: string): Record<string, unknown> {
  return {
    format: "wegame",
    version: 1,
    role: {
      level: 92,
      class_name: "锐眼",
    },
    talent_tree: {
      hashes: [50986, 62386],
      specialisations: {},
      skill_overrides: {},
      quest_stats: [],
      tree_version: "1_0",
    },
    equipments: [
      {
        inventoryId: "Weapon",
        frameType: 2,
        name: "风语者",
        baseType: "双弦弓",
        ilvl: 82,
        implicitMods: ["弓攻击额外发射 1 支箭矢"],
        explicitMods: ["物理伤害提高 140%"],
      },
      {
        inventoryId: "Offhand",
        frameType: 2,
        name: "疾风之羽",
        baseType: quiverBaseType,
        ilvl: 82,
        implicitMods: ["攻击速度提高 9%"],
        explicitMods: ["弓类技能伤害提高 32%", "生命上限 +58"],
      },
    ],
    jewel_data: "[]",
    skills: [],
  };
}

describe("WeGame CN Bow + Quiver offline import translation", () => {
  it("translates 精工箭袋 and 灌注箭袋 to Primed Quiver in Weapon 2 with zero untranslated base warnings", () => {
    const store = new GameDataStore();
    const translator = createWeGameTranslatorFromStore(store, undefined, {});

    for (const [rawQuiver, expectedBase] of [
      ["精工箭袋", "Primed Quiver"],
      ["灌注箭袋", "Primed Quiver"],
      ["飞矢箭袋", "Volant Quiver"],
      ["速射箭袋", "Volant Quiver"],
    ] as const) {
      const converted = convertWeGameBundleToPob2Xml(buildBowQuiverWeGameBundle(rawQuiver), {
        translator,
      });
      validateBuildXml(converted.xml, { expectedGame: "poe2" });

      assert.equal(
        converted.warnings.some((w) => w.includes("Untranslated item base preserved")),
        false,
        `unexpected untranslated base warning for '${rawQuiver}': ${JSON.stringify(converted.warnings)}`,
      );
      assert.ok(
        converted.xml.includes("Dualstring Bow"),
        `expected Weapon 1 bow base in XML for '${rawQuiver}'`,
      );
      assert.ok(
        converted.xml.includes(`\n${expectedBase}\n`),
        `expected '${expectedBase}' item block in XML for '${rawQuiver}'`,
      );
      assert.ok(
        converted.xml.includes('<Slot name="Weapon 1" itemId="1"/>'),
        `expected Weapon 1 slot binding for '${rawQuiver}'`,
      );
      assert.ok(
        converted.xml.includes('<Slot name="Weapon 2" itemId="2"/>'),
        `expected Weapon 2 slot binding for '${rawQuiver}'`,
      );
    }
  });

  it("resolves all 10 verified CN/TW quiver and sibling bases even in bare WeGameTranslator", () => {
    const bare = new WeGameTranslator();
    for (const [zh, expectedEn] of [
      ["精工箭袋", "Primed Quiver"],
      ["灌注箭袋", "Primed Quiver"],
      ["飞矢箭袋", "Volant Quiver"],
      ["速射箭袋", "Volant Quiver"],
      ["土罐陷阱", "Amphora Trap"],
      ["陶罐陷阱", "Amphora Trap"],
      ["密会塔盾", "Cultist Tower Shield"],
      ["教徒塔盾", "Cultist Tower Shield"],
      ["无畏塔盾", "Defiant Tower Shield"],
      ["忤逆塔盾", "Defiant Tower Shield"],
      ["幻影匕首", "Phantom Kris"],
      ["幻影曲刃", "Phantom Kris"],
      ["破甲刺刃", "Plate Piercer"],
      ["穿甲匕首", "Plate Piercer"],
      ["羽饰便帽", "Plumed Cap"],
      ["羽毛便帽", "Plumed Cap"],
      ["清算外衣", "Reckoner Jacket"],
      ["制裁者外衣", "Reckoner Jacket"],
      ["翼形匕首", "Winged Dagger"],
      ["羽翼匕首", "Winged Dagger"],
    ] as const) {
      assert.deepEqual(
        bare.translateItemName(zh, false),
        { translated: expectedEn, matched: true },
        `bare WeGameTranslator mismatch for '${zh}'`,
      );
    }
  });
});
