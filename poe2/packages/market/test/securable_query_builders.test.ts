// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildWeightedQueryFromGradients } from "../src/trade/grad_mapper.js";
import { ARMOUR_SLOTS, defaultCategoryForSlot } from "../src/trade/grad_tables.js";
import {
  buildBasicSecurableQuery,
  buildItemPricerQuery,
  parseItemTextToSecurableQuery,
} from "../src/trade/query_builders.js";

describe("securable Trade2 query builders", () => {
  it("buildBasicSecurableQuery locks securable status, maps known slots, and ignores prototype keys", () => {
    const helm = buildBasicSecurableQuery({
      slot: "Helmet",
      name: "  Goldrim  ",
      type: "  Leather Cap  ",
    });
    assert.equal(helm.query.status.option, "securable");
    assert.equal(helm.query.name, "Goldrim");
    assert.equal(helm.query.type, "Leather Cap");
    assert.deepEqual(helm.sort, { price: "asc" });
    assert.deepEqual(helm.query.filters, {
      type_filters: {
        filters: { category: { option: "armour.helmet" } },
      },
    });

    const ring = buildBasicSecurableQuery({ slot: "Ring 2" });
    assert.deepEqual(ring.query.filters, {
      type_filters: {
        filters: { category: { option: "accessory.ring" } },
      },
    });

    for (const badSlot of ["constructor", "__proto__", "toString", "Unknown Slot"]) {
      const q = buildBasicSecurableQuery({ slot: badSlot, type: "Expert Plate" });
      assert.equal(q.query.status.option, "securable");
      assert.equal(q.query.type, "Expert Plate");
      assert.equal(q.query.filters, undefined);
      assert.equal(defaultCategoryForSlot(badSlot), undefined);
    }
  });

  it("unbinds Weapon 2 offhand from armour.shield and supports dual weapon set swap slots", () => {
    // Primary Weapon 1 & Weapon 1 Swap map to broad weapon category with securable locked
    for (const slot of ["Weapon 1", "Weapon 1 Swap"]) {
      const q = buildBasicSecurableQuery({ slot });
      assert.equal(q.query.status.option, "securable", slot);
      assert.deepEqual(
        q.query.filters,
        { type_filters: { filters: { category: { option: "weapon" } } } },
        slot,
      );
    }

    // Ring 3 maps to accessory.ring
    const ring3 = buildBasicSecurableQuery({ slot: "Ring 3" });
    assert.equal(ring3.query.status.option, "securable");
    assert.deepEqual(ring3.query.filters, {
      type_filters: { filters: { category: { option: "accessory.ring" } } },
    });

    // Flask 1 -> flask.life, Flask 2 -> flask.mana (#2752 1.0 trade categories)
    const lifeFlask = buildBasicSecurableQuery({ slot: "Flask 1" });
    assert.equal(lifeFlask.query.status.option, "securable");
    assert.deepEqual(lifeFlask.query.filters, {
      type_filters: { filters: { category: { option: "flask.life" } } },
    });
    const manaFlask = buildBasicSecurableQuery({ slot: "Flask 2" });
    assert.equal(manaFlask.query.status.option, "securable");
    assert.deepEqual(manaFlask.query.filters, {
      type_filters: { filters: { category: { option: "flask.mana" } } },
    });

    // All PoE2 1.0 weapon categories (#2752) pass through cleanly with securable locked
    for (const cat of [
      "weapon.trap",
      "weapon.flail",
      "weapon.spear",
      "weapon.talisman",
      "weapon.dagger",
      "weapon.claw",
      "weapon.oneaxe",
      "weapon.twoaxe",
      "weapon.onesword",
      "weapon.twosword",
    ]) {
      const q = buildBasicSecurableQuery({ slot: "Weapon 1", category: cat });
      assert.equal(q.query.status.option, "securable", cat);
      assert.deepEqual(
        q.query.filters,
        { type_filters: { filters: { category: { option: cat } } } },
        cat,
      );
    }

    // Weapon 2 & Weapon 2 Swap must NOT lock to armour.shield when no category is supplied
    for (const slot of ["Weapon 2", "Weapon 2 Swap"]) {
      const broad = buildBasicSecurableQuery({ slot });
      assert.equal(broad.query.status.option, "securable", slot);
      assert.equal(broad.query.filters, undefined, slot);

      const byType = buildBasicSecurableQuery({ slot, type: "Primed Quiver" });
      assert.equal(byType.query.status.option, "securable", slot);
      assert.equal(byType.query.type, "Primed Quiver", slot);
      assert.equal(byType.query.filters, undefined, slot);
    }

    // Explicit offhand categories (focus, quiver, buckler, shield, dual-wield weapon) are honored
    for (const cat of [
      "armour.shield",
      "armour.focus",
      "armour.quiver",
      "armour.buckler",
      "weapon.onemelee",
    ]) {
      const q = buildBasicSecurableQuery({ slot: "Weapon 2 Swap", category: cat });
      assert.equal(q.query.status.option, "securable", cat);
      assert.deepEqual(
        q.query.filters,
        { type_filters: { filters: { category: { option: cat } } } },
        cat,
      );
    }

    assert.equal(ARMOUR_SLOTS.has("weapon 2"), false);
    assert.equal(ARMOUR_SLOTS.has("weapon 2 swap"), false);
  });

  it("buildWeightedQueryFromGradients handles non-shield Weapon 2 offhands and Weapon 1/2 Swap slots", () => {
    const baseGrads = {
      flat_phys: { relDpsPerUnit: 0.02, relEhpPerUnit: 0 },
      flat_es: { relDpsPerUnit: 0, relEhpPerUnit: 0.005 },
      inc_speed: { relDpsPerUnit: 0.015, relEhpPerUnit: 0 },
      gem_level: { relDpsPerUnit: 0.08, relEhpPerUnit: 0 },
    };

    // Weapon 2 Quiver: not armour-locked, rolls attack flat damage and projectile gem levels
    const quiver = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 2",
      category: "armour.quiver",
      isAttack: true,
      skillTags: ["attack", "projectile"],
    });
    assert.equal(quiver.queryPayload.query.status.option, "securable");
    assert.deepEqual(quiver.queryPayload.query.filters, {
      type_filters: { filters: { category: { option: "armour.quiver" } } },
    });
    assert.ok(quiver.weightsByStatId["explicit.stat_3032590688"] !== undefined);
    assert.ok(quiver.weightsByStatId["pseudo.pseudo_total_energy_shield"] !== undefined);
    assert.ok(quiver.weightsByStatId["explicit.stat_1202301673"] !== undefined);

    // Weapon 2 Focus: armour-like defence filter on ES, does not emit attack flat damage
    const focus = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 2",
      category: "armour.focus",
      isSpell: true,
      skillTags: ["spell", "lightning"],
      currentEquipmentDefences: { es: 200 },
    });
    assert.equal(focus.queryPayload.query.status.option, "securable");
    assert.deepEqual(focus.queryPayload.query.filters, {
      type_filters: { filters: { category: { option: "armour.focus" } } },
      equipment_filters: { filters: { es: { min: 170 } } },
    });
    assert.ok(focus.skippedDimensions.includes("flat_es:armour_uses_equipment_filters_es"));
    assert.equal(focus.weightsByStatId["explicit.stat_3032590688"], undefined);

    // Weapon 2 Dual-Wield 1H Weapon: weapon-like equipment DPS filter, skips local flat/AS
    const dualWield = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 2",
      category: "weapon.onemelee",
      isAttack: true,
      skillTags: ["attack", "melee"],
      currentEquipmentDefences: { pdps: 400 },
    });
    assert.equal(dualWield.queryPayload.query.status.option, "securable");
    assert.deepEqual(dualWield.queryPayload.query.filters, {
      type_filters: { filters: { category: { option: "weapon.onemelee" } } },
      equipment_filters: { filters: { pdps: { min: 360 } } },
    });
    assert.ok(dualWield.skippedDimensions.includes("flat_phys:weapon_uses_equipment_dps"));
    assert.ok(dualWield.skippedDimensions.includes("inc_speed:weapon_local_as_excluded"));

    // Weapon 2 without category/defences: does not lock category to armour.shield
    const unboundOffhand = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 2",
      isAttack: true,
      skillTags: ["attack"],
    });
    assert.equal(unboundOffhand.queryPayload.query.status.option, "securable");
    assert.equal(unboundOffhand.queryPayload.query.filters, undefined);

    // Weapon 1 Swap: emits weapon category, pdps filter, and swap gem_level rules
    const ws1Swap = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 1 Swap",
      isAttack: true,
      skillTags: ["attack", "melee"],
      currentEquipmentDefences: { pdps: 500 },
    });
    assert.equal(ws1Swap.queryPayload.query.status.option, "securable");
    assert.deepEqual(ws1Swap.queryPayload.query.filters, {
      type_filters: { filters: { category: { option: "weapon" } } },
      equipment_filters: { filters: { pdps: { min: 450 } } },
    });
    assert.ok(ws1Swap.weightsByStatId["explicit.stat_9187492"] !== undefined);

    // Weapon 2 Swap (Buckler + Quiver): supports swap gem_level rules and offhand category dispatch
    const ws2SwapQuiver = buildWeightedQueryFromGradients(baseGrads, {
      slot: "Weapon 2 Swap",
      category: "armour.quiver",
      isAttack: true,
      skillTags: ["attack", "projectile"],
    });
    assert.equal(ws2SwapQuiver.queryPayload.query.status.option, "securable");
    assert.ok(ws2SwapQuiver.weightsByStatId["explicit.stat_3032590688"] !== undefined);
    assert.ok(ws2SwapQuiver.weightsByStatId["explicit.stat_1202301673"] !== undefined);

    const ws2SwapBuckler = buildWeightedQueryFromGradients(
      { ...baseGrads, flat_evasion: { relDpsPerUnit: 0, relEhpPerUnit: 0.004 } },
      {
        slot: "Weapon 2 Swap",
        category: "armour.buckler",
        isAttack: true,
        currentEquipmentDefences: { ev: 300 },
        skillTags: ["attack"],
      },
    );
    assert.equal(ws2SwapBuckler.queryPayload.query.status.option, "securable");
    assert.deepEqual(ws2SwapBuckler.queryPayload.query.filters, {
      type_filters: { filters: { category: { option: "armour.buckler" } } },
      equipment_filters: { filters: { ev: { min: 255 } } },
    });
    assert.ok(
      ws2SwapBuckler.skippedDimensions.includes("flat_evasion:armour_uses_equipment_filters_ev"),
    );
  });

  it("parseItemTextToSecurableQuery handles EN, CN, and TW clipboard items with CRLF", () => {
    const enUnique = [
      "Item Class: Body Armours",
      "Rarity: Unique",
      "Ghostwrithe",
      "Tattered Robe",
      "--------",
      "+100 to maximum Energy Shield",
    ].join("\r\n");
    const qUnique = parseItemTextToSecurableQuery(enUnique);
    assert.equal(qUnique.query.status.option, "securable");
    assert.equal(qUnique.query.name, "Ghostwrithe");
    assert.equal(qUnique.query.type, "Tattered Robe");

    const enRare = [
      "Item Class: Bows",
      "Rarity: Rare",
      "Viper Volley",
      "Dualstring Bow",
      "--------",
      "Adds 20 to 40 Physical Damage",
    ].join("\n");
    const qRare = parseItemTextToSecurableQuery(enRare);
    assert.equal(qRare.query.name, undefined);
    assert.equal(qRare.query.type, "Dualstring Bow");

    const cnUnique = [
      "物品类别: 戒指",
      "稀有度: 传奇",
      "窃罪",
      "棱光戒指",
      "--------",
      "+15% 全元素抗性",
    ].join("\r\n");
    const qCn = parseItemTextToSecurableQuery(cnUnique);
    assert.equal(qCn.query.name, "窃罪");
    assert.equal(qCn.query.type, "棱光戒指");

    const twUnique = [
      "物品種類：護身符",
      "稀 有 度：傳奇",
      "群星之灰",
      "瑪瑙護身符",
      "--------",
    ].join("\n");
    const qTw = parseItemTextToSecurableQuery(twUnique);
    assert.equal(qTw.query.name, "群星之灰");
    assert.equal(qTw.query.type, "瑪瑙護身符");

    const normalBase = ["Rarity: Normal", "Gemini Bow", "--------"].join("\n");
    const qNorm = parseItemTextToSecurableQuery(normalBase);
    assert.equal(qNorm.query.name, undefined);
    assert.equal(qNorm.query.type, "Gemini Bow");
  });

  it("buildItemPricerQuery enforces securable status and applies ilvl, rarity, fracture, and stat filters", () => {
    const q = buildItemPricerQuery({
      baseName: "Gemini Bow",
      ilvl: 82,
      fracturedOnly: true,
      rarityOption: "nonunique",
      excludeCorruptedAndMirrored: true,
      stats: [{ type: "and", filters: [{ id: "explicit.stat_3299347043", value: { min: 100 } }] }],
    });
    assert.equal(q.query.status.option, "securable");
    assert.equal(q.query.type, "Gemini Bow");
    assert.deepEqual(q.sort, { price: "asc" });
    assert.deepEqual(q.query.filters, {
      type_filters: {
        filters: { rarity: { option: "nonunique" } },
      },
      misc_filters: {
        filters: {
          ilvl: { min: 82 },
          corrupted: { option: "false" },
          mirrored: { option: "false" },
          fractured_item: { option: "true" },
        },
      },
    });
    assert.equal(q.query.stats?.length, 1);
  });
});
