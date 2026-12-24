// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  applyRunesToItemRaw,
  lookupRune,
  parseRuneInstillCatalog,
  type RuneEntry,
  type RuneInstillCatalog,
  resolveItemAugmentTypes,
  resolveRuneEffectsForItem,
  searchInstills,
} from "@pob4agents/solvers";
import { lookupInstill } from "../src/rune/catalog.js";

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

  it("classifies split shield subtypes (targe, tower shield, crest shield, buckler) and applies shield fallback without duplication", () => {
    const subtypeCases: ReadonlyArray<{
      readonly label: string;
      readonly itemType: string;
      readonly baseName?: string;
      readonly rawText?: string;
      readonly expectedSpecific: string;
    }> = [
      { label: "explicit Targe", itemType: "Targe", expectedSpecific: "targe" },
      {
        label: "explicit Tower Shield",
        itemType: "Tower Shield",
        expectedSpecific: "tower shield",
      },
      {
        label: "explicit Crest Shield",
        itemType: "Crest Shield",
        expectedSpecific: "crest shield",
      },
      { label: "explicit Buckler", itemType: "Buckler", expectedSpecific: "buckler" },
      {
        label: "inferred Targe from base",
        itemType: "",
        baseName: "Hardwood Targe",
        rawText: "Rarity: RARE\nTest\nHardwood Targe\nSockets: S",
        expectedSpecific: "targe",
      },
      {
        label: "inferred Tower Shield from Item Class",
        itemType: "",
        rawText:
          "Item Class: Tower Shields\nRarity: RARE\nTest\nSplintered Tower Shield\nSockets: S",
        expectedSpecific: "tower shield",
      },
      {
        label: "inferred Crest Shield from base",
        itemType: "",
        baseName: "Blazon Crest Shield",
        rawText: "Rarity: RARE\nTest\nBlazon Crest Shield\nSockets: S",
        expectedSpecific: "crest shield",
      },
    ];

    for (const tc of subtypeCases) {
      const parity = resolveItemAugmentTypes({
        itemType: tc.itemType,
        baseName: tc.baseName,
        rawText: tc.rawText,
      });
      assert.equal(parity.baseType, "armour", tc.label);
      assert.equal(parity.specificType, tc.expectedSpecific, tc.label);
      assert.deepEqual(parity.acceptedKeys, ["armour", tc.expectedSpecific], tc.label);
    }

    // Rune with direct + composite + generic shield entries: must pick direct only (no stacking).
    const triEntryRune: RuneEntry = {
      name: "Test Priority Shield Rune",
      zhCn: "",
      zhTw: "",
      kind: "Rune",
      isSocketBound: false,
      reqLevel: 1,
      slots: {
        targe: {
          slotKey: "targe",
          kind: "Rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+20% to Block Chance (Direct Targe)"],
          bonded: [],
        },
        "buckler or targe": {
          slotKey: "buckler or targe",
          kind: "Rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+18% to Block Chance (Composite)"],
          bonded: [],
        },
        shield: {
          slotKey: "shield",
          kind: "Rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+15% to Block Chance (Generic Shield)"],
          bonded: [],
        },
      },
    };
    const directRes = resolveRuneEffectsForItem(
      triEntryRune,
      resolveItemAugmentTypes({ itemType: "Targe" }),
    );
    assert.deepEqual(directRes.reasons, []);
    assert.deepEqual(directRes.mods, ["+20% to Block Chance (Direct Targe)"]);

    // Composite + generic without direct: must pick composite only (no generic stacking).
    const bucklerRes = resolveRuneEffectsForItem(
      triEntryRune,
      resolveItemAugmentTypes({ itemType: "Buckler" }),
    );
    assert.deepEqual(bucklerRes.reasons, []);
    assert.deepEqual(bucklerRes.mods, ["+18% to Block Chance (Composite)"]);

    // Direct-only v0.28.0-style catalog entry matches cleanly without composite/generic keys.
    const directOnlyRune: RuneEntry = {
      name: "Test Direct Tower Rune",
      zhCn: "",
      zhTw: "",
      kind: "Rune",
      isSocketBound: false,
      reqLevel: 40,
      slots: {
        "tower shield": {
          slotKey: "tower shield",
          kind: "Rune",
          reqLevel: 40,
          isSocketBound: false,
          stats: ["+100 to Armour"],
          bonded: [],
        },
      },
    };
    const directTowerRes = resolveRuneEffectsForItem(
      directOnlyRune,
      resolveItemAugmentTypes({ itemType: "Tower Shield" }),
      40,
    );
    assert.deepEqual(directTowerRes.reasons, []);
    assert.deepEqual(directTowerRes.mods, ["+100 to Armour"]);

    // SoulCore with ONLY generic shield entry gracefully falls back to shield (ItemsTab.lua:2439-2444).
    const genericOnlySoulCore: RuneEntry = {
      name: "Test Generic Shield SoulCore",
      zhCn: "",
      zhTw: "",
      kind: "SoulCore",
      isSocketBound: false,
      reqLevel: 1,
      slots: {
        shield: {
          slotKey: "shield",
          kind: "SoulCore",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+30 to maximum Life"],
          bonded: [],
        },
      },
    };
    for (const st of ["Targe", "Tower Shield", "Crest Shield", "Buckler"] as const) {
      const fbRes = resolveRuneEffectsForItem(
        genericOnlySoulCore,
        resolveItemAugmentTypes({ itemType: st }),
      );
      assert.deepEqual(fbRes.reasons, [], st);
      assert.deepEqual(fbRes.mods, ["+30 to maximum Life"], st);
    }

    // Non-SoulCore Rune with ONLY generic shield entry must NOT fall back on split shield subtypes.
    const genericOnlyNonSoulCore: RuneEntry = {
      name: "Test Generic Shield NonSoulCore",
      zhCn: "",
      zhTw: "",
      kind: "Rune",
      isSocketBound: false,
      reqLevel: 1,
      slots: {
        shield: {
          slotKey: "shield",
          kind: "Rune",
          reqLevel: 1,
          isSocketBound: false,
          stats: ["+30 to maximum Life"],
          bonded: [],
        },
      },
    };
    for (const st of ["Targe", "Tower Shield", "Crest Shield", "Buckler"] as const) {
      const rejRes = resolveRuneEffectsForItem(
        genericOnlyNonSoulCore,
        resolveItemAugmentTypes({ itemType: st }),
      );
      assert.deepEqual(rejRes.mods, [], `non-SoulCore must not match generic shield for ${st}`);
      assert.ok(rejRes.reasons.length > 0, st);
    }
  });

  it("resolves real v0.28.0 rune_instill_catalog.json.gz split shield subtype slots (Ancient Rune of Dueling, Idol of Greust) with exact stats, bonded, reqLevel, and zero cross-slot bleed", () => {
    const dueling = lookupRune(catalog, "Ancient Rune of Dueling");
    assert.ok(dueling !== null, "Ancient Rune of Dueling must exist in real catalog");
    assert.ok(Object.hasOwn(dueling.slots, "buckler") && Object.hasOwn(dueling.slots, "targe"));
    const greust = lookupRune(catalog, "Idol of Greust");
    assert.ok(greust !== null, "Idol of Greust must exist in real catalog");
    for (const stKey of ["buckler", "targe", "tower shield", "crest shield"] as const) {
      assert.ok(Object.hasOwn(greust.slots, stKey), `Idol of Greust must have direct ${stKey}`);
    }

    // Ancient Rune of Dueling (`buckler or targe`, reqLevel=30)
    for (const st of ["Targe", "Buckler"] as const) {
      const parity = resolveItemAugmentTypes({ itemType: st });
      const lowLvl = resolveRuneEffectsForItem(dueling, parity, 29, false);
      assert.equal(lowLvl.mods.length, 0, `${st} reqLevel<30 must fail`);
      assert.ok(lowLvl.reasons[0]?.includes("requires level 30"), st);

      const base = resolveRuneEffectsForItem(dueling, parity, 30, false);
      assert.deepEqual(base.reasons, [], st);
      assert.deepEqual(base.mods, ["30% increased Parried Debuff Magnitude"], st);

      const shaman = resolveRuneEffectsForItem(dueling, parity, 30, true);
      assert.deepEqual(shaman.reasons, [], st);
      assert.deepEqual(
        shaman.mods,
        ["30% increased Parried Debuff Magnitude", "15% increased Block chance"],
        st,
      );
    }
    for (const nonParry of ["Tower Shield", "Crest Shield"] as const) {
      const rejected = resolveRuneEffectsForItem(
        dueling,
        resolveItemAugmentTypes({ itemType: nonParry }),
        100,
        true,
      );
      assert.equal(rejected.mods.length, 0, `${nonParry} must not match buckler or targe`);
      assert.ok(rejected.reasons.length > 0, nonParry);
    }

    // Idol of Greust (`buckler or targe` vs `non-parrying shields`, reqLevel=50)
    const greustCases: ReadonlyArray<{
      readonly itemType: "Targe" | "Buckler" | "Tower Shield" | "Crest Shield";
      readonly expectedStat: string;
      readonly forbiddenStat: string;
    }> = [
      {
        itemType: "Targe",
        expectedStat: "Gain Deflection Rating equal to 20% of Evasion Rating",
        forbiddenStat: "+25% of Armour also applies to Elemental Damage",
      },
      {
        itemType: "Buckler",
        expectedStat: "Gain Deflection Rating equal to 20% of Evasion Rating",
        forbiddenStat: "+25% of Armour also applies to Elemental Damage",
      },
      {
        itemType: "Tower Shield",
        expectedStat: "+25% of Armour also applies to Elemental Damage",
        forbiddenStat: "Gain Deflection Rating equal to 20% of Evasion Rating",
      },
      {
        itemType: "Crest Shield",
        expectedStat: "+25% of Armour also applies to Elemental Damage",
        forbiddenStat: "Gain Deflection Rating equal to 20% of Evasion Rating",
      },
    ];
    for (const tc of greustCases) {
      const parity = resolveItemAugmentTypes({ itemType: tc.itemType });
      const lowLvl = resolveRuneEffectsForItem(greust, parity, 49, false);
      assert.equal(lowLvl.mods.length, 0, `${tc.itemType} reqLevel<50 must fail`);
      assert.ok(lowLvl.reasons[0]?.includes("requires level 50"), tc.itemType);

      const base = resolveRuneEffectsForItem(greust, parity, 50, false);
      assert.deepEqual(base.reasons, [], tc.itemType);
      assert.deepEqual(base.mods, [tc.expectedStat], tc.itemType);
      assert.equal(base.mods.includes(tc.forbiddenStat), false, tc.itemType);

      const shaman = resolveRuneEffectsForItem(greust, parity, 50, true);
      assert.deepEqual(shaman.reasons, [], tc.itemType);
      assert.deepEqual(
        shaman.mods,
        [tc.expectedStat, "12% increased Damage for each type of Elemental Ailment on Enemy"],
        tc.itemType,
      );
    }
  });

  it("maps 9609 Prospero's Pact to 普洛斯彼罗契约 without cross-binding 27417 Explosives Expert in real rune_instill_catalog.json.gz", () => {
    const node9609 = lookupInstill(catalog, "9609");
    assert.ok(node9609 !== null, "node 9609 (Prospero's Pact) must exist in real catalog");
    assert.equal(node9609.name, "Prospero's Pact");
    assert.equal(node9609.zhCn, "普洛斯彼罗契约");
    assert.deepEqual(node9609.recipe, ["Disgust", "Disgust", "Guilt"]);

    const node27417 = lookupInstill(catalog, "27417");
    assert.ok(node27417 !== null, "node 27417 (Explosives Expert) must exist in real catalog");
    assert.equal(node27417.name, "Explosives Expert");
    assert.equal(node27417.zhCn, "");
    assert.notEqual(node27417.zhCn, "普洛斯彼罗契约");
    assert.deepEqual(node27417.recipe, ["Isolation", "Envy", "Envy"]);

    const byCnExact = lookupInstill(catalog, "普洛斯彼罗契约");
    assert.ok(byCnExact !== null, "Chinese lookup for 普洛斯彼罗契约 must resolve");
    assert.equal(byCnExact.nodeId, 9609);
    assert.equal(byCnExact.name, "Prospero's Pact");
    assert.deepEqual(byCnExact.recipe, ["Disgust", "Disgust", "Guilt"]);

    const searchHits = searchInstills(catalog, "普洛斯彼罗契约", 10);
    assert.deepEqual(
      searchHits.map((h) => h.nodeId),
      [9609],
    );
  });
});
