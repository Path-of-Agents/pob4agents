// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compileModsviewWeights,
  deriveSlugTagsFromBases,
  evaluateModItemWeight,
  type ModsviewWeightsDoc,
  type Pob2BaseItem,
  parseModItemLua,
  reconcileModsviewWithModItemLua,
} from "../src/index.js";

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

    const slugTags = deriveSlugTagsFromBases(SAMPLE_BASES);
    const oneHandMaceTags = slugTags.get("One_Hand_Maces");
    const twoHandMaceTags = slugTags.get("Two_Hand_Maces");
    assert.ok(oneHandMaceTags !== undefined && twoHandMaceTags !== undefined);

    const mr1 = itemMods.find((m) => m.id === "MaximumRage1");
    const mr2h1 = itemMods.find((m) => m.id === "MaximumRageTwoHand1");
    assert.ok(mr1 !== undefined && mr2h1 !== undefined);
    assert.equal(evaluateModItemWeight(mr1, oneHandMaceTags), 1);
    assert.equal(evaluateModItemWeight(mr1, twoHandMaceTags), 0);
    assert.equal(evaluateModItemWeight(mr2h1, oneHandMaceTags), 0);
    assert.equal(evaluateModItemWeight(mr2h1, twoHandMaceTags), 1);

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
});
