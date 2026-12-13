// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  applyRunesToItemRaw,
  parseRuneInstillCatalog,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
} from "@pob4agents/solvers";

function loadRealCatalog(): RuneInstillCatalog {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const gzPath = path.join(dir, "assets", "data", "rune_instill_catalog.json.gz");
    if (fs.existsSync(gzPath)) {
      const rawJson = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
      const parsed = parseRuneInstillCatalog(JSON.parse(rawJson));
      if (!parsed.ok) {
        throw new Error(parsed.error.message);
      }
      return parsed.value;
    }
    dir = path.dirname(dir);
  }
  throw new Error("Could not locate rune_instill_catalog.json.gz");
}

describe("@pob4agents/solvers rune item-type inference", () => {
  const catalog = loadRealCatalog();

  it("classifies PoE2 1.0 sword, axe, dagger, claw, and flail bases accurately", () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly itemType?: string;
      readonly baseName?: string;
      readonly rawText?: string;
      readonly expectedBase: "weapon" | "armour" | "caster";
      readonly expectedSpecific: string;
    }> = [
      {
        label: "1H sword from Item Class",
        rawText:
          "Item Class: One Hand Swords\nRarity: RARE\nViper Edge\nCommander Sword\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "one hand sword",
      },
      {
        label: "1H sword from Cutlass with Breaks Armour mod",
        baseName: "Cutlass",
        rawText: "Rarity: RARE\nViper Edge\nCutlass\nSockets: S\nImplicits: 0\nBreaks 500 Armour",
        expectedBase: "weapon",
        expectedSpecific: "one hand sword",
      },
      {
        label: "1H sword from Falchion, Messer, Scimitar, Broadsword",
        rawText: "Rarity: NORMAL\nFalchion\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "one hand sword",
      },
      {
        label: "2H sword from Arced Longsword (Two_Hand_Swords in poe2_en_bases)",
        baseName: "Arced Longsword",
        rawText: "Rarity: RARE\nTitan Cleaver\nArced Longsword\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand sword",
      },
      {
        label: "2H sword from Blessed Claymore",
        rawText: "Rarity: NORMAL\nBlessed Claymore\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand sword",
      },
      {
        label: "2H sword from Ancient Greatblade",
        baseName: "Ancient Greatblade",
        rawText: "Rarity: RARE\nAncient Greatblade\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand sword",
      },
      {
        label: "2H sword from Two-Handed Sword Item Class",
        rawText: "Item Class: Two Hand Swords\nRarity: RARE\nIron Greatsword\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand sword",
      },
      {
        label: "1H axe from Bandit Hatchet",
        baseName: "Bandit Hatchet",
        rawText: "Rarity: RARE\nBandit Hatchet\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "one hand axe",
      },
      {
        label: "1H axe from Extended Cleaver and Battle Axe",
        rawText: "Rarity: NORMAL\nExtended Cleaver\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "one hand axe",
      },
      {
        label: "2H axe from Ceremonial Halberd",
        baseName: "Ceremonial Halberd",
        rawText: "Rarity: RARE\nCeremonial Halberd\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand axe",
      },
      {
        label: "2H axe from Elegant Glaive and Executioner Greataxe",
        rawText: "Rarity: NORMAL\nElegant Glaive\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "two hand axe",
      },
      {
        label: "dagger from Arcane Dirk",
        baseName: "Arcane Dirk",
        rawText: "Rarity: RARE\nNight Fang\nArcane Dirk\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "dagger",
      },
      {
        label: "dagger from Skinning Knife, Cinquedea, Glass Shank, Mail Breaker",
        rawText: "Rarity: NORMAL\nMail Breaker\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "dagger",
      },
      {
        label: "dagger from Crone Knife",
        baseName: "Crone Knife",
        rawText: "Rarity: RARE\nCrone Knife\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "dagger",
      },
      {
        label: "claw from Item Class",
        rawText: "Item Class: Claws\nRarity: RARE\nArmoured Claw\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "claw",
      },
      {
        label: "flail from base",
        baseName: "Abyssal Flail",
        rawText: "Rarity: RARE\nChain Breaker\nAbyssal Flail\nSockets: S",
        expectedBase: "weapon",
        expectedSpecific: "flail",
      },
      {
        label: "trap from Item Class (#2749/#2752)",
        rawText: "Item Class: Traps\nRarity: RARE\nClockwork Snare\nBasket Trap\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "trap",
      },
      {
        label: "trap from base name",
        baseName: "Clockwork Trap",
        rawText: "Rarity: RARE\nSpark Trigger\nClockwork Trap\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "trap",
      },
      {
        label: "Crossbow with Claw rare title stays crossbow",
        baseName: "Bombard Crossbow",
        rawText: "Item Class: Crossbows\nRarity: RARE\nShadow Claw\nBombard Crossbow\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "crossbow",
      },
      {
        label: "Bow stays bow",
        rawText: "Item Class: Bows\nRarity: RARE\nDualstring Bow\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "bow",
      },
      {
        label: "Quarterstaves stays quarterstaff, not caster staff",
        rawText: "Item Class: Quarterstaves\nRarity: RARE\nGothic Quarterstaff\nSockets: S S",
        expectedBase: "weapon",
        expectedSpecific: "quarterstaff",
      },
      {
        label: "Staves stays caster staff",
        rawText: "Item Class: Staves\nRarity: RARE\nVoltaic Staff\nSockets: S S",
        expectedBase: "caster",
        expectedSpecific: "staff",
      },
      {
        label: "Taxed word in robe title does not trigger axe match",
        baseName: "Hexer's Robe",
        rawText: "Rarity: RARE\nTaxed Shroud\nHexer's Robe\nSockets: S S",
        expectedBase: "armour",
        expectedSpecific: "body armour",
      },
    ];

    for (const tc of cases) {
      const parity = resolveItemAugmentTypes({
        itemType: tc.itemType ?? "",
        baseName: tc.baseName,
        rawText: tc.rawText,
        socketBoundNames: catalog.socketBoundNames,
      });
      assert.equal(parity.baseType, tc.expectedBase, tc.label);
      assert.equal(parity.specificType, tc.expectedSpecific, tc.label);
      if (tc.expectedBase === "weapon") {
        assert.ok(parity.acceptedKeys.includes("weapon"), tc.label);
        assert.ok(parity.acceptedKeys.includes("martial weapon wand or staff"), tc.label);
      }
      if (tc.expectedSpecific === "one hand sword" || tc.expectedSpecific === "two hand sword") {
        assert.ok(parity.acceptedKeys.includes("sword"), tc.label);
      }
    }

    const applied = applyRunesToItemRaw(
      "Item Class: Two Hand Swords\nRarity: RARE\nTitan Cleaver\nArced Longsword\nSockets: S S\nImplicits: 0",
      ["Iron Rune"],
      catalog,
    );
    assert.equal(applied.ok, true);
  });

  it("never misclassifies bases from mod text or substring collisions (Vaal Cuirass, Wanderlust, Solar Amulet)", () => {
    const cuirass = resolveItemAugmentTypes({
      itemType: "",
      baseName: "Vaal Cuirass",
      rawText: [
        "Rarity: RARE",
        "Viper Shell",
        "Vaal Cuirass",
        "Sockets: S S",
        "Implicits: 0",
        "+60 to maximum Energy Shield",
        "Breaks 500 Armour",
      ].join("\n"),
    });
    assert.notEqual(cuirass.specificType, "shield");
    assert.notEqual(cuirass.specificType, "body armour");

    const cuirassNoBaseArg = resolveItemAugmentTypes({
      itemType: "",
      rawText: [
        "Rarity: RARE",
        "Viper Shell",
        "Vaal Cuirass",
        "Sockets: S S",
        "Implicits: 0",
        "+60 to maximum Energy Shield",
      ].join("\n"),
    });
    assert.notEqual(cuirassNoBaseArg.specificType, "shield");

    const wanderlust = resolveItemAugmentTypes({
      itemType: "",
      rawText: [
        "Rarity: UNIQUE",
        "Wanderlust",
        "Wool Shoes",
        "Implicits: 0",
        "+20% Movement Speed",
      ].join("\n"),
    });
    assert.notEqual(wanderlust.specificType, "wand");
    assert.equal(wanderlust.baseType, null);

    const solarAmulet = resolveItemAugmentTypes({
      itemType: "",
      rawText: [
        "Rarity: RARE",
        "Tempest Torc",
        "Solar Amulet",
        "Implicits: 1",
        "{enchant}Allocates Overwhelming Strike",
        "+60 to maximum Energy Shield",
      ].join("\n"),
    });
    assert.notEqual(solarAmulet.specificType, "helmet");
    assert.notEqual(solarAmulet.specificType, "shield");
    assert.equal(solarAmulet.baseType, null);
  });
});
