// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildUnparsedCnFloorModWarning,
  scanXmlUnparsedCnFloorModWarnings,
  UNPARSED_FLOOR_MOD_TAG,
} from "../src/build_import/unparsed_floor_mod_guard.js";
import { convertWeGameBundleToPob2Xml } from "../src/build_import/wegame/convert.js";
import { resolvePoe2BuildSource } from "../src/index.js";

describe("Unparsed Chinese floor-affecting mod warning guardrail", () => {
  it("flags unparsed Chinese mods mentioning Spirit, Resistance, Reservation, or Attributes and ignores unrelated flavor lines", () => {
    const floorCases = [
      "未收录深渊词条：精魂提高 8%",
      "未收录词条：火焰抗性上限 +2%",
      "未收录词条：技能保留效能提高 6%",
      "未收录词条：全属性提高 5%",
      "未收录繁体词条：所有屬性提高 5%",
    ];
    for (const line of floorCases) {
      const warn = buildUnparsedCnFloorModWarning(line);
      assert.ok(
        warn?.startsWith(UNPARSED_FLOOR_MOD_TAG) && warn.includes(line),
        `expected floor warning for '${line}', got ${String(warn)}`,
      );
    }

    const nonFloorCases = [
      "「命运之线交织于黑暗之中。」",
      "翱翔天际，触碰流云，方知自由为何物。",
      "击中时移动速度提高 5%",
      "+12% increased Spirit",
      "",
    ];
    for (const line of nonFloorCases) {
      assert.equal(
        buildUnparsedCnFloorModWarning(line),
        null,
        `expected no floor warning for '${line}'`,
      );
    }
  });

  it("emits [UNPARSED-MOD-MAY-AFFECT-FLOOR] once per line on WeGame imports with unparsed Chinese floor mods", () => {
    const rawUnparsedSpirit = "亵渎未译词条：满足特定条件时精魂提高 8%";
    const rawFlavorNonFloor = "亵渎未译词条：击败稀有怪物时获得微光特效";
    const bundle = {
      format: "wegame",
      version: 1,
      role: { level: 90, class_name: "女巫" },
      talent_tree: { tree_version: "1_0", hashes: [] },
      equipments: [
        {
          inventoryId: "Amulet",
          frameType: 2,
          name: "测试项链",
          baseType: "Solar Amulet",
          ilvl: 82,
          desecratedMods: [rawUnparsedSpirit, rawFlavorNonFloor],
        },
      ],
      skills: [],
    };
    const res = convertWeGameBundleToPob2Xml(bundle);
    const floorWarnings = res.warnings.filter((w) => w.startsWith(UNPARSED_FLOOR_MOD_TAG));
    assert.equal(floorWarnings.length, 1);
    assert.ok(floorWarnings[0]?.includes(rawUnparsedSpirit));
    assert.equal(
      floorWarnings.some((w) => w.includes(rawFlavorNonFloor)),
      false,
    );
  });

  it("emits [UNPARSED-MOD-MAY-AFFECT-FLOOR] when importing inline PoB2 XML containing raw unparsed Chinese floor mods", async () => {
    const xml = [
      "<PathOfBuilding2>",
      '  <Build level="90" className="Witch"/>',
      "  <Items>",
      '    <Item id="1">',
      "Rarity: RARE",
      "魂铸护符",
      "Solar Amulet",
      "Implicits: 1",
      "+15 to Spirit",
      "{desecrated}神秘亵渎：精魂保留降低 8%",
      "「精魂与属性皆归虚无」",
      "    </Item>",
      "  </Items>",
      "  <Skills/>",
      "  <Tree/>",
      "</PathOfBuilding2>",
    ].join("\n");

    const direct = scanXmlUnparsedCnFloorModWarnings(xml);
    assert.equal(direct.length, 1);
    assert.ok(direct[0]?.includes("神秘亵渎：精魂保留降低 8%"));
    assert.equal(
      direct.some((w) => w.includes("皆归虚无")),
      false,
    );

    const resolved = await resolvePoe2BuildSource(xml);
    const resolvedFloor = resolved.warnings.filter((w) => w.startsWith(UNPARSED_FLOOR_MOD_TAG));
    assert.equal(resolvedFloor.length, 1);
    assert.ok(resolvedFloor[0]?.includes("神秘亵渎：精魂保留降低 8%"));

    // Minimal `<Item>` without `Implicits:` starting with `Item Class:` / `物品类别:` must skip
    // name & base lines so a Chinese base like `精魂权杖` never false-fires a floor warning.
    const noImplicitsXml = [
      "<PathOfBuilding2>",
      '  <Build level="90" className="Witch"/>',
      "  <Items>",
      '    <Item id="1">',
      "Item Class: Sceptres",
      "Rarity: RARE",
      "Fake Name",
      "精魂权杖",
      "+50 to maximum Life",
      "    </Item>",
      '    <Item id="2">',
      "物品类别: 权杖",
      "稀 有 度: 稀有",
      "假名字",
      "精魂权杖",
      "+20 to maximum Mana",
      "    </Item>",
      "  </Items>",
      "  <Skills/>",
      "  <Tree/>",
      "</PathOfBuilding2>",
    ].join("\n");
    assert.deepEqual(scanXmlUnparsedCnFloorModWarnings(noImplicitsXml), []);
  });

  it("scans <Item> body cleanly when <Item> opening tag attributes contain literal '>'", () => {
    const arrowItemXml = [
      "<PathOfBuilding2>",
      '  <Build level="90" className="Witch"/>',
      "  <Items>",
      '    <Item note="Act 1 -> 2" id="1">',
      "Rarity: RARE",
      "测试护符",
      "Solar Amulet",
      "Implicits: 1",
      "+15 to Spirit",
      "未收录深渊词条：精魂提高 8%",
      "    </Item>",
      '    <Item note="Self -> Close" id="2"/>',
      "  </Items>",
      "  <Skills/>",
      "  <Tree/>",
      "</PathOfBuilding2>",
    ].join("\n");

    const warnings = scanXmlUnparsedCnFloorModWarnings(arrowItemXml);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]?.includes("未收录深渊词条：精魂提高 8%"));
  });
});
