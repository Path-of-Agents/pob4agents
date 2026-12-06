// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBasicSecurableQuery,
  buildItemPricerQuery,
  parseItemTextToSecurableQuery,
} from "../src/index.js";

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
    }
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
