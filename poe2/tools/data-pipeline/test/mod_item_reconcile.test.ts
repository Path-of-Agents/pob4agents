// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compileModsviewWeights,
  type ModsviewWeightsDoc,
  type Pob2BaseItem,
  parseModItemLua,
  reconcileModsviewWithModItemLua,
} from "../src/index.js";
import {
  collectCraftableBaseTagSetsBySlug,
  evaluateModItemWeight,
  isModEligibleForSlugBases,
} from "../src/lua/mod_item.js";

const SAMPLE_MOD_ITEM_LUA = `return {
  ["MaximumRage1"] = { type = "Suffix", affix = "of Raging", "+(5-8) to Maximum Rage", statOrder = { 10141 }, level = 55, group = "MaximumRage", weightKey = { "two_hand_weapon", "sword", "mace", "default" }, weightVal = { 0, 1, 1, 0 }, modTags = { } },
  ["MaximumRage2"] = { type = "Suffix", affix = "of Berserking", "+(9-12) to Maximum Rage", statOrder = { 10141 }, level = 75, group = "MaximumRage", weightKey = { "two_hand_weapon", "sword", "mace", "default" }, weightVal = { 0, 1, 1, 0 }, modTags = { } },
  ["MaximumRageTwoHand1"] = { type = "Suffix", affix = "of Raging", "+(8-12) to Maximum Rage", statOrder = { 10141 }, level = 55, group = "MaximumRage", weightKey = { "one_hand_weapon", "talisman", "sword", "mace", "default" }, weightVal = { 0, 1, 1, 1, 0 }, modTags = { } },
  ["MaximumRageTwoHand2"] = { type = "Suffix", affix = "of Berserking", "+(13-18) to Maximum Rage", statOrder = { 10141 }, level = 75, group = "MaximumRage", weightKey = { "one_hand_weapon", "talisman", "sword", "mace", "default" }, weightVal = { 0, 1, 1, 1, 0 }, modTags = { } },
  ["LocalAddedPhysicalDamage6"] = { type = "Prefix", affix = "Tempered", "Adds (10-16) to (18-26) Physical Damage", statOrder = { 100 }, level = 54, group = "PhysicalDamage", weightKey = { "weapon", "default" }, weightVal = { 1, 0 }, modTags = { "physical", "attack" } },
  ["CorruptedImplicitIgnored"] = { type = "Corrupted", affix = "", "+1% to all Maximum Elemental Resistances", level = 1, group = "Corrupted", weightKey = { "mace", "default" }, weightVal = { 1, 0 }, modTags = { } },
}`;

const SAMPLE_BASES: readonly Pob2BaseItem[] = [
  {
    name: "Crown Mace",
    type: "One Hand Mace",
    baseSlug: "One_Hand_Maces",
    tags: ["one_hand_weapon", "onehand", "weapon", "mace", "default"],
  },
  {
    name: "Massive Greathammer",
    type: "Two Hand Mace",
    baseSlug: "Two_Hand_Maces",
    tags: ["two_hand_weapon", "twohand", "weapon", "mace", "default"],
  },
  {
    name: "Shortsword",
    type: "One Hand Sword",
    baseSlug: "One_Hand_Swords",
    tags: ["one_hand_weapon", "onehand", "weapon", "sword", "default"],
  },
];

function makeBaseModsviewDoc(): ModsviewWeightsDoc {
  return {
    patch: "1.0.0",
    client_version: "1.0.0",
    generated_at: "1970-01-01T00:00:00Z",
    source: "test",
    slug_count: 3,
    measured_slug_count: 2,
    classes: {
      One_Hand_Maces: {
        item_class_label: "One Hand Maces",
        has_measured_normal_weights: true,
        max_normal_drop_chance: 1000,
        pools: {
          normal: [
            {
              mod_id: "LocalAddedPhysicalDamage6",
              name: "Tempered",
              gen_type_id: 1,
              level: 54,
              stat_text: "Adds (10-16) to (18-26) Physical Damage",
              families: ["PhysicalDamage"],
              tags: ["physical", "attack"],
              drop_chance: 1000,
              internal_rank_asc: 1,
              display_tier: 1,
            },
          ],
          desecrated: [],
          essence: [],
          perfect_essence: [],
          liquid: [],
        },
      },
      Two_Hand_Maces: {
        item_class_label: "Two Hand Maces",
        has_measured_normal_weights: true,
        max_normal_drop_chance: 1000,
        pools: { normal: [], desecrated: [], essence: [], perfect_essence: [], liquid: [] },
      },
      One_Hand_Swords: {
        item_class_label: "One Hand Swords",
        has_measured_normal_weights: false,
        max_normal_drop_chance: 1,
        pools: { normal: [], desecrated: [], essence: [], perfect_essence: [], liquid: [] },
      },
    },
  };
}

