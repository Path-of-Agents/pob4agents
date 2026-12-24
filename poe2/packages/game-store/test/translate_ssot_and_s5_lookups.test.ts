// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GameDataStore, queryGameData } from "../src/index.js";

describe("data translate SSOT-first path, Pale Sovereign / 97 Affinities, and offline lookup precision", () => {
  it("resolves SSOT translations without invoking engine Lua scanning, while preserving lazy Lua fallback on miss", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-translate-ssot-"));
    try {
      const poe2DataDir = path.join(tmp, "PoE2", "Data");
      const skillsDir = path.join(poe2DataDir, "Skills");
      const cnDir = path.join(tmp, "Data", "poe2", "zh-rCN");
      fs.mkdirSync(skillsDir, { recursive: true });
      fs.mkdirSync(cnDir, { recursive: true });

      fs.writeFileSync(path.join(poe2DataDir, "Gems.lua"), "return {}\n", "utf8");
      fs.writeFileSync(
        path.join(skillsDir, "other.lua"),
        `local skills = ...
skills["TriggeredBoneShrapnelOnPinPlayer"] = {
\tname = "Bone Shrapnel Explosion",
\thidden = true,
\tdescription = "Detonates bone shrapnel on pin.",
\tskillTypes = { [SkillType.Triggered] = true, [SkillType.InbuiltTrigger] = true, [SkillType.Area] = true },
\tlevels = { [1] = { levelRequirement = 0 }, [18] = { levelRequirement = 78 } },
}
`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(cnDir, "gems.json"),
        JSON.stringify({ entries: { "Bone Shrapnel Explosion": "钙质碎片爆破" } }),
        "utf8",
      );

      const store = new GameDataStore({ engineDir: tmp });
      let luaSourceCalls = 0;
      const origGetGemLuaSource = store.getGemLuaSource.bind(store);
      store.getGemLuaSource = () => {
        luaSourceCalls += 1;
        return origGetGemLuaSource();
      };

      // SSOT hits across gems, classes, tablets, uniques, affinities, and notables MUST NOT touch Lua
      for (const [term, realm, expectedEn] of [
        ["Spark", "cn", "Spark"],
        ["Smith of Kitava", "cn", "Smith of Kitava"],
        ["Compose Requiem", "cn", "Compose Requiem"],
        ["Summon Squire", "cn", "Summon Squire"],
        ["驱灵仪式石板", "intl", "Ritual Tablet"],
        ["苍白王谕", "intl", "Pale Sovereign's Demand"],
        ["苍白君主的号令", "intl", "Pale Sovereign's Demand"],
        ["蒼白君主的號令", "intl", "Pale Sovereign's Demand"],
        ["高阶雷鸣亲和", "intl", "Greater Fulmination Affinity"],
        ["Celestial Concoction", "cn", "Celestial Concoction"],
      ] as const) {
        const res = queryGameData("translate", term, { store, realm });
        assert.ok(
          res.items.some((i) => i.en === expectedEn),
          `expected '${expectedEn}' for translate '${term}' (${realm}), got ${JSON.stringify(res.items)}`,
        );
      }
      assert.equal(luaSourceCalls, 0, "SSOT hits must never trigger getGemLuaSource() Lua scan");

      // Preserve exact Pale Sovereign CN/TW/alias contract
      const paleCn = queryGameData("translate", "Pale Sovereign's Demand", { store, realm: "cn" });
      const paleItem = paleCn.items.find((i) => i.en === "Pale Sovereign's Demand");
      assert.equal(paleItem?.cn, "苍白王谕");
      assert.equal(paleItem?.tw, "蒼白君主的號令");
      assert.equal(paleItem?.targetRealmValue, "苍白王谕");

      // Preserve all 97 Affinity translations with strict realm isolation
      const affAll = queryGameData("translate", "Affinity", { store, realm: "cn", limit: 100 });
      const affItems = affAll.items.filter((i) => i.domain === "affinity");
      assert.equal(affItems.length, 97, `expected 97 affinities, got ${affItems.length}`);

      // Lazy Lua fallback still recovers Lua-only engine skills when SSOT misses
      const luaOnly = queryGameData("translate", "Bone Shrapnel Explosion", { store, realm: "cn" });
      assert.equal(luaSourceCalls, 1, "expected exactly 1 lazy Lua fallback on SSOT miss");
      assert.ok(
        luaOnly.items.some(
          (i) => i.en === "Bone Shrapnel Explosion" && i.targetRealmValue === "钙质碎片爆破",
        ),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("returns Belt prefix Ingenious (stat_1493485657, never in Rings) and Boots suffix of Chronomancy for Cooldown Recovery Rate", () => {
    const store = new GameDataStore();
    const res = queryGameData("mod", "Cooldown Recovery Rate", { store });
    assert.ok(res.count > 0);

    const beltIngenious = res.items.find(
      (i) =>
        i.itemClassSlug === "Belts" &&
        i.affix === "Prefix" &&
        i.name === "Ingenious" &&
        i.statId === "explicit.stat_1493485657",
    );
    assert.ok(
      beltIngenious !== undefined,
      `expected Belt Prefix Ingenious (explicit.stat_1493485657), got ${JSON.stringify(res.items)}`,
    );

    const bootsChronomancy = res.items.find(
      (i) => i.itemClassSlug === "Boots" && i.affix === "Suffix" && i.name === "of Chronomancy",
    );
    assert.ok(
      bootsChronomancy !== undefined,
      `expected Boots Suffix of Chronomancy, got ${JSON.stringify(res.items)}`,
    );

    // Strict erratum guard: Ingenious / SpellCooldownRecovery must NEVER appear in Rings
    const allSpellCd = queryGameData("mod", "SpellCooldownRecovery", { store, limit: 100 });
    assert.equal(allSpellCd.count, 5);
    assert.equal(
      allSpellCd.items.some((i) => i.itemClassSlug === "Rings"),
      false,
      "SpellCooldownRecovery / Ingenious must never be placed in Rings pool",
    );

    // Querying by statId also resolves Belt Prefix Ingenious
    const byStatId = queryGameData("mod", "explicit.stat_1493485657", { store });
    assert.ok(byStatId.items.some((i) => i.itemClassSlug === "Belts" && i.name === "Ingenious"));
  });

  it("distinguishes Cold and Lightning variants of Storm Caster offline and supports narrowed queries", () => {
    const store = new GameDataStore();
    const both = queryGameData("gem", "Storm Caster", { store });
    assert.equal(both.count, 2);
    const cold = both.items.find((i) => i.skillId === "ByrnabasTornadoColdPlayer");
    const lightning = both.items.find((i) => i.skillId === "ByrnabasTornadoLightningPlayer");
    assert.ok(cold !== undefined, "expected Cold Storm Caster entry");
    assert.ok(lightning !== undefined, "expected Lightning Storm Caster entry");
    assert.equal(cold.variantLabel, "Cold");
    assert.equal(lightning.variantLabel, "Lightning");
    assert.ok(Array.isArray(cold.tags) && cold.tags.includes("Cold"));
    assert.ok(Array.isArray(lightning.tags) && lightning.tags.includes("Lightning"));
    assert.ok(typeof cold.description === "string" && cold.description.includes("Cold tornado"));
    assert.ok(
      typeof lightning.description === "string" &&
        lightning.description.includes("Lightning tornado"),
    );

    const coldOnly = queryGameData("gem", "Storm Caster Cold", { store });
    assert.equal(coldOnly.count, 1);
    assert.equal(coldOnly.items[0]?.variantLabel, "Cold");

    const lightningOnly = queryGameData("gem", "Storm Caster Lightning", { store });
    assert.equal(lightningOnly.count, 1);
    assert.equal(lightningOnly.items[0]?.variantLabel, "Lightning");
  });

  it("supports pure numeric passive node ID queries in data tree (e.g. 49363 and #49363)", () => {
    const store = new GameDataStore();
    const bare = queryGameData("tree", "49363", { store, preferBundledTree: true });
    assert.equal(bare.count, 1);
    assert.equal(bare.items[0]?.nodeId, 49363);
    assert.equal(bare.items[0]?.name, "Wildsurge Incantation");
    assert.equal(bare.items[0]?.entryType, "keystone");

    const withHash = queryGameData("tree", "#49363", { store, preferBundledTree: true });
    assert.equal(withHash.count, 1);
    assert.equal(withHash.items[0]?.nodeId, 49363);

    const missing = queryGameData("tree", "999999", { store, preferBundledTree: true });
    assert.equal(missing.count, 0);
    assert.deepEqual(missing.missingNodeIds, [999999]);
  });

  it("translates Celestial Concoction accurately with strict CN/TW/INTL realm isolation", () => {
    const store = new GameDataStore();

    const toCn = queryGameData("translate", "Celestial Concoction", { store, realm: "cn" });
    const cnHit = toCn.items.find((i) => i.en === "Celestial Concoction");
    assert.ok(cnHit !== undefined, "expected Celestial Concoction notable hit");
    assert.equal(cnHit.domain, "passive");
    assert.equal(cnHit.kind, "notable");
    assert.equal(cnHit.cn, "天界合剂");
    assert.equal(cnHit.targetRealmValue, "天界合剂");
    assert.equal(cnHit.nodeId, 54425);

    const fromCn = queryGameData("translate", "天界合剂", { store, realm: "intl" });
    assert.ok(fromCn.items.some((i) => i.en === "Celestial Concoction"));

    // Strict realm isolation: no verified TW translation in rune_instill_catalog -> keep English
    const toTw = queryGameData("translate", "Celestial Concoction", { store, realm: "tw" });
    const twHit = toTw.items.find((i) => i.en === "Celestial Concoction");
    assert.equal(twHit?.targetRealmValue, "Celestial Concoction");
    assert.equal(twHit?.tw, undefined);
  });
});
