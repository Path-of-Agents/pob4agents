// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUniquesLuaText } from "@pob4agents/game-data";
import { groundQuery, queryGameData } from "@pob4agents/game-store";

describe("PoE2 7-Fix Suite (P1-1 Fox Idol grounding, P2-7 Data/Translate)", () => {
  it("P1-1: grounding knowledge card includes Fox Idol Body Armour exception", () => {
    // Grounding knowledge card includes Fox Idol Body Armour exception
    const grounded = groundQuery("fox idol bonded");
    assert.ok(
      grounded.cards.some((c) => c.slug === "crafting_augment_sockets_overwrite_and_bonded"),
    );
    assert.ok(
      grounded.cards.some(
        (c) => c.poe2LiveRule.includes("Fox Idol") && c.poe2LiveRule.includes("Body Armour"),
      ),
    );
  });

  it("P2-7: translates PoE2 classes & ascendancies bidirectionally and parses Unique implicits/mods", () => {
    const cnRes = queryGameData("translate", "Smith of Kitava", { realm: "cn" });
    assert.ok(cnRes.count >= 1);
    assert.equal(cnRes.missingTranslations.length, 0);
    assert.equal(cnRes.items[0]?.kind, "ascendancy");
    assert.equal(cnRes.items[0]?.cn, "奇塔弗匠师");
    assert.equal(cnRes.items[0]?.targetRealmValue, "奇塔弗匠师");

    const revRes = queryGameData("translate", "奇塔弗匠师", { realm: "intl" });
    assert.ok(revRes.count >= 1);
    assert.equal(revRes.items[0]?.en, "Smith of Kitava");

    const parsedUniques = parseUniquesLuaText(
      `return { [[
Fury of the King
Gold Amulet
Implicits: 1
15% increased Rarity of Items found
+30 to Strength
Attacks deal 20 to 40 added Fire Damage
]] }`,
      "amulet",
    );
    assert.equal(parsedUniques.length, 1);
    assert.deepEqual(parsedUniques[0]?.implicits, ["15% increased Rarity of Items found"]);
    assert.equal(parsedUniques[0]?.mods.length, 3);
  });
});