describe("ModItem.lua parsing and ModsView reconciliation", () => {
  it("parses Prefix/Suffix mods, evaluates first-match weightKey tags, and reconciles idempotently under R-10", () => {
    const itemMods = parseModItemLua(SAMPLE_MOD_ITEM_LUA);
    assert.equal(itemMods.length, 5);
    assert.equal(
      itemMods.some((m) => m.id === "CorruptedImplicitIgnored"),
      false,
    );

    const slugBaseTagSets = collectCraftableBaseTagSetsBySlug(SAMPLE_BASES);
    const oneHandMaceSets = slugBaseTagSets.get("One_Hand_Maces");
    const twoHandMaceSets = slugBaseTagSets.get("Two_Hand_Maces");
    assert.ok(oneHandMaceSets !== undefined && oneHandMaceSets[0] !== undefined);
    assert.ok(twoHandMaceSets !== undefined && twoHandMaceSets[0] !== undefined);

    const mr1 = itemMods.find((m) => m.id === "MaximumRage1");
    const mr2h1 = itemMods.find((m) => m.id === "MaximumRageTwoHand1");
    assert.ok(mr1 !== undefined && mr2h1 !== undefined);
    assert.equal(evaluateModItemWeight(mr1, oneHandMaceSets[0]), 1);
    assert.equal(evaluateModItemWeight(mr1, twoHandMaceSets[0]), 0);
    assert.equal(evaluateModItemWeight(mr2h1, oneHandMaceSets[0]), 0);
    assert.equal(evaluateModItemWeight(mr2h1, twoHandMaceSets[0]), 1);
    assert.equal(isModEligibleForSlugBases(mr1, oneHandMaceSets), true);
    assert.equal(isModEligibleForSlugBases(mr1, twoHandMaceSets), false);

    const baseDoc = makeBaseModsviewDoc();
    const rec1 = reconcileModsviewWithModItemLua(baseDoc, itemMods, SAMPLE_BASES);
    assert.equal(rec1.addedCount, 8);

    const compiled = compileModsviewWeights(
      rec1.doc,
      undefined,
      "1.0.0",
      "1970-01-01T00:00:00Z",
    ).doc;
    const m1hNormal = compiled.classes.One_Hand_Maces?.pools.normal ?? [];
    const m1hRage = m1hNormal.filter((m) => m.mod_id?.startsWith("MaximumRage"));
    assert.equal(m1hRage.length, 2);
    assert.equal(m1hRage[0]?.mod_id, "MaximumRage2");
    assert.equal(m1hRage[0]?.display_tier, 1);
    assert.equal(m1hRage[0]?.drop_chance, 0);
    assert.equal(m1hRage[1]?.mod_id, "MaximumRage1");
    assert.equal(m1hRage[1]?.display_tier, 2);
    assert.equal(m1hRage[1]?.drop_chance, 0);
    // Existing measured entry preserved untouched
    const phys = m1hNormal.filter((m) => m.mod_id === "LocalAddedPhysicalDamage6");
    assert.equal(phys.length, 1);
    assert.equal(phys[0]?.drop_chance, 1000);

    // Unmeasured class receives drop_chance=1 and preserves has_measured_normal_weights=false
    assert.equal(compiled.classes.One_Hand_Swords?.has_measured_normal_weights, false);
    const swordRage = (compiled.classes.One_Hand_Swords?.pools.normal ?? []).find(
      (m) => m.mod_id === "MaximumRage1",
    );
    assert.equal(swordRage?.drop_chance, 1);

    // 2nd reconciliation pass is strictly 0-drift idempotent
    const rec2 = reconcileModsviewWithModItemLua(compiled, itemMods, SAMPLE_BASES);
    assert.equal(rec2.addedCount, 0);
  });

  it("evaluates per real base without synthetic majority tag merging, preventing cross-base leakage and handling Traps tags accurately", () => {
    // Counterexample to synthetic tag-merging: 3 bases each carry a distinct blocking tag (b, c, d).
    // Majority tag merging would drop b/c/d and fall through to default=1, falsely accepting the mod;
    // exact per-base evaluation gets 0 on every real base.
    const heterogeneousBases: readonly Pob2BaseItem[] = [
      {
        name: "Alpha Base",
        type: "Test",
        baseSlug: "Test_Class",
        tags: ["shared", "block_a", "default"],
      },
      {
        name: "Beta Base",
        type: "Test",
        baseSlug: "Test_Class",
        tags: ["shared", "block_b", "default"],
      },
      {
        name: "Gamma Base",
        type: "Test",
        baseSlug: "Test_Class",
        tags: ["shared", "block_c", "default"],
      },
    ];
    const blockedEverywhere = {
      weightKey: ["block_a", "block_b", "block_c", "default"],
      weightVal: [0, 0, 0, 1],
    };
    const testSets = collectCraftableBaseTagSetsBySlug(heterogeneousBases).get("Test_Class");
    assert.ok(testSets !== undefined && testSets.length === 3);
    assert.equal(isModEligibleForSlugBases(blockedEverywhere, testSets), false);

    // Outlier protection: 1 untagged Demigod shield among str tower shields neither leaks ES mods
    // nor vetoes standard str_armour mods.
    const shieldBases: readonly Pob2BaseItem[] = [
      {
        name: "Aged Tower Shield",
        type: "Shield",
        baseSlug: "Shields_str",
        tags: ["armour", "default", "shield", "str_armour", "str_shield"],
      },
      {
        name: "Barricade Tower Shield",
        type: "Shield",
        baseSlug: "Shields_str",
        tags: ["armour", "default", "shield", "str_armour", "str_shield"],
      },
      {
        name: "Golden Shield",
        type: "Shield",
        baseSlug: "Shields_str",
        tags: ["armour", "default", "shield"],
      },
    ];
    const shieldSets = collectCraftableBaseTagSetsBySlug(shieldBases).get("Shields_str");
    assert.ok(shieldSets !== undefined && shieldSets.length === 3);
    const esMod = {
      weightKey: ["str_armour", "shield", "default"],
      weightVal: [0, 1, 0],
    };
    const strArmourMod = {
      weightKey: ["str_armour", "default"],
      weightVal: [1, 0],
    };
    assert.equal(isModEligibleForSlugBases(esMod, shieldSets), false);
    assert.equal(isModEligibleForSlugBases(strArmourMod, shieldSets), true);

    // Strict majority for n=2: a single outlier base (1/2) must NOT leak into the slug pool
    const twoBases: readonly Pob2BaseItem[] = [
      {
        name: "Normal Crossbow",
        type: "Crossbow",
        baseSlug: "Crossbows",
        tags: ["crossbow", "default"],
      },
      {
        name: "Trarthan Cannon",
        type: "Crossbow",
        baseSlug: "Crossbows",
        tags: ["cannon", "crossbow", "default"],
      },
    ];
    const twoSets = collectCraftableBaseTagSetsBySlug(twoBases).get("Crossbows");
    assert.ok(twoSets !== undefined && twoSets.length === 2);
    const cannonOnlyMod = { weightKey: ["cannon", "default"], weightVal: [1, 0] };
    const sharedCrossbowMod = { weightKey: ["crossbow", "default"], weightVal: [1, 0] };
    assert.equal(isModEligibleForSlugBases(cannonOnlyMod, twoSets), false);
    assert.equal(isModEligibleForSlugBases(sharedCrossbowMod, twoSets), true);

    // PoB2 1.0 Traps (Data/Bases/traptool.lua): every Trap base carries two_hand_weapon + weapon + ranged + trap.
    const trapBases: readonly Pob2BaseItem[] = [
      {
        name: "Basket Trap",
        type: "Trap",
        baseSlug: "Traps",
        tags: [
          "default",
          "ezomyte_basetype",
          "ranged",
          "trap",
          "two_hand_weapon",
          "twohand",
          "weapon",
        ],
      },
      {
        name: "Masterwork Trap",
        type: "Trap",
        baseSlug: "Traps",
        tags: [
          "default",
          "ranged",
          "thebeast_basetype",
          "trap",
          "two_hand_weapon",
          "twohand",
          "weapon",
        ],
      },
    ];
    const trapSets = collectCraftableBaseTagSetsBySlug(trapBases).get("Traps");
    assert.ok(trapSets !== undefined && trapSets.length === 2);
    const trapColdMod = {
      weightKey: ["one_hand_weapon", "crossbow", "trap", "default"],
      weightVal: [0, 1, 1, 0],
    };
    const oneHandOnlyMod = {
      weightKey: ["two_hand_weapon", "weapon", "default"],
      weightVal: [0, 1, 0],
    };
    assert.equal(isModEligibleForSlugBases(trapColdMod, trapSets), true);
    assert.equal(isModEligibleForSlugBases(oneHandOnlyMod, trapSets), false);
  });
});
