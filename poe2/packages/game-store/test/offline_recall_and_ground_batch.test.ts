// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CrossGameError } from "@pob4agents/core";
import { checkInput } from "@pob4agents/game-data";
import {
  GameDataStore,
  groundBatchQuery,
  groundQuery,
  queryGameData,
} from "@pob4agents/game-store";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("data unique recall, poe2db_reference merge, and missing-mod guidance", () => {
  it("resolves zhToUnique names, searches u.mods body, merges poe2db_reference, and warns on engine-missing 1.0 uniques", () => {
    const tmp = makeTempDir("pob2-unique-recall-");
    try {
      const uniquesDir = path.join(tmp, "PoE2", "Data", "Uniques");
      fs.mkdirSync(uniquesDir, { recursive: true });

      const syntheticBlocks: string[] = [
        `[[
The Three Dragons
Solid Mask
Implicits: 0
Your Fire Damage can Shock but not Ignite
Your Cold Damage can Ignite but not Freeze or Chill
Your Lightning Damage can Freeze but not Shock
]]`,
        `[[
Undying Hate
Timeless Jewel
Implicits: 0
Historic
Passives in radius are Conquered by the Abyssal
]]`,
      ];
      // Add 24 more synthetic uniques sharing a distinct mod phrase so we verify >20 recall.
      for (let i = 1; i <= 24; i += 1) {
        syntheticBlocks.push(`[[
Astral Relic ${i}
Gold Ring
Implicits: 1
+15% to all Elemental Resistances
Grants Zenith Surge Tier ${i}
]]`);
      }
      fs.writeFileSync(
        path.join(uniquesDir, "ring.lua"),
        `return {\n${syntheticBlocks.join(",\n")}\n}\n`,
        "utf8",
      );

      const store = new GameDataStore({ engineDir: tmp });

      // 1. Simplified and Traditional zhToUnique lookup resolves engine unique + localizedName
      const zhSimple = queryGameData("unique", "三龙战纪", { store });
      assert.equal(zhSimple.ok, true);
      assert.equal(zhSimple.items[0]?.name, "The Three Dragons");
      assert.equal(zhSimple.items[0]?.localizedName, "三龙战纪");

      const zhTrad = queryGameData("unique", "三龍戰紀", { store });
      assert.equal(zhTrad.items[0]?.name, "The Three Dragons");

      // 2. u.mods正文 search matches engine unique by mod line even when name/base differ
      const modSearch = queryGameData("unique", "Fire Damage can Shock", { store });
      assert.ok(modSearch.items.some((i) => i.name === "The Three Dragons"));

      // 3. >20 matches respected when limit > 20, and totalMatched reported when capped
      const over20 = queryGameData("unique", "Zenith Surge", { store, limit: 30 });
      assert.equal(over20.count, 24);
      const capped10 = queryGameData("unique", "Zenith Surge", { store, limit: 10 });
      assert.equal(capped10.count, 10);
      assert.equal(capped10.totalMatched, 24);

      // 4. poe2db_reference 31-unique merge resolves 1.0 uniques absent from engine Uniques/*.lua
      const mageblood = queryGameData("unique", "魔血", { store });
      assert.ok(mageblood.count >= 1);
      assert.equal(mageblood.items[0]?.name, "Mageblood Utility Belt");
      assert.equal(mageblood.items[0]?.localizedName, "法师之血");
      assert.equal(mageblood.items[0]?.modsMissingInEngine, true);
      assert.ok(mageblood.warnings.some((w) => w.includes("pob2 trade search")));

      // 5. zhToUnique 1.0 unique absent from both engine & poe2db_reference never silently returns count=0
      const unindexed = queryGameData("unique", "为了乌托邦", { store });
      assert.equal(unindexed.count, 1);
      assert.equal(unindexed.items[0]?.name, "For Utopia");
      assert.equal(unindexed.items[0]?.localizedName, "为了乌托邦");
      assert.equal(unindexed.items[0]?.modsMissingInEngine, true);
      assert.ok(
        unindexed.warnings.some(
          (w) =>
            w.includes("For Utopia") &&
            w.includes("pob2 trade search") &&
            w.includes("pob2 trade link"),
        ),
      );

      // 6. Pale Sovereign's Demand resolves offline via poe2db_reference (EN/CN/TW/simplified alias) without Unindexed fallback
      for (const q of ["Pale Sovereign", "苍白王谕", "蒼白君主的號令", "苍白君主的号令"]) {
        const paleRes = queryGameData("unique", q, { store });
        const hit = paleRes.items.find((i) => i.name === "Pale Sovereign's Demand");
        assert.ok(hit !== undefined, `Expected Pale Sovereign match for '${q}'`);
        assert.equal(hit.localizedName, "苍白王谕");
        assert.notEqual(hit.itemClass, "Unique (Unindexed in Engine)");
        assert.ok(Array.isArray(hit.mods) && hit.mods.length > 0);
      }

      // 7. Offline ground hits Pale Sovereign's Demand & 97 Affinities by EN/CN/TW names
      for (const q of ["Pale Sovereign", "苍白王谕", "蒼白君主的號令", "苍白君主的号令"]) {
        const gRes = groundQuery(q, { store });
        assert.ok(
          gRes.referenceEntries.some((e) => e.slug === "unq_pale_sovereigns_demand"),
          `Expected ground hit for '${q}'`,
        );
      }
      const fulmEn = groundQuery("Fulmination Affinity", { store });
      assert.ok(fulmEn.referenceEntries.some((e) => e.slug === "aff_greater_fulmination"));
      assert.ok(fulmEn.referenceEntries.some((e) => e.slug === "aff_lesser_fulmination"));
      const fulmCn = groundQuery("高阶雷鸣亲和", { store });
      assert.equal(fulmCn.referenceEntries[0]?.slug, "aff_greater_fulmination");
      assert.equal(fulmCn.referenceEntries[0]?.nameZh, "高阶雷鸣亲和");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("data tree Chinese mechanics expansion and runtime PobTools-zh passives lookup", () => {
  it("recalls full Rage passive nodes for '怒火' without Barrage/Mirage false positives and reads optional passives.json", () => {
    const store = new GameDataStore();

    const rageZh = queryGameData("tree", "怒火", { store, limit: 100 });
    assert.equal(rageZh.ok, true);
    assert.ok(rageZh.count >= 30, `Expected >= 30 Rage tree nodes for '怒火', got ${rageZh.count}`);
    const names = rageZh.items.map((i) => String(i.name ?? ""));
    // Must not falsely match unrelated English words containing substring "rage"
    for (const bad of ["Barrage", "Mirage", "Forager", "Encouragement"]) {
      assert.equal(
        names.some((n) => n.toLowerCase().includes(bad.toLowerCase())),
        false,
        `Unexpected false positive matching '${bad}' for '怒火'`,
      );
    }

    // Other core Chinese terms expand accurately
    const chaosRes = queryGameData("tree", "混沌抗性", { store, limit: 30 });
    assert.ok(chaosRes.count >= 10, `Expected >= 10 Chaos Resistance nodes, got ${chaosRes.count}`);
    const aftershock = queryGameData("tree", "余震", { store, limit: 30 });
    assert.ok(aftershock.count >= 5, `Expected >= 5 Aftershock nodes, got ${aftershock.count}`);

    // Mixed ZH + EN query narrows by intersection
    const rageMelee = queryGameData("tree", "怒火 melee", { store, limit: 50 });
    assert.ok(rageMelee.count >= 1 && rageMelee.count < rageZh.count);

    // Optional runtime PobTools-zh passives.json lookup
    const tmp = makeTempDir("pob2-tree-pobtools-zh-");
    try {
      const zhCnDir = path.join(tmp, "PoE2", "Data", "poe2", "zh-rCN");
      fs.mkdirSync(zhCnDir, { recursive: true });
      fs.writeFileSync(
        path.join(zhCnDir, "passives.json"),
        JSON.stringify({
          entries: {
            "Embrace the Night": "拥抱永夜测试译名",
          },
        }),
        "utf8",
      );
      const l10nStore = new GameDataStore({ engineDir: tmp });
      const byZhPack = queryGameData("tree", "拥抱永夜测试译名", { store: l10nStore });
      assert.equal(byZhPack.count, 1);
      assert.equal(byZhPack.items[0]?.name, "Embrace the Night");
      assert.equal(byZhPack.items[0]?.zhCn, "拥抱永夜测试译名");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ground batch single-item trap isolation for Haste and cross-game traps", () => {
  it("distinguishes PoE1 Haste aura vs PoE2 Haste concepts and isolates Haste inside a 10-query batch", () => {
    assert.throws(
      () => checkInput("Haste", "data_query", { expectedGame: "poe2" }),
      (err: unknown) =>
        err instanceof CrossGameError &&
        err.ruleId === "POE1_HASTE_AURA_VS_POE2_HASTE" &&
        err.message.includes("monster/shrine/modifier"),
    );
    // Legitimate PoE2 compounds remain allowed
    assert.deepEqual(checkInput("Essence of Haste", "data_query", { expectedGame: "poe2" }), []);
    assert.deepEqual(checkInput("迅捷合金", "data_query", { expectedGame: "poe2" }), []);

    const store = new GameDataStore();
    const batch = groundBatchQuery(
      [
        "armour",
        "Haste",
        "spirit",
        "block",
        "evasion",
        "deflection",
        "charms",
        "runes",
        "leech",
        "crit",
      ],
      { store, limit: 3 },
    );
    assert.equal(batch.ok, true);
    assert.equal(batch.queryCount, 10);
    assert.equal(batch.blockedQueryCount, 1);
    assert.deepEqual(batch.blockedQueries, ["Haste"]);
    assert.equal(batch.hitQueryCount, 9);
    assert.equal(batch.missQueryCount, 0);
    assert.deepEqual(batch.missedQueries, []);
    const hasteItem = batch.results.find((r) => r.query === "Haste");
    assert.equal(hasteItem?.blocked, true);
    assert.equal(hasteItem?.blockRuleId, "POE1_HASTE_AURA_VS_POE2_HASTE");
    assert.ok(
      batch.cards.length >= 9,
      `Expected valid PoE2 cards from sibling 9 queries, got ${batch.cards.length}`,
    );
  });
});
