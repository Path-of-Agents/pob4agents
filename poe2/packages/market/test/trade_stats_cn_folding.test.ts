// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { indexTrade2StatCatalog } from "../src/trade/stat_options.js";
import { searchTrade2StatCatalog } from "../src/trade/stat_search_helpers.js";

describe("CN trade stats variant folding and CN/EN synonym alignment", () => {
  it("maps '最大生命' to CN '# 生命上限' (explicit.stat_3299347043), folds 6 prefix variants, and honors foldVariants=false & explicit prefix", () => {
    const prefixes = ["explicit", "crafted", "desecrated", "enchant", "fractured", "rune"] as const;
    const cnDoc = {
      result: [
        ...prefixes.map((pfx) => ({
          id: pfx,
          entries: [
            { id: `${pfx}.stat_3299347043`, text: "# 生命上限", type: pfx },
            { id: `${pfx}.stat_1050105434`, text: "# 魔力上限", type: pfx },
          ],
        })),
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_2887760183",
              text: "怪物将生命上限的 #% 转化为额外能量护盾上限",
              type: "explicit",
            },
            { id: "explicit.stat_2901986750", text: "所有元素抗性 #%", type: "explicit" },
            { id: "explicit.stat_2250533757", text: "移动速度提高 #%", type: "explicit" },
            { id: "explicit.stat_518292764", text: "暴击几率 #%", type: "explicit" },
            { id: "explicit.stat_3556824919", text: "暴击伤害加成提高 #%", type: "explicit" },
          ],
        },
      ],
    };
    const intlDoc = {
      result: [
        ...prefixes.map((pfx) => ({
          id: pfx,
          entries: [
            { id: `${pfx}.stat_3299347043`, text: "# to maximum Life", type: pfx },
            { id: `${pfx}.stat_1050105434`, text: "# to maximum Mana", type: pfx },
          ],
        })),
        {
          id: "explicit",
          entries: [
            {
              id: "explicit.stat_2887760183",
              text: "Monsters gain #% of maximum Life as Extra maximum Energy Shield",
              type: "explicit",
            },
            {
              id: "explicit.stat_2901986750",
              text: "#% to all Elemental Resistances",
              type: "explicit",
            },
            {
              id: "explicit.stat_2250533757",
              text: "#% increased Movement Speed",
              type: "explicit",
            },
            { id: "explicit.stat_518292764", text: "#% to Critical Hit Chance", type: "explicit" },
            {
              id: "explicit.stat_3556824919",
              text: "#% increased Critical Damage Bonus",
              type: "explicit",
            },
          ],
        },
      ],
    };

    const catalog = indexTrade2StatCatalog(cnDoc, intlDoc);

    // 1. Default folded search for "最大生命" ranks explicit.stat_3299347043 #1 with all 6 variants folded into 1 row
    const foldedLife = searchTrade2StatCatalog(catalog, "最大生命", { limit: 10 });
    assert.equal(foldedLife[0]?.id, "explicit.stat_3299347043");
    assert.deepEqual(foldedLife[0]?.variantTypes, [
      "explicit",
      "crafted",
      "fractured",
      "desecrated",
      "enchant",
      "rune",
    ]);
    assert.equal(
      foldedLife.filter((e) => e.id.endsWith(".stat_3299347043")).length,
      1,
      "All 6 stat_3299347043 variants should fold into 1 primary row",
    );
    // Secondary stat is not crowded out by 6 duplicate prefixes
    assert.ok(foldedLife.some((e) => e.id === "explicit.stat_2887760183"));

    // 2. foldVariants: false (--all-types) expands all 6 variants
    const unfoldedLife = searchTrade2StatCatalog(catalog, "最大生命", {
      limit: 10,
      foldVariants: false,
    });
    assert.equal(unfoldedLife.filter((e) => e.id.endsWith(".stat_3299347043")).length, 6);

    // 3. Explicit prefixed ID query bypasses folding and resolves exact prefix
    const exactCrafted = searchTrade2StatCatalog(catalog, "crafted.stat_3299347043");
    assert.equal(exactCrafted.length, 1);
    assert.equal(exactCrafted[0]?.id, "crafted.stat_3299347043");

    // 4. Other CN community synonym alignments
    assert.equal(searchTrade2StatCatalog(catalog, "最大魔力")[0]?.id, "explicit.stat_1050105434");
    assert.equal(searchTrade2StatCatalog(catalog, "全抗")[0]?.id, "explicit.stat_2901986750");
    assert.equal(searchTrade2StatCatalog(catalog, "移速")[0]?.id, "explicit.stat_2250533757");
    assert.equal(searchTrade2StatCatalog(catalog, "暴击率")[0]?.id, "explicit.stat_518292764");
    assert.equal(searchTrade2StatCatalog(catalog, "爆伤")[0]?.id, "explicit.stat_3556824919");
  });
});
