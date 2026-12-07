// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectItemText } from "../src/index.js";
import { loadRealEngine } from "./ssot_fixture_loader.js";

describe("item inspect Unique/exclusive not-in-base-pool wording", () => {
  const engine = loadRealEngine();

  it("explains that Unique/exclusive affixes are calculated normally by PoB2 and only unavailable in crafting pools", () => {
    const uniqueJewel = [
      "Item Class: Jewels",
      "Rarity: Unique",
      "Heart of the Well",
      "Diamond",
      "--------",
      "Item Level: 84",
      "--------",
      "59% increased Armour from Equipped Body Armour",
      "42% increased Evasion Rating from Equipped Body Armour",
      "+9% to all Elemental Resistances per Socketed Rune or Soul Core",
    ].join("\n");

    const rep = inspectItemText(uniqueJewel, engine);
    assert.equal(rep.rarity, "UNIQUE");
    const notInPool = rep.structuredWarnings.filter((w) => w.code === "NOT_IN_BASE_POOL");
    assert.equal(notInPool.length, 3);
    for (const w of notInPool) {
      assert.equal(w.severity, "info");
      assert.equal(w.details?.isUniqueExclusive, true);
      assert.equal(w.details?.pob2Calculated, true);
      assert.match(w.message, /^\[not-in-base-pool\] 暗金\/专属词缀，PoB2 正常参与计算/);
      assert.match(w.message, /仅不可通过 `[^`]+` 常规做装词缀池洗出/);
    }
    assert.equal(
      rep.structuredWarnings.some((w) => w.code === "UNRECOGNIZED_MOD"),
      false,
    );
  });

  it("still emits UNRECOGNIZED_MOD warning for untranslated Chinese lines even on Unique items", () => {
    const untranslatedUnique = [
      "Rarity: Unique",
      "无生之辱",
      "Grand Regalia",
      "Item Level: 84",
      "Implicits: 0",
      "某个完全未知的未翻译中文测试词条 +99",
    ].join("\n");

    const rep = inspectItemText(untranslatedUnique, engine);
    const unrec = rep.structuredWarnings.filter((w) => w.code === "UNRECOGNIZED_MOD");
    assert.equal(unrec.length, 1);
    assert.equal(unrec[0]?.severity, "warning");
    assert.match(unrec[0]?.message ?? "", /\[unrecognized\] 未能翻译中文词缀/);
  });

  it("keeps NOT_IN_BASE_POOL at warning severity for non-Unique items while clarifying exclusive/PoB2 behavior", () => {
    const rareJewel = [
      "Item Class: Jewels",
      "Rarity: Rare",
      "Test Stone",
      "Ruby",
      "--------",
      "Item Level: 82",
      "--------",
      "+120 to maximum Life",
    ].join("\n");

    const rep = inspectItemText(rareJewel, engine);
    const notInPool = rep.structuredWarnings.find((w) => w.code === "NOT_IN_BASE_POOL");
    assert.ok(notInPool !== undefined);
    assert.equal(notInPool.severity, "warning");
    assert.equal(notInPool.details?.isUniqueExclusive, false);
    assert.match(notInPool.message, /PoB2 仍正常参与计算，仅不可通过常规做装词缀池洗出/);
  });
});
